// Cairn's service worker: makes the app installable and keeps the page itself
// (not your progress) available when the server can't be reached.
// The UI is always fetched fresh first, so an upgrade shows at once; the cached
// copy is only a fallback. /api and /auth are never cached: progress is always live.
const CACHE = "cairn-shell-v2";
// Map tiles and images from a game's assets/ (local map styles, image maps): cache first,
// as a map view loads hundreds of them. Progress (/api/…/modes/…) is never cached.
const TILES = "cairn-tiles-v1";
const ASSET = /^\/api\/games\/[^/]+\/assets\//;
const SHELL = [
  "/",
  "/icons.js",
  "/i18n.js",
  "/where.js",
  "/themes.js",
  "/guide.js",
  "/vendor/leaflet/leaflet.css",
  "/vendor/leaflet/leaflet.js",
  "/icons/cairn.svg",
  "/icons/logo-mark.svg",
  "/site.webmanifest",
  "/next/css/base.css",
  "/next/css/collection.css",
  "/next/css/edit.css",
  "/next/css/filters.css",
  "/next/css/map.css",
  "/next/css/now.css",
  "/next/css/panel.css",
  "/next/css/search.css",
  "/next/css/settings.css",
  "/next/fonts/OFL.txt",
  "/next/fonts/atkinson-next.ttf",
  "/next/index.html",
  "/next/js/api.js",
  "/next/js/area.js",
  "/next/js/dom.js",
  "/next/js/entity.js",
  "/next/js/filters.js",
  "/next/js/header.js",
  "/next/js/legacy.js",
  "/next/js/list.js",
  "/next/js/main.js",
  "/next/js/map/edit.js",
  "/next/js/map/heat.js",
  "/next/js/map/map.js",
  "/next/js/map/pins.js",
  "/next/js/map/species.js",
  "/next/js/pack.js",
  "/next/js/panel.js",
  "/next/js/prefs.js",
  "/next/js/progress.js",
  "/next/js/save.js",
  "/next/js/search-data.js",
  "/next/js/search.js",
  "/next/js/settings.js",
  "/next/js/store.js",
  "/next/js/views/bag.js",
  "/next/js/views/collection.js",
  "/next/js/views/history.js",
  "/next/js/views/now-data.js",
  "/next/js/views/now.js",
  "/next/js/visible.js",
];

self.addEventListener("install", (event) => {
  // Past the browser's own cache. A failure fails the install, so the old worker and its copy stay.
  event.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== TILES).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (ASSET.test(url.pathname)) {
    event.respondWith(caches.open(TILES).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) c.put(req, res.clone());
      return res;
    }))));
    return;
  }
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/") || url.pathname.startsWith("/cdn-cgi/")) return;
  // Network first; keep a copy of what loaded (keyed without the query) for when it can't.
  const key = url.pathname;
  event.respondWith(fetch(req).then((res) => {
    if (res.ok && SHELL.includes(key)) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(key, copy));
    }
    return res;
  }).catch(() => caches.match(req.mode === "navigate" ? "/" : key).then((hit) => hit || Response.error())));
});
