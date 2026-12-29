import assert from 'node:assert/strict';
import test from 'node:test';
import { Facts } from '../app/facts.js';
import { Live } from '../app/live.js';
import { Times } from '../app/times.js';
import { Ways } from '../app/ways.js';
import { Areas } from '../app/map/areas.js';
import * as snow from '../app/snow.js';
import * as say from '../app/say.js';
import { departure, departureShort, dress, planned } from '../app/parts.js';
// A street running east. Line 0 runs all day and all night, line 1 only on New Year's Eve night, line 2 has one trip at 1:10 AM.
const KX = 111195 * Math.cos((47.6 * Math.PI) / 180), at = (m, side = 0) => [-122.32 + m / KX, 47.6 + side / 111195], E6 = (m) => Math.round((m / KX) * 1e6), H = 3600, NOON = Date.parse('2026-12-29T12:00:00-08:00');
const network = { streets: [{ p: [-122320000, 47600000, E6(4000), 0], row: [['frequent', 0, [0, 1, 2]]] }] }, L = (n, kind) => ({ id: 'metro-' + n, was: [], feed: 'kcm', label: String(n), name: 'A - B', agency: 'Metro', kind, live: ['1_' + n], ways: [{ dir: 0, to: 'East', via: null, path: [1], stops: [[0, 0], [1, 2000], [2, 4000]] }] });
const lines = [L(0, 'frequent'), L(1, 'local'), L(2, 'peak')], stops = [0, 2000, 4000].map((m, i) => ({ id: 'kcm-' + i, was: [], name: 'Stop ' + i, bay: null, kind: 'bus', at: at(m), place: null, live: ['1_10' + i] })).concat([{ id: 'kcm-9', was: [], name: 'Stop 0 again', bay: null, kind: 'bus', at: at(60), place: null, live: [] }]);
const ride = (line, starts, cal, s = [0, 1, 2]) => ({ line, dir: 0, to: 'East', via: null, stops: s, shapes: [[0, 900, 1800]], waits: {}, noOn: [], noOff: [], turns: [], runs: [[0, cal, ...starts]] });
const every = (a, b, step) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, k) => a + k * step), eve = '0000100' + '0'.repeat(83);
const make = () => { const ways = new Ways(network, lines), times = new Times({ calendars: ['1'.repeat(90), eve], rides: [ride(0, every(0, 86400 - 1800, 1800), 0), ride(1, every(20 * H, 28 * H, 1800), 1), ride(2, [25 * H + 600], 0), ride(0, [12 * H + 300], 0, [3, 1, 2])] }, '20261227'), live = new Live({ lines, stops, ways, times }); return new Facts({ lines, stops, places: [], ways, times, live }); };

test('what leaves near a place: nearest stop first, and a line once, at the nearest stop that has it', () => {
  const f = make(), near = f.near(at(100), NOON); assert.deepEqual(near.stops.map((s) => s.name), ['Stop 0 again']); assert.equal(near.stops[0].departures[0].line, 0); assert.ok(near.stops[0].walk >= 1);
  const far = f.near(at(-800), NOON); assert.equal(far.stops[0].name, 'Stop 0', 'nothing within 500 m: it looks up to 1200 m'); const none = f.near(at(-3000), NOON); assert.deepEqual([none.stops.length, none.any], [0, false]); assert.match(say.nearNone(none), /No stop within/);
});
test('a stop that is closed is passed over: the line is found at the next stop that is open', () => {
  const f = make(), shut = { id: 'x', kind: 'stops', label: 'Stop closed', level: 1, lines: [], stops: [3], trips: [] }; f.notices = [shut]; assert.deepEqual(f.near(at(100), NOON).stops.map((s) => s.name), ['Stop 0']);
  f.notices = [{ ...shut, lines: [1] }]; assert.equal(f.near(at(100), NOON).stops[0].name, 'Stop 0 again', 'closed for another line only'); f.notices = [{ ...shut, kind: 'moved' }]; assert.equal(f.near(at(100), NOON).stops[0].name, 'Stop 0 again', 'a stop that moved still counts'); f.notices = [{ ...shut, level: 0 }]; assert.equal(f.near(at(100), NOON).stops[0].name, 'Stop 0 again', 'not yet');
});
test('nothing counts down to a bus that won’t stop: the stop is closed, the line isn’t running, or the trip is cancelled', () => {
  dress(lines, () => '#0a6'); const f = make(), row = (g) => [departure(g, NOON, false), departureShort(g, NOON, false)], shut = { id: 'x', kind: 'stops', label: 'Stop closed', level: 1, lines: [], stops: [3], trips: [] };
  assert.ok(row(f.departures([3], NOON)[0]).every((h) => / min/.test(h) && !/<s>/.test(h))); f.notices = [shut]; const [g] = f.departures([3], NOON); assert.equal(g.shut, 'Stop closed'); assert.ok(row(g).every((h) => /<s>/.test(h) && /Stop closed/.test(h) && !/ min/.test(h)), row(g)[0]); assert.equal(planned([g]), false);
  const both = f.departures([3, 0], NOON).filter((x) => x.line === 0); assert.deepEqual(both.map((x) => [x.stop, x.shut]), [[0, null]], 'the other platform is open');
  f.notices = [{ ...shut, kind: 'route', label: 'Not running', level: 2, stops: [], lines: [0] }]; assert.equal(f.departures([0], NOON).find((x) => x.line === 0).shut, 'Not running'); assert.equal(f.near(at(100), NOON).stops.length, 0); const s = f.service(0, 0, NOON); assert.deepEqual([s.shut, s.every, s.next], ['Not running', null, null]); assert.deepEqual(say.service(s, lines[0], NOON).map((x) => x.text), ['Not running']);
  f.notices = []; const c = f.departures([3], NOON)[0]; c.times.forEach((t) => (t.cancelled = true)); assert.ok(row(c).every((h) => /<s>/.test(h) && /cancelled/.test(h) && !/ min/.test(h)));
});
test('nothing leaves for two hours: it says when the next one does', () => { const f = make(); f.times.runs[0] = f.times.runs[0].slice(0, 1); const n = f.near(at(4000), NOON); assert.equal(n.stops.length, 0); assert.equal(n.any, false, 'the last stop only lets people off'); });
test('the lines of the night: a usual night counts, New Year’s Eve doesn’t', () => { const n = make().night(); assert.deepEqual(n.all.map((x) => x.i), [0]); assert.deepEqual(n.some.map((x) => [x.i, x.trips, x.nights]), [[2, 1, 'every']]); assert.equal(say.nightly(n.some[0]), '1 trip between midnight and 4 AM'); });
test('the key counts lines and how often they run at midday', () => { const [a, b] = make().key([['frequent'], ['local', 'peak']]); assert.deepEqual([a.lines, a.some, a.weekend], [1, 27, 1]); assert.equal(b.midday, 0); assert.match(say.kindly(b), /^2 lines, most of them not at midday/); });

test('snow notices: what is so now counts, advice and plans don’t', () => {
  for (const s of ['Route 44 is on its snow route.', 'Buses are operating on snow routes due to icy streets', 'Snow reroute in effect for Route 2']) assert.equal(snow.says(s).route, true, s);
  for (const s of ['Learn about snow routes before winter.', 'Routes may operate on snow routes this week', 'There are no snow routes in effect', 'Route 44 is not on its snow route', 'Buses have returned to regular routes from snow routes', 'Metro will operate on snow routes starting Tuesday', 'Snow expected. Dress warmly.']) assert.equal(snow.says(s).route, false, s);
  assert.equal(snow.says('The Emergency Snow Network has been activated').network, true); assert.equal(snow.says('The Emergency Snow Network is not in effect').network, false);
});
test('which lines are on snow routes: those a notice names, or all of Metro’s when it names none', () => {
  const n = (id, text, lines) => ({ id, title: text, text: '', lines }); assert.deepEqual(snow.now([n('1:a', 'Route 2 is on its snow route', [2]), n('1:b', 'Detour on Pine', [5])]), { lines: [2], all: false, network: false }); assert.equal(snow.now([n('1:c', 'All buses are on snow routes', [])]).all, true); assert.equal(snow.now([n('29:c', 'Buses are on snow routes', [])]).all, false);
});
test('snow paths: shuttles, old versions and doubles are left out, RapidRide lines are found by their numbers', () => {
  const f = (n, status, c, shuttle = 'No') => ({ properties: { RTE_NUM: n, STATUS: status, SHUTTLE_RTE: shuttle }, geometry: { type: 'LineString', coordinates: c } }), a = [at(0), at(2000), at(4000)], old = [at(20), at(2000, 90), at(3990)], g = { features: [f(44, 'Active', a), f(44, 'Inactive', old), f(44, 'Active', [...a].reverse()), f(673, 'Active', a), f(44, 'Active', [at(0), at(900)], 'Yes'), f(999, 'Active', a)] };
  const p = snow.paths(g, [{ id: 'metro-44' }, { id: 'metro-c-line' }]); assert.deepEqual([...p].map(([i, l]) => [i, l.length]), [[0, 1], [1, 1]]);
});

test('areas: the smallest one under the pointer, only those that show, holes are outside', () => {
  const box = (a, b) => [at(a, a), at(b, a), at(b, b), at(a, b), at(a, a)], areas = [{ kind: 'access', shape: [[box(0, 4000)]] }, { kind: 'flex', name: 'X', at: at(5), hours: [], shape: [[box(1000, 3000), box(1900, 2100)]] }, { kind: 'dart', line: 7, shape: [[box(1200, 1500)]] }], calls = [];
  const map = new Proxy({ getZoom: () => 12 }, { get: (o, k) => o[k] || ((...x) => { calls.push([k, ...x]); }) }), a = new Areas(map, areas, { dart: '#a00', shuttle: '#00a', ink: '#000', paper: '#fff' }, 'lines');
  assert.equal(a.pick(at(1300, 1300)), 2); assert.equal(a.pick(at(1700, 1700)), 1); assert.equal(a.pick(at(2000, 2000)), null, 'in the hole'); assert.equal(a.pick(at(500, 500)), null, 'Access is off'); a.show({ asked: false, access: true }); assert.equal(a.pick(at(1300, 1300)), 0); a.light(1); assert.equal(a.pick(at(1300, 1300)), 1, 'a lit one always shows'); assert.equal(a.of(7), 2); assert.equal(a.of(3), null); assert.ok(a.box(2)[0][0] < a.box(2)[1][0]);
});
