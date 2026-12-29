// Opens the map without a network. Each release's files are saved together, all or none, and used only when that release's page is; live positions are never kept.
// tools/v2/release.mjs writes the list below.
const SET = /*SET*/{ name: '', files: [] }/*END*/, OURS = 'stm-set-', CACHE = OURS + SET.name, HOME = new URL('./', self.location).href, WAIT = 3000;
const got = async (r) => { if (!r.ok) throw new Error(`${r.status} ${r.url}`); return r; };

async function save() {
  const cache = await caches.open(CACHE); if (await cache.match(HOME)) return; const older = (await caches.keys()).filter((k) => k.startsWith(OURS) && k !== CACHE);
  try {
    const page = await got(await fetch(HOME, { cache: 'reload' })), text = await page.clone().text(); if (!text.includes(SET.name)) throw new Error('the page is from another release');
    // A file's name changes whenever its content does, so one saved with an older release is the same file.
    await Promise.all(SET.files.map(async (f) => { const url = new URL(f, HOME).href; for (const k of older) { const had = await (await caches.open(k)).match(url); if (had && /\.[0-9a-f]{8}\.\w+$/.test(f)) return cache.put(url, had); } await cache.put(url, await got(await fetch(url))); }));
    await cache.put(HOME, page);
  } catch (e) { await caches.delete(CACHE); throw e; }
}
// In place of the first version of this site it takes over at once: that one's saved page must not come back.
self.addEventListener('install', (e) => e.waitUntil(save().then(() => caches.keys()).then((all) => all.some((k) => k.startsWith('seattle-transit-')) && self.skipWaiting())));
// The version before this one is dropped only when no tab uses it any more. "seattle-transit-" is what the first version of this site kept.
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => (k.startsWith(OURS) && k !== CACHE) || k.startsWith('seattle-transit-')).map((k) => caches.delete(k))))));

const saved = (url) => caches.open(CACHE).then((c) => c.match(url, { ignoreVary: true })).catch(() => undefined);
self.addEventListener('fetch', (e) => {
  const { request: r } = e, url = new URL(r.url); if (r.method !== 'GET' || !url.href.startsWith(HOME)) return;
  if (r.mode === 'navigate') {
    if (url.pathname !== new URL(HOME).pathname && !url.pathname.endsWith('/index.html')) return;
    e.respondWith((async () => { const net = fetch(r), mine = await saved(HOME); if (!mine) return net; const late = new Promise((done) => setTimeout(done, WAIT, null)); try { const first = await Promise.race([net, late]); if (first && first.status < 500) return first; } catch { /* no network */ } net.catch(() => {}); return mine; })()); return;
  }
  if (/\/(tiles|sw\.js|release\.json)/.test(url.pathname)) return;
  e.respondWith(saved(url.href).then((hit) => hit || fetch(r)));
});
