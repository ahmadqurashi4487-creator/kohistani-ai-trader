/*
 * Regression test for Phase 2 (PWA installability).
 *
 * Verifies:
 *  1. Manifest is valid, versioned with an id, has aligned colours and icons
 *     (including a real maskable icon whose artwork stays in the safe zone).
 *  2. HTML head has theme-colour, favicon, Apple touch icon and mobile web
 *     app metadata; colours match the manifest.
 *  3. The install card is wired to beforeinstallprompt / appinstalled.
 *  4. In a real browser: no same-origin 404, install button appears on
 *     beforeinstallprompt, triggers the prompt, hides on choice, and the
 *     appinstalled event shows the installed message without touching demo
 *     trading data.
 *
 * Run: node --test tests/pwa-install.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const swSource = fs.readFileSync(path.join(ROOT, "pwabuilder-sw.js"), "utf8");

/* ---------- tiny PNG reader (8-bit, non-interlaced) ---------- */

function parsePng(file) {
  const buf = fs.readFileSync(file);
  assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "PNG signature: " + file);

  let offset = 8;
  let header = null;
  const idat = [];

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + length);

    if (type === "IHDR") {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12]
      };
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }

    offset += 12 + length;
  }

  assert.ok(header, "IHDR missing in " + file);
  return { header, pixels: zlib.inflateSync(Buffer.concat(idat)) };
}

function decodeRgb(file) {
  const { header, pixels } = parsePng(file);
  assert.equal(header.bitDepth, 8, "expected 8-bit PNG");
  assert.equal(header.interlace, 0, "expected non-interlaced PNG");

  const bpp = header.colorType === 2 ? 3 : header.colorType === 6 ? 4 : 0;
  assert.ok(bpp > 0, "expected RGB/RGBA PNG, got colour type " + header.colorType);

  const { width, height } = header;
  const stride = width * bpp;
  const data = Buffer.alloc(height * stride);
  let pos = 0;

  for (let y = 0; y < height; y++) {
    const filter = pixels[pos++];
    const row = pixels.subarray(pos, pos + stride);
    pos += stride;
    const cur = data.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? data.subarray((y - 1) * stride, y * stride) : null;

    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? cur[x - bpp] : 0;
      const up = prev ? prev[x] : 0;
      const upLeft = prev && x >= bpp ? prev[x - bpp] : 0;
      let value = row[x];

      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 255;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value = (value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 255;
      } else if (filter !== 0) {
        assert.fail("unsupported PNG filter " + filter);
      }

      cur[x] = value;
    }
  }

  return { width, height, bpp, data };
}

/* ---------- static manifest + metadata checks ---------- */

test("manifest is valid and declares install metadata", () => {
  assert.equal(manifest.name, "Kohistani AI Trader");
  assert.equal(manifest.short_name, "Kohistani Trader");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.id, "./");
  assert.equal(manifest.theme_color, "#10243b");
  assert.equal(manifest.background_color, "#071321");
});

test("manifest icons resolve to existing files of the declared size", () => {
  const icons = manifest.icons || [];
  assert.ok(icons.length >= 3, "expected any + maskable icons");

  for (const icon of icons) {
    const file = path.join(ROOT, icon.src);
    assert.equal(fs.existsSync(file), true, "missing icon: " + icon.src);
    const { header } = parsePng(file);
    assert.equal(header.width + "x" + header.height, icon.sizes, "size mismatch for " + icon.src);
    assert.equal(icon.type, "image/png");
  }

  const anyPurposes = icons.filter((icon) => (icon.purpose || "any") === "any");
  assert.ok(anyPurposes.some((icon) => icon.sizes === "192x192"), "must declare a 192 any icon");
  assert.ok(anyPurposes.some((icon) => icon.sizes === "512x512"), "must declare a 512 any icon");
  assert.ok(
    icons.some((icon) => icon.purpose === "maskable" && icon.sizes === "512x512"),
    "must declare a 512 maskable icon"
  );
});

test("maskable icon is opaque and keeps artwork inside the 80% safe circle", () => {
  const icon = manifest.icons.find((candidate) => candidate.purpose === "maskable");
  const file = path.join(ROOT, icon.src);
  const png = decodeRgb(file);

  assert.equal(png.width, 512);
  assert.equal(png.height, 512);

  if (png.bpp === 4) {
    for (let i = 3; i < png.data.length; i += 4) {
      assert.equal(png.data[i], 255, "maskable icon must not be transparent");
    }
  }

  const channels = png.bpp;
  const background = [png.data[0], png.data[1], png.data[2]];
  let minX = png.width;
  let minY = png.height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const base = (y * png.width + x) * channels;
      const delta = Math.max(
        Math.abs(png.data[base] - background[0]),
        Math.abs(png.data[base + 1] - background[1]),
        Math.abs(png.data[base + 2] - background[2])
      );
      if (delta > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  assert.ok(maxX >= minX && maxY >= minY, "maskable icon appears empty");

  const center = png.width / 2;
  const safeRadius = 0.4 * png.width;
  for (const [cx, cy] of [
    [minX + 0.5, minY + 0.5],
    [maxX + 0.5, minY + 0.5],
    [minX + 0.5, maxY + 0.5],
    [maxX + 0.5, maxY + 0.5]
  ]) {
    const distance = Math.hypot(cx - center, cy - center);
    assert.ok(
      distance <= safeRadius,
      "artwork reaches radius " + distance.toFixed(1) + ", outside safe zone " + safeRadius
    );
  }
});

test("HTML head carries icon, Apple and mobile web app metadata", () => {
  const themeMeta = indexHtml.match(/<meta\s+name="theme-color"\s+content="([^"]+)"/i);
  assert.ok(themeMeta, "theme-color meta missing");
  assert.equal(themeMeta[1], manifest.theme_color, "HTML and manifest theme colours must match");

  assert.match(indexHtml, /<link\s+rel="manifest"\s+href="manifest\.json"/i);
  assert.match(indexHtml, /<link\s+rel="icon"[^>]*href="favicon\.ico"[^>]*sizes="any"/i);
  assert.match(indexHtml, /<link\s+rel="icon"[^>]*href="launchericon-192x192\.png"/i);
  assert.match(indexHtml, /<link\s+rel="apple-touch-icon"\s+href="apple-touch-icon\.png"/i);
  assert.match(indexHtml, /<meta\s+name="mobile-web-app-capable"\s+content="yes"/i);
  assert.match(indexHtml, /<meta\s+name="apple-mobile-web-app-capable"\s+content="yes"/i);
  assert.match(indexHtml, /<meta\s+name="apple-mobile-web-app-status-bar-style"\s+content="black-translucent"/i);
  assert.match(indexHtml, /<meta\s+name="apple-mobile-web-app-title"\s+content="Kohistani Trader"/i);

  const cssBackground = indexHtml.match(/--bg:\s*(#[0-9a-fA-F]{6})/);
  assert.ok(cssBackground, "CSS --bg variable missing");
  assert.equal(
    cssBackground[1].toLowerCase(),
    manifest.background_color.toLowerCase(),
    "manifest background_color must match the app background"
  );
});

test("favicon and Apple touch icon exist with correct formats", () => {
  const favicon = path.join(ROOT, "favicon.ico");
  assert.equal(fs.existsSync(favicon), true, "favicon.ico missing");
  const ico = fs.readFileSync(favicon);
  assert.ok(ico.length > 100, "favicon.ico is empty");
  assert.equal(ico.readUInt16LE(0), 0, "ICO reserved field");
  assert.equal(ico.readUInt16LE(2), 1, "ICO type must be 1 (icon)");
  assert.ok(ico.readUInt16LE(4) >= 1, "ICO must contain at least one image");

  const apple = parsePng(path.join(ROOT, "apple-touch-icon.png"));
  assert.equal(apple.header.width, 180);
  assert.equal(apple.header.height, 180);
  assert.ok([2, 6].includes(apple.header.colorType), "Apple touch icon must be a PNG raster image");
});

test("install UI is wired in the page and precached by the service worker", () => {
  assert.match(indexHtml, /id="installCard"[^>]*hidden/);
  assert.match(indexHtml, /id="installButton"/);
  assert.match(indexHtml, /id="installMessage"[^>]*aria-live/);
  assert.match(indexHtml, /addEventListener\("beforeinstallprompt"/);
  assert.match(indexHtml, /addEventListener\("appinstalled"/);
  assert.match(indexHtml, /\.prompt\(\)/);
  assert.match(indexHtml, /userChoice/);

  for (const asset of ["./favicon.ico", "./apple-touch-icon.png", "./maskable-512x512.png"]) {
    assert.ok(swSource.includes('"' + asset + '"'), asset + " must be in APP_SHELL");
  }
});

/* ---------- browser checks ---------- */

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    "playwright",
    "/opt/appjet/browser/node_modules/playwright/index.js",
    "/opt/appjet/browser/node_modules/playwright"
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (error) {
      /* try next candidate */
    }
  }

  return null;
}

function chromiumExecutable() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    "/opt/appjet/browser-binaries/chromium-1234/chrome-linux64/chrome",
    "/home/user/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome"
  ].filter(Boolean);

  return candidates.find((candidate) => fs.existsSync(candidate));
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const relative = urlPath === "/" ? "index.html" : urlPath.replace(/^\//, "");
      const file = path.join(ROOT, relative);

      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }

      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store"
      });
      res.end(fs.readFileSync(file));
    });

    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, base: "http://127.0.0.1:" + port });
    });
  });
}

test("browser: install prompt flow, appinstalled handling and no 404 assets", async (t) => {
  const playwright = loadPlaywright();
  const executablePath = chromiumExecutable();

  if (!playwright || !executablePath) {
    t.skip("Playwright/Chromium not available in this environment");
    return;
  }

  const { server, base } = await startStaticServer();
  const browser = await playwright.chromium.launch({ executablePath, args: ["--no-sandbox"] });

  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();

    const pageErrors = [];
    const failedSameOrigin = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 400) {
        failedSameOrigin.push(response.status() + " " + response.url());
      }
    });

    await page.goto(base + "/index.html", { waitUntil: "load" });

    /* Every icon asset is served (favicon 404 fixed). */
    for (const asset of [
      "/favicon.ico",
      "/apple-touch-icon.png",
      "/launchericon-192x192.png",
      "/launchericon-512x512.png",
      "/maskable-512x512.png",
      "/manifest.json"
    ]) {
      const status = await page.evaluate(
        (url) => fetch(url).then((response) => response.status),
        asset
      );
      assert.equal(status, 200, "asset must be served: " + asset);
    }

    assert.deepEqual(failedSameOrigin, [], "no same-origin 404/error responses");

    /* Manifest served to the page matches the HTML theme colour. */
    const manifestFromPage = await page.evaluate(() => fetch("manifest.json").then((r) => r.json()));
    const htmlTheme = await page.evaluate(
      () => document.querySelector('meta[name="theme-color"]').content
    );
    assert.equal(manifestFromPage.theme_color, htmlTheme, "served manifest and page theme colour match");

    /* Install card starts hidden. */
    assert.equal(await page.locator("#installCard").isVisible(), false, "install card hidden initially");

    /* beforeinstallprompt -> card appears with the install button. */
    const promptSetup = await page.evaluate(() => {
      window.__installPromptCalls = 0;
      const event = new Event("beforeinstallprompt");
      event.prompt = () => {
        window.__installPromptCalls += 1;
        return Promise.resolve();
      };
      event.userChoice = Promise.resolve({ outcome: "accepted" });
      window.dispatchEvent(event);
    });
    void promptSetup;

    await page.waitForSelector("#installCard", { state: "visible", timeout: 5000 });
    assert.equal(await page.locator("#installButton").isVisible(), true, "install button visible");
    assert.equal(
      await page.locator("#installMessage").isVisible(),
      false,
      "installed message stays hidden before install completes"
    );

    /* Clicking the button calls prompt() and hides the card. */
    await page.click("#installButton");
    await page.waitForSelector("#installCard", { state: "hidden", timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__installPromptCalls), 1, "prompt() called once");

    /* A second prompt can re-show the card, and appinstalled dismisses it. */
    await page.evaluate(() => {
      const event = new Event("beforeinstallprompt");
      event.prompt = () => Promise.resolve();
      event.userChoice = Promise.resolve({ outcome: "dismissed" });
      window.dispatchEvent(event);
    });
    await page.waitForSelector("#installCard", { state: "visible", timeout: 5000 });

    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await page.waitForSelector("#installCard", { state: "hidden", timeout: 5000 });
    await page.waitForSelector("#installMessage", { state: "visible", timeout: 5000 });

    const installedText = await page.locator("#installMessage").textContent();
    assert.match(installedText, /installed/i);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("kohistaniAppInstalled")),
      "1",
      "installed flag persisted"
    );
    assert.equal(
      await page.evaluate(() => localStorage.getItem("kohistaniDemo")),
      null,
      "install flow must not touch demo trading data"
    );

    /* Demo dashboard still renders unchanged. */
    assert.equal(
      await page.locator("#homeCash").textContent(),
      "$10000.00",
      "demo balance unchanged after install flow"
    );

    /* Service worker from Phase 1 still registers. */
    const workerActive = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const deadline = Date.now() + 15000;
      while (registration.active && registration.active.state !== "activated" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return { active: !!registration.active, state: registration.active && registration.active.state };
    });
    assert.equal(workerActive.active, true, "service worker active");
    assert.equal(workerActive.state, "activated");

    assert.deepEqual(pageErrors, [], "no uncaught page errors");
  } finally {
    await browser.close();
    server.close();
  }
});
