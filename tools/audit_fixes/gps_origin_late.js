// A late GPS reply does not replace a trip start the rider chose.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let code;
try {
  const source = fs.readFileSync(path.join(process.env.CANDIDATE_ROOT || process.cwd(), 'web/app.js'), 'utf8');
  code = ['updateDirInputs', 'startMapPick', 'cancelMapPick', 'openTripPlanner', 'planTripTo', 'planTripFrom',
    'focusDirField', 'handleMapClickForDirections', 'showDirSuggestionsBox', 'hideDirSuggestionsBox', 'renderDirSuggestions']
    .map((name) => {
      const start = source.indexOf('  function ' + name + '(');
      if (start < 0) throw new Error('Missing function ' + name);
      const rest = source.slice(start);
      const end = /^  \}[ \t]*\r?$/m.exec(rest);
      if (!end) throw new Error('Missing function boundary for ' + name);
      return rest.slice(0, end.index + end[0].length);
    }).join('\n');
} catch (e) {
  console.log('SETUP_FAILURE ' + e.message);
  process.exit(1);
}

const destination = { lat: '47.61', lon: '-122.33', name: 'Station' };
const position = { coords: { latitude: 47.62, longitude: -122.34 } };
const here = { lat: 47.62, lon: -122.34, name: 'Your location', isLocation: true };

function fixture(cached = null) {
  const pending = [], toasts = [], focus = [], plans = [];
  const noop = () => {};
  const elements = new Map();
  const $ = (sel) => {
    if (!elements.has(sel)) {
      elements.set(sel, { value: '', hidden: false, style: {}, classList: { add: noop, toggle: noop, remove: noop }, setAttribute: noop, contains: () => false, focus() { focus.push(sel); } });
    }
    return elements.get(sel);
  };
  const ctx = vm.createContext({
    $, document: { activeElement: null }, SCHED: true, userCoords: cached, dirOrigin: null, dirDest: null, panelView: 'map',
    mapPickField: null, dirActiveField: null, tripSerial: 0, currentDirSuggestions: [], dirDebounceTimer: null,
    map: { getCanvas: () => ({ style: {}, focus() {} }) },
    navigator: { geolocation: { getCurrentPosition(success, failure) { pending.push({ success, failure }); } } },
    setTimeout: noop, clearTimeout: noop, isNarrow: () => false, getFavs: () => ({ trips: [] }),
    searchLocalStopsAndPois: () => [{ kind: 'station', name: 'Northgate', desc: 'Light rail / rail station', lat: 47.70, lon: -122.32 }],
    getPlaceBadge: () => ({ label: 'Station' }), paintDirSuggestions: noop,
    setPanelShell: noop, closeTripPlanner: noop, syncDirTimeControls: noop, openSheet: noop, renderTripPlanView: noop,
    showToast: (m) => toasts.push(m), announce: noop,
    executeTripPlan() { plans.push(ctx.dirOrigin); },
  });
  vm.runInContext(code, ctx);
  ctx.planTripTo(destination);
  assert.equal(pending.length, cached ? 0 : 1, 'SETUP_FAILURE unexpected GPS request count');
  const reset = () => { toasts.length = 0; focus.length = 0; plans.length = 0; };
  return { ctx, pending, toasts, focus, plans, reset };
}

const choosers = {
  'map pick': (ctx) => {
    ctx.startMapPick('orig');
    ctx.handleMapClickForDirections({ lat: 47.60, lng: -122.31 });
  },
  'search list': (ctx) => {
    ctx.$('#dirOrig').value = 'Northgate';
    ctx.renderDirSuggestions('Northgate');
    ctx.currentDirSuggestions[0].action();
  },
};

// A late reply, good or bad, leaves a rider-changed trip alone.
const changes = {
  ...choosers,
  'leaving directions': (ctx) => { ctx.panelView = 'map'; },
  'a newer trip to the same place': (ctx) => { ctx.planTripTo(destination); },
  'a new start-from trip': (ctx) => { ctx.planTripFrom({ lat: 47.5, lon: -122.2, name: 'Elsewhere' }); },
};
for (const [label, change] of Object.entries(changes)) {
  for (const reply of ['success', 'failure']) {
    const f = fixture();
    change(f.ctx);
    const origin = f.ctx.dirOrigin, shown = f.ctx.$('#dirOrig').value;
    f.reset();
    f.pending[0][reply](reply === 'success' ? position : { code: 3 });
    const at = `after ${label}, late ${reply}`;
    assert.equal(f.ctx.dirOrigin, origin, `BUG_REPRODUCED: ${at} changed the origin`);
    assert.equal(f.ctx.$('#dirOrig').value, shown, `BUG_REPRODUCED: ${at} changed the From field`);
    assert.deepEqual(f.plans, [], `BUG_REPRODUCED: ${at} replanned`);
    assert.deepEqual(f.toasts, [], `BUG_REPRODUCED: ${at} showed a message`);
    assert.deepEqual(f.focus, [], `BUG_REPRODUCED: ${at} moved focus`);
    if (reply === 'success') {
      assert.deepEqual({ ...f.ctx.userCoords }, { lat: 47.62, lng: -122.34 }, `BUG_REPRODUCED: ${at} did not record the location`);
    }
  }
}

// The rider does nothing: GPS still fills the start and plans.
{
  const f = fixture();
  f.reset();
  f.pending[0].success(position);
  assert.deepEqual({ ...f.ctx.dirOrigin }, here, 'BUG_REPRODUCED: GPS did not fill the origin');
  assert.equal(f.ctx.$('#dirOrig').value, 'Your location', 'BUG_REPRODUCED: From field not filled');
  assert.equal(f.plans.length, 1, 'BUG_REPRODUCED: GPS did not plan the trip');
}
{
  const f = fixture();
  f.reset();
  f.pending[0].failure({ code: 1 });
  assert.deepEqual(f.toasts, ['Enter starting location above'], 'BUG_REPRODUCED: failure message missing');
  assert.deepEqual(f.focus, ['#dirOrig'], 'BUG_REPRODUCED: failure did not focus From');
}
// The newer of two requests still works.
{
  const f = fixture();
  f.ctx.planTripTo(destination);
  f.reset();
  f.pending[1].success(position);
  assert.deepEqual({ ...f.ctx.dirOrigin }, here, 'BUG_REPRODUCED: newer request did not fill the origin');
  assert.equal(f.plans.length, 1, 'BUG_REPRODUCED: newer request did not plan');
}
// Cached coordinates plan immediately.
{
  const f = fixture({ lat: 47.58, lng: -122.29 });
  assert.equal(f.ctx.dirOrigin.name, 'Your location', 'BUG_REPRODUCED: cached origin missing');
  assert.equal(f.plans.length, 1, 'BUG_REPRODUCED: cached trip not planned');
}
console.log('REGRESSION_PASS');
