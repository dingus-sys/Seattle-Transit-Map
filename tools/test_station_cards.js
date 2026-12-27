// Station panel and garage regressions. No browser: node tools/test_station_cards.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const src = read('web/app.js');
const cut = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return src.slice(i, j); };
const STOPS = JSON.parse(read('site/data/stops.json'));
const { routes: ROUTES, stopNames: STOPNAMES, meta } = JSON.parse(read('site/data/routes.json'));
const SCHED = JSON.parse(read('site/data/schedule.json'));
const { lines } = JSON.parse(read('site/data/network.json'));
const LINEIDX = Object.fromEntries(lines.map((id, i) => [id, i]));
const RBY = Object.fromEntries(ROUTES.map((r, i) => [r.id, Object.assign(r, { _rank: i })]));
for (const p of SCHED.patterns) {
  if (p.b == null) continue;
  const b = SCHED.patterns[p.b];
  p.s = b.s;
  if (p.tp === undefined) p.tp = b.tp;
}
const clock = new Date(`${meta.days.weekday.replace(/^(....)(..)(..)$/, '$1-$2-$3')}T20:00:00Z`);
const FixedDate = class extends Date {
  constructor(...args) { super(...(args.length ? args : [+clock])); }
  static now() { return +clock; }
};

const app = new Function('STOPS', 'ROUTES', 'STOPNAMES', 'SCHED', 'RBY', 'LINEIDX', 'Date', 'location', `
  ${cut('  const esc = ', '\n')}
  ${cut('  const CAT = ', '  const CAT_NAME = ')}
  ${cut('  const alertActive = ', '  // the whole route is out')}
  ${cut('  const stopIdsOf = ', '  const keyColor = ')}
  ${cut('  const shortLabel = ', '  // what a route\'s tag says')}
  ${cut('  function timetableOver(', '  const freqText = ')}
  ${cut('  const routeTitle = ', '  // ---------------------------------------------------------------- bundled tile archives')}
  ${cut('  const PT_FMT = ', '  // ---- where the water is')}
  ${cut('  const CLOCK = ', '\n')}
  ${cut('  let DEP = ', '  // ---------------------------------------------------------------- real departures')}
  ${cut('  const minsUntil = ', '  // the answer arrived while the card is still up')}
  ${cut('  const PARK_AND_RIDES = ', '  const STEEP_HILLS = ')}
  ${cut('  function routeRows(', '  function showCorridor(')}
  ${cut('  function stopPanelDepsHTML(', '  // ---------------------------------------------------------------- search')}
  ${cut('  function distMeters(', '  function getPlannerStops(')}

  const stopIndex = {}, alerts = { byStop: new Map() }, KEY_DESTINATIONS = [];
  const LIVE = null, liveByPlatform = new Map();
  const liveDepartures = (ids) => ids.flatMap((id) => liveByPlatform.get(id) || []);
  const liveStopStatus = (ids) => ({ state: ids.some((id) => liveByPlatform.has(id)) ? "live" : "sched_only" });
  const cancelledAt = () => null, busNumber = () => "", badgeHTML = () => "", poiIconSVG = () => "", freqText = () => "";
  const isFav = () => false, setPanelShell = () => {}, showFerryInfo = () => "", ferryTerminalIds = () => [];
  const directionsHTML = () => "", viewOpts = () => ({}), $ = (q) => (q === '#taskHeadActions' || q === '#stopPanelDeps' ? { addEventListener() {}, querySelectorAll: () => [], contains: () => false } : null), body = () => ({ querySelectorAll: () => [] });
  const ensureDepartures = () => {}, fillStopAlerts = () => {}, openSheet = () => {};
  let html, stopDepReqSeq = 0;
  var appPushes = 0;
  const corridorRoutes = [], pageActionsHTML = () => '';
  const setView = (markup) => { html = markup; };
  ${cut('    for (const s of STOPS.stops) {\n      stopIndex', '    const P = BASE[theme];')}
  buildDepIndex();
  const keysOf = (s) => [...new Set(stopIdsOf(s).map((id) => stopIndex[id]?.key).filter(Boolean))];
  return {
    stopIndex, alerts, liveByPlatform, nextDepartures, distMeters,
    parkAndRides: PARK_AND_RIDES, refreshDynamicHubTransit, keysOf, nearbyStops,
    card(s) { showStop(s); return html; },
  };
`)(STOPS, ROUTES, STOPNAMES, SCHED, RBY, LINEIDX, FixedDate, { origin: 'https://example.test', pathname: '/' });

const routesIn = (html) => [...html.matchAll(/data-route="([^"]+)"/g)].map(([, id]) => id);
function sections(html) {
  const [, deps, serving, heading = '', nearby = ''] = html.match(
    /id="stopPanelDeps" aria-live="polite">([\s\S]*?)<\/div>\s*(?:<div class="[^"]*">\s*<a [\s\S]*?<\/a>\s*<\/div>\s*|<a [\s\S]*?<\/a>\s*)?(?:<h3 class="section">\d+ routes? stops? here<\/h3>|<details class="stop-routes">[\s\S]*?<\/summary>)([\s\S]*?<\/ul>)(?:<\/details>)?\s*(?:<h3 class="section">([^<]+)<\/h3>([\s\S]*))?$/);
  return { deps, serving: routesIn(serving), heading, nearby: routesIn(nearby) };
}
function withPrediction(s, fn) {
  const first = app.nextDepartures(app.keysOf(s), 1, 7200)[0];
  if (!first) return fn();
  app.liveByPlatform.set(first.at, [{ ...first, live: true, schMs: first.atMs }]);
  try { return fn(); } finally { app.liveByPlatform.clear(); }
}

if (process.argv.includes('--snapshot')) {
  const fixed = app.parkAndRides.map((pr) => pr.transit);
  app.refreshDynamicHubTransit();
  const garages = app.parkAndRides.map((pr, i) => ({ ...pr, fixed: fixed[i] }));
  const stations = STOPS.stations.map(({ id, name }) => {
    const s = app.stopIndex[id];
    const timetable = sections(app.card(s));
    const live = withPrediction(s, () => sections(app.card(s)));
    return { id, name, ...live, timetable: timetable.deps };
  });
  console.log(JSON.stringify({ now: clock, garages, stations }));
} else {
  const federalWay = app.stopIndex['federal-way-downtown-st-s07'];
  const sched = sections(app.card(federalWay)).deps;
  const merged = withPrediction(federalWay, () => sections(app.card(federalWay)).deps);
  assert.match(merged, /^<div class="sc-one">/);
  assert.doesNotMatch(merged, /dep-group/);
  assert.equal(routesIn(merged).length, 8);
  assert.deepEqual([...merged.matchAll(/<span class="sc-to num">([^<]+)<\/span>/g)].map((m) => m[1]),
    [...sched.matchAll(/<span class="sc-to num">([^<]+)<\/span>/g)].map((m) => m[1]));
  assert.equal((merged.match(/dep-src is-live/g) || []).length, 1);

  const broadway = app.stopIndex['broadway-terrace-st-kcm-41904'];
  const busRoutes = ['metro-9', 'metro-43'];
  const broadwayCard = sections(app.card(broadway));
  for (const id of busRoutes) {
    assert.ok(broadwayCard.serving.includes(id), id);
    assert.ok(!broadwayCard.nearby.includes(id), id);
  }
  app.alerts.byStop.set('kcm-41904', [{ scope: { kind: 'stops' }, title: 'Stop temporarily closed' }]);
  const closed = sections(app.card(broadway));
  assert.deepEqual(closed.serving, ['streetcar-first-hill-streetcar']);
  for (const id of busRoutes) assert.ok(!closed.nearby.includes(id), id);
  app.alerts.byStop.clear();

  const westlake = app.stopIndex['westlake-st-c03'];
  const twin = { ...westlake, id: 'westlake-twin', key: 'westlake-twin', routes: ['metro-a-line'] };
  STOPS.stations.push(twin);
  const westlakeCard = sections(app.card(westlake));
  assert.deepEqual(westlakeCard.serving, ['sound-transit-1-line', 'sound-transit-2-line']);
  assert.equal(westlakeCard.heading, 'Nearby transfers');
  for (const id of ['monorail-monorail', 'streetcar-south-lake-union-streetcar']) {
    assert.ok(westlakeCard.nearby.includes(id), id);
  }
  assert.ok(!westlakeCard.nearby.includes('metro-a-line'));
  STOPS.stations.pop();
  for (const { id } of STOPS.stations) {
    const { serving, nearby } = sections(app.card(app.stopIndex[id]));
    assert.equal(new Set([...serving, ...nearby]).size, serving.length + nearby.length, id);
  }

  const redmond = app.parkAndRides.find((pr) => pr.name === 'Redmond Technology Station Garage');
  const station = app.stopIndex['redmond-technology-st-e27'];
  assert.ok(app.distMeters(redmond.lat, redmond.lon, station.lat, station.lon) > 500);
  const fixed = app.parkAndRides.map((pr) => pr.transit);
  app.refreshDynamicHubTransit();
  assert.match(redmond.transit, /^2 Line Light Rail, RapidRide B, Routes /);
  for (const [i, pr] of app.parkAndRides.entries()) {
    for (const [name] of fixed[i].matchAll(/(?:Sounder [NS]|[12T] Line Light Rail|Amtrak)/g)) {
      assert.ok(pr.transit.includes(name.replace(/ Light Rail$/, '')), pr.name);
    }
  }
  console.log('PASS station departures, platform routes, nearby transfers and garage rail summaries');
}
