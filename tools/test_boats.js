// Ferry popup and route-card regressions. No browser: node tools/test_boats.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'web/app.js'), 'utf8');
const cut = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return src.slice(i, j); };
const format = cut('  const CLOCK = ', '  function updatedText(');
const names = cut('  const placeName = ', '  // ---------------------------------------------------------------- real departures');
const escape = cut('  const esc = ', '\n');

async function testFerryPopup() {
  const now = Date.parse('2026-12-24T07:10:00-08:00');
  const date = (ms) => `/Date(${ms})/`;
  const boat = { id: '95_32', vid: '32', agency: '95', name: 'Tacoma', head: 'Seattle' };
  const fix = { DepartingTerminalID: 7, DepartingTerminalName: 'Seattle', ArrivingTerminalID: 3,
    ArrivingTerminalName: 'Bainbridge Island', TimeStamp: date(now), LeftDock: date(now - 300000) };
  const render = new Function('boat', 'fix', 'got', 'Date', 'fetch', `
    ${escape} ${format} ${names}
    ${cut('  const wsfDate = ', '  const wsfState = ')}
    ${cut('  function freshWsfVessel(', '  // Fetch terminal conditions')}
    ${cut('  function openVehiclePopup(', '  // From a departure row')}
    ${cut('  const tripCache = ', '  function vehicleLines(')}
    const LIVE = { key: 'test', status: 'vehicles-for-agency' };
    const live = { vehicles: new Map([[boat.id, boat]]) };
    const routeTitle = () => 'Ferry', vehicleLines = () => '', routeRows = () => '';
    wsf.got = got;
    wsf.vessels.set(boat.vid, fix);
    const slot = { dataset: { vid: boat.id }, innerHTML: '' };
    let popup, html;
    function openPopup(coords, markup) {
      html = markup;
      popup = { getElement: () => ({ querySelector: () => slot }) };
    }
    openVehiclePopup(boat, { name: 'Seattle–Bainbridge' }, []);
    return { html, slot };
  `);
  const fixedDate = class extends Date { static now() { return now; } };
  const popupFor = async (routeId, nextStop, head, nextName, vessel = fix, got = now) => {
    const data = { entry: { tripId: 'trip', status: { nextStop, nextStopTimeOffset: 600 } }, references: {
      trips: [{ id: 'trip', routeId, tripHeadsign: head }], stops: [{ id: nextStop, name: nextName }]
    } };
    const { html, slot } = render(boat, vessel, got, fixedDate, async () => ({ ok: true, json: async () => ({ data }) }));
    await new Promise(setImmediate);
    return { html, trip: slot.innerHTML };
  };

  const stale = await popupFor('95_37', '95_7', 'Seattle', 'Seattle');
  assert.match(stale.html, /Left Seattle 7:05\s+AM/);
  assert.match(stale.html, /<b>To Bainbridge Island<\/b>/);
  assert.equal(stale.trip, '<p class="vtrip"><b>To Bainbridge Island</b></p>');
  const current = await popupFor('95_73', '95_3', 'Bainbridge', 'Bainbridge Island Ferry Terminal');
  assert.match(current.trip, /<b>To Bainbridge Island<\/b>/);
  assert.match(current.trip, /Next stop: Bainbridge Island Ferry Terminal · 10 min/);
  const wrongStop = await popupFor('95_73', '95_7', 'Bainbridge', 'Seattle');
  assert.doesNotMatch(wrongStop.trip, /Next stop/);
  const wrongCrossing = await popupFor('95_43', '95_3', 'Bainbridge', 'Bainbridge Island Ferry Terminal');
  assert.doesNotMatch(wrongCrossing.trip, /Next stop/);
  for (const [vessel, got] of [
    [fix, now - 91000],
    [{ ...fix, TimeStamp: date(now - 301000) }, now],
    [{ ...fix, DepartingTerminalID: null }, now]
  ]) {
    const fallback = await popupFor('95_37', '95_7', 'Seattle', 'Seattle', vessel, got);
    assert.match(fallback.trip, /<b>To Seattle<\/b>.*Next stop: Seattle · 10 min/);
  }
  console.log('PASS ferry popup uses the fresh crossing and shows matching OneBusAway details');
}

function testRouteCard() {
  const out = { headsign: 'West Seattle Water Taxi', stops: ['downtown', 'seacrest'] };
  const back = { headsign: 'Downtown Seattle Water Taxi', stops: ['seacrest', 'downtown'] };
  const r = { id: 'metro-973', label: '973', patterns: [out, back] };
  const stops = { downtown: { id: 'downtown', key: 'downtown', name: 'Pier 50' }, seacrest: { id: 'seacrest', key: 'seacrest', name: 'Seacrest Park' } };
  const card = new Function('r', 'stopIndex', `
    ${escape} ${format} ${names}
    ${cut('  const stopIdsOf = ', '\n')}
    ${cut('  const isPatTimepoint = ', '  function nextDepartures(')}
    ${cut('  function patternGoesTheWay(', '  function bindRouteDeparturesEvents(')}
    const ROUTES = [r], STOPNAMES = {}, userCoords = null;
    const SCHED = {
      patterns: r.patterns.map((p) => ({ r: 0, s: p.stops, f: [0, 1], h: p.headsign })),
      byPat: { weekday: new Map([[0, [[30000, 600]]], [1, [[30600, 600]]]]) }
    };
    const DEP = new Map([['downtown', [[0, 0], [1, 1]]], ['seacrest', [[0, 1], [1, 0]]]]);
    const pacificNow = () => ({ day: 'weekday', secs: 29700, date: new Date('2026-12-24T08:15:00-08:00') });
    const depTimeSummary = () => ({ active: true }), minsUntil = (t) => Math.ceil(t / 60);
    const stopState = () => '', closedPlatformsOf = () => new Set(), liveStopStatus = () => ({ state: 'sched_only' });
    const liveDepartures = () => null, cancelledAt = () => null, isRouteSuspended = () => false;
    const routeTitle = (route) => route.label, busNumber = () => '', poiIconSVG = () => '', badgeHTML = () => '';
    const liveStatusLineHTML = () => 'Published timetable', CHEV = '';
    return (stop) => routeDeparturesCardHTML(r, stop, r.patterns[0], getRouteDeparturesForStop(r, stop, r.patterns[0]));
  `)(r, stops);
  const terminal = card(stops.seacrest);
  assert.match(terminal, /class="rd-to">To <span class="rd-route-headsign">Downtown Seattle Water Taxi</);
  assert.match(terminal, /class="rd-hero-eta-val num">in 15 min<\/span>/);
  assert.match(terminal, /class="rd-dep-row press is-next"[^>]*\s*aria-label="973 to Downtown Seattle Water Taxi, Scheduled/);
  // the page says where it goes once: a row names its destination only when it is a different one
  assert.doesNotMatch(terminal, /rd-dep-dest-name/);
  assert.match(card(stops.downtown), /aria-label="973 to West Seattle Water Taxi, Scheduled/);
  console.log('PASS the terminal countdown names the return departure and keeps its row');
}

testFerryPopup().then(testRouteCard).catch((e) => { console.error(e); process.exitCode = 1; });
