// Stop links across feed updates: node tools/test_stop_links.js
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', 'web/app.js'), 'utf8');
function cut(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return app.slice(start, end);
}
const load = new Function('STOPS', 'location', 'RBY', `
  const stopIndex = Object.fromEntries([...STOPS.stops, ...STOPS.stations].flatMap((s) =>
    [s.id, ...(s.alias || [])].map((id) => [id, s])));
  const document = { title: 'Transit Map' }, META = null;
  let selected = null, panelView = 'home', appPushes = 0, trailHlCat = null, SCHED = {};
  const calls = [], entries = [location.href];
  const history = {
    pushState(state, title, url) { calls.push('push'); entries.push(location.href = new URL(url, location).href); },
    replaceState(state, title, url) { entries[entries.length - 1] = location.href = new URL(url, location).href; },
  };
  const map = { getZoom: () => 14, getMinZoom: () => 0, getMaxZoom: () => 20,
    flyTo() {}, jumpTo(opts) { calls.push(opts.center); } };
  const rebuild = () => {}, applySelectionStyle = () => {}, showRouteStops = () => {};
  const highlightDartArea = () => {}, announce = () => {}, fitPadding = () => {};
  let pageBack = null;
  const ribbons = null, routeTitle = (r) => r.id, renderLive = () => {};
  const showRoute = () => { panelView = 'route'; };
  const showStop = (s) => { panelView = 'stop'; calls.push(s.id); };
  const showToast = (msg) => calls.push(msg);
  let activeRouteStop, activeRouteObj, corridorRoutes;
  const closePopup = () => {}, setNetDim = () => {}, focusOff = () => {}, showHome = () => {}, openSheet = () => {};
  const clearSelection = () => closeAllToHome();
  ${cut('  const BASE_TITLE = ', '  function selectRoute(')}
  ${cut('  function selectRoute(', '  function clearSelection(')}
  ${cut('  function closeAllToHome(', '  // ---------------------------------------------------------------- panel views')}
  ${cut('  const favStopName = ', '  function resolveFavStops(')}
  ${cut('  function distMeters(', '  function getPlannerStops(')}
  ${cut('  function applyStopHash(', '  // When the timetables were built')}
  function share(s) {
    let url;
    const $ = () => ({ addEventListener(event, click) { click(); } });
    const vo = {}, shareTarget = (target) => { url = target.url; };
    ${cut('    $("#stopShareBtn")', '    // the departures are drawn again')}
    return url;
  }
  function back() {
    entries.pop();
    location.href = entries.at(-1);
    applyHash(true);
  }
  return { applyHash, selectStop, selectRoute, setHash, share, calls, back, view: () => [panelView, selected?.id] };
`);

const base = 'https://example.test/map/';
const id = 'et-639', hash = 'stop-' + id, at = '47.9123,-122.2345';
const link = `?at=${hash}@${at}#${hash}`;
const stop = (id, meters = 0) => ({ id, name: id, kind: 'stop', lat: 47.9123 + meters / 111195, lon: -122.2345 });
function setup(url, stops, stations = []) {
  const location = new URL(url, base);
  const routes = Object.fromEntries(['metro-7', 'metro-8'].map((id) => [id, { id }]));
  return { ...load({ stops: stops.map((s) => ({ ...s, kind: 'stop' })), stations }, location, routes), location };
}

const bundled = require('../site/data/stops.json');

test('Share and the address bar round the place and keep the legacy stop hash', () => {
  const s = { ...stop(id), lat: 47.91234, lon: -122.23451 };
  const page = setup(base, [s]);
  page.selectStop(id);
  assert.equal(page.location.href, base + link);
  assert.equal(page.share(s), page.location.href);
  assert.equal(page.location.hash.replace(/^#(stop|station)-/, ''), id);
  assert.deepEqual(page.calls, ['push', id]);
});

test('station address links retain their prefix and Share links still open them', () => {
  const station = { ...stop(id), kind: 'station' };
  const page = setup(base, [], [station]);
  page.selectStop(id);
  assert.equal(page.location.href, base + `?at=station-${id}@${at}#station-${id}`);
  const shared = setup(page.share(station), [], [station]);
  shared.applyHash();
  assert.deepEqual(shared.calls, [id]);
});

test('an id within 250 m wins over a closer stop for both place formats', () => {
  for (const url of [link, `#${hash}@${at}`]) {
    const page = setup(url, [stop(id, 249), stop('new', 1)]);
    page.applyHash();
    assert.deepEqual(page.calls, [id]);
  }
});

test('a missing or reused id opens the nearest replacement within 60 m', () => {
  const nearer = { ...stop('new-station', 59), kind: 'station' };
  for (const stops of [[], [stop(id, 251)]]) {
    const page = setup(link, [...stops, stop('other', 59.5), stop('far', 61)], [nearer]);
    page.applyHash();
    assert.deepEqual(page.calls, [nearer.id]);
    assert.equal(page.location.hash, '#station-' + nearer.id);
  }
});

test('Everett stop 192 opens its same-agency replacement at Broadway and 14th', () => {
  const page = setup('?at=stop-et-192@47.9987,-122.2012#stop-et-192', bundled.stops, bundled.stations);
  page.applyHash();
  assert.deepEqual(page.view(), ['stop', 'et-935']);
  assert.equal(page.location.hash, '#stop-et-935');
});

test('a noticeably farther same-agency stop leaves the closest stop as the fallback', () => {
  const page = setup(link, [stop('et-other', 30), stop('ct-1', 1)]);
  page.applyHash();
  assert.deepEqual(page.view(), ['stop', 'ct-1']);
});

test('when no replacement is close enough, the map opens at the old place', () => {
  const page = setup(link, [stop(id, 251), stop('far', 61)]);
  page.applyHash();
  assert.deepEqual(page.calls, [[-122.2345, 47.9123], 'That stop is no longer in the timetable']);
  assert.equal(page.location.hash, '#loc=' + at);
});

test('legacy links, aliases and links with invalid or unrelated places use the id', () => {
  const stops = [{ ...stop(id, 300), alias: ['alias'] }, stop('new')];
  for (const url of [`#${hash}`, '#stop-alias', `#${hash}@999,999`, `?at=stop-other@${at}#${hash}`]) {
    const page = setup(url, stops);
    page.applyHash();
    assert.deepEqual(page.calls, [id]);
  }
  const missing = setup('#stop-missing', stops);
  missing.applyHash();
  assert.deepEqual(missing.calls, ["That stop isn't on this map"]);
});

test('leaving a stop link drops its place and keeps other query parameters', () => {
  const page = setup(`?noworker&at=${hash}@${at}#${hash}`, [stop(id)]);
  page.setHash('route-et-7');
  assert.equal(page.location.searchParams.has('at'), false);
  assert.equal(page.location.searchParams.has('noworker'), true);
  assert.equal(page.location.hash, '#route-et-7');
});

test('Back from Metro 7 to the removed Clallam stop closes the route card', () => {
  const page = setup('?at=stop-clallam-26-40@48.1394,-123.5470#stop-clallam-26-40', bundled.stops, bundled.stations);
  page.applyHash();
  const place = page.location.href;
  assert.equal(page.location.hash, '#loc=48.1394,-123.547');
  page.selectRoute('metro-7');
  assert.deepEqual(page.view(), ['route', 'metro-7']);
  page.back();
  assert.equal(page.location.href, place);
  assert.deepEqual(page.calls.at(-1), [-123.547, 48.1394]);
  assert.deepEqual(page.view(), ['home', undefined]);
});

test('Back restores a route card and then a stop card', () => {
  const page = setup(link, [stop(id)]);
  page.applyHash();
  page.selectRoute('metro-7');
  page.selectRoute('metro-8');
  page.back();
  assert.deepEqual(page.view(), ['route', 'metro-7']);
  page.back();
  assert.deepEqual(page.view(), ['stop', id]);
  assert.equal(page.location.href, base + link);
});
