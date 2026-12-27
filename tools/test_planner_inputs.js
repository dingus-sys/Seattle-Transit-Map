// Planner endpoint edits and toolbar navigation. No browser: node tools/test_planner_inputs.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'web/app.js'), 'utf8');
const cut = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return src.slice(i, j); };

const bindInputs = new Function('$', 'dirOrigin', 'dirDest', 'trip', 'calls', 'location', 'history', 'stopIndex', `
  let currentItineraries = [trip], selectedItinerary = trip;
  const document = { title: 'Transit Map' };
  const clearTripMap = () => calls.push('clear');
  const renderTripPlanView = () => calls.push('render');
  const renderDirSuggestions = (value) => calls.push(value);
  ${cut('  let appPushes =', '  function selectRoute(')}
  ${cut('    $("#dirTimeInput")?.addEventListener("change",', '    const dirSugBox = ')}
  return () => [dirOrigin, dirDest, currentItineraries, selectedItinerary];
`);

test('replacing either chosen endpoint clears the trip as soon as the text changes', () => {
  const origin = { name: 'Westlake' }, dest = { name: 'GPS fix', isLocation: true }, trip = {};
  for (const [field, replacement, ends] of [
    ['Orig', 'Capitol Hill', [null, dest]],
    ['Dest', 'Northgate', [origin, null]],
    ['Orig', '', [null, dest]],
  ]) {
    const calls = [];
    const input = (value) => ({ value, addEventListener(type, handler) { this[type] = handler; } });
    const elements = { '#dirOrig': input('Westlake'), '#dirDest': input('Your location'),
      '#dirOrigClear': input(''), '#dirDestClear': input('') };
    const state = bindInputs((id) => elements[id], origin, dest, trip, calls,
      new URL('https://example.test/map/'), {}, {});
    const edited = elements[`#dir${field}`];
    edited.input();
    assert.deepEqual(state(), [origin, dest, [trip], trip]);
    assert.deepEqual(calls.splice(0), [edited.value]);

    edited.value = replacement;
    edited.input();
    assert.deepEqual(state(), [...ends, [], null]);
    assert.deepEqual(calls, ['clear', 'render', replacement]);
    assert.equal(edited.value, replacement);
    assert.equal(elements[`#dir${field}Clear`].hidden, !replacement);
  }
});

test('editing the stop used as From replaces its address and keeps other query parameters', () => {
  const westlake = { id: 'westlake-st-c03', name: 'Westlake', lat: 47.611572, lon: -122.33672 };
  const hash = 'station-' + westlake.id;
  const location = new URL(`https://example.test/map/?offline=1&at=${hash}@47.6116,-122.3367#${hash}`);
  const history = {
    replaceState(state, title, url) { location.href = new URL(url, location).href; },
    pushState() { assert.fail('editing a planner input must not push history'); },
  };
  const input = (value) => ({ value, addEventListener(type, handler) { this[type] = handler; } });
  const elements = { '#dirOrig': input('Westlake'), '#dirDest': input('Capitol Hill') };
  bindInputs((id) => elements[id], westlake, { name: 'Capitol Hill' }, {}, [], location, history, { [westlake.id]: westlake });
  elements['#dirOrig'].input();
  elements['#dirDest'].value = 'Roosevelt';
  elements['#dirDest'].input();
  assert.equal(location.hash, '#' + hash);
  elements['#dirOrig'].value = 'Northgate';
  elements['#dirOrig'].input();
  assert.equal(location.href, 'https://example.test/map/?offline=1');
});

const bindToolbar = new Function('document', 'location', 'history', 'pages', `
  const showLayers = () => pages.push('layers');
  const showAlerts = () => pages.push('alerts');
  const showLegendGuide = () => pages.push('legend');
  const showAbout = () => pages.push('about');
  const openSheet = (state) => pages.push(state);
  const selected = null, clearSelection = () => {}, showHome = () => {};
  let panelView = 'home';
  const map = {};
  const onTaskBack = null, stopIndex = {}, RBY = {}, corridorRoutes = [], focusPanelHeading = () => {};
  const showSaved = () => pages.push('saved'), openNearby = () => pages.push('nearby') , setPanelShell = () => {};
  ${cut('  let pageBack = null', '  function closeAllToHome(')}
  ${cut('  let appPushes =', '  function selectRoute(')}
  ${cut('  function applyHash(', '  // When the timetables were built')}
  ${cut('    for (const btn of document.querySelectorAll("[data-tool]")) {\n      btn.addEventListener', '    $("#onlyPill")')}
  return applyHash;
`);

test('toolbar pages clear the previous address and still open from incoming links', () => {
  const tools = ['layers', 'alerts', 'saved', 'nearby'], linked = ['layers', 'alerts', 'legend', 'about'];
  const buttons = tools.map((tool) => ({ dataset: { tool }, addEventListener(type, handler) { this[type] = handler; } }));
  const document = { title: 'Transit Map', querySelectorAll: () => buttons };
  const location = new URL('https://example.test/map/?offline=1');
  const pages = [], replacements = [];
  const history = { replaceState(state, title, url) { replacements.push(url); location.href = new URL(url, location).href; } };
  const applyHash = bindToolbar(document, location, history, pages);
  for (const [i, tool] of tools.entries()) {
    const previous = linked[(i + linked.length - 1) % linked.length];
    location.hash = previous;
    applyHash();
    assert.deepEqual(pages.splice(0), [previous, 'half']);
    assert.equal(location.hash, `#${previous}`);

    buttons[i].click();
    assert.deepEqual(pages.splice(0), [tool, 'half']);
    assert.deepEqual(replacements.splice(0), ['/map/?offline=1']);
    assert.equal(location.hash, '');
    applyHash();
    assert.deepEqual(pages, []);
  }
});
