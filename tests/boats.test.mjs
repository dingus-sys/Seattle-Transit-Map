import assert from 'node:assert/strict';
import test from 'node:test';
import { Facts } from '../app/facts.js';
import { Live } from '../app/live.js';
import { Times } from '../app/times.js';
import { Ways } from '../app/ways.js';
import * as say from '../app/say.js';
// one crossing of 10 km, Seattle (7) to Bainbridge (3), a boat every hour each way, 35 minutes; and a closed stop
const KX = 111195 * Math.cos((47.6 * Math.PI) / 180), W = -122.5, at = (m) => [W + m / KX, 47.6], H = 3600, hourly = (min) => [[0, 0, ...Array.from({ length: 18 }, (_, i) => (6 + i) * H + min * 60)]];
const lines = [{ id: 'wsf-seattle-bainbridge-island', feed: 'wsf', was: [], label: 'Ferry', name: 'Washington State Ferries: Seattle – Bainbridge Island', agency: 'Washington State Ferries', kind: 'wsf', live: ['95_73', '95_37'], ways: [{ dir: 0, to: 'Bainbridge Island', via: null, path: [1], stops: [[0, 0], [1, 10000]] }, { dir: 1, to: 'Seattle', via: null, path: [-1], stops: [[1, 0], [0, 10000]] }] }];
const network = { streets: [{ p: [W * 1e6, 47600000, Math.round((10000 / KX) * 1e6), 0], row: [['wsf', 0, [0]]] }] }, S = (id, name, m) => ({ id, was: [], name, code: null, bay: null, kind: 'ferry', at: at(m), place: null, live: ['95_' + id.slice(4)] }), stops = [S('wsf-7', 'Colman Dock ferry terminal', 0), S('wsf-3', 'Bainbridge Island', 10000)];
const ride = (dir, to, order, min) => ({ line: 0, dir, to, via: null, stops: order, shapes: [[0, 2100]], waits: {}, noOn: [], noOff: [], turns: [], runs: hourly(min) }), data = { calendars: ['1'.repeat(90)], rides: [ride(0, 'Bainbridge Island', [0, 1], 0), ride(1, 'Seattle', [1, 0], 30)] };
const T = Date.parse('2026-12-29T13:00:00-08:00'), M = 60000, make = () => { const ways = new Ways(network, lines), times = new Times(data, '20261227'), live = new Live({ lines, stops, ways, times }); return { live, facts: new Facts({ lines, stops, places: [], ways, times, live }) }; };
const boat = (more) => ({ id: '37', name: 'Wenatchee', route: '73', from: 7, to: 3, names: ['Seattle', 'Bainbridge Island'], docked: false, planned: T, left: T + 6 * M, eta: T + 38 * M, lat: at(3000)[1], lon: at(3000)[0], heading: 90, seen: T + 15 * M, ...more });

test('a boat under way: when it left, and when its own system expects it there', () => {
  const { live, facts } = make(), now = T + 15 * M; live.sail([boat()], now); live.settle(now); const v = facts.vehicle('95_37', now); assert.deepEqual(v.next.map((n) => [n.name, (n.time.at - T) / M]), [['Bainbridge Island', 38]]); assert.deepEqual(say.state(v, now, 'boat').map((s) => s.text), ['Left Seattle at 1:06 PM', '3 min late']); assert.equal(v.boat.name, 'Wenatchee');
});
test('it stays with its sailing, round after round', () => { const { live } = make(); for (let k = 0; k < 3; k++) { live.sail([boat({ seen: T + (15 + k) * M })], T + (15 + k) * M); live.settle(T + (15 + k) * M); assert.ok(live.vehicles.get('95_37').run, `round ${k}`); } });
test('at the dock past its time: the terminal still lists it, as late', () => {
  const { live, facts } = make(), now = T + 9 * M; live.sail([boat({ docked: true, left: null, eta: null, seen: now })], now); live.settle(now); const [d] = facts.stop(0, now).departures; assert.equal(d.times[0].at, now); assert.equal(d.times[0].vehicle, '95_37'); assert.equal(d.times[0].boat, 'Wenatchee'); assert.equal(say.state(facts.vehicle('95_37', now), now, 'boat')[0].text, 'Still at the dock in Seattle, was due to leave at 1:00 PM');
});
test('a boat that has left isn’t listed at its dock any more', () => { const { live, facts } = make(), now = T + 7 * M; live.sail([boat({ seen: now })], now); live.settle(now); assert.equal((facts.stop(0, now).departures[0].times[0].at - T) / M, 60); });
test('early at the other side is no warning', () => { const { live, facts } = make(), now = T + 15 * M; live.sail([boat({ left: T, eta: T + 30 * M })], now); live.settle(now); assert.deepEqual(say.state(facts.vehicle('95_37', now), now, 'boat').map((s) => s.text), ['Left Seattle at 1:00 PM']); });
test('a sailing the timetable doesn’t know still says where it goes and when it gets there', () => { const { live, facts } = make(), now = T + 15 * M; live.sail([boat({ planned: T + 11 * M, left: T + 11 * M })], now); live.settle(now); assert.deepEqual(facts.vehicle('95_37', now).next.map((n) => [n.name, (n.time.at - T) / M]), [['Bainbridge Island', 38]]); });
test('room for cars and a cancelled sailing stand on the departure they belong to, and only while fresh', () => {
  const { facts } = make(), now = T + 10 * M; facts.sea = { got: now, tips: new Map([[7, [{ route: '', text: 'Come early' }]]]), sailings: new Map([[7, [{ at: T + 60 * M, to: [3], cars: 12, off: false, name: 'Tacoma' }, { at: T + 120 * M, to: [3], cars: null, off: true, name: '' }]]]) }; const f = facts.stop(0, now), [a, b] = f.departures[0].times; assert.deepEqual([a.cars, a.boat, a.cancelled, b.cancelled], [12, 'Tacoma', false, true]); assert.equal(f.docks[0].id, 7); assert.equal(facts.stop(0, now + 100000).departures[0].times[0].cars, undefined);
});
test('the last one of the day says so, an ordinary one doesn’t', () => { const { facts } = make(), last = (h) => { const now = Date.parse(`2026-12-29T${h}-08:00`), g = facts.stop(0, now).departures[0]; return g.last && say.lastOne(g, now); }; assert.equal(last('22:30:00'), 'Last one today'); assert.equal(last('20:30:00'), null); });
test('a closed stop is marked on its line, not on others', () => { const { facts } = make(); facts.notices = [{ id: 'x', kind: 'stops', label: 'Stop closed', level: 1, lines: [0], stops: [1], trips: [] }]; assert.deepEqual(facts.line(0, 0, T).stops.map((s) => s.trouble), [null, 'Stop closed']); facts.notices[0].lines = [5]; assert.deepEqual(facts.line(0, 0, T).stops.map((s) => s.trouble), [null, null]); });
test('a boat sailing beside its drawn course moves along it, and points along it', () => {
  const { live } = make(); let last = -1e9; for (const [k, m] of [2000, 2600, 3300].entries()) { const now = T + (15 + k) * M; live.sail([boat({ lat: at(m)[1] + 700 / 111195, lon: at(m)[0], heading: 70, seen: now })], now); const v = live.vehicles.get('95_37'), p = live.position(v, now + 60000); assert.ok(Math.abs(p[1] - at(m)[1]) < 1e-5, 'on the line'); assert.ok(p[0] > last); last = p[0]; assert.ok(Math.abs(v.heading - 90) < 1); }
  live.sail([boat({ heading: 250, seen: T + 19 * M })], T + 19 * M); assert.ok(Math.abs(live.vehicles.get('95_37').heading - 270) < 1, 'the other way');
});
test('far from its crossing, or in its slip, a boat is shown where it is', () => { for (const [m, off] of [[3000, 6000], [60, 90], [9950, -120]]) { const { live } = make(), lat = at(m)[1] + off / 111195; live.sail([boat({ lat, lon: at(m)[0] })], T + 15 * M); assert.ok(Math.abs(live.position(live.vehicles.get('95_37'), T + 16 * M)[1] - lat) < 1e-7); } });
