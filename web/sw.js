/* Puget Sound Transit Map service worker - Reliable Offline & Dynamic Cache */
const CACHE_PREFIX = "seattle-transit-shell-";
const CACHE_NAME = "seattle-transit-shell-/*SW_VERSION*/";
// Data is kept by the page (warmOfflineCache in app.js) as whole sets, one cache per release,
// named "seattle-transit-data-<hash>"; this worker only reads them when the network is gone.
const DATA_PREFIX = "seattle-transit-data-";
const TILE_CACHE = "seattle-transit-tiles-v1";
const REQUIRED_ASSETS = ["app.js", "geom.js", "app.css", "maplibre-gl.css"];
const MAPLIBRE_SCRIPTS = [
  "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.js",
  "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js"
];
// The page shell only. Core data files (~4-5 MB) are cached from the browser's preload/HTTP
// cache after boot() finishes so the first visit never downloads them twice.
const STATIC_ASSETS = [
  "manifest.json",
  "logo-mark.svg",
  "icon-180.png",
  "icon-192.png",
  "icon-512.png",
  "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.css",
  ...MAPLIBRE_SCRIPTS
];

// Cache a response without ever letting a storage failure escape as an unhandled rejection.
function safePut(cacheName, req, response) {
  return caches.open(cacheName).then((cache) => cache.put(req, response)).catch(() => {});
}

// The built page links its scripts, styles, logos and preloaded data with ?v=hash URLs, so read
// them from the page itself. Save the HTML only after the files it needs to start are cached.
async function precache() {
  const cache = await caches.open(CACHE_NAME);
  // A reinstall of this worker can reuse the shell that already passed these checks.
  if (await cache.match("./")) return;
  const res = await fetch("./", { cache: "reload" });
  if (!res.ok) throw new Error(`Offline page: ${res.status}`);
  const html = await res.clone().text();
  const urls = new Set(STATIC_ASSETS);
  for (const m of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    const u = m[1];
    if (/^(https?:)?\/\//.test(u) && !/(?:cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)/.test(u)) continue;
    if (/^(data:|blob:|mailto:|javascript:)/.test(u)) continue;
    if (/(^|\/)data\//.test(u)) continue; // data is saved as one complete set after boot (warmOfflineCache)
    if (/\.(js|css|json|svg|png|webp|ico|woff2?|webmanifest)(\?|$)/.test(u)) urls.add(u);
  }
  const saved = new Set();
  await Promise.allSettled([...urls].map(async (u) => {
    // CDN scripts are loaded with crossorigin + integrity, so cache a CORS response (an opaque
    // one can't answer a CORS request)
    const r = await fetch(u, /^https?:/.test(u) ? { mode: "cors", credentials: "omit" } : undefined);
    if (!r.ok) return;
    await cache.put(u, r);
    saved.add(u);
  }));
  const savedPaths = new Set([...saved].map((u) => u.split("?")[0]));
  if (REQUIRED_ASSETS.some((u) => !savedPaths.has(u)) || !MAPLIBRE_SCRIPTS.some((u) => saved.has(u))) {
    await caches.delete(CACHE_NAME);
    throw new Error("Incomplete offline shell");
  }
  await cache.put("./", res);
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      // Keep persistent data & 82 MB tile archives across UI shell updates; remove obsolete shell versions.
      keys.filter((k) => (k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME) || /^seattle-transit-v\d+$/.test(k))
        .map((k) => caches.delete(k))
    )).then(() => self.clients.claim()).then(() =>
      self.clients.matchAll().then((clients) => {
        clients.forEach((client) => client.postMessage({ type: "SW_UPDATED", version: CACHE_NAME }));
      })
    )
  );
});

// Older pages asked the worker to keep files for them; the page keeps them itself now. Tiles are
// still accepted (the worker keeps what it fetches below anyway).
self.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "CACHE_URLS" || !Array.isArray(msg.urls) || msg.cache !== "tiles") return;
  event.waitUntil((async () => {
    const cache = await caches.open(TILE_CACHE);
    await Promise.allSettled(msg.urls.map(async (u) => {
      if (await cache.match(u)) return;
      const r = await fetch(u, { cache: "force-cache" });
      if (r && r.ok && (r.type === "basic" || r.type === "cors")) await cache.put(u, r);
    }));
  })().catch(() => {}));
});

// The newest complete data set has the answer; a set still being written has no marker yet.
async function fromDataSets(req) {
  const names = (await caches.keys()).filter((k) => k.startsWith(DATA_PREFIX)).sort().reverse();
  for (const n of names) {
    const c = await caches.open(n);
    if (!(await c.match("offline-set-complete"))) continue;
    const hit = await c.match(req);
    if (hit) return hit;
  }
  return null;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Skip non-GET requests
  if (req.method !== "GET") return;

  // Real-time dynamic APIs: Network-first with offline cache/error guard
  if (url.searchParams.has("key") || url.pathname.includes("/api/") || url.pathname.endsWith(".pb")
      || /(?:obaweb\.org|onebusaway\.org|wsdot\.wa\.gov|wsdot\.com|passio3\.com|ridewta\.com|rideralerts\.com|skagittransit\.org|nominatim\.)/.test(url.hostname)) {
    event.respondWith(
      fetch(req).catch(async () => (await caches.match(req)) || Response.error())
    );
    return;
  }

  // Navigation requests: use the network first. Only an installed shell can replace the offline
  // page, since a newer online page may reference assets that haven't been saved yet.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(async () =>
        (await (await caches.open(CACHE_NAME)).match("./")) || Response.error()
      )
    );
    return;
  }

  // Transit data and the tile manifest: always the network when there is one (a release's data
  // must never be held back by an old copy), the last complete saved set when there isn't
  if (url.pathname.includes("/data/") || /\/tiles\/manifest\.json$/.test(url.pathname)) {
    event.respondWith(
      fetch(req).catch(async () => (await fromDataSets(req)) || Response.error())
    );
    return;
  }

  // Bundled tile archives & local glyph/font packs: Cache-first in persistent TILE_CACHE.
  // Archive addresses carry their tile build (?v=), so a rebuilt base map is a new address.
  if (url.pathname.includes("/tiles/") || url.pathname.includes("/fonts/")) {
    event.respondWith(
      caches.open(TILE_CACHE).then((c) => c.match(req)).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((response) => {
          if (response && response.status === 200 && (response.type === "basic" || response.type === "cors")) {
            event.waitUntil(safePut(TILE_CACHE, req, response.clone()));
          }
          return response;
        });
      }).catch(async () => (await caches.match(req)) || Response.error())
    );
    return;
  }

  // App core assets and CDN resources: Cache-first in shell CACHE_NAME with network error guard
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((response) => {
        if (!response || response.status !== 200) {
          return response;
        }
        if (response.type !== "basic" && response.type !== "cors") {
          return response;
        }
        if (/\.(js|css|json|svg|png|webp|ico|woff2?|webmanifest)(\?|$)/.test(url.pathname)
            || /(?:cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)/.test(url.hostname)) {
          event.waitUntil(safePut(CACHE_NAME, req, response.clone()));
        }
        return response;
      });
    }).catch(async () => (await caches.match(req)) || Response.error())
  );
});
