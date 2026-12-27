// What lights up when you point at it (issues 35, 36, 37 and 38):
//  - a kind in the bike key lights its lines like a route, and every other line, tag and vehicle fades alike
//  - a route in the snow card lights, and the map moves to show it and goes back afterwards
//  - how full a bus is: three people (1 empty, 2 seats left, 3 standing or full), the words on hover or a tap
//  - a RapidRide's two directions read as two sides of the street, never as two stops in a row
// Usage (site served on :8765): node tools/test_highlights.js
const { loadPlaywright, routeMapLibre } = require('./pw');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  const open = async (hash = '') => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => Object.defineProperty(window, 'ATLAS_LIVE', { value: null, writable: false }));
    const page = await ctx.newPage();
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await routeMapLibre(page);
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    await page.goto(SITE + '/index.html' + hash, { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
    await page.evaluate(() => window.__atlas.idle());
    return page;
  };
  // polls until fn is true in the page (a slow machine only takes longer)
  const until = async (page, fn, arg) => { for (let i = 0; i < 60; i++) { if (await page.evaluate(fn, arg)) return true; await page.waitForTimeout(150); } return false; };

  const bikes = async () => {
    const page = await open();
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.33, 47.65], zoom: 11.5 }));
    await page.evaluate(() => window.__atlas.idle());
    await page.click('#toolLayersBtn');
    const pill = page.locator('.bike-filter-pill', { hasText: 'Painted lanes' }).first();
    await pill.scrollIntoViewIfNeeded(); await pill.hover();
    const lit = await until(page, () => { const h = window.__atlas.hoverDim(); return h.v < 0.33 && window.__map.queryRenderedFeatures({ layers: ['bike-hl'] }).length > 0; });
    const st = await page.evaluate(() => { const m = window.__map, kinds = (l) => [...new Set(m.queryRenderedFeatures({ layers: [l] }).map((f) => f.properties.k))].sort();
      return { lit: kinds('bike-hl'), dim: window.__atlas.hoverDim().v, net: window.__atlas.bikeState().netDim, other: m.getPaintProperty('trail-sharrow', 'line-opacity'), width: m.getPaintProperty('bike-hl', 'line-width') }; });
    check('pointing at "Painted lanes" lights only the painted kinds, on the bold highlight', lit && st.lit.length && st.lit.every((k) => ['buffered', 'lane', 'climb'].includes(k)), JSON.stringify(st.lit));
    check('everything else fades by one amount: transit, tags, vehicles and other bike lines', Math.abs(st.dim - 0.32) < 0.02 && st.net === 1 && Math.abs(st.other - 0.32) < 0.02, `transit ${st.dim}, other bikes ${st.other}`);
    await page.mouse.move(900, 400); await page.mouse.move(900, 3);
    check('leaving the key lets go', await until(page, () => window.__atlas.hoverDim().v > 0.95 && !window.__map.queryRenderedFeatures({ layers: ['bike-hl'] }).length));
    await page.locator('.bike-filter-pill', { hasText: 'All kinds' }).first().hover();
    check('"All kinds" lights the whole bike network', await until(page, () => new Set(window.__map.queryRenderedFeatures({ layers: ['bike-hl'] }).map((f) => f.properties.k)).size >= 5));
    check('no page errors (bike key)', !page.errors.length, page.errors.join('; '));
  };

  const snow = async () => {
    const page = await open();
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.27, 47.65], zoom: 11.4 }));
    await page.evaluate(() => { const T = window.__atlas.alertTools, r = window.__atlas.routeById('ct-109'); const [agency, ...route] = r.rt[0].split('_');
      T.load(T.readAlerts(agency, [{ id: 'n1', periods: [], url: '', effect: 4, header: 'Route 109 is operating on its snow route', desc: '', ents: [{ agency, route: route.join('_') }] }]), Date.now() / 1000); });
    const b = page.locator('[data-snow-route="ct-109"]');
    await b.waitFor({ timeout: 15000 });
    const cam = () => page.evaluate(() => { const m = window.__map; return [m.getZoom(), m.getCenter().lng, m.getCenter().lat]; });
    const inView = () => { const m = window.__map, r = window.__atlas.routeById('ct-109').bbox, g = m.getBounds(); return !m.isMoving() && g.getWest() < r[0] && g.getEast() > r[2] && g.getSouth() < r[1] && g.getNorth() > r[3]; };
    const before = await cam();
    await b.hover();
    check('pointing at a snow label moves the map until the whole route shows', await until(page, inView));
    check('and it stays lit there, with the rest faded', await until(page, () => /ct-109/.test(window.__atlas.hoverState().key) && Math.max(...window.__atlas.hoverState().v) > 0.95 && window.__atlas.hoverDim().v < 0.55), await page.evaluate(() => JSON.stringify(window.__atlas.hoverState())));
    await page.mouse.move(900, 400); await page.mouse.move(900, 3);
    const back = await until(page, ([z, x, y]) => { const m = window.__map, c = m.getCenter(); return !m.isMoving() && Math.abs(m.getZoom() - z) < 0.02 && Math.abs(c.lng - x) < 0.002 && Math.abs(c.lat - y) < 0.002; }, before);
    check('leaving it puts the map back and lets go', back && await until(page, () => !window.__atlas.hoverState().key && window.__atlas.hoverDim().v > 0.95));
    await b.hover(); await until(page, inView); await b.click(); await page.waitForTimeout(1500);
    check('a click opens the route and the map stays with it', await page.evaluate(inView) && await page.evaluate(() => location.hash === '#route-ct-109'));
    check('no page errors (snow)', !page.errors.length, page.errors.join('; '));
  };

  const people = async () => {
    const page = await open();
    const got = await page.evaluate(() => { const A = window.__atlas, live = A.liveState(), out = [];
      for (let occ = 0; occ <= 6; occ++) { live.vehicles.set('t' + occ, { id: 't' + occ, vid: 't' + occ, agency: '1', occ, ts: Date.now() / 1000, r: A.routeById('metro-270') });
        const d = document.createElement('div'); d.innerHTML = A.vehicleLines('t' + occ, false); const b = d.querySelector('button.vo-pill');
        out.push([[...b.querySelectorAll('svg g')].filter((g) => g.getAttribute('opacity') === '1').length, b.title, b.querySelectorAll('svg g').length]);
        if (occ === 0) { d.id = 'occTest'; d.style.cssText = 'position:fixed;left:700px;top:300px;z-index:99999;background:#fff;padding:8px'; document.body.append(d); }
        live.vehicles.delete('t' + occ); }
      return out; });
    check('three people: one lit when empty, two with seats left, three standing or full', got.map((g) => g[0]).join() === '1,2,2,3,3,3,3' && got.every((g) => g[2] === 3), JSON.stringify(got));
    const words = page.locator('#occTest .vo-text'), pill = page.locator('#occTest .vo-pill');
    check('the words are its title, hidden until tapped', !(await words.isVisible()) && got[0][1] === 'Empty' && /How full: Empty/.test(await pill.getAttribute('aria-label')));
    await pill.click(); const shown = await words.isVisible(); await pill.click();
    check('a tap writes the words beside it, another hides them', shown && !(await words.isVisible()));
    check('no page errors (how full)', !page.errors.length, page.errors.join('; '));
  };

  const stops = async () => {
    const page = await open('#route-metro-e-line');
    for (const z of [12, 13, 14, 15, 16]) {
      await page.evaluate((z) => window.__map.jumpTo({ center: [-122.3447, 47.6935], zoom: z }), z);
      await page.evaluate(() => window.__atlas.idle()); await page.waitForTimeout(500);
      const r = await page.evaluate(async () => { const m = window.__map, src = m.getSource('selstops'), d = src._data.features || src._data.geojson?.features || [];
        // dots in view, in screen pixels; Aurora runs north-south here, so x is across the street
        const P = d.filter((f) => !f.properties.end).map((f) => ({ p: m.project(f.geometry.coordinates), n: f.properties.ids.split(',').length })).filter((o) => o.p.y > 60 && o.p.y < 800).sort((a, b) => a.p.y - b.p.y);
        let touch = 0, same = 0, near = 0;
        for (let i = 1; i < P.length; i++) { const dx = P[i].p.x - P[i - 1].p.x, dy = P[i].p.y - P[i - 1].p.y; if (Math.hypot(dx, dy) < 8) touch++;
          if (Math.hypot(dx, dy) < 30 && P[i].n === 1 && P[i - 1].n === 1) { near++; if (Math.abs(dx) < 3) same++; } }
        return { dots: P.length, touch, near, same }; });
      check(`E Line at zoom ${z}: no two dots touch, and near pairs sit on opposite sides of the line`, r.dots > 1 && !r.touch && !r.same, JSON.stringify(r));
    }
    check('no page errors (stops)', !page.errors.length, page.errors.join('; '));
  };

  try { await Promise.all([bikes(), snow()]); await Promise.all([people(), stops()]); }
  catch (e) { check('ran to the end', false, String(e).slice(0, 300)); }
  finally { await browser.close(); }
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
