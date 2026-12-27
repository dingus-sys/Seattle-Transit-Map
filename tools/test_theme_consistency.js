// The page is light or dark as a whole: the panel and controls (CSS) and the map (painted on a
// canvas) always agree. Covers the device setting, a stored choice, a change while the page is
// open or still loading, and Dark Reader, which recolours CSS but cannot recolour the canvas
// (so the page must ask it to stay out: <meta name="darkreader-lock">).
// Usage (site served on :8765): node tools/test_theme_consistency.js
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

const DARK_LAND = '#1c1c1e', LIGHT_LAND = '#f2f2ef';

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  let failed = 0, total = 0;
  const check = (name, ok, info = '') => { total++; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };

  const open = async (scheme, stored) => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: scheme, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    if (stored) await page.addInitScript((v) => localStorage.setItem('kctm:theme', JSON.stringify(v)), stored);
    await routeMapLibre(page);
    await page.goto(SITE + '/index.html', { waitUntil: 'load', timeout: 60000 });
    return { ctx, page };
  };
  const settled = async (page) => {
    await page.waitForFunction(() => document.getElementById('loading').hidden === true && !!window.__map, null, { timeout: 120000 });
    await page.waitForTimeout(500);
  };
  const state = (page) => page.evaluate(() => ({
    land: window.__map.getPaintProperty('land', 'background-color'),
    text: getComputedStyle(document.body).color,
    meta: document.querySelector('meta[name="theme-color"]').content,
  }));
  const whole = async (page, name, want) => {
    const s = await state(page);
    const dark = want === 'dark';
    const lightText = Number(s.text.match(/\d+/)[0]) > 128; // dark theme writes in near-white
    check(`${name}: map is ${want}`, s.land === (dark ? DARK_LAND : LIGHT_LAND), s.land);
    check(`${name}: panel and controls are ${want}`, lightText === dark, s.text);
    check(`${name}: browser bar colour is ${want}`, s.meta === (dark ? '#15171c' : '#f2f2ef'), s.meta);
  };

  try {
    {
      const { ctx, page } = await open('dark');
      await settled(page);
      check('Dark Reader is asked to leave the page alone', await page.evaluate(() => !!document.querySelector('meta[name="darkreader-lock"]')));
      await whole(page, 'dark device', 'dark');
      await page.emulateMedia({ colorScheme: 'light' });
      await page.waitForTimeout(500);
      await whole(page, 'device turns light while open', 'light');
      await ctx.close();
    }
    for (const [scheme, stored] of [['light', ''], ['light', 'dark'], ['dark', 'light']]) {
      const { ctx, page } = await open(scheme, stored);
      await settled(page);
      await whole(page, `${scheme} device${stored ? `, ${stored} chosen` : ''}`, stored || scheme);
      await ctx.close();
    }
    // the device setting flips while the map is still being made (macOS "Auto" appearance, or a
    // tab opened in the background): each delay lands at a different point of the start-up
    for (const delay of [0, 20, 60, 150, 400]) {
      const { ctx, page } = await open('light');
      await page.waitForFunction(() => !!document.querySelector('#map canvas'), null, { timeout: 120000, polling: 'raf' });
      await page.waitForTimeout(delay);
      await page.emulateMedia({ colorScheme: 'dark' });
      await settled(page);
      await whole(page, `device turns dark ${delay} ms into start-up`, 'dark');
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${total - failed}/${total} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
