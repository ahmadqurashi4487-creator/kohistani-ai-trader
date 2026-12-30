/*
 * Regression test for Phase 3 features.
 *
 * Verifies:
 *  1. Learn academy offers 8 languages, 8 lessons per language, a working
 *     quiz (correct + wrong answers) and the demo calculator.
 *  2. Markets loads live crypto prices from the CoinGecko endpoint, renders
 *     real values, labels the source, falls back to cached/stale or an
 *     explicit unavailable notice (never fake prices), and loads TradingView
 *     chart iframes only on demand.
 *  3. Robot signals are labelled sample data.
 *  4. Firebase account buttons stay disabled until the SDK is ready, and the
 *     auth module wires verification, password reset and error mapping.
 *  5. Mobile layout: 8 bottom-nav tabs switch correctly with aria-current and
 *     44px minimum touch targets.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

/* ---------- static checks ---------- */

test("Learn academy ships 8 languages with aligned course data", () => {
  const select = indexHtml.match(/<select id="learnLanguage"[\s\S]*?<\/select>/);
  assert.ok(select, "learnLanguage select missing");
  const values = [...select[0].matchAll(/value="([a-z]{2})"/g)].map((m) => m[1]);
  assert.deepEqual(values, ["ur", "en", "ar", "hi", "zh", "es", "fr", "tr"]);

  const coursesBlock = indexHtml.match(/const coursesByLanguage=\{([\s\S]*?)\n\};/);
  assert.ok(coursesBlock, "coursesByLanguage missing");
  for (const lang of values) {
    assert.ok(
      new RegExp("\\n" + lang + ":\\[").test(coursesBlock[1]),
      "missing course list for " + lang
    );
  }
  const lessonsPerLang = coursesBlock[1]
    .split("\n").filter((line) => line.startsWith("[")).length;
  assert.equal(lessonsPerLang, 64, "expected 8 lessons for each of 8 languages");

  const stringsBlock = indexHtml.match(/const learnStrings=\{([\s\S]*?)\n\};/);
  assert.ok(stringsBlock, "learnStrings missing");
  for (const lang of values) {
    assert.ok(new RegExp("\\n" + lang + ":\\{").test(stringsBlock[1]), "missing UI strings for " + lang);
  }
});

test("Markets, charts, Robot sample data and auth hooks are wired", () => {
  assert.match(indexHtml, /api\.coingecko\.com\/api\/v3\/simple\/price/);
  assert.match(indexHtml, /id:\s*"CoinGecko"/);
  assert.match(indexHtml, /s\.tradingview\.com\/widgetembed\//);
  assert.match(indexHtml, /const MARKET_CHARTS=\[/);
  assert.match(indexHtml, /frame\.loading="lazy"/);
  assert.doesNotMatch(indexHtml, /src="https:\/\/s\.tradingview\.com/, "charts must not load eagerly");

  assert.match(indexHtml, /Signal Preview <span class="pill">Sample data<\/span>/);

  const registerButton = indexHtml.match(/<button[^>]*id="registerButton"[^>]*>/);
  assert.ok(registerButton && /\bdisabled\b/.test(registerButton[0]), "register must start disabled");
  const loginButton = indexHtml.match(/<button[^>]*id="loginButton"[^>]*>/);
  assert.ok(loginButton && /\bdisabled\b/.test(loginButton[0]), "login must start disabled");

  assert.match(indexHtml, /sendEmailVerification=authModule\.sendEmailVerification/);
  assert.match(indexHtml, /sendPasswordResetEmail=authModule\.sendPasswordResetEmail/);
  assert.match(indexHtml, /window\.resetPasswordUser=async function/);
  assert.match(indexHtml, /"auth\/invalid-credential":"Email or password is incorrect\."/);
  assert.match(indexHtml, /"auth\/email-already-in-use":"An account with this email already exists\."/);
  assert.match(indexHtml, /window\.kohistaniAuth=\{mapAuthError\}/);
});

/* ---------- browser harness ---------- */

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
      /* try next */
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
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

const playwright = loadPlaywright();
const executablePath = chromiumExecutable();

const MARKET_FIXTURE = {
  bitcoin: { usd: 50000 },
  ethereum: { usd: 2500 },
  solana: { usd: 120.5 },
  binancecoin: { usd: 600 },
  ripple: { usd: 0.55 },
  dogecoin: { usd: 0.15 }
};

test("Phase 3 browser flows", { skip: !playwright || !executablePath ? "playwright chromium unavailable" : false }, async (t) => {
  const { server, base } = await startStaticServer();
  const browser = await playwright.chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });

  let failMarket = false;
  let marketRequests = 0;

  t.after(async () => {
    await browser.close();
    server.close();
  });

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block"
  });

  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (url.includes("api.coingecko.com")) {
      marketRequests++;
      if (failMarket) return route.abort("failed");
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(MARKET_FIXTURE)
      });
    }
    return route.abort();
  });

  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.goto(base + "/index.html", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".bottom-nav");

  await t.test("mobile nav has 8 accessible tabs with 44px touch targets", async () => {
    const tabs = await page.$$eval(".bottom-nav button", (buttons) =>
      buttons.map((b) => ({
        tab: b.dataset.tab,
        height: b.getBoundingClientRect().height,
        label: b.textContent.trim()
      }))
    );
    assert.equal(tabs.length, 8);
    assert.deepEqual(tabs.map((x) => x.tab), [
      "home", "markets", "ai", "robot", "learn", "demo", "portfolio", "account"
    ]);
    for (const tab of tabs) {
      assert.ok(tab.label.length > 0, "nav button has no label");
      assert.ok(tab.height >= 44, `${tab.tab} touch target too small: ${tab.height}px`);
    }

    for (const id of ["learn", "account", "home"]) {
      await page.click(`.bottom-nav button[data-tab="${id}"]`);
      await page.waitForSelector(`#tab-${id}.active`);
      const current = await page.$$eval('.bottom-nav button[aria-current="page"]', (b) =>
        b.map((x) => x.dataset.tab)
      );
      assert.deepEqual(current, [id]);
    }
  });

  await t.test("Learn academy: 8 languages, lessons, quiz, calculator", async () => {
    await page.click('.bottom-nav button[data-tab="learn"]');
    await page.waitForSelector("#tab-learn.active");

    const languages = await page.$$eval("#learnLanguage option", (o) => o.map((x) => x.value));
    assert.deepEqual(languages, ["ur", "en", "ar", "hi", "zh", "es", "fr", "tr"]);

    for (const lang of languages) {
      await page.selectOption("#learnLanguage", lang);
      const lessonCount = await page.$$eval("#lessons .lesson-btn", (b) => b.length);
      assert.equal(lessonCount, 8, `expected 8 lessons for ${lang}`);
      const heading = (await page.textContent("#learnCourseTitle")).trim();
      assert.ok(heading.length > 0, `empty heading for ${lang}`);
    }

    await page.selectOption("#learnLanguage", "en");
    await page.click("#lessons .lesson-btn");
    await page.waitForSelector("#studyCard:not([hidden])");
    assert.equal((await page.textContent("#lessonTitle")).trim(), "Introduction to Trading");

    await page.click("#quizButton");
    const optionCount = await page.$$eval("#quiz button.quiz-option", (b) => b.length);
    assert.equal(optionCount, 4);

    await page
      .locator("#quiz button.quiz-option")
      .filter({ hasText: /^Buying and selling assets$/ })
      .click();
    let quizText = await page.textContent("#quiz");
    assert.match(quizText, /Correct answer!/);
    assert.match(quizText, /Your score: 1 \/ 8/);

    // Second lesson, wrong answer is reported with the correct answer.
    await page.locator("#lessons .lesson-btn").nth(1).click();
    await page.waitForFunction(() =>
      document.getElementById("lessonTitle").textContent === "Types of Markets"
    );
    await page.click("#quizButton");
    const wrong = page
      .locator("#quiz button.quiz-option")
      .filter({ hasText: /^(?!Currency pairs$).+$/ })
      .first();
    await wrong.click();
    quizText = await page.textContent("#quiz");
    assert.match(quizText, /Wrong answer\. Correct answer: Currency pairs/);
    assert.match(quizText, /Your score: 1 \/ 8/);

    // Calculator in English.
    await page.fill("#calcInvestment", "1000");
    await page.fill("#calcChange", "10");
    await page.click("#calcButton");
    assert.equal((await page.textContent("#calcResult")).trim(), "1100.00");

    // Calculator validation keeps old result clear.
    await page.fill("#calcInvestment", "0");
    await page.click("#calcButton");
    assert.match((await page.textContent("#calcResult")).trim(), /Enter a valid amount/);
  });

  await t.test("Markets: live CoinGecko quotes and lazy TradingView charts", async () => {
    marketRequests = 0;
    await page.click('.bottom-nav button[data-tab="markets"]');
    await page.waitForSelector("#tab-markets.active");
    await page.waitForFunction(() =>
      document.getElementById("marketQuotes").textContent.includes("Bitcoin")
    );

    assert.ok(marketRequests >= 1, "CoinGecko API was never requested");
    const quotes = await page.textContent("#marketQuotes");
    assert.match(quotes, /Bitcoin \(BTC\)/);
    assert.match(quotes, /\$50,000/);
    assert.match(quotes, /\$2,500/);
    assert.match(quotes, /\$120\.5/);

    const status = await page.textContent("#marketUpdated");
    assert.match(status, /Source: CoinGecko/);
    assert.doesNotMatch(status, /unavailable|Cached/i);

    // No chart iframe before user action.
    assert.equal(await page.$$eval("#chartSlots iframe", (f) => f.length), 0);
    await page.click("#load-chart-btc-usd");
    await page.waitForSelector("#chartSlots iframe");
    const frame = await page.$eval("#chartSlots iframe", (f) => ({
      src: f.getAttribute("src"),
      title: f.getAttribute("title"),
      loading: f.getAttribute("loading")
    }));
    assert.match(frame.src, /^https:\/\/s\.tradingview\.com\/widgetembed\//);
    assert.match(frame.src, /symbol=BITSTAMP%3ABTCUSD/);
    assert.equal(frame.loading, "lazy");
    assert.match(frame.title, /Bitcoin/);
    assert.equal(await page.$$eval("#chartSlots iframe", (f) => f.length), 1);
  });

  await t.test("Markets: failure without cache shows an honest notice, stale cache is labelled", async () => {
    failMarket = true;

    // Fresh context-like state: clear cache, reload, fail the API.
    await page.evaluate(() => localStorage.removeItem("kohistaniMarketCache"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.click('.bottom-nav button[data-tab="markets"]');
    await page.waitForFunction(() =>
      document.getElementById("marketUpdated").textContent.includes("unavailable")
    );
    const quotes = await page.textContent("#marketQuotes");
    assert.match(quotes, /unavailable right now/i);
    assert.doesNotMatch(quotes, /\$\d/);
    assert.match(await page.textContent("#marketUpdated"), /Live prices unavailable/);

    // Now seed an old cache and fail again: stale cache is shown and labelled.
    await page.evaluate(() => {
      localStorage.setItem(
        "kohistaniMarketCache",
        JSON.stringify({
          quotes: { bitcoin: 12345 },
          fetchedAt: Date.now() - 10 * 60 * 1000
        })
      );
    });
    marketRequests = 0;
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.click('.bottom-nav button[data-tab="markets"]');
    await page.waitForFunction(() =>
      document.getElementById("marketUpdated").textContent.includes("Cached prices")
    );
    assert.ok(marketRequests >= 1, "stale fallback must only appear after a real failed request");
    assert.match(await page.textContent("#marketQuotes"), /\$12,345/);
    assert.match(await page.textContent("#marketUpdated"), /may be stale/);
  });

  await t.test("Robot sample preview and account UI", async () => {
    await page.click('.bottom-nav button[data-tab="robot"]');
    await page.waitForSelector("#tab-robot.active");
    const robotText = await page.textContent("#robotSignals");
    assert.match(robotText, /Sample/);
    assert.match(robotText, /Not a live quote/);
    assert.match(await page.textContent("#tab-robot"), /MT5 connection: Not connected/);

    await page.click('.bottom-nav button[data-tab="account"]');
    await page.waitForSelector("#tab-account.active");
    const disabled = await page.$$eval(
      "#registerButton, #loginButton, #resetPasswordButton, #logoutButton",
      (buttons) => buttons.map((b) => b.disabled)
    );
    // gstatic is blocked in this offline test, so Firebase never initialises
    // and every auth button must remain disabled instead of failing silently.
    assert.equal(disabled.length, 4);
    assert.ok(disabled.every(Boolean), "auth buttons must stay disabled when Firebase did not load");
  });

  assert.deepEqual(pageErrors, [], "unexpected page errors");
});
