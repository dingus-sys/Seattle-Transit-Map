// Opens every state of the interface (home, search, route, stop, planner, layers, alerts...) at several screen
// sizes, saves a picture of each and measures it: how much map is left, controls on screen, controls too small to
// tap, text under 12 px, words to read, depth of scrolling. Used to compare two versions of the page.
//   node tools/ui_states.js OUT [--site URL] [--sizes 1440x900,390x844] [--states home,route] [--dark] [--jobs 5]
// A fixed clock (2 PM Seattle time, a Tuesday) and no outside network, so two runs show the same thing.
const fs = require('fs'), path = require('path');
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
const OUT = args[0], SITE = opt('site', process.env.SITE || 'http://127.0.0.1:8765');
const SIZES = opt('sizes', '1440x900,1024x768,390x844').split(',').map((s) => s.split('x').map(Number));
const DARK = args.includes('--dark'), ONLY = opt('states', '').split(',').filter(Boolean);
const wait = (p, ms) => p.waitForTimeout(ms);
const click = (p, sel) => p.evaluate((s) => { const el = [...document.querySelectorAll(s)].find((e) => e.offsetParent !== null || e.getClientRects().length); if (el) el.click(); return !!el; }, sel);
const goHash = async (p, h) => { await p.evaluate((x) => { location.hash = x; }, h); await wait(p, 1600); };
const type = async (p, q) => { await p.evaluate(() => document.querySelector('#q').focus()); await p.fill('#q', q); await wait(p, 900); };
const first = async (p, sels) => { for (const s of sels) if (await click(p, s)) return true; return false; };
const plan = async (p) => {
  await first(p, ['#planTripBtn', '[data-open="plan"]']); await wait(p, 500);
  await p.fill('#dirOrig', 'Capitol Hill Station'); await wait(p, 700); await p.keyboard.press('Enter'); await wait(p, 300);
  await p.fill('#dirDest', 'Ballard'); await wait(p, 700); await p.keyboard.press('Enter'); await wait(p, 2200);
};
const STATES = {
  home: async () => {},
  'search-route': (p) => type(p, '545'),
  'search-place': (p) => type(p, 'capitol hill'),
  'search-none': (p) => type(p, 'zzqqxx'),
  route: (p) => goHash(p, 'route-metro-49'),
  'route-link': async (p) => { await type(p, '1 Line'); await click(p, '#results [data-i], #results button, #results [role=option]'); await wait(p, 1700); },
  stop: async (p) => { await type(p, 'Westlake Station'); await click(p, '#results [data-i], #results button, #results [role=option]'); await wait(p, 1500); },
  'plan-empty': async (p) => { await first(p, ['#planTripBtn', '[data-open="plan"]']); await wait(p, 600); },
  'plan-results': plan,
  layers: async (p) => { await first(p, ['#toolLayersBtn', '#layersBtn']); await wait(p, 600); },
  alerts: async (p) => { await first(p, ['#toolAlertsBtn', '#alertsBtn']); await wait(p, 600); },
  legend: async (p) => { if (!await first(p, ['#toolLegendBtn', '#openLegendGuide'])) { await click(p, '#toolLayersBtn'); await wait(p, 300); await click(p, '#ltab-symbols'); } await wait(p, 600); },
  display: async (p) => { await first(p, ['#toolLayersBtn']); await wait(p, 300); await first(p, ['#ltab-display']); await wait(p, 600); },
  near: async (p) => { await first(p, ['#toolNearBtn', '#locateBtn']); await wait(p, 1200); },
  saved: async (p) => { await p.evaluate(() => localStorage.setItem('stm_favs_v2', JSON.stringify({ routes: ['metro-49', 'metro-8', 'metro-a-line'], stops: [], trips: [] }))); await p.reload(); await p.waitForFunction(() => window.__atlas && document.querySelector('.home-view')); await wait(p, 900); await first(p, ['#toolSavedBtn', '[data-f="favs"]']); await wait(p, 600); },
  about: async (p) => { await first(p, ['#toolAboutBtn', '#aboutBtn', '#openAbout']); await wait(p, 600); },
};
const measure = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const x = Math.min(innerWidth - 1, Math.max(0, r.x + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.y + r.height / 2)), t = document.elementFromPoint(x, y); return !!t && (el === t || el.contains(t) || t.contains(el)); };
  const ctl = [...document.querySelectorAll('button,a[href],input,select,[role=button],[role=switch],[tabindex="0"]')].filter((e) => !e.closest('#map') && vis(e));
  const box = (e) => (e.matches('input[type=checkbox]') ? e.closest('label') || e : e).getBoundingClientRect();
  let clear = 0, n = 0;
  for (let x = 5; x < innerWidth; x += 10) for (let y = 5; y < innerHeight; y += 10) { n++; const t = document.elementFromPoint(x, y); if (t && t.closest('#map')) clear++; }
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), sizes = {}; let words = 0, small = 0;
  for (let t; (t = tw.nextNode());) { const s = t.textContent.trim(), e = t.parentElement; if (!s || !e || e.closest('#map,script,style,.sr-only') || !vis(e)) continue; const f = parseFloat(getComputedStyle(e).fontSize), w = s.split(/\s+/).length; words += w; if (f < 12) small += w; sizes[f] = (sizes[f] || 0) + w; }
  const b = document.querySelector('#panelBody');
  return { map: +(clear / n * 100).toFixed(1), controls: ctl.length, under24: ctl.filter((e) => { const r = box(e); return r.width < 24 || r.height < 24; }).length,
    under44: ctl.filter((e) => { const r = box(e); return r.width < 44 || r.height < 44; }).length, words, smallWords: small, fontSizes: Object.keys(sizes).length,
    scroll: b && b.clientHeight ? +(b.scrollHeight / b.clientHeight).toFixed(2) : 0, overflowX: document.documentElement.scrollWidth - innerWidth };
};
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await loadPlaywright().chromium.launch(process.platform === 'darwin' ? { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } : {}), all = {};
  const jobs = SIZES.flatMap(([w, h]) => Object.entries(STATES).filter(([n]) => !ONLY.length || ONLY.includes(n)).map(([name, go]) => [w, h, name, go]));
  const one = async ([w, h, name, go]) => {
    const phone = w < 600 || h < 500;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: phone, isMobile: phone, deviceScaleFactor: 1, colorScheme: DARK ? 'dark' : 'light', serviceWorkers: 'block', timezoneId: 'America/Los_Angeles' });
    const p = await ctx.newPage(), errors = []; p.on('pageerror', (e) => errors.push(e.message));
    await p.clock.setFixedTime(new Date('2026-12-29T22:00:00Z'));
    await routeMapLibre(p);
    const key = `${w}x${h}-${name}${DARK ? '-dark' : ''}`;
    try {
      await p.goto(SITE + '/index.html', { waitUntil: 'load', timeout: 60000 });
      await p.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
      // on a busy machine the lines can come a second after the loading screen goes
      await p.waitForFunction(() => window.__atlas?.lastFeats?.()?.length > 0, null, { timeout: 60000 });
      await wait(p, 900); await go(p); await wait(p, 2500); // the map glides to a route and its vehicles are counted when it stops
      all[key] = { ...(await p.evaluate(measure)), errors: errors.length };
      await p.screenshot({ path: path.join(OUT, key + '.png') });
    } catch (e) { all[key] = { failed: e.message.split('\n')[0] }; }
    console.log(key, JSON.stringify(all[key]));
    await ctx.close();
  };
  // several pages at once: nothing here is a timing, so sharing the processor changes no result
  await Promise.all(Array.from({ length: +opt('jobs', 5) }, async () => { for (let j; (j = jobs.shift());) await one(j); }));
  fs.writeFileSync(path.join(OUT, `measures${DARK ? '-dark' : ''}.json`), JSON.stringify(all, null, 1));
  await browser.close();
})();
