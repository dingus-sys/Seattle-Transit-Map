// The map works offline after one ordinary visit, with a real base map, not only transit lines.
//
// Dec 12: the old version of this test blocked OpenFreeMap, so its first visit always drew the
// bundled base map and saved it by accident. A real visitor's first visit draws OpenFreeMap's live
// tiles and never opened tiles/base.txt, so an offline reload drew the network on a blank page.
// This test checks what a visitor actually gets:
//   1. "live" visit: OpenFreeMap answers (with empty tiles, from this test), as in production.
//      The visit must save the data as one complete set, the base map at its full size and the
//      glyphs, and the detail block of a place looked at closely.
//   2. Offline, in a new tab (nothing left in memory): the page, data, base map and labels come
//      from the service worker (every answer is checked to have come from it), water and roads
//      are drawn, a saved detail block draws at street zoom, an area never looked at draws the
//      base map enlarged, the timetable and trip planner work, and a deep link opens its route.
//   3. The check can fail: with the saved base map removed, the same offline view has no water or
//      roads, and the test says so (otherwise steps 1-2 could pass on a blank map).
//   4. "bundled" visit (OpenFreeMap unreachable): the same offline result.
// Usage (site served on :8765): node tools/test_offline_sw.js
//        SITE=http://127.0.0.1:8766/Seattle-Transit-Map node tools/test_offline_sw.js   (the Pages path)
const fs = require('fs');
const path = require('path');
const { loadPlaywright, resolveMapLibrePath } = require('./pw.js');
const SITE = (process.env.SITE || 'http://127.0.0.1:8765').replace(/\/$/, '');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'site', 'tiles', 'manifest.json'), 'utf8'));
const DOWNTOWN = [-122.3355, 47.6075], DOWNTOWN_BLOCK = 'd-164-357';
const TACOMA = [-122.44, 47.245];

// Every outside request is answered here: MapLibre from the local copy, OpenFreeMap with an empty
// style source (live mode) or refused (bundled mode), anything else refused.
async function routeOutside(ctx, mode) {
  const local = resolveMapLibrePath();
  await ctx.route(/^https:\/\//, (r) => {
    const u = r.request().url();
    // a route answers even with the context offline, so an offline page must be refused here too
    if (ctx.__offline) return r.abort('internetdisconnected');
    if (/maplibre-gl/.test(u)) {
      if (local && /\.js$/.test(u)) return r.fulfill({ path: local, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } });
      return r.continue();
    }
    if (mode === 'live' && /tiles\.openfreemap\.org\/planet$/.test(u)) {
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/test/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14 }) });
    }
    if (mode === 'live' && /tiles\.openfreemap\.org\//.test(u)) {
      return r.fulfill({ status: 200, contentType: 'application/x-protobuf', headers: { 'Access-Control-Allow-Origin': '*' }, body: Buffer.alloc(0) });
    }
    return r.abort();
  });
}

const mapIdle = (page, ms = 30000) => page.evaluate((ms) => new Promise((res) => {
  const m = window.__map;
  const t = setTimeout(() => res(false), ms);
  const done = () => { clearTimeout(t); res(true); };
  if (m.loaded() && m.areTilesLoaded()) setTimeout(() => { if (m.loaded() && m.areTilesLoaded()) done(); else m.once('idle', done); }, 300);
  else m.once('idle', done);
}), ms);

// what the base map draws right now, by layer
const baseDrawn = (page) => page.evaluate(() => {
  const m = window.__map, by = {};
  for (const f of m.queryRenderedFeatures()) if (f.source === 'base') by[f.layer.id] = (by[f.layer.id] || 0) + 1;
  const n = (re) => Object.entries(by).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0);
  return { water: n(/^water$/), roads: n(/^road-/), labels: Object.entries(by).filter(([k]) => m.getLayer(k) && m.getLayer(k).type === 'symbol').reduce((a, [, v]) => a + v, 0), src: (m.getStyle().sources.base.tiles || [])[0] || '' };
});

const cacheState = (page) => page.evaluate(async () => {
  const out = { data: [], dataComplete: null, tiles: {} };
  for (const n of await caches.keys()) {
    const c = await caches.open(n);
    for (const req of await c.keys()) {
      if (n.startsWith('seattle-transit-data-')) {
        out.data.push(req.url);
        if (/offline-set-complete$/.test(req.url)) out.dataComplete = { cache: n, ver: await (await c.match(req)).text() };
      }
      if (n === 'seattle-transit-tiles-v1') out.tiles[new URL(req.url).pathname.replace(/^.*\/(tiles|fonts)\//, '$1/') + new URL(req.url).search] = (await (await c.match(req)).text()).length;
    }
  }
  out.dataSets = (await caches.keys()).filter((k) => k.startsWith('seattle-transit-data-'));
  out.expect = window.ATLAS_DATA || null;
  return out;
});

async function firstVisit(browser, mode, check) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
  await routeOutside(ctx, mode);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(SITE + '/', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 30000 }).catch(() => {});
  check(`${mode}: a service worker controls the page after the first visit`, await page.evaluate(() => Boolean(navigator.serviceWorker.controller)));
  const src = await page.evaluate(() => (window.__map.getStyle().sources.base.tiles || [])[0] || '');
  check(`${mode}: the first visit draws the ${mode === 'live' ? 'live OpenFreeMap' : 'bundled'} base map`, mode === 'live' ? /openfreemap/.test(src) : /^atlas:/.test(src), src);
  // what the page saves for later: wait for it, as a visitor's browser would in the background
  const done = await page.evaluate(() => window.warmOfflineCache && window.warmOfflineCache()).catch((e) => ({ error: e.message }));
  // a close look downtown: its street detail is kept too (after a few seconds there)
  await page.evaluate((c) => window.__map.jumpTo({ center: c, zoom: 14.2 }), DOWNTOWN);
  // Playwright's waitForFunction takes a promise as a truthy answer and returns at once, so an
  // async check never waited (Dec 12: the check read the cache before the page's 4 s timer had
  // saved anything, and passed or failed by luck); poll here instead, up to two minutes
  const held = (b) => page.evaluate(async (b) => {
    for (const r of await (await caches.open('seattle-transit-tiles-v1')).keys()) if (r.url.includes('/tiles/' + b + '.txt')) return true;
    return false;
  }, b);
  for (const t0 = Date.now(); Date.now() - t0 < 120000 && !(await held(DOWNTOWN_BLOCK));) await page.waitForTimeout(500);
  const st = await cacheState(page);
  check(`${mode}: the data is saved as one complete set for this release`, Boolean(done && done.data) && st.dataComplete && st.dataComplete.ver === st.expect && st.dataSets.length === 1,
    JSON.stringify({ done, complete: st.dataComplete, expect: st.expect, sets: st.dataSets }));
  const need = ['routes.json', 'network.json', 'stops.json', 'schedule.json', 'bikes.json', 'water.json', 'areas.json', 'tiles/manifest.json'];
  const missing = need.filter((f) => !st.data.some((u) => u.includes(f.includes('/') ? f : '/data/' + f)));
  check(`${mode}: the set holds every file the map and planner need`, !missing.length, missing.join(', '));
  const v = MANIFEST.version ? '?v=' + encodeURIComponent(MANIFEST.version) : '';
  const baseLen = st.tiles['tiles/base.txt' + v];
  check(`${mode}: the whole base map is saved for this tile build`, baseLen === MANIFEST.archives.base.bytes, `${baseLen} of ${MANIFEST.archives.base.bytes} bytes`);
  check(`${mode}: the label glyphs are saved`, (st.tiles['fonts/glyphs.json'] || 0) > 1000);
  const blk = st.tiles['tiles/' + DOWNTOWN_BLOCK + '.txt' + v];
  // what the page decided about this place, for a failure to say why
  const why = blk === MANIFEST.archives[DOWNTOWN_BLOCK].bytes ? '' : ' ' + JSON.stringify(await page.evaluate(() => ({
    remembered: localStorage.getItem('offlineDetail'), zoom: window.__map.getZoom(), onLine: navigator.onLine, error: window.__offlineSaveError || null,
    bounds: window.__map.getBounds().toArray(),
  }))) + ' cached: ' + Object.keys(st.tiles).join(', ');
  check(`${mode}: the street detail of the place looked at is saved`, blk === MANIFEST.archives[DOWNTOWN_BLOCK].bytes, `${blk} bytes${why}`);
  const others = Object.keys(st.tiles).filter((k) => /^tiles\/d-/.test(k) && !k.startsWith('tiles/' + DOWNTOWN_BLOCK));
  check(`${mode}: no detail beyond the places looked at`, others.length <= 6, others.join(', '));
  check(`${mode}: no page errors on the first visit`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.close();
  return ctx;
}

async function offlineVisit(ctx, label, check, { expectBase = true, url = '/', route = null } = {}) {
  await ctx.setOffline(true);
  ctx.__offline = true;
  const page = await ctx.newPage(); // a new tab: nothing of the first visit is left in memory
  const errors = [], fromNetwork = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    const u = r.url();
    if (u.startsWith(SITE) && r.status() === 200 && !r.fromServiceWorker()) fromNetwork.push(u.slice(SITE.length));
  });
  await page.goto(SITE + url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => errors.push('goto: ' + e.message));
  const loaded = await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 60000 }).then(() => true, () => false);
  check(`${label}: the page starts with no network`, loaded);
  if (!loaded) { await page.close(); return; }
  await page.evaluate(() => window.__atlas && window.__atlas.idle && window.__atlas.idle()).catch(() => {});
  await mapIdle(page);
  const st = await page.evaluate(() => ({
    feats: (window.__atlas && window.__atlas.lastFeats && window.__atlas.lastFeats().length) || 0,
    startup: document.getElementById('loading').classList.contains('failed') || Boolean(document.getElementById('loading').dataset.error),
    title: document.title,
  }));
  if (route) {
    // a chosen route fades the rest of the map (netDim 0.38) and keeps its link
    const sel = await page.waitForFunction((id) => location.hash === '#route-' + id && window.__atlas.netDim() < 1, route, { timeout: 15000 }).then(() => true, () => false);
    check(`${label}: the link opens its route`, sel, await page.evaluate(() => location.hash + ' netDim ' + window.__atlas.netDim()));
  }
  const regional = await baseDrawn(page);
  if (!expectBase) {
    check(`${label}: without the saved base map there is no water or road (so the checks above can fail)`, regional.water === 0 && regional.roads === 0, JSON.stringify(regional));
    await page.close();
    return;
  }
  check(`${label}: the transit network draws`, st.feats > 500, `${st.feats} features`);
  check(`${label}: no start-up error`, !st.startup);
  // the map's own page, not the browser's offline page (a deep link puts the route's name first)
  check(`${label}: the page is the map's own`, /(^|· )Puget Sound Transit Map$/.test(st.title), st.title);
  check(`${label}: the base map comes from the saved archive`, /^atlas:/.test(regional.src), regional.src);
  check(`${label}: water and roads draw at the regional view`, regional.water > 0 && regional.roads > 0, JSON.stringify(regional));
  // downtown at street zoom: the saved detail block
  await page.evaluate((c) => window.__map.jumpTo({ center: c, zoom: 14.5 }), DOWNTOWN);
  await mapIdle(page);
  const close = await baseDrawn(page);
  check(`${label}: streets and their names draw downtown at street zoom`, close.roads > 20 && close.labels > 0, JSON.stringify(close));
  // Tacoma at street zoom was never looked at: the base map stands in, enlarged
  await page.evaluate((c) => window.__map.jumpTo({ center: c, zoom: 14 }), TACOMA);
  await mapIdle(page);
  const cold = await baseDrawn(page);
  check(`${label}: a place never looked at still has roads (the base map, enlarged)`, cold.roads > 0, JSON.stringify(cold));
  // the timetable and the planner work from the saved set
  const plan = await page.evaluate(async () => {
    const t0 = Date.now();
    while (!(window.__atlas.sched && window.__atlas.sched()) && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 250));
    if (!window.__atlas.sched()) return { sched: false };
    const at = window.__atlas.pacificAt(new Date(Date.UTC(2026, 11, 16, 18, 0))); // a Wednesday, 10 AM in Seattle
    const p = window.__atlas.planTransitTrip({ lat: 47.6114, lon: -122.3375 }, { lat: 47.6017, lon: -122.3314 }, at);
    return { sched: true, options: p && p.options ? p.options.length : 0 };
  });
  check(`${label}: the timetable loads and a trip plans`, plan.sched && plan.options > 0, JSON.stringify(plan));
  check(`${label}: everything came from the service worker, not the network`, fromNetwork.length === 0, fromNetwork.slice(0, 5).join(', '));
  check(`${label}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.close();
}

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    // 1-2: an ordinary visit with the live base map, then offline
    const live = await firstVisit(browser, 'live', check);
    await offlineVisit(live, 'offline after a live visit', check);
    await offlineVisit(live, 'offline deep link', check, { url: '/#route-metro-7', route: 'metro-7' });
    // 3: take the saved base map away: the same view must now lack water and roads
    await live.setOffline(false);
    live.__offline = false;
    // From a page of the site that doesn't run the map (the app would save the base map again as
    // it starts), and with the browser's own HTTP cache emptied too, which an offline fetch can
    // still answer from: only then is the saved archive really gone.
    const p = await live.newPage();
    await p.goto(SITE + '/manifest.json', { waitUntil: 'domcontentloaded' });
    await p.evaluate(async () => {
      const c = await caches.open('seattle-transit-tiles-v1');
      for (const r of await c.keys()) if (/\/tiles\/(base|d-)/.test(r.url)) await c.delete(r);
      localStorage.removeItem('offlineDetail');
    });
    const cdp = await live.newCDPSession(p);
    await cdp.send('Network.clearBrowserCache');
    await p.close();
    await offlineVisit(live, 'offline with the base map removed', check, { expectBase: false });
    await live.close();
    // 4: OpenFreeMap unreachable on the first visit (the bundled map draws online too)
    const bundled = await firstVisit(browser, 'bundled', check);
    await offlineVisit(bundled, 'offline after a bundled visit', check);
    await bundled.close();
  } catch (e) {
    check('test ran', false, e.stack || e.message);
  } finally {
    await browser.close();
  }
  const ok = results.filter(Boolean).length;
  console.log(`${ok}/${results.length} passed`);
  process.exit(ok === results.length && results.length > 0 ? 0 : 1);
})();
