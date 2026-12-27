// A platform closure leaves the other platform's timetable and predictions on the station page.
const fs = require('fs');
const path = require('path');
const SITE = process.env.SITE;
const ROOT = process.env.CANDIDATE_ROOT;
const STATION = 'westlake-st-c03', SOUTH = 'st-1108', NORTH = 'st-1121';
const NOW = Date.parse('2026-12-23T14:00:00-08:00');
class Bug extends Error {}
const expect = (ok, message) => { if (!ok) throw new Bug(message); };

(async () => {
  const { loadPlaywright, routeMapLibre } = require(path.join(ROOT, 'tools', 'pw.js'));
  const browser = await loadPlaywright().chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block',
      geolocation: { latitude: 47.611572, longitude: -122.33672 }, permissions: ['geolocation'] });
    await page.clock.setFixedTime(NOW);
    await routeMapLibre(page);
    await page.addInitScript(() => {
      Object.defineProperty(window, 'ATLAS_LIVE', { get: () => ({
        key: 'fixture', deps: location.origin + '/fixture-deps', stopAgency: { st: 40 }, agencies: [], feeds: [],
      }), set() {} });
    });
    let predictions = false;
    await page.route('**/fixture-deps/**', (request) => {
      if (!predictions) return request.fulfill({ status: 503 });
      const northbound = request.request().url().includes('40_1121.json');
      const at = NOW + (northbound ? 2 : 1) * 60000;
      return request.fulfill({ json: { code: 200, currentTime: NOW, data: { entry: { arrivalsAndDepartures: [{
        tripId: northbound ? 'north' : 'south', routeId: '40_100479',
        tripHeadsign: northbound ? 'Lynnwood City Center' : 'Federal Way Downtown',
        scheduledDepartureTime: at, predictedDepartureTime: at, lastUpdateTime: NOW, predicted: true,
      }] } } } });
    });
    await page.goto(SITE + '/index.html');
    await page.waitForFunction(() => document.querySelector('#loading')?.hidden && window.__atlas?.sched(), null, { timeout: 60000 });

    const render = async (closed) => {
      await page.evaluate(() => { location.hash = ''; });
      await page.locator('.stop-hero').waitFor({ state: 'detached' });
      await page.evaluate(({ station, closed }) => {
        const A = window.__atlas, T = A.alertTools;
        T.load(T.readAlerts('40', closed.map((stop) => ({ id: stop, periods: [], ents: [{ stop: stop.replace(/^st-/, '') }],
          effect: 1, header: `Stop #${stop.slice(3)} at Westlake closed`, desc: '' })), Date.now() / 1000));
        A.depCache().byStop.clear();
        location.hash = 'station-' + station;
      }, { station: STATION, closed });
      await page.locator('#stopPanelDeps .sc-row, #stopPanelDeps .sc-closed-note').first().waitFor();
      await page.waitForFunction(() => window.__atlas.depCache().inflight.size === 0);
      return page.evaluate(({ station, south, north }) => {
        const T = window.__atlas.alertTools;
        return {
          states: [station, south, north].map((id) => T.stopState(id)),
          banner: !!document.querySelector('.stop-susp-banner'),
          alert: document.querySelector('#stopAlerts')?.textContent || '',
          rows: Array.from(document.querySelectorAll('#stopPanelDeps [data-route]'), (row) => row.getAttribute('aria-label')),
        };
      }, { station: STATION, south: SOUTH, north: NORTH });
    };
    const northbound = (row) => /Lynnwood City Center/i.test(row);
    const baseline = await render([]);
    if (!baseline.rows.some(northbound) || baseline.rows.every(northbound)) throw new Error(`Need trains in both directions: ${baseline.rows.join(' | ')}`);
    const partial = await render([SOUTH]);
    if (process.env.WESTLAKE_SCREENSHOT) {
      fs.mkdirSync(path.join(ROOT, 'shots'), { recursive: true });
      await page.screenshot({ path: path.join(ROOT, 'shots', partial.banner ? 'westlake-before.png' : 'westlake-after.png') });
    }
    expect(partial.rows.length > 0, 'closing only the southbound platform hid every Westlake departure');
    expect(partial.states.join('|') === '|closed|' && !partial.banner, `partial closure marked the station or the open platform closed: ${partial.states.join('|')}`);
    expect(partial.rows.every(northbound), `southbound timetable departures remain: ${partial.rows.join(' | ')}`);
    expect(partial.alert.includes('Stop #1108 at Westlake closed'), 'the platform closure is missing from Service alerts');

    predictions = true;
    const live = await render([SOUTH]);
    expect(live.rows.every(northbound) && live.rows.some((row) => /Live/i.test(row)), `the open platform did not keep its live departures: ${live.rows.join(' | ')}`);
    const full = await render([SOUTH, NORTH]);
    expect(full.states[0] === 'closed' && full.banner && !full.rows.length, 'closing both platforms did not close the station');

    // "Departures near you" follows the same rule: only the open platform's trains
    predictions = false;
    await render([]);
    await page.evaluate(() => { location.hash = ''; });
    await page.locator('.stop-hero').waitFor({ state: 'detached' });
    await page.click('#toolNearBtn');
    await page.waitForSelector('.nearby-card');
    const nearby = (closed) => page.evaluate(({ station, closed }) => {
      const T = window.__atlas.alertTools;
      T.load(T.readAlerts('40', closed.map((stop) => ({ id: stop, periods: [], ents: [{ stop: stop.replace(/^st-/, '') }],
        effect: 1, header: `Stop #${stop.slice(3)} at Westlake closed`, desc: '' })), Date.now() / 1000));
      T.refresh();
      const card = document.querySelector(`.nearby-card [data-stop="${station}"]`)?.closest('.nearby-card');
      if (!card) throw new Error('station not listed nearby: ' + Array.from(document.querySelectorAll('.nearby-card [data-stop]'), (e) => e.dataset.stop));
      return { rows: Array.from(card.querySelectorAll('.dep-group'), (r) => r.textContent), text: card.textContent };
    }, { station: STATION, closed });
    const all = await nearby([]);
    if (all.rows.every(northbound)) throw new Error(`Need a southbound train nearby: ${all.rows.join(' | ')}`);
    const near = await nearby([SOUTH]);
    expect(near.rows.length && near.rows.every(northbound), `nearby lists trains from the closed platform: ${near.rows.join(' | ')}`);
    const none = await nearby([SOUTH, NORTH]);
    expect(!none.rows.length && /Stop temporarily closed/.test(none.text), `nearby does not say the station is closed: ${none.text}`);
    console.log('REGRESSION_PASS');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  if (error instanceof Bug) { console.log('BUG_REPRODUCED ' + error.message); process.exit(1); }
  console.log('SETUP_FAILURE ' + error.stack); process.exit(2);
});
