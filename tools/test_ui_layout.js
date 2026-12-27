// Layout and accessibility across phone, tablet and desktop sizes (320 to 1440 px wide): nothing
// runs off the side of the screen, no control sits inside another, every button has a name, the
// bike key's filter pills and the date picker fit, and a route's timetable fits its card.
// The narrowest and widest sizes run twice, the second time in a wide fallback font (Verdana or
// DejaVu Sans), because Linux and Windows draw the page wider than a Mac does.
// Usage (site served on :8765): node tools/test_ui_layout.js
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const VIEWPORTS = [[320, 568], [375, 667], [390, 844], [667, 375], [768, 360], [844, 390], [768, 1024], [1440, 900], [320, 568, 'wide'], [1440, 900, 'wide']];
const WIDE_FONT = '*{font-family:Verdana,"DejaVu Sans",sans-serif !important}';

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  const measure = (page) => page.evaluate(() => {
    const vis = (el) => { if (!el || el.hidden) return false; const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    const nested = document.querySelectorAll('[role="button"] button, [role="button"] input, [role="button"] a, button button, button a, button input, a button').length;
    const unnamed = [...document.querySelectorAll('button,[role="button"]')].filter(vis)
      .filter((el) => !el.textContent.trim() && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.getAttribute('title'))
      .map((el) => el.id || el.className);
    return { overflow: document.documentElement.scrollWidth - innerWidth, nested, unnamed };
  });
  try {
    for (const [w, h, font] of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      if (font) await page.addInitScript((css) => document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); }), WIDE_FONT);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await routeMapLibre(page);
      await page.goto(SITE + '/index.html', { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
      await page.waitForTimeout(400);
      const home = await measure(page);
      check(`${w}x${h}${font ? " wide font" : ""} home: nothing runs off the screen`, home.overflow <= 1, `${home.overflow} px`);
      check(`${w}x${h}${font ? " wide font" : ""} home: no control inside another`, home.nested === 0, String(home.nested));
      check(`${w}x${h}${font ? " wide font" : ""} home: every visible button has a name`, !home.unnamed.length, home.unnamed.slice(0, 4).join(', '));
      {
        await page.click('#toolLayersBtn');
        const pills = await page.evaluate(() => { const el = document.querySelector('.bike-filter-pills'); return el ? el.scrollWidth - el.clientWidth : null; });
        check(`${w}x${h}${font ? " wide font" : ""} bike key's filter pills fit`, pills !== null && pills <= 1, String(pills));
        await page.click('#back');
        await page.waitForTimeout(350);
      }
      // the trip planner and its date picker
      await page.evaluate(() => { const g = document.querySelector('#grabber'); if (g && document.querySelector('#panel').classList.contains('at-peek')) g.click(); });
      await page.waitForTimeout(450);
      await page.click('#planTripBtn');
      await page.waitForTimeout(350);
      const plan = await measure(page);
      check(`${w}x${h}${font ? " wide font" : ""} planner: nothing runs off the screen`, plan.overflow <= 1, `${plan.overflow} px`);
      check(`${w}x${h}${font ? " wide font" : ""} planner: no control inside another`, plan.nested === 0, String(plan.nested));
      if (w === 320 || w === 1440) {
        await page.click('#dirTime button[data-plan-time="depart-at"]');
        await page.waitForTimeout(200);
        await page.click('#dirTimeTriggerBtn');
        await page.waitForTimeout(300);
        const pk = await page.evaluate(() => {
          const p = document.querySelector('#dirCustomPicker'), pr = document.querySelector('.cal-presets');
          const r = p && p.getBoundingClientRect();
          return r && r.width > 0 ? { left: r.left, right: r.right, presets: pr ? pr.scrollWidth - pr.clientWidth : null } : null;
        });
        check(`${w}x${h}${font ? " wide font" : ""} date picker fits the screen`, pk && pk.left >= 0 && pk.right <= w, JSON.stringify(pk));
        check(`${w}x${h}${font ? " wide font" : ""} date picker's quick picks fit`, pk && pk.presets !== null && pk.presets <= 1, pk && String(pk.presets));
      }
      check(`${w}x${h}${font ? " wide font" : ""} no page errors`, errors.length === 0, errors.slice(0, 2).join(' | '));
      await ctx.close();
    }
    // a route's timetable ("Schedule at a glance") fits its card on a phone
    for (const [w, h, font] of [[320, 568], [375, 667], [320, 568, 'wide']]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      if (font) await page.addInitScript((css) => document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); }), WIDE_FONT);
      await routeMapLibre(page);
      await page.goto(SITE + '/index.html#route-metro-7', { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
      await page.waitForFunction(() => document.querySelector('.route-schedule-details, table.sched'), null, { timeout: 30000 }).catch(() => {});
      await page.evaluate(() => { const d = document.querySelector('details.route-schedule-details'); if (d && !d.open) d.open = true; });
      await page.waitForTimeout(100);
      const t = await page.evaluate(() => [...document.querySelectorAll('table.sched')].map((x) => x.scrollWidth - x.parentElement.clientWidth));
      check(`${w}x${h}${font ? " wide font" : ""} a route's timetable fits its card`, t.length > 0 && t.every((d) => d <= 1), `${t.length} tables, overflow ${JSON.stringify(t)}`);
      await ctx.close();
    }
  } catch (e) {
    check('test ran', false, e.message);
  } finally {
    await browser.close();
  }
  const ok = results.filter(Boolean).length;
  console.log(`${ok}/${results.length} passed`);
  process.exit(ok === results.length ? 0 : 1);
})();
