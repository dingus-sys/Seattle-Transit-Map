// Enter on a typed address before its lookup answers: the planner waits and takes the first result;
// a late answer to words since changed picks nothing; an address nobody knows says so. Real browser.
// Usage (site served on :8765): node tools/test_planner_enter.js
const { loadPlaywright, routeMapLibre } = require('./pw');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
    await routeMapLibre(page);
    await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
    await page.route('https://api.pugetsound.onebusaway.org/**', (r) => r.abort());
    const waiting = []; // each lookup answers only when the test says so
    await page.route('https://photon.komoot.io/**', (r) => { waiting.push(r); });
    const asked = (q) => waiting.find((r) => new URL(r.request().url()).searchParams.get('q') === q);
    const answer = async (q, name) => {
      for (let i = 0; i < 100 && !asked(q); i++) await page.waitForTimeout(50);
      const r = asked(q);
      const features = name ? [{ geometry: { coordinates: [-122.31, 47.66] }, properties: { name, city: 'Seattle', osm_key: 'building', osm_value: 'yes' } }] : [];
      await r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ features }) }).catch(() => {});
      await page.waitForTimeout(400);
    };
    const toast = () => page.$eval('#toast', (e) => (e.hidden ? '' : e.textContent));
    const value = () => page.$eval('#dirOrig', (e) => e.value);
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading') && document.getElementById('loading').hidden === true, null, { timeout: 90000 });
    await page.click('#planTripBtn');
    await page.waitForSelector('#dirOrig');
    await page.fill('#dirOrig', '9417 zzqx way');
    await page.keyboard.press('Enter');
    check('Enter before the answer says it is looking', /Locating address/.test(await toast()), await toast());
    await answer('9417 zzqx way', 'Zzqx House');
    check('and takes the first result when it comes', (await value()) === 'Zzqx House', await value());

    await page.fill('#dirOrig', '88 qqvv lane');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await page.focus('#dirOrig');
    await page.keyboard.type('x');
    await answer('88 qqvv lane', 'Qqvv House');
    check('a late answer to words since changed picks nothing', (await value()) === '88 qqvv lanex', await value());

    await page.fill('#dirOrig', '77 wwkk road');
    await page.keyboard.press('Enter');
    await answer('77 wwkk road', null);
    check('an address nobody knows says so', /No places match/.test(await toast()), await toast());
  } finally {
    await browser.close();
  }
  const good = results.filter(Boolean).length;
  console.log(`${good}/${results.length} passed`);
  process.exit(good === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
