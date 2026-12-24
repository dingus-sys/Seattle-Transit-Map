// Pictures of a fixed set of places, light and dark, to review how the map looks.
//   SITE=http://127.0.0.1:8765 node tools/look.js                    every place in tools/look_places.json
//   node tools/look.js '[["close-a",[-122.33,47.6],[17.5]]]' dark    chosen places, one theme
// Writes shots/look/<theme>-<name>-<zoom>.png (900x700 at scale 1). Live vehicles are off so pictures repeat.
const fs = require('fs');
const path = require('path');
const { loadPlaywright, resolveMapLibrePath } = require('./pw.js');
const { chromium } = loadPlaywright();
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const OUT = path.join(__dirname, '..', 'shots', 'look');
const places = process.argv[2] ? JSON.parse(process.argv[2])
  : JSON.parse(fs.readFileSync(path.join(__dirname, 'look_places.json'), 'utf8'));
const themes = process.argv[3] ? [process.argv[3]] : ['light', 'dark'];
// the page's default layers, without "live" (vehicles move between runs)
const LAYERS = ['link', 'rail', 'streetcar', 'monorail', 'rapid', 'frequent', 'local', 'water', 'trails', 'dart', 'flex', 'stops', 'pois'];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } } : {});
  let n = 0;
  for (const theme of themes) {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1, colorScheme: theme, serviceWorkers: 'block' });
    await ctx.addInitScript(([layers, theme]) => {
      try { localStorage.clear(); localStorage.setItem('kctm:layers4', JSON.stringify(layers)); localStorage.setItem('kctm:theme', JSON.stringify(theme)); } catch (e) {}
    }, [LAYERS, theme]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('pageerror', e.message));
    const lib = resolveMapLibrePath();
    if (lib) await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: lib, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
    await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
    await page.addStyleTag({ content: '.sheet{display:none!important}' });
    for (const [name, center, zooms] of places) {
      for (const zoom of zooms) {
        await page.evaluate(([c, z]) => window.__map.jumpTo({ center: c, zoom: z }), [center, zoom]);
        await page.waitForTimeout(800);
        await page.evaluate(() => window.__atlas.idle());
        await page.waitForTimeout(2200);
        await page.screenshot({ path: path.join(OUT, `${theme}-${name}-${zoom}.png`) });
        console.log(++n, theme, name, zoom);
      }
    }
    await ctx.close();
  }
  await browser.close();
  console.log('done', n);
})().catch((e) => { console.error(e); process.exit(1); });
