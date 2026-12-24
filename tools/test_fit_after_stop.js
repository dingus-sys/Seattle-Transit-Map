// A route opened from a stop is in view, clear of the panel, at the zoom it gets when opened first (Dec 24: on a
// phone the map kept the panel's margin from the stop, added it again for the route, and zoomed out to the wrong place).
// Run with the site served on :8765 (or set SITE). Prints PASS/FAIL per check and exits non-zero on a failure.
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const STOPS = ['kcm-71355', 'pt-1655'];
let bad = 0;
const check = (name, ok, info) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${name} (${info})`); };

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  await Promise.all([['phone', 375, 812], ['desktop', 1280, 820]].map(async ([size, width, height]) => {
    const open = async (hash) => {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => r.abort());
      await routeMapLibre(page);
      await page.goto(`${SITE}/index.html#${hash}`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 60000 });
      return page;
    };
    // the camera once it has been still for three seconds (a slow machine starts the move to the route late), and where the route's stops are on the screen
    const settled = async (page, rid) => {
      let last = '';
      for (let i = 0, same = 0; i < 120 && same < 8; i++) {
        await page.waitForTimeout(400);
        const now = await page.evaluate(() => { const c = window.__map.getCenter(); return window.__map.isMoving() ? '' : [c.lng.toFixed(5), c.lat.toFixed(5), window.__map.getZoom().toFixed(3)].join(); });
        same = now && now === last ? same + 1 : 0; last = now;
      }
      return page.evaluate((rid) => {
        const m = window.__map, side = innerWidth > 720, panel = document.getElementById('panel').getBoundingClientRect();
        const box = window.__atlas.routeBox(rid), a = m.project([box[0], box[3]]), b = m.project([box[2], box[1]]);
        return { zoom: m.getZoom(), widest: m.getMinZoom(), box: [a.x, a.y, b.x, b.y].map(Math.round), free: side ? [panel.right, 0, innerWidth, innerHeight] : [0, 0, innerWidth, panel.top] };
      }, rid);
    };
    for (const stop of STOPS) {
      const page = await open('stop-' + stop);
      await page.waitForTimeout(1500);
      const rid = await page.evaluate(() => { const el = [...document.querySelectorAll('#panel [data-route]')].find((e) => e.offsetParent); const id = el.dataset.route; el.click(); return id; });
      const after = await settled(page, rid), fresh = await open('route-' + rid), first = await settled(fresh, rid);
      const [x0, y0, x1, y1] = after.box, [fx0, fy0, fx1, fy1] = after.free;
      // (Seattle to Puyallup is taller than what a phone shows at the map's widest zoom: it can't be all in view)
      const fits = after.zoom > after.widest + 0.01 || (x1 - x0 <= fx1 - fx0 - 80 && y1 - y0 <= fy1 - fy0 - 80);
      if (fits) check(`${size}: ${rid} opened from stop ${stop} is in view`, x0 >= fx0 - 2 && y0 >= fy0 - 2 && x1 <= fx1 + 2 && y1 <= fy1 + 2, `route ${after.box}, free ${after.free.map(Math.round)}`);
      check(`${size}: ${rid} from stop ${stop} is as close as when opened first`, Math.abs(after.zoom - first.zoom) < 0.5, `zoom ${after.zoom.toFixed(3)}, first ${first.zoom.toFixed(3)}, widest ${first.widest}`);
      await page.close(); await fresh.close();
    }
  }));
  await browser.close();
  console.log(bad ? `${bad} failed` : 'all passed');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + e.message); process.exit(1); });
