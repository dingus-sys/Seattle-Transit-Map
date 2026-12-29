// How the speed and look tests find the same things on each site. Everything here runs in the page.
const mouse = '__stmMouse';
export const SITES = {
  old: {
    // every layer on, rush hour included: the target is "all layers and live vehicles on"
    setup: `try { localStorage.setItem('kctm:layers4', JSON.stringify(['link','rail','streetcar','monorail','rapid','frequent','local','peak','water','dart','flex','stops','trails','live','pois'])); } catch (e) {}`,
    ready: `!!(window.__atlas && window.__map && __map.loaded && document.querySelector('#loading')?.hidden && !__atlas.drawStats().pending)`,
    useful: `window.__atlas && document.querySelector('#loading').classList.contains('done') && !__atlas.drawStats().pending && __atlas.drawStats().vertices > 0 && __map.areTilesLoaded()`,
    idle: `Promise.race([__atlas.idle().then(() => 1), new Promise((r) => setTimeout(r, 5000, 0))])`,
    vehicles: `__atlas.liveState().vehicles.size`,
    reset: `(() => { document.querySelector('#taskHomeBtn')?.click(); ${mouse}('move', innerWidth - 300, 5); const q = document.querySelector('#q'); q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true })); q.blur(); })()`,
    targets: `(() => { const get = (ls) => __map.queryRenderedFeatures({ layers: ls }).map((f) => __map.project(f.geometry.coordinates)).filter((p) => p.x > 480 && p.x < innerWidth - 140 && p.y > 80 && p.y < innerHeight - 60).filter((p) => document.elementFromPoint(p.x, p.y)?.classList.contains('maplibregl-canvas')).map((p) => ({ x: p.x, y: p.y }));
      const line = []; for (let y = 120; y < innerHeight - 80 && line.length < 10; y += 71) for (let x = 520; x < innerWidth - 160 && line.length < 10; x += 7) { const p = __atlasPick({ x, y }); if (p && JSON.stringify(p) !== 'null') { line.push({ x, y }); break; } }
      return { hover_line: line, hover_vehicle: get(['veh-icon']), open_vehicle: get(['veh-icon']), open_stop: get(['stops', 'stations']) }; })()`,
    act: {
      hover_line: `(x, y) => __stmUntil(() => ${mouse}('move', x, y), () => { const s = __atlas.hoverState(); return s.v.some((v) => v > .1) || !document.querySelector('#tip').hidden; })`,
      hover_vehicle: `(x, y) => __stmUntil(() => ${mouse}('move', x, y), () => !document.querySelector('#tip').hidden)`,
      open_vehicle: `(x, y) => { const h = document.querySelector('#panelBody').innerHTML, had = !!document.querySelector('.maplibregl-popup'); return __stmUntil(() => ${mouse}('click', x, y), () => document.querySelector('#panelBody').innerHTML !== h || (!had && !!document.querySelector('.maplibregl-popup'))); }`,
      open_stop: `(x, y) => { const h = document.querySelector('#panelBody').innerHTML; return __stmUntil(() => ${mouse}('click', x, y), () => document.querySelector('#panelBody').innerHTML !== h); }`,
      type: `() => { const q = document.querySelector('#q'); q.focus(); return __stmUntil(() => { q.value = '4'; q.dispatchEvent(new Event('input', { bubbles: true })); }, () => { const r = document.querySelector('#results'); return !r.hidden && r.children.length > 0; }); }`,
    },
    layers: ['link', 'frequent', 'trails'],
    toggle: `(l) => new Promise((done) => { const b = document.querySelector('.key-item[data-f="' + l + '"]'); if (!b) return done(null);
      const t0 = performance.now(); let last = t0, changed = 0, gap = 0, sig = '', still = 0;
      const now = () => { const s = __atlas.drawStats(), d = __atlas.netDim() * __atlas.hoverDim().v; return [s.vertices, s.applied, s.pending, d, __atlas.lastBikes()?.features?.length].join(); };
      sig = now(); b.click();
      const f = () => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; const s = now(); if (s !== sig) { sig = s; changed = t - t0; still = 0; } else still++;
        if ((changed && still > 40) || t - t0 > 4000) done(changed ? { settled: changed, gap } : null); else requestAnimationFrame(f); };
      requestAnimationFrame(f); })`,
  },
  new: {
    // bikes and landmarks on too, so every layer is on; open with ?now=2026-12-29T17:10:00-08:00 for a rush hour's vehicles at any time of day
    setup: `try { localStorage.setItem('stm_v2', JSON.stringify({ hidden: [], bikes: true, landmarks: true })); } catch (e) {} Object.defineProperty(window, '__map', { configurable: true, get: () => window.app && window.app.map });`,
    ready: `!!(window.app && app.ready && app.desk && app.map.loaded() && !app.rail.busy)`,
    useful: `window.app && app.drawn && app.vehicles && app.rail.next && app.map.areTilesLoaded()`,
    idle: `new Promise((r) => { const t0 = performance.now(), f = () => ((app.map.areTilesLoaded() && !app.rail.busy) || performance.now() - t0 > 5000 ? r(1) : requestAnimationFrame(f)); f(); })`,
    vehicles: `app.vehicles.list.size`,
    // opening may move the map to show what was opened: back to where the targets were found
    reset: `(() => { app.desk.close(); app.desk.shut(); app.desk.q.blur(); app.map.jumpTo({ center: [-122.3365, 47.6085], zoom: 15.5 }); ${mouse}('move', innerWidth - 300, 5); app.desk.point(null); })()`,
    targets: `(() => { const free = (p) => p.x > 480 && p.x < innerWidth - 140 && p.y > 80 && p.y < innerHeight - 120 && document.elementFromPoint(p.x, p.y)?.closest('#map'), at = (p) => app.desk.at(p) || {};
      const line = []; for (let y = 120; y < innerHeight - 130 && line.length < 10; y += 47) for (let x = 520; x < innerWidth - 160; x += 7) { const h = at({ x, y }); if ((h.t === 'line' || h.t === 'street') && free({ x, y })) { line.push({ x, y }); break; } }
      const cars = app.vehicles.shown.map((s) => ({ x: s.sx, y: s.sy })).filter((p) => free(p) && at(p).t === 'vehicle'), stops = app.spots.inView(400).map((s) => app.map.project(s.pos)).map((p) => ({ x: p.x, y: p.y })).filter((p) => free(p) && /stop|place/.test(at(p).t)); return { hover_line: line, hover_vehicle: cars, open_vehicle: cars, open_stop: stops }; })()`,
    act: {
      hover_line: `(x, y) => __stmUntil(() => ${mouse}('move', x, y), () => app.rail.picked.length > 0 || !document.querySelector('#tip').hidden)`,
      hover_vehicle: `(x, y) => __stmUntil(() => ${mouse}('move', x, y), () => !document.querySelector('#tip').hidden)`,
      // vehicles drive on while the test runs: the one nearest to where it was found
      open_vehicle: `(x, y) => { const v = app.vehicles.shown.map((s) => [Math.hypot(s.sx - x, s.sy - y), s]).sort((a, b) => a[0] - b[0])[0][1]; return __stmUntil(() => ${mouse}('click', v.sx, v.sy), () => !document.querySelector('#card').hidden && document.querySelector('#card h1')); }`,
      open_stop: `(x, y) => __stmUntil(() => ${mouse}('click', x, y), () => !document.querySelector('#card').hidden && document.querySelector('#card h1'))`,
      type: `() => { const q = document.querySelector('#q'); q.focus(); return __stmUntil(() => { q.value = '4'; q.dispatchEvent(new Event('input', { bubbles: true })); }, () => { const r = document.querySelector('#hits'); return !r.hidden && r.querySelectorAll('em').length > 1; }); }`,
    },
    layers: ['link', 'frequent', 'trails'],
    toggle: `(l) => new Promise((done) => { const t0 = performance.now(); let last = t0, changed = 0, gap = 0, sig = '', still = 0;
      const now = () => [app.rail.progress() < 1 ? performance.now() : 1, app.rail.busy ? 1 : 0, app.hidden.size].join(); sig = now(); l === 'trails' ? app.toggle('bikes') : app.toggle('kinds', l === 'link' ? ['link1', 'link2', 'linkT'] : ['frequent']);
      const f = () => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; const s = now(); if (s !== sig) { sig = s; changed = t - t0; still = 0; } else still++; if ((changed && still > 40) || t - t0 > 4000) done(changed ? { settled: changed, gap } : null); else requestAnimationFrame(f); }; requestAnimationFrame(f); })`,
  },
};
