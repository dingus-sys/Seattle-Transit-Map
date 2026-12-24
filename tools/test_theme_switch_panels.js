// Switching light/dark while a panel page is open redraws it in the new theme: the legend's line
// samples and the layer rows draw their colours in script, so a page drawn in light kept light
// colours on a dark panel until it was reopened (Dec 17). Each page, switched to dark, must match
// the same page opened fresh in dark.
// Usage: SITE=http://127.0.0.1:8765 node tools/test_theme_switch_panels.js
const { loadPlaywright, routeMapLibre } = require('./pw');
const { chromium } = loadPlaywright();
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

const PAGES = ['#legend', '#layers', '#about'];
const swatches = () => [...document.querySelectorAll('#panel [style*="background"], #panel [style*="color:"]')]
  .map((e) => getComputedStyle(e).backgroundColor + '|' + getComputedStyle(e).color);

async function open(browser, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme });
  const page = await ctx.newPage();
  await routeMapLibre(page);
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
  await page.goto(SITE + '/index.html', { waitUntil: 'load' });
  for (let i = 0; i < 120 && !(await page.evaluate(() => !!(window.__atlas && window.__map && window.__map.loaded()))); i++) await page.waitForTimeout(250);
  return page;
}

// switch, then wait for the page to have done it (a busy machine takes longer than a fixed pause)
async function setTheme(page, scheme) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.waitForFunction((d) => document.documentElement.getAttribute('data-dark') === d, scheme === 'dark' ? '1' : '0', { timeout: 60000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 600))));
}

(async () => {
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  let pass = 0, fail = 0;
  const dark = await open(browser, 'dark');
  const light = await open(browser, 'light');
  for (const h of PAGES) {
    await dark.evaluate((x) => { location.hash = x; }, h);
    await light.evaluate((x) => { location.hash = x; }, h);
    await dark.waitForTimeout(1200); await light.waitForTimeout(1200);
    const want = await dark.evaluate(swatches);
    const before = await light.evaluate(swatches);
    await setTheme(light, 'dark');
    const got = await light.evaluate(swatches);
    await setTheme(light, 'light');
    const ok = want.length > 0 && JSON.stringify(got) === JSON.stringify(want);
    const changed = JSON.stringify(before) !== JSON.stringify(want);
    console.log(`${ok ? 'PASS' : 'FAIL'}: ${h} switched to dark matches ${h} opened in dark (${want.length} coloured elements${changed ? ', differ between themes' : ''})`);
    if (!ok) {
      const diff = got.map((g, i) => g !== want[i] ? `  #${i}: ${g} want ${want[i]}` : '').filter(Boolean).slice(0, 4);
      console.log(diff.join('\n') || `  ${got.length} vs ${want.length} elements`);
    }
    ok ? pass++ : fail++;
  }
  // a route left selected under the Layers page (where Appearance is): the page stays when the theme changes
  await light.evaluate(() => { location.hash = 'route-metro-40'; });
  await light.waitForTimeout(800);
  await light.evaluate(() => { document.querySelector('[data-tool="layers"]').click(); });
  await light.waitForTimeout(600);
  const title = () => light.evaluate(() => `${document.querySelector('#panel').dataset.view}, ${document.querySelector('#taskHeadTitle').textContent}`);
  const was = await title();
  await setTheme(light, 'dark');
  const stays = was === await title();
  console.log(`${stays ? 'PASS' : 'FAIL'}: the Layers page stays open over a selected route (${was} -> ${await title()})`);
  stays ? pass++ : fail++;
  await browser.close();
  console.log(`${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
