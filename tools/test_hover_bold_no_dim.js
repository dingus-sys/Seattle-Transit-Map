// Hover and selection dimming work together, in a real browser:
// - hovering a route draws it bold (a hover slot fades in) and fades everything else gently
//   (HOVER_DIM, 0.5), without touching the selection's stronger network dim;
// - choosing a route dims the network to 0.38, and while that is on, hovering another line adds
//   no extra fade; going back restores the map to full strength.
// Usage (site served on :8765): node tools/test_hover_bold_no_dim.js
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await routeMapLibre(page);
    await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
    await page.evaluate(() => { for (const id of ['veh-icon', 'veh-dir', 'veh-label']) if (window.__map.getLayer(id)) window.__map.setLayoutProperty(id, 'visibility', 'none'); });
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.318, 47.617], zoom: 14.2 }));
    await page.waitForTimeout(900);
    await page.evaluate(() => window.__atlas.idle());
    await page.waitForTimeout(400);
    // single-route lines, apart from each other (a point on a stop or a place label rightly
    // takes the hover itself, so the first two points that a hover actually lights are used)
    const cands = await page.evaluate(() => {
      const out = [];
      for (let y = 140; y < 760 && out.length < 12; y += 6) for (let x = 460; x < 1220 && out.length < 12; x += 6) {
        const rs = window.__atlas.routesAt({ x, y }, 2);
        if (rs && rs.length === 1 && !out.some((p) => p.id === rs[0].id || Math.hypot(p.x - x, p.y - y) < 120)) out.push({ x, y, id: rs[0].id });
      }
      return out;
    });
    const st = () => page.evaluate(() => ({ hov: window.__atlas.hoverState(), dim: window.__atlas.hoverDim(), net: window.__atlas.netDim() }));
    const hover = async (p) => { await page.mouse.move(p.x - 30, p.y - 30); await page.mouse.move(p.x, p.y, { steps: 5 }); await page.waitForTimeout(700); };
    const away = async () => { await page.mouse.move(200, 45, { steps: 4 }); await page.waitForTimeout(800); };
    const pts = [];
    for (const c of cands) {
      if (pts.length === 2) break;
      await hover(c);
      if ((await st()).hov.key.includes(c.id)) pts.push(c);
      await away();
    }
    check('found two single-route lines that a hover lights', pts.length === 2, pts.map((p) => p.id).join(', ') + ` of ${cands.length} candidates`);
    if (pts.length < 2) throw new Error('no lines to hover');

    await hover(pts[0]);
    let s = await st();
    check('hovering a route draws it bold (a hover slot fades in)', s.hov.key.includes(pts[0].id) && s.hov.to.includes(1), JSON.stringify(s.hov));
    check('hovering fades the rest gently, to 0.5', s.dim.to === 0.5, `to=${s.dim.to}`);
    check('hovering leaves the selection dim alone', s.net === 1, `net=${s.net}`);
    await away();
    s = await st();
    check('leaving lets go: no hover slot, full strength', s.hov.to.every((t) => t === 0) && s.dim.to === 1 && s.net === 1, JSON.stringify(s));

    await page.evaluate((id) => { location.hash = '#route-' + id; }, pts[0].id);
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.318, 47.617], zoom: 14.2 }));
    await page.waitForTimeout(900);
    s = await st();
    check('choosing a route dims the network to 0.38', Math.abs(s.net - 0.38) < 1e-9, `net=${s.net}`);
    await hover(pts[1]);
    s = await st();
    // Hovering an unselected background line while a route is selected keeps focus on the chosen route
    check('with a route chosen, hovering another line neither steals focus nor fades further', s.hov.key === '' && s.dim.to === 1 && Math.abs(s.net - 0.38) < 1e-9, `hov=${JSON.stringify(s.hov.key)}, hover to=${s.dim.to}, net=${s.net}`);
    await away();
    await page.click('#back');
    await page.waitForTimeout(900);
    s = await st();
    check('going back restores the network to full strength', s.net === 1 && s.dim.to === 1, `net=${s.net}, hover to=${s.dim.to}`);
    check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  } catch (e) {
    check('test ran', false, e.message);
  } finally {
    await browser.close();
  }
  const ok = results.filter(Boolean).length;
  console.log(`${ok}/${results.length} passed`);
  process.exit(ok === results.length ? 0 : 1);
})();
