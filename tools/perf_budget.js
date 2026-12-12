// Performance budgets for the map, measured in a real browser and checked against
// tools/perf_budgets.json (rules in tools/perf_eval.js, tested by tools/test_perf_eval.js).
//
// What it measures, with the bundled tiles and no live feeds (so every run sees the same input):
//   load     cold and warm time to a usable map, JS and data bytes, requests, duplicate downloads,
//            long tasks on the main thread while loading
//   views    regional overview, dense downtown, I-90 and the bridges, Bellevue, Tacoma, the bike
//            network: worker layout time (median of 9), mesh vertices and batches, and three pans:
//            p95 frame gap (median of the three) and worst gap, source replacements and layout
//            requests while moving (the most of the three), time until the map has settled (median)
//   mobile   a 390 x 844 phone at 3x pixel ratio: ready time, vertices, three pans (median p95 frame)
//   repeat   20 zoom in/out cycles: JS heap growth, layout requests per cycle
//   fallback the map without the worker (?noworker) and without the mesh (?noribbons) still draws;
//            after the WebGL context is lost and restored the mesh draws again
// Results go to ci-logs/performance/perf.json. Timings on a shared CI runner are noisy, so each is
// a median of several samples and has its own hard limit; the device targets in the budget file are
// shown beside them and are not gated.
//   node tools/perf_budget.js                  # measure and gate
//   PERF_BUDGET_SCALE=0.5 node tools/perf_budget.js   # halve every limit: must fail (guard check)
const fs = require('fs');
const path = require('path');
const { loadPlaywright, routeMapLibre } = require('./pw');
const { evaluate, format, median, percentile } = require('./perf_eval');
const { chromium } = loadPlaywright();
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const OUT = path.join('ci-logs', 'performance');
fs.mkdirSync(OUT, { recursive: true });
const BUDGETS = JSON.parse(fs.readFileSync(path.join(__dirname, 'perf_budgets.json'), 'utf8'));
const ALL_LAYERS = ['link', 'rail', 'streetcar', 'monorail', 'rapid', 'frequent', 'local', 'peak', 'water', 'dart', 'flex', 'stops'];
const VIEWS = {
  regional: { center: [-122.33, 47.45], zoom: 9 },
  downtown: { center: [-122.3365, 47.6085], zoom: 15.5 },
  i90: { center: [-122.25, 47.59], zoom: 13 },
  bellevue: { center: [-122.2, 47.615], zoom: 14.5 },
  tacoma: { center: [-122.44, 47.25], zoom: 13 },
  bikes: { center: [-122.32, 47.66], zoom: 14, layers: [...ALL_LAYERS, 'trails'] },
};

async function open(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 820 }, deviceScaleFactor: opts.dpr || 1, ...(opts.mobile ? { isMobile: true, hasTouch: true } : {}) });
  const layers = opts.layers || ALL_LAYERS;
  await ctx.addInitScript((layers) => {
    try { if (!sessionStorage.getItem('perf-init')) { localStorage.clear(); localStorage.setItem('kctm:layers2', JSON.stringify(layers)); sessionStorage.setItem('perf-init', '1'); } } catch (e) {}
    window.__longTasks = [];
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longTasks.push(e.duration); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
  }, layers);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await routeMapLibre(page);
  const net = { bytes: { js: 0, data: 0, other: 0 }, requests: 0, urls: new Map() };
  page.on('requestfinished', async (req) => {
    try {
      const s = await req.sizes();
      const u = req.url().split('#')[0];
      const kind = /\.m?js(\?|$)/.test(u) ? 'js' : /\/data\/|\.json(\?|$)|\.pbf(\?|$)/.test(u) ? 'data' : 'other';
      net.bytes[kind] += s.responseBodySize + s.responseHeadersSize;
      net.requests++;
      // a download is bytes over the wire: a copy the browser already had (the worker starting
      // from geom.js the page just loaded, a 304) is no second download
      if (s.responseBodySize > 0 && !(await req.response())?.fromServiceWorker()) net.urls.set(u, (net.urls.get(u) || 0) + 1);
    } catch (e) {}
  });
  return { ctx, page, net, errors };
}

async function ready(page, url) {
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.idle, null, { timeout: 120000 });
  await page.evaluate(() => window.__atlas.idle());
  return Date.now() - t0;
}

// one layout in the worker, three times; and a pan, with frame gaps and work done while moving
const VIEW_PROBE = async ({ view, dx }) => {
  const m = window.__map, a = window.__atlas, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  m.jumpTo({ center: view.center, zoom: view.zoom });
  await a.idle(); await wait(300);
  const ws = [];
  for (let i = 0; i < 3; i++) { a.rebuild(); await a.idle(); ws.push(a.lastBuildMs()); }
  const ds = a.drawStats();
  const source = m.getSource('net'), nativeData = source.setData;
  let updates = 0, movingUpdates = 0;
  source.setData = function (...x) { updates++; return nativeData.apply(this, x); };
  const req0 = ds.requested;
  let movingRequests = 0;
  const onMove = () => { movingUpdates = Math.max(movingUpdates, updates); movingRequests = Math.max(movingRequests, a.drawStats().requested - req0); };
  const gaps = []; let prev = performance.now(), done = false;
  const frame = (now) => { gaps.push(now - prev); prev = now; if (!done) requestAnimationFrame(frame); };
  const begin = performance.now();
  m.on('move', onMove); requestAnimationFrame(frame);
  await new Promise((r) => { m.once('moveend', r); m.panBy([dx, -dx / 3], { duration: 700 }); });
  done = true; m.off('move', onMove);
  await a.idle();
  const settle = performance.now() - begin;
  source.setData = nativeData;
  return { worker: ws, vertices: ds.vertices || 0, batches: ds.batches || 0, renderer: ds.renderer, gaps: gaps.slice(1), settle, movingUpdates, movingRequests, feats: a.lastFeats().length };
};

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const results = { load: {}, views: {}, mobile: {}, repeat: {}, fallback: {}, env: {} };
  try {
    // ---- cold and warm load
    const colds = [], warms = [];
    let first = null;
    for (let i = 0; i < 3; i++) {
      const s = await open(browser);
      colds.push(await ready(s.page, SITE + '/index.html'));
      if (i === 0) {
        first = s;
        results.load.js_kb = s.net.bytes.js / 1024;
        results.load.data_kb = s.net.bytes.data / 1024;
        results.load.requests = s.net.requests;
        results.load.duplicate_downloads = [...s.net.urls.values()].filter((n) => n > 1).length;
        results.load.duplicate_urls = [...s.net.urls.entries()].filter(([, n]) => n > 1).map(([u]) => u);
        const lt = await s.page.evaluate(() => window.__longTasks.slice());
        results.load.long_task_total_ms = lt.reduce((a, b) => a + b, 0);
        results.load.long_task_max_ms = Math.max(0, ...lt);
        results.env.renderer = await s.page.evaluate(() => { const gl = window.__map.painter?.context?.gl || window.__map.getCanvas().getContext('webgl2'); const d = gl?.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
      }
      warms.push(await ready(s.page, SITE + '/index.html'));
      if (i) await s.ctx.close();
    }
    results.load.cold_ready_ms = median(colds);
    results.load.warm_ready_ms = median(warms);
    results.load.samples = { cold: colds, warm: warms };

    // ---- views
    const page = first.page;
    for (const [name, view] of Object.entries(VIEWS)) {
      let p = page, s = null;
      if (view.layers) { s = await open(browser, { layers: view.layers }); p = s.page; await ready(p, SITE + '/index.html'); }
      // three probes, panning there and back: one busy moment on a shared runner doubled the bike
      // view's layout time and swallowed its whole pan in one frame (Dec 12, 327 ms and no pan
      // measured, where the same commit had measured 169 and 183 ms), so each figure is the median
      // of the three probes (layout: of all nine builds) and the work done while moving the worst
      const rs = [];
      for (const dx of [420, -420, 420]) rs.push(await p.evaluate(VIEW_PROBE, { view, dx }));
      const r = rs[0], allGaps = rs.flatMap((x) => x.gaps);
      results.views[name] = {
        worker_ms: median(rs.flatMap((x) => x.worker)), vertices: r.vertices, batches: r.batches, features: r.feats,
        pan_p95_frame_ms: median(rs.map((x) => percentile(x.gaps, 0.95))),
        pan_p95_each_ms: rs.map((x) => Math.round(percentile(x.gaps, 0.95) ?? -1)),
        pan_max_frame_ms: allGaps.length ? Math.max(...allGaps) : null, pan_frames: rs.map((x) => x.gaps.length),
        pan_source_replacements: Math.max(...rs.map((x) => x.movingUpdates)),
        pan_layout_requests: Math.max(...rs.map((x) => x.movingRequests)),
        settle_ms: median(rs.map((x) => x.settle)), renderer: r.renderer,
      };
      await p.screenshot({ path: path.join(OUT, `view-${name}.png`) });
      if (s) await s.ctx.close();
    }

    // ---- repeated interaction: memory and work per cycle
    const cdp = await page.context().newCDPSession(page);
    const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576; };
    await page.evaluate(async () => { window.__map.jumpTo({ center: [-122.3365, 47.6085], zoom: 13 }); await window.__atlas.idle(); });
    const h0 = await heap();
    const reqs = await page.evaluate(async () => {
      const m = window.__map, a = window.__atlas, r0 = a.drawStats().requested;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => { m.once('moveend', r); m.easeTo({ zoom: i % 2 ? 13 : 15, duration: 150 }); });
        await a.idle();
      }
      return a.drawStats().requested - r0;
    });
    results.repeat.heap_growth_mb = (await heap()) - h0;
    results.repeat.layout_requests_per_cycle = reqs / 20;

    // ---- mobile, high pixel ratio
    {
      const s = await open(browser, { viewport: { width: 390, height: 844 }, dpr: 3, mobile: true });
      results.mobile.ready_ms = await ready(s.page, SITE + '/index.html');
      // three pans, back and forth: a 700 ms pan on a software-drawn 3x screen is only 20-40
      // frames, so one pan's p95 is its slowest frame or two and a busy shared runner moved it
      // from 467 to 683 ms with nothing changed (Dec 12); the median of three pans is the pan
      const pans = [];
      for (const dx of [200, -200, 200]) pans.push(await s.page.evaluate(VIEW_PROBE, { view: VIEWS.downtown, dx }));
      const r = pans[0];
      Object.assign(results.mobile, { worker_ms: median(r.worker), vertices: r.vertices,
        pan_p95_frame_ms: median(pans.map((x) => percentile(x.gaps, 0.95))),
        pan_p95_each_ms: pans.map((x) => Math.round(percentile(x.gaps, 0.95))),
        pan_source_replacements: Math.max(...pans.map((x) => x.movingUpdates)) });
      await s.page.screenshot({ path: path.join(OUT, 'mobile-downtown.png') });
      await s.ctx.close();
    }

    // ---- fallbacks and context recovery
    for (const [key, q] of [['noworker', '?noworker'], ['noribbons', '?noribbons']]) {
      const s = await open(browser);
      const ms = await ready(s.page, SITE + '/index.html' + q).catch(() => null);
      const feats = ms ? await s.page.evaluate(() => window.__atlas.lastFeats().length) : 0;
      results.fallback[`${key}_draws`] = ms && feats > 0 && !s.errors.length ? 1 : 0;
      results.fallback[`${key}_ready_ms`] = ms;
      await s.ctx.close();
    }
    results.fallback.context_restored = await page.evaluate(async () => {
      const m = window.__map, gl = m.painter?.context?.gl, ext = gl?.getExtension('WEBGL_lose_context');
      if (!ext) return null;
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 500));
      ext.restoreContext();
      await new Promise((r) => setTimeout(r, 1500));
      m.triggerRepaint(); window.__atlas.rebuild(); await window.__atlas.idle();
      await new Promise((r) => setTimeout(r, 500));
      const ds = window.__atlas.drawStats();
      return !gl.isContextLost() && ds.vertices > 0 ? 1 : 0;
    });
    await page.screenshot({ path: path.join(OUT, 'after-context-restore.png') });
    results.load.page_errors = first.errors.length;
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify(results, null, 1));
  const scale = +(process.env.PERF_BUDGET_SCALE || 1);
  const report = evaluate(results, BUDGETS, scale);
  console.log('renderer:', results.env.renderer);
  console.log(format(report));
  if (results.load.duplicate_urls?.length) console.log('downloaded twice:', results.load.duplicate_urls.join(', '));
  console.log(report.ok ? 'PASS: performance budgets' : 'FAIL: performance budgets');
  process.exit(report.ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
