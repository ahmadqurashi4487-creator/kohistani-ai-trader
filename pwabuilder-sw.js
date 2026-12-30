/*
 * Kohistani AI Trader - offline service worker
 *
 * Self-contained: no external CDN dependency, so the worker can install
 * and run with the network unavailable.
 * Bump CACHE_VERSION whenever the cached app shell changes.
 */

const CACHE_VERSION = "2";
const CACHE_NAME = "kohistani-shell-v" + CACHE_VERSION;

/* Offline fallback page shown for navigations that are not the app shell. */
const OFFLINE_FALLBACK = "./offline.html";

/* App shell + icons required for an offline start and for PWA install. */
const APP_SHELL = [
  "./",
  "./index.html",
  "./offline.html",
  "./manifest.json",
  "./favicon.ico",
  "./apple-touch-icon.png",
  "./launchericon-192x192.png",
  "./launchericon-512x512.png",
  "./maskable-512x512.png"
];

/* Cache names produced by earlier service worker versions. */
const LEGACY_CACHE_NAMES = ["pwabuilder-page"];

function isShellPath(pathname) {
  return pathname === "/" || pathname.endsWith("/") || pathname === "/index.html";
}

/* Lets the page activate a waiting worker on demand. */
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
  );
});

self.addEventListener("activate", (event) => {
  const tasks = [
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((key) => key !== CACHE_NAME &&
          (key.indexOf("kohistani-") === 0 || LEGACY_CACHE_NAMES.indexOf(key) !== -1))
        .map((key) => caches.delete(key))
    )),
    self.clients.claim()
  ];

  if (self.registration.navigationPreload) {
    tasks.push(self.registration.navigationPreload.enable());
  }

  event.waitUntil(Promise.all(tasks));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  /* Cross-origin traffic (Firebase SDK, etc.) is left to the network. */
  if (url.origin !== self.location.origin) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(event, url));
    return;
  }

  event.respondWith(handleAsset(request));
});

async function handleNavigation(event, url) {
  const cache = await caches.open(CACHE_NAME);

  try {
    let preloaded = null;

    if (event.preloadResponse) {
      try {
        preloaded = await event.preloadResponse;
      } catch (error) {
        preloaded = null;
      }
    }

    if (preloaded) {
      return preloaded;
    }

    const networkResponse = await fetch(event.request);

    if (networkResponse && networkResponse.ok && isShellPath(url.pathname)) {
      const copy = networkResponse.clone();
      cache.put("./index.html", copy).catch(() => {});
    }

    return networkResponse;
  } catch (error) {
    if (isShellPath(url.pathname)) {
      const shell = await cache.match("./index.html");
      if (shell) {
        return shell;
      }
    }

    const direct = await cache.match(event.request, { ignoreSearch: true });
    if (direct) {
      return direct;
    }

    const fallback = await cache.match(OFFLINE_FALLBACK);
    if (fallback) {
      return fallback;
    }

    return new Response("You are offline.", {
      status: 503,
      statusText: "Offline",
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
}

async function handleAsset(request) {
  const cache = await caches.open(CACHE_NAME);

  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }

  try {
    const response = await fetch(request);

    if (response && response.ok && response.type === "basic") {
      cache.put(request, response.clone()).catch(() => {});
    }

    return response;
  } catch (error) {
    return new Response("Resource unavailable offline.", {
      status: 503,
      statusText: "Offline",
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
}
