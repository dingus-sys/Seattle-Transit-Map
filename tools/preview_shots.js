// Before/after screenshots of a change, for sessions whose own machine has no browser: the
// live-check workflow serves this branch's site and main's side by side and runs this on both.
// Usage: SITE=http://127.0.0.1:8765 OUT=dir node tools/preview_shots.js '[["name",[lon,lat],zoom,"#hash"|null,"search text"|null,"setup js"|null],...]'
// (setup js runs in the page before the view opens, e.g. to load made-up service alerts)
const fs = require('fs');
const path = require('path');
const { loadPlaywright } = require('./pw');
const { chromium } = loadPlaywright();
const SITE = process.env.SITE || 'http://127.0.0.1:8765', OUT = process.env.OUT || 'shots';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 });
  await ctx.addInitScript(() => { try { localStorage.clear(); } catch (e) {} });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
  await page.goto(SITE + '/index.html', { waitUntil: 'load' });
  for (let i = 0; i < 240; i++) {
    if (await page.evaluate(() => document.getElementById('loading').hidden === true).catch(() => false)) break;
    await page.waitForTimeout(500);
  }
  for (const [n, c, z, hash, search, setup] of JSON.parse(process.argv[2])) {
    if (setup) await page.evaluate((js) => (0, eval)(js), setup).catch((e) => console.log('setup', n, e.message));
    await page.evaluate((h) => { location.hash = h || ''; }, hash);
    await page.waitForTimeout(hash ? 1800 : 400);
    await page.evaluate(([c, z]) => window.__map.jumpTo({ center: c, zoom: z }), [c, z]);
    if (search) { await page.fill('#q', ''); await page.type('#q', search, { delay: 40 }); await page.waitForTimeout(1200); }
    await page.waitForTimeout(800); await page.evaluate(() => window.__atlas.idle()); await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(OUT, `${n}.png`) });
    if (search) { await page.fill('#q', ''); await page.keyboard.press('Escape'); }
  }
  await browser.close();
})();
