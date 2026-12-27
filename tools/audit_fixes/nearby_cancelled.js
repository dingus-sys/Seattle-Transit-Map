// "Departures near you" must mark a cancelled trip as cancelled, not count down to it,
// and must leave every other departure (same route included) as it was.
const path = require('path');

const SITE = process.env.SITE;
const HOST = 'https://oba.fixture.test';
const NOW = new Date('2026-12-23T12:00:00-08:00').getTime(); // Wednesday noon Pacific, held still
const setup = (m) => { throw new Error(m); };
class Bug extends Error {}
const expect = (ok, message) => { if (!ok) throw new Bug(message); };

(async () => {
  const helpers = require(path.join(process.env.CANDIDATE_ROOT, 'tools', 'pw.js'));
  const browser = await helpers.loadPlaywright().chromium.launch();

  // one fresh page; feed() gives the live departures answer, or null for a feed that is down
  const open = async (feed) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 820 }, serviceWorkers: 'block',
      geolocation: { latitude: 47.6760, longitude: -122.3764 }, permissions: ['geolocation'],
    });
    const page = await ctx.newPage();
    // a fake live feed: the real app code reads it, no outside server is asked
    await page.addInitScript((host) => {
      let config;
      Object.defineProperty(window, 'ATLAS_LIVE', { configurable: true, get: () => config, set(v) {
        config = { ...v, key: 'fixture', proxy: undefined, base: host + '/pos', status: host + '/status',
          alerts: host + '/alerts', rest: host + '/rest', deps: host + '/deps', feeds: [], wsf: undefined, wsdot: undefined };
      } });
    }, HOST);
    const origin = new URL(SITE).origin;
    await page.route((u) => u.origin !== origin && !/maplibre/.test(u.href), (r) => r.abort());
    await helpers.routeMapLibre(page);
    await page.route((u) => u.origin === HOST, (r) => {
      const list = /\/deps\//.test(r.request().url()) ? feed() : null;
      return r.fulfill({ status: list ? 200 : 503, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify(list ? { code: 200, currentTime: NOW, data: { entry: { arrivalsAndDepartures: list } } } : {}) });
    });
    page.on('pageerror', (e) => console.log('pageerror: ' + e.message));
    await page.clock.setFixedTime(new Date(NOW));
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.sched(), null, { timeout: 60000 });
    // let the startup alert poll finish so it cannot replace a notice loaded afterwards
    await page.waitForFunction(() => { const a = window.__atlas.alerts(); return a.got > 0 && !a.polling; }, null, { timeout: 15000 }).catch(() => {});
    return page;
  };
  const locate = async (page) => {
    await page.click('#toolNearBtn');
    await page.waitForSelector('.nearby-card .dep-group', { timeout: 20000 });
  };
  const rows = (page) => page.$$eval('.nearby-card', (cards) => cards.flatMap((c, card) => [...c.querySelectorAll('.dep-group')].flatMap((g) => [...g.querySelectorAll('.sc-row')].map((r) => ({
    card, route: g.dataset.route, to: g.querySelector('.dep-group-head').textContent, time: /^Cancelled/.test(r.title) ? 'Cancelled' : r.querySelector('.dep-eta').textContent.trim(),
    live: r.classList.contains('is-live'), said: r.title,
  })))));
  const cancelByNotice = (page, route, minutes) => page.evaluate(({ route, minutes }) => {
    const A = window.__atlas, T = A.alertTools, r = A.routeById(route);
    const [agency, ...rest] = r.rt[0].split('_');
    T.load(T.readAlerts(agency, [{ id: 'cancel', periods: [], ents: [{ route: rest.join('_') }], effect: 1, url: '',
      header: `Trip scheduled at 12:${String(minutes).padStart(2, '0')} PM is not operating today.`, desc: '' }], Date.now() / 1000));
    return !!T.cancelledAt(r, '', 12 * 3600 + minutes * 60);
  }, { route, minutes });

  try {
    // 1. timetable rows (live feed down), cancelled by a notice
    const tt = await open(() => null);
    await locate(tt);
    const before = await rows(tt);
    const target = before.find((r) => /^\d+ min$/.test(r.time) && parseInt(r.time, 10) < 60);
    if (!target) setup('no upcoming departure near the test location: ' + JSON.stringify(before));
    const minutes = parseInt(target.time, 10);
    const rtId = await tt.evaluate((id) => window.__atlas.routeById(id).rt[0], target.route);
    await tt.context().close();

    const tt2 = await open(() => null);
    if (!(await cancelByNotice(tt2, target.route, minutes))) setup('the cancellation notice did not attach to the trip');
    await locate(tt2);
    const after = await rows(tt2);
    const same = (a) => (b) => a.card === b.card && a.route === b.route && a.to === b.to;
    // the cancelled one keeps its place in the row; the next bus that runs is the large one
    const hit = after.filter(same(target)).find((r) => r.time === 'Cancelled') || after.find(same(target));
    if (!hit) setup('the target departure is no longer listed: ' + JSON.stringify(after));
    expect(hit.time === 'Cancelled', `timetable trip cancelled by a notice is listed as "${hit.time}"`);
    // every departure at another time, on this route or any other, is unchanged
    for (const b of before) {
      if (b.route === target.route && Math.abs(parseInt(b.time, 10) - minutes) <= 1) continue;
      const a = after.filter(same(b)).find((r) => r.time === b.time) || after.find(same(b));
      expect(a && a.time === b.time, `a departure with no notice changed from "${b.time}" to "${a && a.time}" (route ${b.route} to ${b.to})`);
    }
    await tt2.context().close();

    // 2. rows from the live feed, all on one route
    const item = (headsign, min, extra) => ({ routeId: rtId, tripHeadsign: headsign, vehicleId: '', status: 'default',
      scheduledDepartureTime: NOW + min * 60000, predicted: false, predictedDepartureTime: 0, lastUpdateTime: 0, ...extra });
    const predicted = (min) => ({ predicted: true, predictedDepartureTime: NOW + min * 60000, lastUpdateTime: NOW });
    const liveRows = async (list, notice) => {
      const page = await open(() => list);
      if (notice != null && !(await cancelByNotice(page, target.route, notice))) setup('the notice did not attach');
      await locate(page);
      await page.waitForFunction((h) => [...document.querySelectorAll('.nearby-card .dep-group-head')].some((e) => e.textContent === h), list[0].tripHeadsign, { timeout: 20000 });
      const got = (await rows(page)).filter((r) => r.card === 0);
      await page.context().close();
      return (headsign) => got.find((r) => r.to === headsign) || setup('no row for ' + headsign + ': ' + JSON.stringify(got));
    };

    const a = await liveRows([
      item('Feed cancelled', 10, { ...predicted(10), status: 'CANCELED' }),
      item('Still running live', 20, predicted(20)),
      item('Still running scheduled', 30),
    ]);
    const gone = a('Feed cancelled');
    expect(gone.time === 'Cancelled', `trip cancelled by the live feed is listed as "${gone.time}"`);
    expect(!gone.live && !/Live/.test(gone.said), 'a cancelled trip still has the live styling: ' + JSON.stringify(gone));
    const running = a('Still running live');
    expect(running.time === '20 min' && running.live && /Live/.test(running.said), 'a running live trip lost its countdown or live styling: ' + JSON.stringify(running));
    const planned = a('Still running scheduled');
    expect(planned.time === '30 min' && !planned.live && !/Live/.test(planned.said), 'a running scheduled trip changed: ' + JSON.stringify(planned));

    // 3. a feed row with no prediction, cancelled by a notice
    const b = await liveRows([item('Notice cancelled', 10), item('Later trip', 25)], 10);
    expect(b('Notice cancelled').time === 'Cancelled', `unpredicted feed trip cancelled by a notice is listed as "${b('Notice cancelled').time}"`);
    expect(b('Later trip').time === '25 min', `a later trip on the same route is listed as "${b('Later trip').time}"`);

    console.log('REGRESSION_PASS');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  if (e instanceof Bug) { console.log('BUG_REPRODUCED ' + e.message); process.exit(1); }
  console.log('SETUP_FAILURE ' + e.stack); process.exit(2);
});
