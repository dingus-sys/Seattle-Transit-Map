// Moving the map does no work nobody sees (Dec 27: zooming was slow in Zen, and stalled on phones as a move ended).
// Counts work rather than timing it, so a busy computer gives the same answer.
// Usage (site served on :8765): node tools/test_smooth_move.js
const { loadPlaywright, routeMapLibre } = require('./pw');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
(async () => {
  const browser = await loadPlaywright().chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const results = [];
  const check = (name, ok, info = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 760 }, serviceWorkers: 'block' });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await routeMapLibre(page);
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.idle, null, { timeout: 60000 });
    const got = await page.evaluate(async () => {
      const m = window.__map, a = window.__atlas, wait = (ms) => new Promise((r) => setTimeout(r, ms)), root = document.documentElement;
      const moving = () => root.classList.contains('map-moving'), blur = () => getComputedStyle(document.querySelector('.ctl-group.glass')).backdropFilter;
      const settle = async () => { await a.idle(); for (let i = 0; i < 60 && (m.isMoving() || moving() || !m.areTilesLoaded()); i++) await wait(100); };
      const center = [-122.3365, 47.6085], out = {};
      m.jumpTo({ center, zoom: 15.5 }); await settle(); await wait(700);
      const loads = {}, empty = [];
      for (const [id, c] of Object.entries(m.style.sourceCaches)) {
        const src = m.getSource(id), f = src._data?.features;
        if (src.type === 'geojson' && f && !f.length) empty.push(id);
        const load = src.loadTile; src.loadTile = function (...x) { loads[id] = (loads[id] || 0) + 1; return load.apply(this, x); };
      }
      const stops = m.getSource('stops'), set = stops.setData; let sent = [];
      stops.setData = function (d) { sent.push({ n: d.features.length, z: m.getZoom(), built: a.drawStats().pending }); return set.call(this, d); };
      out.restBlur = blur();
      m.easeTo({ zoom: 13, duration: 1500 });
      while (m.isMoving() && !moving()) await wait(20); // a busy computer draws the second frame late
      out.moving = moving(); out.movingBlur = blur();
      await settle(); out.after = moving(); out.afterBlur = blur();
      out.empty = empty; out.wasted = empty.filter((id) => loads[id]); out.loaded = Object.keys(loads).length;
      // one jump is no gesture: the glass stays as it is
      let blinked = false; const mo = new MutationObserver(() => { if (moving()) blinked = true; }); mo.observe(root, { attributes: true });
      await wait(600); m.jumpTo({ zoom: 13.1 }); await settle(); mo.disconnect(); out.blinked = blinked;
      // back in: the stop dots are placed once, on the new layout, and only those near the view
      await wait(900); sent = []; m.easeTo({ zoom: 16, duration: 500 }); await wait(700); await settle(); await wait(300);
      out.sent = sent.slice(); out.dots = m.queryRenderedFeatures({ layers: m.getStyle().layers.filter((l) => l.source === 'stops').map((l) => l.id) }).length;
      // an empty source draws as soon as it is given something
      const src = m.getSource('trippts');
      src.setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { kind: 'x' }, geometry: { type: 'Point', coordinates: center } }] });
      for (let i = 0; i < 40 && !m.querySourceFeatures('trippts').length; i++) await wait(100);
      out.filled = m.querySourceFeatures('trippts').length;
      src.setData({ type: 'FeatureCollection', features: [] });
      for (let i = 0; i < 40 && m.querySourceFeatures('trippts').length; i++) await wait(100);
      out.emptied = m.querySourceFeatures('trippts').length;
      // Zooming out, before the lines are laid out again: they keep their width, and the map around the
      // old view has its lines too. Counted as the pixels the route layer changes, mid-move and after it.
      const cv = m.getCanvas(), gl = cv.getContext('webgl2') || cv.getContext('webgl');
      const pixels = () => new Promise((r) => { m.once('render', () => { const b = new Uint8Array(cv.width * cv.height * 4); gl.readPixels(0, 0, cv.width, cv.height, gl.RGBA, gl.UNSIGNED_BYTE, b); r(b); }); m.triggerRepaint(); });
      const show = (v) => m.setLayoutProperty('route-ribbons', 'visibility', v);
      const drawn = async (scale) => {
        const on = await pixels(); show('none'); const off = await pixels(); show('visible'); await pixels();
        const n = { near: 0, far: 0 }, W = cv.width, H = cv.height;
        for (let i = 0; i < W * H; i++) {
          if (Math.abs(on[4 * i] - off[4 * i]) + Math.abs(on[4 * i + 1] - off[4 * i + 1]) + Math.abs(on[4 * i + 2] - off[4 * i + 2]) < 60) continue;
          const x = Math.abs((i % W) / W - 0.5), y = Math.abs(Math.floor(i / W) / H - 0.5);
          n[Math.max(x, y) < scale ? 'near' : 'far']++;
        }
        return n;
      };
      m.jumpTo({ center: [-122.355, 47.675], zoom: 13.9 }); await settle(); // single streets: a line's width shows in the count
      for (let i = 0; i < 300 && !(a.drawStats().underVertices > 0); i++) await wait(100);
      out.under = a.drawStats().underVertices;
      const before = a.drawStats().applied, scale = 0.5 * 1.9 / 2 ** 2.4; // (the lines reach 0.45 of a view past its edges)
      m.isMoving = () => true; m.jumpTo({ zoom: 11.5 }); await wait(300);
      out.mid = await drawn(scale); out.midLayouts = a.drawStats().applied - before;
      delete m.isMoving; m.fire('moveend'); await settle(); await wait(300);
      out.end = await drawn(scale);
      // a chosen route is whole as well, though its view was laid out around a part of it
      const far = async (n) => { for (let i = 0; i < 100 && !(a.drawStats().farVertices > 0) === n; i++) await wait(100); return a.drawStats().farVertices; };
      m.jumpTo({ center: [-122.355, 47.675], zoom: 15 }); await settle();
      location.hash = 'route-metro-44'; await wait(1500); await settle();
      m.jumpTo({ center: [-122.355, 47.661], zoom: 15 }); await settle(); out.whole = await far(true);
      m.isMoving = () => true; m.jumpTo({ zoom: 12.6 }); await wait(300); out.route = await drawn(0.5 * 1.9 / 2 ** 2.4); delete m.isMoving; m.fire('moveend'); await settle();
      location.hash = ''; await wait(500); await settle(); out.none = await far(false);
      return out;
    });
    check('empty sources ask for no tiles during a zoom', got.empty.length >= 8 && !got.wasted.length && got.loaded > 0, `${got.empty.length} empty, asking: ${got.wasted.join(', ') || 'none'}`);
    check('an empty source draws once it has something, and clears', got.filled > 0 && got.emptied === 0, `${got.filled}, then ${got.emptied}`);
    check('the glass stops blurring while the map moves', /blur/.test(got.restBlur) && got.moving && got.movingBlur === 'none', got.movingBlur);
    check('and blurs again at rest', !got.after && got.afterBlur === got.restBlur, got.afterBlur);
    check('a single jump leaves the glass alone', !got.blinked);
    check('stop dots are placed once after a zoom in, near the view only', got.sent.length === 1 && got.sent[0].n > 0 && got.sent[0].n < 3000 && got.dots > 0, JSON.stringify(got.sent) + `, ${got.dots} on screen`);
    // (thicker is allowed for: minor lines are drawn slimmer in the wider view's own layout. Before, 0.44 and 0.18)
    const same = (k) => got.mid[k] > 0.6 * got.end[k] && got.mid[k] < 2.6 * got.end[k] && got.end[k] > 500;
    const px = JSON.stringify({ mid: got.mid, end: got.end });
    check('zooming out: the lines keep their width before the new layout', got.midLayouts === 0 && same('near'), px);
    check('zooming out: lines beyond the old view are already there', same('far'), `${px}, ${got.under} points`);
    check('zooming out: a chosen route is drawn to both its ends, and forgotten with it', got.whole > 0 && got.none === 0 && got.route.far > 300, `${got.whole} points, then ${got.none}; ${JSON.stringify(got.route)}`);
    check('no page errors', !errors.length, errors.join(' | '));
  } catch (e) { check('the test ran to its end', false, String(e.message || e)); }
  await browser.close();
  const ok = results.filter(Boolean).length;
  console.log(`${ok}/${results.length} passed`);
  process.exit(ok === results.length ? 0 : 1);
})();
