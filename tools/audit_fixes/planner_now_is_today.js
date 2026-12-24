// Just before midnight the default "Depart at" is tomorrow; tapping "Now" must mean now, not tomorrow night.
const path = require('path');

(async () => {
  let browser;
  try {
    const pw = require(path.join(process.env.CANDIDATE_ROOT, 'tools', 'pw')).loadPlaywright();
    browser = await pw.chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, timezoneId: 'America/Los_Angeles' });
    if (process.env.MAPLIBRE_JS) await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: process.env.MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
    await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
    await page.route('https://api.pugetsound.onebusaway.org/**', (r) => r.abort());
    await page.clock.setFixedTime(new Date('2026-12-22T23:50:00-08:00'));
    await page.goto(process.env.SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 60000 });
    await page.click('#planTripBtn');
    await page.click('[data-plan-time="depart-at"]');
    await page.waitForSelector('#calMinuteSelect', { state: 'attached' });
    if (await page.$eval('#dirCustomPicker', (e) => e.hidden)) await page.click('#dirTimeTriggerBtn');

    const label = () => page.$eval('#dirTimeDisplay', (e) => e.textContent.replace(/\s+/g, ' ').trim());
    const before = await label();
    if (before !== 'Tomorrow · 12:05 AM') throw new Error('SETUP_FAILURE default time was ' + before);

    await page.click('#dirCustomPicker [data-qtime="now"]');
    const after = await label();
    if (after !== 'Today · 11:50 PM') throw new Error('BUG_REPRODUCED tapping Now at 11:50 PM Tuesday set ' + after);

    // a later date picked first: "Now" still means now
    await page.click('#dirCustomPicker [data-preset-date="2026-12-23"]');
    await page.click('#dirCustomPicker [data-qtime="now"]');
    const again = await label();
    if (again !== 'Today · 11:50 PM') throw new Error('BUG_REPRODUCED tapping Now after picking tomorrow set ' + again);

    // rounding up to the next five minutes crosses midnight into the next day
    await page.clock.setFixedTime(new Date('2026-12-22T23:58:00-08:00'));
    await page.click('#dirCustomPicker [data-qtime="now"]');
    const rolled = await label();
    if (rolled !== 'Tomorrow · 12:00 AM') throw new Error('BUG_REPRODUCED tapping Now at 11:58 PM set ' + rolled);
    console.log('REGRESSION_PASS');
  } catch (e) {
    const m = String(e.message || e);
    console.log(/^(BUG_REPRODUCED|SETUP_FAILURE)/.test(m) ? m : 'SETUP_FAILURE ' + m);
    process.exitCode = 1;
  } finally {
    await browser?.close();
  }
})();
