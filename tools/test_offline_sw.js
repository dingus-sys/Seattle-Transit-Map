// The page works offline after one visit: the service worker keeps the shell, MapLibre and the
// data, so a reload with no network still draws the whole network with no start-up error.
// Usage (site served on :8765): node tools/test_offline_sw.js
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await routeMapLibre(page);
    await page.goto(SITE + '/index.html', { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
    // the first visit installs the worker and fills its caches in the background
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 30000 }).catch(() => {});
    const need = ['routes.json', 'network.json', 'stops.json', 'schedule.json', 'bikes.json', 'water.json', 'areas.json'];
    await page.waitForFunction(async (need) => {
      const urls = [];
      for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) urls.push(r.url);
      return need.every((f) => urls.some((u) => u.includes('/data/' + f)));
    }, need, { timeout: 60000, polling: 500 }).catch(() => {});
    const cached = await page.evaluate(async () => {
      const urls = [];
      for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) urls.push(r.url);
      return urls;
    });
    check('a service worker controls the page after the first visit', await page.evaluate(() => Boolean(navigator.serviceWorker.controller)));
    const missing = need.filter((f) => !cached.some((u) => u.includes('/data/' + f)));
    check('the first visit caches every data file the map starts with', !missing.length, missing.join(', '));
    check('the first visit caches MapLibre', cached.some((u) => /maplibre-gl.*\.js/.test(u)));

    errors.length = 0;
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    const loaded = await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 60000 }).then(() => true, () => false);
    check('offline reload finishes loading', loaded);
    await page.evaluate(() => window.__atlas && window.__atlas.idle && window.__atlas.idle()).catch(() => {});
    const st = await page.evaluate(() => ({
      feats: (window.__atlas && window.__atlas.lastFeats && window.__atlas.lastFeats().length) || 0,
      startup: document.getElementById('loading').classList.contains('failed') || Boolean(document.getElementById('loading').dataset.error),
      title: document.title,
    }));
    check('offline reload draws the network', st.feats > 500, `${st.feats} features`);
    check('offline reload shows no start-up error', !st.startup);
    check('offline reload keeps the page title', st.title === 'Puget Sound Transit Map', st.title);
    check('no page errors offline', errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close();
  } catch (e) {
    check('test ran', false, e.message);
  } finally {
    await browser.close();
  }
  const ok = results.filter(Boolean).length;
  console.log(`${ok}/${results.length} passed`);
  process.exit(ok === results.length ? 0 : 1);
})();
