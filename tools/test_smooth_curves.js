// Curves draw as curves, joins don't spike, and the lines follow a zoom while it is under way.
// (Playwright is preinstalled in the cloud sandbox: NODE_PATH=$(npm root -g) node tools/test_smooth_curves.js)
//  1. On gentle bends (a curved street, a trail) no drawn line turns more than SOFT_MAX degrees at
//     one point between two pieces longer than a few pixels: the bend is spread over an arc. Turns
//     over 50 degrees (intersections) may stay tight.
//  2. The Burke-Gilman where it meets Montlake Blvd has no spike: no turn over 100 degrees.
//  3. Zooming in from the region, the lines are laid out again before the zoom ends.
const MAPLIBRE_JS = process.env.MAPLIBRE_JS || '';
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const { loadPlaywright } = require('./pw');
const { chromium } = loadPlaywright();
const SOFT_MAX = 13, LONG_PX = 6;
let pass = 0, fail = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} - ${name} ${info}`); ok ? pass++ : fail++; };
(async () => {
  const browser = await chromium.launch({ ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } } : {}) });
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 } });
  await ctx.addInitScript(() => { try { localStorage.clear(); localStorage.setItem('kctm:layers2', JSON.stringify(['link','rail','streetcar','monorail','rapid','frequent','local','water','stops','trails'])); } catch (e) {} });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('pageerror', e.message); fail++; });
  if (MAPLIBRE_JS) await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route(/openfreemap|workers\.dev|ridewta|passio|rideralerts|onebusaway|wsdot/, (r) => r.abort());
  await page.goto(SITE + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 180000 });

  // the sharpest gentle bend (under 50 degrees) between two pieces longer than LONG_PX, in pixels
  const worst = (center, zoom, which) => page.evaluate(async ([center, zoom, which, LONG_PX]) => {
    const m = window.__map;
    m.jumpTo({ center, zoom });
    await new Promise((r) => setTimeout(r, 400)); await window.__atlas.idle();
    const feats = which === 'bikes' ? window.__atlas.lastBikes() : window.__atlas.lastFeats();
    const W = m.getContainer().clientWidth, H = m.getContainer().clientHeight;
    let soft = 0, spike = 0, at = null;
    for (const f of feats) {
      const P = f.geometry.coordinates.map((c) => m.project(c));
      for (let i = 1; i < P.length - 1; i++) {
        const a = P[i - 1], p = P[i], b = P[i + 1];
        if (p.x < 0 || p.y < 0 || p.x > W || p.y > H) continue;
        const ax = p.x - a.x, ay = p.y - a.y, bx = b.x - p.x, by = b.y - p.y, la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la < 0.5 || lb < 0.5) continue;
        const turn = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180 / Math.PI;
        if (la >= LONG_PX && lb >= LONG_PX && turn < 50 && turn > soft) { soft = turn; at = [Math.round(p.x), Math.round(p.y)]; }
        if (la >= 2 && lb >= 2 && turn > spike) spike = turn;
      }
    }
    return { soft: +soft.toFixed(1), spike: +spike.toFixed(0), at };
  }, [center, zoom, which, LONG_PX]);

  for (const [name, c, z] of [['Burke-Gilman at Montlake', [-122.3037, 47.6512], 18.2], ['Green Lake', [-122.344, 47.675], 16.5], ['Portage Bay', [-122.3165, 47.6525], 16.5], ['Elliott Ave', [-122.37, 47.628], 16]]) {
    const r = await worst(c, z, 'bikes');
    // two places the city's own map (Dec 2026 data) really jogs: the trail's crossing at Montlake, an 80 degree
    // corner in two steps 7 m apart, and its swing beside NE Pacific St at University Way
    const limit = { 'Burke-Gilman at Montlake': 32, 'Portage Bay': 15 }[name] || SOFT_MAX;
    check(r.soft <= limit, `bike lines bend smoothly: ${name}`, JSON.stringify(r));
    if (name.startsWith('Burke')) check(r.spike <= 100, 'no spike where the Burke-Gilman meets Montlake Blvd', JSON.stringify(r));
  }
  for (const [name, c, z] of [['Elliott Ave', [-122.37, 47.628], 16.5], ['Aurora at Green Lake', [-122.344, 47.675], 16.5], ['Montlake', [-122.304, 47.651], 17]]) {
    const r = await worst(c, z, 'lines');
    check(r.soft <= SOFT_MAX, `transit lines bend smoothly: ${name}`, JSON.stringify(r));
  }

  // 3. a long zoom in: the lines are laid out for the zoom reached before the zoom ends
  const z = await page.evaluate(async () => {
    const m = window.__map;
    m.jumpTo({ center: [-122.33, 47.6], zoom: 10 });
    await new Promise((r) => setTimeout(r, 400)); await window.__atlas.idle();
    const before = window.__atlas.drawStats().applied;
    let during = 0;
    const seen = () => { if (m.isMoving()) during = window.__atlas.drawStats().applied - before; };
    m.on('render', seen);
    m.easeTo({ center: [-122.335, 47.607], zoom: 15, duration: 4000 });
    await new Promise((r) => m.once('moveend', r));
    m.off('render', seen);
    return { during };
  });
  check(z.during >= 1, 'lines are laid out again while zooming in', JSON.stringify(z));

  console.log(`${pass}/${pass + fail} passed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
