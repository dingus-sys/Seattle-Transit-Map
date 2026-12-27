// OneBusAway names a "vehicle" even when no bus is on the trip: a prediction engine's stand-in
// ("block_15105_schedBasedVehicle") or the trip's block number. Some real ids are tracking keys
// (Link's "942.539186"). Dec 22, 4th Ave & University: route 594 read
// "Live · 8:46 PM · #block_15105_schedBasedVehicle". Only a number painted on a bus is ever shown,
// and a stand-in whose time is the timetable's own is not called live. The answers are faked here,
// shaped like real ones.
// Usage (site served on :8765, built with a LIVE_PROXY): node tools/test_stand_in_vehicles.js
const fs = require('fs');
const path = require('path');
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const DATA = path.join(__dirname, '..', 'site', 'data');
const catalog = JSON.parse(fs.readFileSync(path.join(DATA, 'routes.json'))).routes;
const rt = (id) => catalog.find((r) => r.id === id).rt[0];

const NOW = Date.parse('2026-12-22T20:30:00-08:00');
const at = (min) => NOW + min * 60000;
const STOP = 'pt-2413'; // 4th Ave & University, stop 2298

// one row of arrivals-and-departures-for-stop. A bus that is really there has a position.
function row(route, head, veh, sched, { pred = sched, tracked = false } = {}) {
  return {
    routeId: rt(route), tripId: `t-${veh}`, tripHeadsign: head, departureEnabled: true,
    predicted: true, predictedDepartureTime: at(pred), scheduledDepartureTime: at(sched), vehicleId: veh,
    lastUpdateTime: NOW - 20000, occupancyStatus: '', status: 'default',
    tripStatus: { predicted: true, vehicleId: veh, lastLocationUpdateTime: tracked ? NOW - 20000 : 0,
      lastKnownLocation: tracked ? { lat: 47.6, lon: -122.33 } : null },
  };
}
// (times are minutes after 8:30; the 578 and 594 are trips the timetable has at this stop, with the
// agency's own headsigns, and the 594's time there is an estimate between timepoints: 8:46:52)
const T594 = 16 + 52 / 60, T594_NEXT = 46 + 52 / 60;
const ARRIVALS = [
  // a real coach
  row('sound-transit-578', '578 Seattle via Federal Way', '3_9521', 14, { tracked: true }),
  // TheTransitClock's stand-in: times from the timetable (a moved time is still an estimate)
  row('sound-transit-594', '594 Seattle', '3_block_15105_schedBasedVehicle', T594, { pred: T594 + 2 }),
  // a block number standing in, on the timetable
  row('sound-transit-590', 'Tacoma', '1_8327520', 20),
  // a block number, but the agency's feed has the trip running late
  row('sound-transit-595', 'Gig Harbor', '40_H:123:0:Weekday:1:26SEP:52060:12345', 24, { pred: 29 }),
  // really tracked, under an id that is no painted number
  row('sound-transit-577', 'Federal Way', '40_942.539186', 40, { tracked: true }),
  // no vehicle and no prediction at all
  { ...row('sound-transit-594', '594 Seattle', '', T594_NEXT), predicted: false, predictedDepartureTime: 0, tripId: 't-none' },
];
const INTERNAL = /block|schedBased|8327520|52060|942\.539186/i;

// a minimal GTFS-realtime encoder, as in test_small_agency_live.js
const varint = (n) => { const b = []; do { let x = n & 0x7f; n = Math.floor(n / 128); if (n) x |= 0x80; b.push(x); } while (n); return b; };
const field = (no, wt, body) => [...varint(no * 8 + wt), ...body];
const bytes = (no, buf) => field(no, 2, [...varint(buf.length), ...buf]);
const str = (no, s) => bytes(no, [...Buffer.from(s)]);
const f32 = (no, x) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return field(no, 5, [...b]); };
function feed(vehicles) {
  const now = Math.floor(NOW / 1000);
  const entity = ({ route, id, lat, lon }) => bytes(2, [...str(1, 'e' + id), ...bytes(4, [...bytes(1, [...str(1, 't' + id), ...str(5, route)]),
    ...bytes(2, [...f32(1, lat), ...f32(2, lon)]), ...field(5, 0, varint(now)), ...bytes(8, str(1, id))])]);
  return Buffer.from([...bytes(1, [...str(1, '2.0'), ...field(3, 0, varint(now))]), ...vehicles.flatMap(entity)]);
}

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 860 }, timezoneId: 'America/Los_Angeles' });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(new Date(NOW));
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await routeMapLibre(page);
    const cors = { 'Access-Control-Allow-Origin': '*' };
    const json = (body) => (r) => r.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    // nothing real gets in: the answers faked below are registered after this, so they win over it
    await page.route(/workers\.dev/, (r) => r.abort());
    await page.route(/arrivals-and-departures-for-stop/, json({ code: 200, currentTime: NOW, data: { entry: { arrivalsAndDepartures: ARRIVALS } } }));
    // positions: one real coach and one stand-in parked at the start of its block
    const bus = feed([{ route: rt('sound-transit-594').split('_')[1], id: '9521', lat: 47.6097, lon: -122.3363 },
      { route: rt('sound-transit-594').split('_')[1], id: 'block_15105_schedBasedVehicle', lat: 47.6071, lon: -122.3343 }]);
    await page.route(/vehicle-positions-for-agency\/40\.pb/, (r) => r.fulfill({ headers: cors, contentType: 'application/x-protobuf', body: bus }));
    // on-time status: the same coach, and two stand-ins that must not be counted as buses on time
    const status = (veh, pos) => ({ vehicleId: veh, lastUpdateTime: NOW - 20000, location: pos ? { lat: 47.6097, lon: -122.3363 } : null,
      tripStatus: { predicted: true, scheduleDeviation: 0, activeTripId: 't', lastKnownLocation: pos ? { lat: 47.6097, lon: -122.3363 } : null } });
    await page.route(/vehicles-for-agency\//, json({ code: 200, data: { list: [status('40_9521', true), status('1_8327520', false), status('3_block_15105_schedBasedVehicle', false)] } }));

    await page.goto(SITE + '/index.html');
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.sched?.(), null, { timeout: 60000 });

    // ---- the stop's page and its hover card
    await page.evaluate((id) => { location.hash = 'stop-' + id; }, STOP);
    await page.waitForFunction(() => /#9521/.test(document.querySelector('#stopPanelDeps')?.textContent || ''), null, { timeout: 20000 });
    // on the page a departure shows its minutes; its title says where the time comes from, the clock time and the bus
    const panel = await page.$$eval('#stopPanelDeps .sc-row', (els) => els.map((e) => ({ route: e.closest('[data-route]').dataset.route, aria: e.closest('[data-route]').getAttribute('aria-label') || '',
      text: e.title.replace(/^(.+?), (\d+:\d+ [AP]M) \([^)]*\)(?:, vehicle (.+))?$/, (m, src, at, bus) => `${src} · ${at}${bus ? ` · #${bus}` : ''}`) })));
    const card = await page.evaluate((id) => {
      const box = document.createElement('div');
      box.innerHTML = window.__atlas.stopCard(id);
      return [...box.querySelectorAll('.sc-row')].map((e) => ({ route: e.dataset.route, text: e.textContent.replace(/\s+/g, ' '), aria: e.getAttribute('aria-label') || '' }));
    }, STOP);
    for (const [where, rows] of [['stop page', panel], ['hover card', card]]) {
      const all = rows.map((r) => r.text + ' ' + r.aria).join(' | ');
      const of = (n, clock) => rows.filter((r) => r.route === 'sound-transit-' + n && r.text.includes(clock)).map((r) => r.text);
      const one = (n, clock, re) => { const m = of(n, clock); return [m.length === 1 && re.test(m[0]), m.join(' / ') || 'no row']; };
      check(`${where}: no internal id is shown`, rows.length >= 4 && !INTERNAL.test(all), (all.match(INTERNAL) || [`${rows.length} rows`])[0]);
      check(`${where}: the schedule-based 594 reads as the timetable's estimate at its timetable time`, ...one(594, '8:46 PM', /(Est\.|Estimated) · 8:46 PM(?! · #)/));
      check(`${where}: the stand-in's own moved time is not listed`, of(594, '8:48 PM').length === 0, of(594, '8:48 PM')[0] || '');
      check(`${where}: a block number on the timetable reads Scheduled`, ...one(590, '8:50 PM', /Scheduled · 8:50 PM(?! · #)/));
      check(`${where}: a late trip with no bus yet stays live, without a number`, ...one(595, '8:59 PM', /Live( prediction)? · 8:59 PM(?! · #)/));
      check(`${where}: a real coach keeps Live and its number`, ...one(578, '8:44 PM', /Live( prediction)? · 8:44 PM · #9521/));
      if (where === 'stop page') check('stop page: a trip with no prediction is worded the same way', ...one(594, '9:16 PM', /Estimated · 9:16 PM/));
    }

    // ---- route departures
    const route = (id) => page.evaluate(([rid, sid]) => {
      const A = window.__atlas, r = A.routeById(rid), s = A.stopIndex(sid);
      const box = document.createElement('div');
      box.innerHTML = A.routeDeparturesCardHTML(r, s, null, A.routeDeparturesFor(r, s));
      return [...box.querySelectorAll('.rd-dep-row')].map((e) => ({ vid: e.dataset.vid, text: e.textContent.replace(/\s+/g, ' '), aria: e.getAttribute('aria-label') }));
    }, [id, STOP]);
    const r594 = await route('sound-transit-594');
    const first = r594.find((r) => /8:46/.test(r.text));
    check('route departures: the schedule-based 594 is not live and names no vehicle',
      first && /Estimated · 8:46 PM/.test(first.text) && !/Live|Vehicle/.test(first.text + first.aria) && first.vid === '', JSON.stringify(first));
    const r577 = (await route('sound-transit-577')).find((r) => /9:10/.test(r.text));
    check('route departures: a tracked train or bus with a key for an id stays live, can be found on the map, shows no key',
      r577 && /Live prediction/.test(r577.text) && r577.vid === '942.539186' && !INTERNAL.test(r577.text + r577.aria), JSON.stringify(r577));

    // ---- trip cards
    const soonest = (n, sched) => page.evaluate(([rid, sid, min, now]) => {
      const A = window.__atlas, p = A.pacificAt(new Date(now)), s = A.stopIndex(sid);
      return A.planner.getSoonestBus({ type: 'direct', route: A.routeById(rid), boardStop: s, walk1Time: 0, planningTime: p,
        schedTrip: { depSec: p.secs + min * 60 } });
    }, ['sound-transit-' + n, STOP, sched, NOW]);
    const t594 = await soonest(594, T594), t595 = await soonest(595, 24), t578 = await soonest(578, 14);
    check('trip card: the schedule-based 594 is not live', t594?.isLive === false && /Scheduled/.test(t594.desc), t594?.desc);
    check('trip card: a late trip with no bus yet is live, not "Live GPS"', t595?.isLive === true && !/GPS/.test(t595.desc), t595?.desc);
    check('trip card: a real coach is Live GPS', t578?.isLive === true && /Live GPS/.test(t578.desc), t578?.desc);

    // ---- the map and the on-time counts
    await page.waitForFunction(() => (window.__atlas.liveState().current || []).some((v) => v.id === '40_9521') && window.__atlas.liveState().status.size > 0, null, { timeout: 30000 }).catch(() => {});
    const map = await page.evaluate(() => ({ on: [...window.__atlas.liveState().vehicles.keys()], status: [...window.__atlas.liveState().status.keys()] }));
    check('map: the real coach is drawn and the stand-in is not', map.on.includes('40_9521') && !map.on.some((k) => /block|schedBased/.test(k)), map.on.join(' '));
    check('on-time counts: stand-ins are not counted as buses', map.status.length > 0 && map.status.every((k) => /_9521$/.test(k)), map.status.join(' '));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (e) {
    check('test ran', false, e.message);
  } finally {
    await browser.close();
  }
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
