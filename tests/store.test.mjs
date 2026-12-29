import assert from 'node:assert/strict';
import test from 'node:test';
const kept = new Map(); globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }; const store = await import('../app/store.js'), put = (k, v) => kept.set(k, JSON.stringify(v));
test('the first time, the choices made on today’s site come along, but bikes start off', () => {
  kept.clear(); assert.deepEqual([store.choices().bikes, store.choices().hidden, store.choices().asked, store.choices().access], [false, [], true, false]); put('kctm:layers4', ['link', 'rail', 'rapid', 'frequent', 'local', 'trails', 'dart', 'access', 'live', 'stops']); put('kctm:theme', 'dark'); put('kctm:settings', { thickness: 'bold', tags: 'fewer' });
  const c = store.choices(); assert.deepEqual(c.hidden.sort(), ['ferry', 'monorail', 'streetcar', 'watertaxi', 'wsf']); assert.deepEqual([c.bikes, c.theme, c.asked, c.access, c.vehicles, c.stops, c.landmarks, c.thick, c.numbers], [false, 'dark', true, true, true, true, false, true, false]);
  put('stm_v2', { bikes: true, hidden: 'broken' }); assert.deepEqual([store.choices().bikes, store.choices().hidden, store.choices().theme], [true, [], null], 'once chosen here, the old ones no longer count');
});
test('stars: written as today’s site writes them, trips can be forgotten, broken ones do no harm', () => {
  kept.clear(); put('stm_favs_v2', { routes: ['metro-44'], stops: ['kcm-1'], at: { 'kcm-1': ['A', 47, -122] }, trips: [{ id: 'trip-1' }, null, { id: 'trip-2' }], later: 1 }); store.forget('trip-1'); const s = JSON.parse(kept.get('stm_favs_v2')); assert.deepEqual([s.trips.filter(Boolean).map((t) => t.id), s.later, s.routes], [['trip-2'], 1, ['metro-44']]);
  put('stm_favs_v2', 'nonsense'); assert.deepEqual(store.stars().routes, []);
  const ok = { lat: 47.6, lon: -122.3, name: 'A' }, here = { isLocation: true, name: 'Your location' }; put('stm_favs_v2', { trips: [null, {}, { id: 'a', orig: ok, dest: { lat: 'x', lon: 1 } }, { id: 'b', orig: here, dest: ok }, { id: 'c', orig: ok, dest: { lat: 947, lon: 1 } }] }); assert.deepEqual(store.stars().trips.map((t) => t.id), ['b'], 'only trips that can be used are offered'); assert.equal(store.tripAt({ here: true, at: [0, 0] }, { at: [-122.3, 47.6] }), 3);
});
test('links', () => {
  const l = store.fromLink; assert.deepEqual(l('#loc=47.62050,-122.34930,16/Space%20Needle'), { pos: [-122.3493, 47.6205], zoom: 16, name: 'Space Needle' }); assert.deepEqual(l('#loc=47.6,-122.3,14z'), { pos: [-122.3, 47.6], zoom: 14, name: '' }); assert.equal(l('#loc=0,0').outside, true);
  assert.deepEqual(l('#stop-kcm-1@47.6,-122.3'), { what: 'stop', id: 'kcm-1', at: [-122.3, 47.6] }); assert.deepEqual(['layers', 'legend', 'alerts', 'about', 'saved', 'night', 'snow'].map((x) => l('#' + x).menu), ['map', 'key', 'alerts', 'about', 'saved', 'night', 'snow']); assert.equal(l('#%E0%A4%A'), null); assert.equal(l('#whatever'), null);
});
