// Tracing a route with the pointer, along its line and over its stops and the places beside it,
// keeps that route lit the whole way: the highlight never lets go part-way (it used to at every
// stop and place label, so the route flashed on and off) and never shrinks to just the street
// (a street a route shares used to light only that street). Stop cards may come and go.
// The walk is judged by the line alone, so cards here only follow the pointer (__atlasPlainCards):
// a card that can be reached opens down-right of a stop, where the walk goes, then takes the pointer
// or holds the last highlight. Until Dec 23 74 of route 128's 83 steps were over one stop card, and
// the score was the route of whichever departure row lay under them (65 to 83 between runs, 67
// needed). A step with such a card up, or anything but the map under the pointer, fails the route.
// Reaching a card is test_hover_cards.js's and test_hover_reach.js's job.
// Usage (site served on :8765): node tools/test_hover_trace.js
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const { loadPlaywright } = require('./pw.js');
const { chromium } = loadPlaywright();
const views = JSON.parse(process.argv[2] || '[["metro-128",[-122.33,47.50],13.4],["metro-8",[-122.31,47.62],14],["metro-106",[-122.27,47.51],12.5],["metro-5",[-122.345,47.66],13.5]]');
(async () => {
  const browser = await chromium.launch(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  if (process.env.MAPLIBRE_JS) await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: process.env.MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
  await page.route('https://api.pugetsound.onebusaway.org/**', (r) => r.abort());
  await page.goto(SITE + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 90000 });
  await page.evaluate(() => { for (const id of ['veh-icon', 'veh-dir', 'veh-label']) try { window.__map.setLayoutProperty(id, 'visibility', 'none'); } catch (e) {} });
  await page.evaluate(() => { window.__atlasPlainCards = true; });
  let total = 0, fails = 0, walked = 0;
  for (const [rid, c, z] of views) {
    await page.mouse.move(1275, 815);
    await page.evaluate(([c, z]) => window.__map.jumpTo({ center: c, zoom: z }), [c, z]);
    await page.waitForTimeout(700); await page.evaluate(() => window.__atlas.idle()); await page.waitForTimeout(700);
    // the route's drawn path on screen: its strand features, or a band that carries it
    const path = await page.evaluate((rid) => {
      const A = window.__atlas, m = window.__map, fs = A.lastFeats();
      let idx = -1; for (let i = 0; i < 5000; i++) { if (A.lineId(i) === rid) { idx = i; break; } }
      let best = null;
      for (const f of fs) {
        if (f.geometry.type !== 'LineString') continue;
        const p = f.properties;
        const has = A.streetRoutes(f).includes(idx);
        if (!has) continue;
        const pts = f.geometry.coordinates.map((q) => m.project(q)).filter((q) => q.x > 380 && q.x < 1240 && q.y > 40 && q.y < 780);
        let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        if (!best || len > best.len) best = { len, pts: pts.map((q) => [q.x, q.y]), r: p.r };
      }
      return best && { idx, ...best };
    }, rid);
    if (!path || path.pts.length < 2) { console.log('SKIP:', rid, 'not on screen'); continue; }
    // trace the route's own lane: hover it once, then read the path the hover drew
    {
      const mid = path.pts[Math.floor(path.pts.length / 2)];
      await page.mouse.move(mid[0], mid[1]);
      // read the lane once the hover has drawn the whole route: the same path on two reads 300 ms
      // apart, with the route as the hover's target (a fixed 900 ms wait read a path still arriving
      // from the worker on a slow runner, and the walk then left the strand: Dec 12, 7 let go)
      const readLane = (idx) => page.evaluate((idx) => {
        const m = window.__map, h = window.__atlas.hoverState();
        for (const id of ['hover', 'hover2', 'hover-a', 'hover-b']) {
          const src = m.getSource(id); if (!src || !src._data) continue;
          const fs = (src._data.features || []).filter((f) => f.properties.r === idx && f.geometry.type === 'LineString');
          let best = null;
          for (const f of fs) { const pts = f.geometry.coordinates.map((q) => m.project(q)).filter((q) => q.x > 380 && q.x < 1240 && q.y > 40 && q.y < 780);
            if (!best || pts.length > best.length) best = pts; }
          if (best && best.length > 1) return best.map((q) => [q.x, q.y]);
        }
        return null;
      }, idx);
      let lane = null;
      for (let t0 = Date.now(), prev = null; Date.now() - t0 < 6000;) {
        await page.waitForTimeout(300);
        const on = await page.evaluate((rid) => (window.__atlas.hoverState().key || '').includes(rid), rid);
        const cur = await readLane(path.idx);
        if (on && cur && prev && JSON.stringify(cur) === JSON.stringify(prev)) { lane = cur; break; }
        prev = cur; lane = cur;
      }
      if (lane) path.pts = lane; else console.log('  (no lane path; walking the street centre)');
    }
    const steps = [];
    for (let i = 1; i < path.pts.length; i++) {
      const [x0, y0] = path.pts[i - 1], [x1, y1] = path.pts[i], n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4);
      for (let k = 0; k < n; k++) steps.push([x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n]);
    }
    const walk = steps.slice(0, 160);
    await page.mouse.move(walk[0][0], walk[0][1]); await page.waitForTimeout(500);
    const log = [];
    let covered = 0;
    for (const [x, y] of walk) {
      await page.mouse.move(x, y);
      // The app handles a move on the next animation frame, and a frame can take far longer than any
      // fixed wait: after 40 ms most steps still read an earlier step's state, and which moves the app
      // saw varied from run to run. A frame asked for after the move runs after the app's: wait for it.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
      await page.waitForTimeout(40);
      const [seen, hidden] = await page.evaluate(([x, y]) => { const h = window.__atlas.hoverState(), d = window.__atlas.hoverDim(); const t = document.getElementById('tip'); const tt = t && !t.hidden && !t.classList.contains('tip-leaving') ? (t.innerText || '').split('\n')[0].slice(0, 22) : 'none'; const hidden = document.elementFromPoint(x, y) !== window.__map.getCanvas() || (!!t && !t.hidden && t.classList.contains('tip-live')); return [(h.key || '-') + '|' + (d.to < 1 ? 'dim' : 'lit') + '|' + tt, hidden]; }, [x, y]);
      log.push(seen); if (hidden) covered++;
    }
    const changes = []; for (let i = 1; i < log.length; i++) if (log[i] !== log[i - 1]) changes.push(i + ':' + log[i]);
    total += changes.length;
    const lost = log.filter((x) => x.startsWith('-|')).length, street = log.filter((x) => x.startsWith('c:')).length;
    const lit = log.filter((x) => x.split('|')[0].includes(rid)).length;
    const ok = !covered && !lost && !street && lit > log.length * 0.8;
    walked++; if (!ok) fails++;
    console.log(`${ok ? 'PASS' : 'FAIL'}: tracing ${rid} keeps it lit (${lit}/${log.length} moments lit, ${lost} let go, ${street} street only${covered ? `, ${covered} with a card in the way` : ''})`);
    if (process.env.DBG) console.log(`${rid}: ${walk.length} steps, ${changes.length} changes; start ${log[0]}; ${changes.slice(0, 12).join('  ')}`);
  }
  await browser.close();
  console.log(`\n${walked - fails}/${walked} routes traced without letting go`);
  process.exit(fails || walked < 3 ? 1 : 0);
})();
