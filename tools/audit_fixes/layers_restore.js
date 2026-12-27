// A layer the rider switches off must still be off after a reload.
// Runs the app's real storage, layer-loading, filter-chip and Layers-page code from web/app.js.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let src;
const cut = (from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a + 1);
  if (a < 0 || b < 0) throw new Error('SETUP_FAILURE cannot locate ' + from);
  return src.slice(a, b);
};

// One page load over the given localStorage contents.
function load(saved) {
  // the map key on the home page: one fake button for each kind or group the real mapKeyHTML draws
  const chips = new Map();
  const drawKey = (html) => {
    chips.clear();
    for (const m of html.matchAll(/<button type="button" class="key-(item|group)[^"]*" data-f="([^"]*)" aria-pressed="(\w+)"/g)) {
      const chip = { dataset: { f: m[2] }, pressed: m[3] === 'true', classList: { contains: (c) => c === 'key-' + m[1] },
        addEventListener(type, fn) { if (type === 'click') chip.click = fn; } };
      chips.set(m[2], chip);
    }
    ctx.bindMapKey({});
  };
  // the Layers page: one fake row and checkbox for each switch the real showLayers draws
  const rows = new Map();
  let drawn = [];
  const view = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.layer' ? drawn : sel === '.key-group, .key-item' ? [...chips.values()] : []),
  };
  const setView = (html) => {
    rows.clear();
    drawn = [...html.matchAll(/data-key="([^"]+)"[\s\S]*?<input type="checkbox" id="[^"]*" (checked)?/g)].map((m) => {
      const input = { checked: !!m[2], addEventListener(type, fn) { if (type === 'change') input.change = fn; } };
      const li = { dataset: { key: m[1] }, classList: { toggle() {} }, querySelector: () => input, addEventListener() {} };
      rows.set(m[1], input);
      return li;
    });
    view.querySelector = (sel) => (sel === '.view-head' ? {} : null);
  };
  const ctx = {
    localStorage: { getItem: (k) => (k in saved ? saved[k] : null), setItem: (k, v) => { saved[k] = String(v); } },
    $: () => null, esc: String, LINE: { light: {} }, FLEX: {}, theme: 'light',
    specialFilter: null, selected: null, panelView: 'home',
    // showHome redraws the key; the map work is left out
    applyLayerToggles() {}, renderLive() {}, showHome() { drawKey(ctx.mapKeyHTML()); }, document: { activeElement: null }, refreshStations() {}, rebuild() {},
    body: () => view, setView, setPanelShell() {}, viewOpts: () => ({}), bindReset() {}, resetViewAC() {},
    layersHead: () => '', swatch: () => '', liveStatusText: () => '', feedText: () => '',
    KEY_NAME: {}, SPECIAL_FILTERS: [], EYE_OFF: '', onlyChipsHTML: () => '', keySymbol: () => '', bikeSwatch: () => '', svcStats: () => null, svcFacts: () => [], bikeLegendCardHTML: () => '', updateLiveHud() {}, redrawLayersHead() {}, showLayers() {}, ROUTES: [], LINEIDX: {},
  };
  vm.createContext(ctx);
  vm.runInContext([
    cut('const store = {', 'const FONT ='),
    cut('const LAYER_GROUPS = [', '// Display settings'),
    cut('const enabled = new Set();', 'let selected = null;'),
    cut('const filterMemory = ', '\n'),
    cut('const KEY_GROUPS = [', '// Night Owl, Snow and Saved'),
    cut('function layersTabHTML() {', '// The bike key: a row per kind'),
  ].join('\n'), ctx);
  ctx.showHome();
  const openLayers = () => { setView(ctx.layersTabHTML()); ctx.bindLayerRows({}); if (!rows.has('pois')) throw new Error('SETUP_FAILURE Layers page has no points-of-interest switch'); };
  return {
    on: (name) => chips.get(name).pressed,
    tap: (name) => chips.get(name).click(),
    layer: (key) => { openLayers(); return rows.get(key).checked; },
    flip: (key, v) => { openLayers(); const input = rows.get(key); input.checked = v; input.change(); },
  };
}

try {
  src = fs.readFileSync(path.join(process.env.CANDIDATE_ROOT, 'web', 'app.js'), 'utf8');

  // first visit: the rider turns the bike network off, then reloads
  let saved = {};
  let page = load(saved);
  if (!page.on('trails')) throw new Error('SETUP_FAILURE bike network is not on for a first visit');
  page.tap('trails');
  if (page.on('trails')) throw new Error('SETUP_FAILURE chip did not switch off');
  if (load(saved).on('trails')) throw new Error('BUG_REPRODUCED bike network switched off by the rider is back on after reload');
  // and on again
  page = load(saved);
  page.tap('trails');
  if (!load(saved).on('trails')) throw new Error('BUG_REPRODUCED bike network switched on again is off after reload');

  // points of interest: off on the Layers page stays off, on again stays on
  saved = {};
  page = load(saved);
  if (!page.layer('pois')) throw new Error('SETUP_FAILURE points of interest are not on for a first visit');
  page.flip('pois', false);
  if (page.layer('pois')) throw new Error('SETUP_FAILURE points-of-interest switch did not switch off');
  if (load(saved).layer('pois')) throw new Error('BUG_REPRODUCED points of interest switched off by the rider are back on after reload');
  load(saved).flip('pois', true);
  if (!load(saved).layer('pois')) throw new Error('BUG_REPRODUCED points of interest switched on again are off after reload');

  // lists saved under the older keys predate the points-of-interest switch: it defaults on,
  // and the rider can then switch it off for good
  for (const key of ['kctm:layers2', 'kctm:layers3']) {
    saved = { [key]: JSON.stringify(['link']) };
    page = load(saved);
    if (page.layer('frequent')) throw new Error('SETUP_FAILURE saved list was not loaded from ' + key);
    if (!page.layer('pois')) throw new Error('BUG_REPRODUCED points of interest not on by default with a list under ' + key);
    page.flip('pois', false);
    page = load(saved);
    if (page.layer('pois')) throw new Error('BUG_REPRODUCED points of interest switched off are back on after reload, older list under ' + key);
    if (!page.layer('link') || page.layer('frequent')) throw new Error('BUG_REPRODUCED older choices lost after saving, older list under ' + key);
  }

  // a device where opening a trail from search had saved a list under the older key
  saved = { 'kctm:layers3': JSON.stringify(['link', 'frequent', 'local', 'trails', 'pois']) };
  page = load(saved);
  if (!page.on('Buses')) throw new Error('SETUP_FAILURE saved list was not loaded');
  page.tap('Buses');
  if (load(saved).on('Buses')) throw new Error('BUG_REPRODUCED buses switched off are back on after reload');

  // a list saved before bikes existed still gets the new bike layer
  if (!load({ 'kctm:layers2': JSON.stringify(['link']) }).on('trails')) throw new Error('BUG_REPRODUCED older saved list lost the default bike layer');
  console.log('REGRESSION_PASS');
} catch (e) {
  console.log(e.message.startsWith('BUG_REPRODUCED') || e.message.startsWith('SETUP_FAILURE') ? e.message : 'SETUP_FAILURE ' + e.stack);
  process.exitCode = 1;
}
