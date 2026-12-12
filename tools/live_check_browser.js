// Opens the PUBLISHED site in Chromium drawing with software WebGL (SwiftShader) at a laptop and a
// phone size, waits for the map and the live vehicles, saves a screenshot of each and writes what
// the page received (vehicles per agency, ferry and highway reports) to <outdir>/browser.json.
// Usage: node tools/live_check_browser.js https://dingus-sys.github.io/Seattle-Transit-Map/ live-check
const fs = require('fs');
const path = require('path');
const { loadPlaywright } = require('./pw');
const { chromium } = loadPlaywright();
const URL0 = process.argv[2], OUT = process.argv[3] || 'live-check';
const SIZES = [
  { name: 'laptop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
];
const VIEWS = [['region', null], ['downtown', [-122.3365, 47.6085, 14.5]]];
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const report = { url: URL0, checked_utc: new Date().toISOString(), sizes: [] };
  for (const s of SIZES) {
    const ctx = await browser.newContext({ viewport: s.viewport, deviceScaleFactor: s.deviceScaleFactor, isMobile: !!s.isMobile, hasTouch: !!s.hasTouch });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });
    const t0 = Date.now();
    await page.goto(URL0 + '?v=' + Date.now(), { waitUntil: 'load', timeout: 120000 });
    let ready = false;
    for (let i = 0; i < 360 && !ready; i++) {
      ready = await page.evaluate(() => { const l = document.getElementById('loading'); return !!(l && l.hidden && window.__atlas); }).catch(() => false);
      if (!ready) await page.waitForTimeout(500);
    }
    const row = { size: s.name, viewport: s.viewport, ready, ready_ms: Date.now() - t0, shots: [] };
    if (ready) {
      await page.evaluate(() => window.__atlas.idle && window.__atlas.idle()).catch(() => {});
      // let two or three polling rounds of live data come in
      let live = null;
      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(5000);
        live = await page.evaluate(() => {
          const L = window.__atlas.liveState(), c = {};
          for (const v of L.vehicles.values()) c[v.agency] = (c[v.agency] || 0) + 1;
          const w = window.__atlas.wsfState ? window.__atlas.wsfState() : null;
          const a = window.__atlas.alerts ? window.__atlas.alerts() : null;
          return { vehicles: c, total: L.vehicles.size, last_poll_age_s: L.last ? Math.round((Date.now() - L.last) / 1000) : null,
            rate_limit_pause: L.pauseUntil > Date.now(),
            wsf: w ? Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v && typeof v === 'object' ? (v.size ?? (Array.isArray(v) ? v.length : Object.keys(v).length)) : v])) : null,
            alerts: a ? (a.size ?? (Array.isArray(a) ? a.length : Object.keys(a).length)) : null };
        }).catch((e) => ({ error: String(e).slice(0, 200) }));
        if (live && live.total > 200 && i >= 3) break;
      }
      row.live = live;
      for (const [name, v] of VIEWS) {
        if (v) {
          await page.evaluate((v) => window.__map.jumpTo({ center: [v[0], v[1]], zoom: v[2] }), v);
          await page.waitForTimeout(1500);
          await page.evaluate(() => window.__atlas.idle && window.__atlas.idle()).catch(() => {});
          await page.waitForTimeout(3000);
        }
        const file = `${s.name}-${name}.png`;
        await page.screenshot({ path: path.join(OUT, file) });
        row.shots.push(file);
      }
      row.webgl = await page.evaluate(() => { const g = window.__map.getCanvas().getContext('webgl2') || window.__map.getCanvas().getContext('webgl');
        const d = g && g.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : (g ? 'webgl' : 'none'); }).catch(() => 'unknown');
    } else {
      await page.screenshot({ path: path.join(OUT, `${s.name}-not-ready.png`) });
    }
    row.errors = errors.slice(0, 20);
    report.sizes.push(row);
    console.log(JSON.stringify(row));
    await ctx.close();
  }
  fs.writeFileSync(path.join(OUT, 'browser.json'), JSON.stringify(report, null, 1));
  await browser.close();
})();
