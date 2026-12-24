// Stop links across feed updates: node tools/test_stop_links.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', 'web/app.js'), 'utf8');
function cut(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return app.slice(start, end);
}
const load = new Function('STOPS', 'location', `
  const stopIndex = Object.fromEntries([...STOPS.stops, ...STOPS.stations].flatMap((s) =>
    [s.id, ...(s.alias || [])].map((id) => [id, s])));
  const document = { title: 'Transit Map' }, RBY = {};
  let selected = null, panelView = 'home', appPushes = 0, trailHlCat = null, SCHED = {};
  const calls = [];
  const history = {
    pushState(state, title, url) { calls.push('push'); location.href = new URL(url, location); },
    replaceState(state, title, url) { location.href = new URL(url, location); },
  };
  const map = { getZoom: () => 14, flyTo() {}, jumpTo(opts) { calls.push(opts.center); } };
  const rebuild = () => {}, applySelectionStyle = () => {}, showRouteStops = () => {};
  const highlightDartArea = () => {}, announce = () => {}, fitPadding = () => {};
  const showStop = (s) => { panelView = 'stop'; calls.push(s.id); };
  const showToast = (msg) => calls.push(msg);
  const clearSelection = () => { selected = null; panelView = 'home'; setHash(''); };
  const closeAllToHome = clearSelection;
  ${cut('  const BASE_TITLE = ', '  function selectRoute(')}
  ${cut('  function selectStop(', '  function clearSelection(')}
  ${cut('  const favStopName = ', '  function resolveFavStops(')}
  ${cut('  function distMeters(', '  function getPlannerStops(')}
  ${cut('  function applyStopHash(', '  // When the timetables were built')}
  function share(s) {
    let url;
    const $ = () => ({ addEventListener(event, click) { click(); } });
    const vo = {}, shareTarget = (target) => { url = target.url; };
    ${cut('    $("#stopShareBtn")', '    const bindStopsAndRoutes =')}
    return url;
  }
  return { applyHash, selectStop, setHash, share, calls };
`);

const base = 'https://example.test/map/';
const id = 'et-639', hash = 'stop-' + id, at = '47.9123,-122.2345';
const link = `?at=${hash}@${at}#${hash}`;
const stop = (id, meters = 0) => ({ id, name: id, kind: 'stop', lat: 47.9123 + meters / 111195, lon: -122.2345 });
function setup(url, stops, stations = []) {
  const location = new URL(url, base);
  return { ...load({ stops, stations }, location), location };
}
function test(name, fn) { fn(); console.log('PASS ' + name); }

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
