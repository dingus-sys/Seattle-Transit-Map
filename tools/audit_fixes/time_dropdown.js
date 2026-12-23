// The planner's time dropdowns must show the chosen time, and changing only the hour must keep the minutes.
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
    // Freeze the clock at 10:43 Seattle time, so the default "Depart at" (now + 15 min) is 10:58.
    await page.clock.setFixedTime(new Date('2026-12-22T10:43:00-08:00'));
    await page.goto(process.env.SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 60000 });
    await page.click('#planTripBtn');
    await page.click('[data-plan-time="depart-at"]');
    await page.waitForSelector('#calMinuteSelect', { state: 'attached' });
    if (await page.$eval('#dirCustomPicker', (e) => e.hidden)) await page.click('#dirTimeTriggerBtn');

    const read = () => page.evaluate(() => ({
      label: document.getElementById('dirTimeDisplay').textContent.replace(/\s+/g, ' '),
      hour: document.getElementById('calHourSelect').value,
      minute: document.getElementById('calMinuteSelect').value,
    }));
    const before = await read();
    if (!before.label.includes('10:58')) throw new Error('SETUP_FAILURE default time was ' + before.label);
    if (before.hour !== '10' || before.minute !== '58') {
      throw new Error(`BUG_REPRODUCED label says ${before.label} but dropdowns show ${before.hour}:${before.minute.padStart(2, '0')}`);
    }
    // the rider changes only the hour
    await page.selectOption('#calHourSelect', '11');
    const after = await read();
    if (!after.label.includes('11:58')) throw new Error('BUG_REPRODUCED changing only the hour gave ' + after.label);
    console.log('REGRESSION_PASS');
  } catch (e) {
    const m = String(e.message || e);
    console.log(/^(BUG_REPRODUCED|SETUP_FAILURE)/.test(m) ? m : 'SETUP_FAILURE ' + m);
    process.exitCode = 1;
  } finally {
    await browser?.close();
  }
})();
