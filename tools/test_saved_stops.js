// Saved stops across feed updates: node tools/test_saved_stops.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', 'web/app.js'), 'utf8');
const favs = app.slice(app.indexOf('  const FAVS_KEY = '), app.indexOf('  function announce('));
const distance = app.slice(app.indexOf('  function distMeters('), app.indexOf('  function getPlannerStops('));
const load = new Function('localStorage', `
  let STOPS = null, stopIndex = {}, specialFilter = null;
  const showToast = () => {};
  ${distance}
  ${favs}
  return { getFavs, isFav, toggleFav, toggleFavTrip, removeFavTrip, setStops(stops, stations) {
    STOPS = { stops, stations };
    stopIndex = {};
    for (const s of [...stops, ...stations]) {
      stopIndex[s.id] = s;
      for (const id of s.alias || []) stopIndex[id] = s;
    }
  } };
`);

const key = 'stm_favs_v2';
const stop = (id, meters = 0, name = 'Pine Street') => ({ id, name, lat: 47.6 + meters / 111195, lon: -122.3 });
const place = ({ name, lat, lon }) => [name, lat, lon];
const anchor = place(stop('old'));
function setup(saved) {
  const storage = new Map([[key, JSON.stringify(saved)]]);
  return {
    ...load({ getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) }),
    stored: () => JSON.parse(storage.get(key)),
  };
}
function test(name, fn) { fn(); console.log('PASS ' + name); }

test('an older record gains a place once the stop is loaded', () => {
  const saved = setup({ stops: ['old', 'missing'] });
  assert.deepEqual(saved.getFavs().stops, ['old', 'missing']);
  assert.deepEqual(saved.stored(), { stops: ['old', 'missing'] });
  saved.setStops([stop('old')], []);
  assert.deepEqual(saved.getFavs().stops, ['old', 'missing']);
  assert.deepEqual(saved.stored().at, { old: anchor });
});

test('saving and removing a shared stop through either id uses one place', () => {
  const saved = setup({});
  saved.setStops([{ ...stop('old'), alias: ['alias'] }], []);
  assert.equal(saved.toggleFav('stop', 'alias'), true);
  assert.deepEqual(saved.stored().stops, ['alias']);
  assert.deepEqual(saved.stored().at, { alias: anchor });
  assert.equal(saved.isFav('stop', 'old'), true);
  assert.equal(saved.toggleFav('stop', 'old'), false);
  assert.deepEqual(saved.stored().stops, []);
  assert.deepEqual(saved.stored().at, {});
});

test('an id within 250 m keeps its original anchor even if its name changes', () => {
  const record = { stops: ['old'], at: { old: anchor } };
  const saved = setup(record);
  saved.setStops([stop('old', 249, 'Renamed'), stop('new')], []);
  assert.deepEqual(saved.getFavs().stops, ['old']);
  assert.deepEqual(saved.stored(), record);
});

test('a reused id moves to the nearest same-name stop, including stations', () => {
  const saved = setup({ stops: ['old', 'other'], at: { old: anchor } });
  const nearest = stop('new', 19, '  PINE   street ');
  const other = stop('other', 10, 'Cedar Street');
  saved.setStops([stop('old', 251), stop('farther', 40), other], [nearest]);
  assert.deepEqual(saved.getFavs().stops, ['new', 'other']);
  assert.equal(saved.isFav('stop', 'old'), false);
  assert.equal(saved.isFav('stop', 'new'), true);
  assert.deepEqual(saved.stored().stops, ['new', 'other']);
  assert.deepEqual(saved.stored().at, { new: place(nearest), other: place(other) });
});

test('an unmatched stop stays hidden through other edits and can recover later', () => {
  const record = { routes: ['r1'], stops: ['old'], at: { old: anchor }, trips: [] };
  const saved = setup(record);
  saved.setStops([stop('old', 251), stop('too-far', 61), stop('wrong-name', 10, 'Cedar Street')], []);
  assert.deepEqual(saved.getFavs().stops, []);
  assert.equal(saved.isFav('stop', 'old'), false);
  assert.deepEqual(saved.stored(), record);
  assert.equal(saved.toggleFav('route', 'r2'), true);
  assert.equal(saved.toggleFav('stop', 'wrong-name'), true);
  assert.equal(saved.toggleFav('stop', 'wrong-name'), false);
  saved.toggleFavTrip({ name: 'Start', lat: 47.6, lon: -122.3 }, { name: 'End', lat: 47.7, lon: -122.3 });
  assert.equal(saved.stored().trips.length, 1);
  saved.removeFavTrip(saved.stored().trips[0].id);
  assert.deepEqual(saved.stored(), { ...record, routes: ['r1', 'r2'] });

  const replacement = stop('new', 59);
  saved.setStops([replacement], []);
  assert.deepEqual(saved.getFavs().stops, ['new']);
  assert.deepEqual(saved.stored().at, { new: place(replacement) });
});

test('swapped ids keep both stop anchors', () => {
  const record = { stops: ['a', 'b'], at: { a: anchor, b: place(stop('b', 300, 'Cedar Street')) } };
  const saved = setup(record);
  saved.setStops([stop('a', 300, 'Cedar Street'), stop('b')], []);
  assert.deepEqual(saved.getFavs().stops, ['b', 'a']);
  assert.deepEqual(saved.stored().at, { a: record.at.b, b: record.at.a });
});

test('a recovered stop can be shown while its id is still needed by a hidden favorite', () => {
  const record = { stops: ['a', 'b'], at: { a: anchor, b: place(stop('b', 300, 'Cedar Street')) } };
  const saved = setup(record);
  saved.setStops([stop('b')], []);
  assert.deepEqual(saved.getFavs().stops, ['b']);
  assert.deepEqual(saved.stored(), record);
  assert.equal(saved.toggleFav('stop', 'b'), false);
  assert.deepEqual(saved.stored().stops, ['b']);
  assert.deepEqual(saved.stored().at, { b: record.at.b });
  assert.equal(saved.isFav('stop', 'b'), false);
});
