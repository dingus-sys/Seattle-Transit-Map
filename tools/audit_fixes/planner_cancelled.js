// A captured Metro notice removes only its own run. A cancelled live prediction has no countdown.
const path = require('path');
const fixture = require('../alert_fixture.json').find((a) => a.title.startsWith('Route 8 trip to Seattle Center scheduled at 8:06 AM'));
const { loadPlaywright, routeMapLibre } = require(path.join(process.env.CANDIDATE_ROOT, 'tools', 'pw.js'));
const SITE = process.env.SITE;

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await page.addInitScript(() => {
      let config;
      Object.defineProperty(window, 'ATLAS_LIVE', { configurable: true, get: () => config, set(v) {
        config = { ...v, key: 'fixture', deps: 'https://oba.fixture.test/deps', alerts: undefined, feeds: [], wsf: undefined, wsdot: undefined };
      } });
      localStorage.setItem('kctm:layers2', '["link","local","frequent","water"]');
    });
    await routeMapLibre(page);
    await page.clock.setFixedTime(new Date('2026-12-23T08:00:00-08:00'));
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden && window.__atlas?.sched(), null, { timeout: 60000 });
    const got = await page.evaluate((fixture) => {
      const A = window.__atlas, alerts = A.alertTools;
      const from = A.stopIndex('kcm-8402'), to = A.stopIndex('kcm-43784');
      const route = A.routeById('metro-8'), now = Date.now(), at = A.pacificAt(new Date(now));
      const depart = 8 * 3600 + 6 * 60;
      const runs = (orig, time) => A.planTransitTrip(orig, to, time).options.flatMap((o) =>
        o.type === 'multi' ? o.legs.map((l) => [l.route.id, l.schedTrip])
          : o.type === 'transfer' ? [[o.r1.id, o.schedTrip1], [o.r2.id, o.schedTrip2]] : [[o.route.id, o.schedTrip]]);
      const before = A.planTransitTrip(from, to, at).options[0];
      const notices = alerts.readAlerts('1', [{ ...fixture, header: fixture.title, periods: [] }], now / 1000);
      if (before?.route?.id !== route.id || Math.abs(before.schedTrip.depSec - depart) > 59 || !notices.length)
        throw new Error('the Route 8 timetable or alert fixture changed');
      const prediction = A.readDeparture({ routeId: fixture.ents[0].agency + '_' + fixture.ents[0].route,
        tripHeadsign: 'Seattle Center', scheduledDepartureTime: now + 360000, predicted: true,
        predictedDepartureTime: now + 420000, lastUpdateTime: now, status: 'CANCELED' });
      A.depCache().byStop.set(A.obaStop(from.id), { got: now, list: [prediction] });
      if (!A.liveDepartures([from.id])?.[0]?.cancelled) throw new Error('the cancelled prediction was not loaded');
      const countdown = A.planner.getSoonestBus(before);
      A.depCache().byStop.clear();
      alerts.load(notices);
      if (!alerts.cancelledAt(route, from.name, depart)) throw new Error('the notice did not match the 8:06 departure');
      const sameRun = ([id, trip]) => id === route.id && Math.abs(trip.depSec - depart) <= 59;
      const after = runs(from, at);
      const downstream = A.stopIndex(before.schedTrip.pattern.s[before.schedTrip.pattern.s.indexOf(from.id) + 1]);
      const afterDownstream = runs(downstream, at);
      const hasDownstream = afterDownstream.some(([id, trip]) => id === route.id &&
        trip.pi === before.schedTrip.pi && Math.abs(trip.arrSec - before.schedTrip.arrSec) <= 59);
      const nextDay = A.pacificAt(new Date('2026-12-24T08:00:00-08:00'));
      const tomorrow = runs(from, nextDay).some(sameRun);
      alerts.load([]);
      return { listed: after.some(sameRun), hasDownstream, replacement: after.some(([id]) => id === route.id),
        tomorrow, restored: runs(from, at).some(sameRun), countdown };
    }, fixture);
    const failures = [];
    if (got.listed) failures.push('planner still offers the cancelled 8:06 Route 8');
    if (got.hasDownstream) failures.push('planner still offers the same run from the next stop');
    if (!got.replacement) failures.push('planner lost the other Route 8 departures');
    if (!got.tomorrow) failures.push('today’s cancellation removed tomorrow’s 8:06 run');
    if (!got.restored) failures.push('the 8:06 run stayed removed after the notice was cleared');
    if (got.countdown?.text !== 'Cancelled') failures.push('the booked run is not marked Cancelled');
    if (got.countdown?.isLive || got.countdown?.mins != null) failures.push('cancelled prediction still has a countdown: ' + got.countdown?.text);
    if (failures.length) {
      console.log('BUG_REPRODUCED ' + failures.join('\n'));
      process.exitCode = 1;
    } else {
      console.log('REGRESSION_PASS');
    }
  } finally {
    await browser.close();
  }
})().catch((e) => { console.log('SETUP_FAILURE ' + e.stack); process.exitCode = 2; });
