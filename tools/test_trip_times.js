// Run with node tools/test_trip_times.js. The app's card and timetable code runs with a fixed clock.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const snapshot = process.argv.includes('--snapshot');
const src = snapshot ? fs.readFileSync(0, 'utf8') : read('web/app.js');
const cut = (from, to) => {
  const i = src.indexOf(from), j = src.indexOf(to, i);
  assert.ok(i >= 0 && j > i, from);
  return src.slice(i, j);
};
const line = (from) => cut(from, '\n');

function appFor(ROUTES, SCHED, stops, iso) {
  const FixedDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [iso])); }
    static now() { return Date.parse(iso); }
  };
  const stopIndex = Object.fromEntries(stops.map((s) => [s.id, { kind: 'stop', key: s.id, ...s }]));
  return new Function('ROUTES', 'SCHED', 'stopIndex', 'Date', `
    ${line('  const CLOCK = ')} ${line('  const esc = ')} ${line('  const nWord = ')} ${line('  const stopIdsOf = ')}
    ${cut('  function timetableOver(', '  function stopTimetableOver(')}
    ${cut('  const PT_FMT = ', '  // ---- where the water is')}
    ${cut('  let DEP = ', '  // ---------------------------------------------------------------- real departures')}
    ${cut('  function liveDepartures(', '  const noServiceText = ')}
    ${cut('  function patternGoesTheWay(', '  function routeDeparturesCardHTML(')}
    ${cut('let plannerStopsCache = null;', '  function renderTripOnMap(')}
    ${cut('  function tripClock(', '  function updateDirInputs(')}
    const STOPNAMES = {}, alerts = { byRoute: new Map() };
    const LINEIDX = Object.fromEntries(ROUTES.map((r, i) => [r.id, i]));
    const LIVE = { key: 'test', deps: true }, depCache = { byStop: new Map() };
    const LIVE_STALE_MS = 120000, LIVE_REVERT_MS = 300000;
    const obaStop = (id) => id, withMerged = (ids) => [...new Set(ids)], obaStopsFor = withMerged;
    const walkable = () => true, cancelledAt = () => null, isRouteSuspended = () => false;
    const depTimeSummary = () => ({ active: true }), liveStopStatus = () => ({}), stopState = () => '';
    const closedPlatformsOf = () => new Set();
    const document = {}, panelView = 'directions';
    const dirOrigin = Object.values(stopIndex)[0], dirDest = Object.values(stopIndex)[1];
    let currentItineraries = [], selectedItinerary, html, onReady;
    const panel = { scrollTop: 0, querySelectorAll: () => [] };
    const body = () => panel, setView = (s) => { html = s; }, $ = () => null;
    const setPanelShell = () => {}, closeTripPlanner = () => {}, hideDirSuggestionsBox = () => {};
    const isFavTrip = () => false, viewSignal = () => null, renderTripOnMap = () => {};
    const poiIconSVG = () => '', badgeHTML = () => '', getPlaceBadge = () => ({ bg: 'blue', iconKind: 'pin' });
    const ensureDepartures = (_, cb) => { onReady = cb; };
    buildDepIndex();
    return {
      schedInstant, wallToInstant, pacificNow, clock: (at, sec) => tripClock(at, sec),
      stopKeys: [...DEP.keys()].sort(), time: (date) => pacificAt(wallToInstant(date)),
      board: dirOrigin, alight: dirDest,
      stopRows: (key, at, window = 7200) => nextDepartures([key], Infinity, window, at),
      routeRows: (r) => getRouteDeparturesForStop(r, dirOrigin).list,
      plan: () => planTransitTrip(dirOrigin, dirDest, pacificNow(), { quick: true }).options,
      planBy: (value) => planArriveBy(dirOrigin, dirDest, pacificAt(wallToInstant(value))).options,
      show(runs) {
        currentItineraries = groupTripRuns(runs);
        selectedItinerary = currentItineraries[0];
        renderTripPlanView({ chooseRun: true });
        return html;
      },
      pick(run) { selectedItinerary = run; renderTripPlanView(); return html; },
      update(list) {
        depCache.byStop.set(dirOrigin.id, { got: Date.now(), list });
        onReady();
        return html;
      },
    };
  `)(ROUTES, SCHED, stopIndex, FixedDate);
}

const route = { id: 'line', label: '1 Line', cat: 'link' };
const stops = [{ id: 'a', name: 'Northgate', lat: 47.7, lon: -122.32 },
  { id: 'b', name: 'Kent', lat: 47.38, lon: -122.23 }];
const schedule = (days = {}) => ({ patterns: [{ r: 0, s: ['a', 'b'], f: [0, 1] }], days });
const clock = (text) => text.replace(/\s+/g, ' ');

function earlyTripCards() {
  const app = appFor([route], schedule(), stops, '2026-12-24T16:44:00Z');
  const planningTime = { ...app.pacificNow(), mode: 'leave-now' };
  const makeRun = (departSec, arrivalSec) => ({
    type: 'direct', route, pattern: { headsign: 'Kent' }, boardStop: app.board, alightStop: app.alight,
    planningTime, walk1Time: 5, walk1Dist: 400, numStops: 1, rideTime: 61,
    departSec, arrivalSec, totalDuration: (arrivalSec - departSec) / 60,
    schedTrip: { depSec: departSec + 300, clock: app.clock(planningTime, departSec + 300) },
    sig: 'line@a>b#' + departSec, tags: ['Fastest', 'Fewest transfers', 'Least walking'],
  });
  const first = makeRun(8 * 3600 + 50 * 60, 10 * 3600 + 11 * 60);
  const later = makeRun(9 * 3600 + 10 * 60, 10 * 3600 + 31 * 60);
  const prediction = (run, change, live = true) => {
    const sch = app.schedInstant(planningTime, run.schedTrip.depSec).getTime();
    return { r: route, toName: 'Kent', at: sch + change * 60000, sch, live };
  };
  assert.match(clock(app.show([first, later])), /8:50 AM → 10:11 AM/);
  // Feed later run first, and an early prediction for a different run. Neither moves this walk.
  const other = { ...prediction(first, -7), sch: prediction(first, 0).sch - 8 * 60000 };
  let html = clock(app.update([prediction(later, 2), other, prediction(first, 3)]));
  assert.match(html, /8:50 AM → 10:11 AM.*<b>in 14 min<\/b> · 8:58 AM/);
  assert.match(html, /81 min<span class="trip-time-unit">/);
  html = clock(app.update([prediction(first, -5, false)]));
  assert.match(html, /8:50 AM → 10:11 AM/);

  html = clock(app.update([prediction(later, -3), prediction(first, -5)]));
  assert.match(html, /8:45 AM → 10:11 AM.*<b>in 6 min<\/b> · 8:50 AM/);
  assert.match(html, /86 min<span class="trip-time-unit">/);
  assert.match(html, /aria-label="Leave in 1 minute, at 8:45 AM, arrive 10:11 AM"/);
  assert.match(html, /Leave at 8:45 AM · 5 min walk/);
  assert.match(html, /86 min<span class="trip-time-unit">/);
  html = clock(app.pick(later));
  assert.match(html, /9:07 AM → 10:31 AM.*<b>in 28 min<\/b> · 9:12 AM/);
  assert.match(html, /Leave at 9:07 AM · 5 min walk/);

  app.pick(first);
  html = clock(app.update([prediction(first, -7)]));
  assert.match(html, /8:43 AM → 10:11 AM.*<b>in 4 min<\/b> · 8:48 AM/);
  assert.match(html, /You can't reach the stop in time|You can&#39;t reach the stop in time/);
  assert.match(html, /Needed to leave at 8:43 AM · 5 min walk/);
  assert.match(html, /<b>Too late<\/b>/);
  assert.doesNotMatch(html, />Best<|there in 87 min/);
  // the walk is an estimate: a train half a minute too early is not out of reach
  html = clock(app.update([prediction(first, -6.5)]));
  assert.doesNotMatch(html, /reach the stop in time|Too late/);
  html = clock(app.update([prediction(first, -12)]));
  assert.match(html, /<b>Already left<\/b> · 8:43 AM/);
  html = clock(app.show([first, later]));
  assert.match(html, /9:10 AM → 10:31 AM/);
  assert.match(html, /<b>Too late<\/b>/);
  assert.doesNotMatch(html, />Best</);
  console.log('PASS early predictions update the whole trip, missed walks and each grouped run');
}

function clockChanges() {
  const cases = [
    // Query instant, service day, GTFS hour/minute, departure instant, Seattle clock.
    ['2027-03-14T09:45Z', 'saturday', 26, 20, '2027-03-14T10:20Z', '3:20 AM'],
    ['2027-03-14T09:45Z', 'sunday', 3, 10, '2027-03-14T10:10Z', '3:10 AM'],
    ['2027-03-14T07:15Z', 'saturday', 23, 30, '2027-03-14T07:30Z', '11:30 PM'],
    ['2027-03-14T07:15Z', 'sunday', 0, 30, '2027-03-14T07:30Z', '11:30 PM'],
    ['2027-11-07T08:00Z', 'saturday', 25, 20, '2027-11-07T08:20Z', '1:20 AM'],
    ['2027-11-07T08:45Z', 'saturday', 26, 20, '2027-11-07T09:20Z', '1:20 AM'],
    ['2027-11-07T08:45Z', 'sunday', 1, 45, '2027-11-07T09:45Z', '1:45 AM'],
    ['2027-11-07T06:45Z', 'sunday', 0, 20, '2027-11-07T08:20Z', '1:20 AM'],
  ];
  for (const [now, day, h, m, dep, wantClock] of cases) {
    const app = appFor([route], schedule({ [day]: [[0, h * 3600 + m * 60, 1200]] }), stops, now);
    const at = app.pacificNow(), want = Date.parse(dep);
    for (const row of [app.stopRows('a', at)[0], app.routeRows(route)[0]]) {
      assert.ok(row, `${now} ${day} ${h}:${m} missing from departures`);
      assert.equal(row.atMs, want);
      assert.equal(row.t, (want - Date.parse(now)) / 1000);
      assert.equal(clock(row.clock), wantClock);
    }
    const [it] = app.plan();
    assert.ok(it, `${now} ${day} ${h}:${m} missing from planner`);
    assert.equal(app.schedInstant(at, it.schedTrip.depSec).getTime(), want);
    assert.equal(clock(it.schedTrip.clock), wantClock);
    assert.equal(app.schedInstant(at, it.arrivalSec).getTime(), want + 1200000);
    assert.equal(+app.wallToInstant(dep.slice(0, 10) + 'T03:10'),
      Date.parse(dep.slice(0, 10) + (dep.includes('-03-') ? 'T10:10Z' : 'T11:10Z')));
  }
  for (const [now, deadline, want] of [
    ['2027-03-14T09:45Z', '2027-03-14T03:40', '2027-03-14T10:20Z'],
    ['2027-11-07T08:45Z', '2027-11-07T01:40', '2027-11-07T09:20Z'],
  ]) {
    const app = appFor([route], schedule({ saturday: [[0, 26 * 3600 + 1200, 1200]] }), stops, now);
    const [it] = app.planBy(deadline);
    assert.ok(it, `Arrive by ${deadline} missed the previous service day's trip`);
    assert.equal(+app.schedInstant(it.planningTime, it.departSec), Date.parse(want));
  }
  console.log('PASS March 14 and November 7, 2027 in stop cards, route cards and the planner');
}

function ordinaryDays() {
  const { routes } = JSON.parse(read('site/data/routes.json'));
  const sched = JSON.parse(read('site/data/schedule.json'));
  const { stops } = JSON.parse(read('site/data/stops.json'));
  for (const p of sched.patterns) if (p.b != null) {
    p.s = sched.patterns[p.b].s;
    p.tp ??= sched.patterns[p.b].tp;
  }
  const app = appFor(routes, sched, stops, '2026-12-24T16:44:00Z');
  const dates = ['2026-10-14', '2026-10-17', '2026-10-18', '2026-12-23', '2026-12-26', '2026-12-27'];
  const keys = Array.from({ length: 30 }, (_, i) => app.stopKeys[Math.floor((i + 0.5) * app.stopKeys.length / 30)]);
  const rows = [];
  for (const date of dates) {
    const at = app.time(date + 'T00:00');
    for (const key of keys) {
      const deps = app.stopRows(key, at, 86399).filter((d) => d.t >= 0);
      for (const d of deps) {
        // On ordinary days the old conversion added the scheduled seconds to wall midnight.
        assert.equal(d.atMs, +at.date + d.absSec * 1000);
        rows.push([date, key, d.trip, d.at, d.r.id, d.atMs, d.clock, d.t, d.secsOfDay]);
      }
    }
  }
  assert.ok(rows.length > 0);
  if (snapshot) console.log(JSON.stringify(rows));
  else console.log(`PASS ${rows.length} departures across 30 stops on 6 ordinary dates`);
}

if (!snapshot) {
  earlyTripCards();
  clockChanges();
}
ordinaryDays();
