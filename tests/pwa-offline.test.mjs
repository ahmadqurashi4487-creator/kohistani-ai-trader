/*
 * Regression test for Phase 1 (PWA offline fix).
 *
 * Verifies:
 *  1. pwabuilder-sw.js has no external CDN dependency and uses offline.html
 *     as its offline fallback.
 *  2. Every precached app-shell entry exists in the repository.
 *  3. In a real browser: the worker registers and activates, the versioned
 *     cache holds the app shell, "/" works offline and an uncached route
 *     falls back to offline.html.
 *
 * Run: node --test tests/pwa-offline.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SW_PATH = path.join(ROOT, "pwabuilder-sw.js");

const swSource = fs.readFileSync(SW_PATH, "utf8");

function precachedEntries() {
  const match = swSource.match(/const\s+APP_SHELL\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(match, "APP_SHELL list not found in service worker");
  return Array.from(match[1].matchAll(/"([^"]+)"|'([^']+)'/g)).map(
    (m) => m[1] || m[2]
  );
}

function cacheName() {
  const version = swSource.match(/const\s+CACHE_VERSION\s*=\s*["']([^"']+)["']/);
  assert.ok(version, "CACHE_VERSION not found in service worker");
  return "kohistani-shell-v" + version[1];
}

test("service worker is self-contained: no CDN or importScripts", () => {
  assert.equal(/importScripts\s*\(/.test(swSource), false, "importScripts must not be used");
  assert.equal(/workbox/i.test(swSource), false, "Workbox references must be removed");
  assert.equal(
    /https?:\/\//.test(swSource),
    false,
    "service worker must not reference external URLs"
  );
});

test("service worker uses offline.html as the offline fallback", () => {
  const fallback = swSource.match(/const\s+OFFLINE_FALLBACK\s*=\s*["']([^"']+)["']/);
  assert.ok(fallback, "OFFLINE_FALLBACK constant not found");
  assert.equal(fallback[1], "./offline.html");
  assert.equal(
    /ToDo-replace-this-name\.html/.test(swSource),
    false,
    "placeholder fallback path must be gone"
  );

  const resolved = path.join(ROOT, fallback[1].replace(/^\.\//, ""));
  assert.equal(fs.existsSync(resolved), true, "offline.html must exist");
});

test("cache name is versioned", () => {
  const name = cacheName();
  assert.match(name, /^kohistani-shell-v\d+$/);
});

test("every precached app-shell entry exists in the repository", () => {
  const entries = precachedEntries();
  assert.ok(entries.length >= 6, "app shell should list shell, manifest and icons");
  assert.ok(entries.includes("./index.html"));
  assert.ok(entries.includes("./offline.html"));
  assert.ok(entries.includes("./manifest.json"));
  assert.ok(entries.includes("./launchericon-192x192.png"));
  assert.ok(entries.includes("./launchericon-512x512.png"));

  for (const entry of entries) {
    if (entry === "./" || entry === "./index.html") {
      assert.equal(fs.existsSync(path.join(ROOT, "index.html")), true);
      continue;
    }

    const file = path.join(ROOT, entry.replace(/^\.\//, ""));
    assert.equal(fs.existsSync(file), true, "missing precached file: " + entry);
  }
});

test("declared manifest icons are part of the precached shell", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const entries = precachedEntries();

  for (const icon of manifest.icons || []) {
    const entry = entries.find((e) => e.replace(/^\.\//, "") === icon.src);
    assert.ok(entry, "manifest icon not precached: " + icon.src);
  }
});

/* ---------- browser checks (need Playwright + Chromium) ---------- */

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
  ".png": "image/png"
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const relative = urlPath === "/" ? "index.html" : urlPath.replace(/^\//, "");

      if (urlPath === "/index-backup.html") {
        res.writeHead(200, { "Content-Type": MIME[".html"] });
        res.end(fs.readFileSync(path.join(ROOT, "index-backup.html")));
        return;
      }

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

test("browser: worker registers, shell is cached and offline fallback works", async (t) => {
  const playwright = loadPlaywright();
  const executablePath = chromiumExecutable();

  if (!playwright || !executablePath) {
    t.skip("Playwright/Chromium not available in this environment");
    return;
  }

  const { server, base } = await startStaticServer();
  const browser = await playwright.chromium.launch({
    executablePath,
    args: ["--no-sandbox"]
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();

    const consoleErrors = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));

    await page.goto(base + "/index.html", { waitUntil: "load" });

    const worker = await page.evaluate(async () => {
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("service worker did not become ready")), 15000)
        )
      ]);

      // "ready" can resolve while the worker is still activating; wait for the
      // terminal state instead of sampling once.
      const deadline = Date.now() + 15000;
      while (registration.active && registration.active.state !== "activated" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      return {
        hasWorker: !!navigator.serviceWorker,
        active: !!registration.active,
        state: registration.active && registration.active.state,
        script: registration.active && registration.active.scriptURL
      };
    });

    assert.equal(worker.hasWorker, true, "serviceWorker API available");
    assert.equal(worker.active, true, "service worker must be active");
    assert.equal(worker.state, "activated", "worker must reach the activated state");
    assert.match(worker.script, /\/pwabuilder-sw\.js$/);

    // Reload so the claimed worker is known to control the page.
    await page.reload({ waitUntil: "load" });

    await page.waitForFunction(
      () => !!navigator.serviceWorker.controller,
      null,
      { timeout: 10000 }
    );

    assert.equal(
      await page.evaluate(() => !!navigator.serviceWorker.controller),
      true,
      "page must be controlled by the service worker"
    );

    const expectedCache = cacheName();
    const cached = await page.evaluate(async (name) => {
      const keys = await caches.keys();
      const cache = await caches.open(name);
      const requests = await cache.keys();
      return {
        keys,
        urls: requests.map((request) => new URL(request.url).pathname)
      };
    }, expectedCache);

    assert.ok(cached.keys.includes(expectedCache), "versioned cache must exist: " + expectedCache);
    assert.equal(
      cached.keys.includes("pwabuilder-page"),
      false,
      "legacy cache name must not be created"
    );

    for (const requiredPath of [
      "/",
      "/index.html",
      "/offline.html",
      "/manifest.json",
      "/launchericon-192x192.png",
      "/launchericon-512x512.png"
    ]) {
      assert.ok(
        cached.urls.includes(requiredPath),
        "expected precached entry: " + requiredPath
      );
    }

    /* Offline: the app shell must still load. */
    await context.setOffline(true);

    await page.goto(base + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=KOHISTANI AI TRADER", { timeout: 10000 });
    assert.equal(
      await page.locator("#homeCash").textContent(),
      "$10000.00",
      "dashboard renders from the cached shell while offline"
    );

    /* Offline: an uncached route must show offline.html. */
    await page.goto(base + "/unknown-offline-route", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("text=You are offline", { timeout: 10000 });

    await context.setOffline(false);

    await page.goto(base + "/index.html", { waitUntil: "load" });
    await page.waitForSelector("text=KOHISTANI AI TRADER");

    assert.deepEqual(consoleErrors, [], "no uncaught page errors");
  } finally {
    await browser.close();
    server.close();
  }
});
