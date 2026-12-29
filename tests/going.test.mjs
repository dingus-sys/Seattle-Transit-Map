import assert from 'node:assert/strict';
import test from 'node:test';
import { clock } from '../app/clock.js';
import { Facts } from '../app/facts.js';
import { Going } from '../app/going.js';
import { Live } from '../app/live.js';
import { Plan } from '../app/plan.js';
import { Times } from '../app/times.js';
import { Ways } from '../app/ways.js';
// A street running east, 8 km. Line 0 drives its first half, line 1 its second; you change at 4 km.
const KX = 111195 * Math.cos((47.6 * Math.PI) / 180), at = (m, side = 0) => [-122.32 + m / KX, 47.6 + side / 111195], E6 = (m) => Math.round((m / KX) * 1e6), T = (h, m = 0) => h * 3600 + m * 60, NOON = Date.parse('2026-12-29T12:00:00-08:00');
const network = { streets: [{ p: [-122320000, 47600000, E6(4000), 0], row: [['frequent', 0, [0]]] }, { p: [-122320000 + E6(4000), 47600000, E6(4000), 0], row: [['local', 0, [1]]] }] };
const L = (n, path, s) => ({ id: 'metro-' + n, was: [], feed: 'kcm', label: String(n), name: 'A - B', agency: 'Metro', kind: 'local', live: ['1_' + n], ways: [{ dir: 0, to: 'East', via: null, path: [path], stops: s }] });
const lines = [L(0, 1, [[0, 0], [1, 2000], [2, 4000]]), L(1, 2, [[2, 0], [3, 2000], [4, 4000]])], stops = [0, 2000, 4000, 6000, 8000].map((m, i) => ({ id: 'kcm-' + i, was: [], name: 'Stop ' + i, bay: null, kind: 'bus', at: at(m), place: null, live: ['1_10' + i] }));
const ride = (line, s, starts) => ({ line, dir: 0, to: 'East', via: null, stops: s, shapes: [[0, 300, 600]], waits: {}, noOn: [], noOff: [], turns: [], runs: [[0, 0, ...starts]] });
const make = () => { const ways = new Ways(network, lines), times = new Times({ calendars: ['1'.repeat(90)], rides: [ride(0, [0, 1, 2], [T(12, 10), T(12, 30)]), ride(1, [2, 3, 4], [T(12, 24), T(12, 54)])] }, '20261227'), live = new Live({ lines, stops, ways, times }), facts = new Facts({ lines, stops, places: [], ways, times, live }), plan = new Plan({ lines, stops, places: [], times }); return { live, facts, going: new Going({ facts, plan }) }; };
const Q = { from: { at: at(-300) }, to: { at: at(8000) }, asked: NOON }, bus = (m, line) => ({ id: '7' + line, route: String(line), trip: 'a', lon: at(m)[0], lat: at(m)[1], time: 0, stop: m < 4000 ? '1_102' : '1_104' });
const drive = (live, m, line, now, late) => { live.know('1', [{ id: '7' + line, trip: 'a', late, stop: '1_102' }], now); live.take('1', [bus(m, line)], now); live.settle(now); };

test('a trip says when to leave, when each bus comes and when you are there', () => {
  const { going } = make(), r = going.ask(Q, NOON), x = r.ways[0].runs[0]; assert.equal(r.why, null); assert.deepEqual([x.leave, x.arrive].map(clock), ['12:05 PM', '12:34 PM']); assert.deepEqual(x.legs.map((l) => l.t), ['walk', 'ride', 'ride']); assert.deepEqual(x.legs.slice(1).map((l) => [l.on.name, l.off.name, clock(l.leave), clock(l.arrive), l.n, l.live.from]), [['Stop 0', 'Stop 2', '12:10 PM', '12:20 PM', 2, 'plan'], ['Stop 2', 'Stop 4', '12:24 PM', '12:34 PM', 2, 'plan']]);
  assert.deepEqual(x.legs[1].path, { way: 0, from: 0, to: 4000 }); assert.equal(x.left, null); assert.equal(x.broken, null);
});
test('a plan left open keeps its place while the bus runs early: you are told to leave sooner', () => { const { going, live } = make(); going.ask(Q, NOON); const now = NOON + 9 * 60000; drive(live, 200, 0, now, -90); const x = going.ask(Q, now).ways[0].runs[0]; assert.equal(clock(x.leave), '12:04 PM'); assert.equal(x.legs[1].live.late, -90); assert.equal(x.legs[1].vehicle, '1_70'); });
test('a late first bus makes you miss the change, and that is said, not hidden', () => {
  const { going, live } = make(); going.ask(Q, NOON); const now = NOON + 13 * 60000; drive(live, 100, 0, now, 420); const x = going.ask(Q, now).ways[0].runs[0]; assert.equal(x.broken.what, 'missed'); assert.equal(x.broken.line, 1); assert.equal(x.broken.after, 0); assert.equal(clock(x.legs[1].arrive), '12:27 PM');
  const again = going.ask({ ...Q, asked: now }, now).ways[0].runs[0]; assert.equal(again.broken, null); assert.equal(clock(again.legs.at(-1).leave), '12:54 PM');                                                        // looking again finds the one you can catch
});
test('a cancelled bus breaks the trip and isn’t offered again', () => { const { going, live } = make(), first = going.ask(Q, NOON).ways[0].runs[0]; live.drop(first.legs[1].trip, true, NOON); const x = going.ask(Q, NOON).ways[0].runs[0]; assert.equal(x.broken.what, 'cancelled'); assert.equal(clock(x.broken.at), '12:10 PM'); assert.equal(clock(going.ask({ ...Q, asked: NOON + 1 }, NOON).ways[0].runs[0].legs[1].leave), '12:30 PM'); });
test('once the bus has gone the trip says so, and stays for those who are on it', () => { const { going } = make(); going.ask(Q, NOON); const x = going.ask(Q, NOON + 15 * 60000).ways[0].runs[0]; assert.equal(clock(x.left), '12:10 PM'); assert.equal(x.broken, null); assert.equal(clock(x.arrive), '12:34 PM'); });
test('too late to walk there, though the bus hasn’t come yet', () => { const { going } = make(); going.ask(Q, NOON); const x = going.ask(Q, NOON + 8 * 60000).ways[0].runs[0]; assert.equal(x.broken.what, 'late'); assert.equal(clock(x.broken.at), '12:05 PM'); });
test('a line whose agency says it isn’t running is left out, unless one of its buses is', () => {
  const { going, facts, live } = make(); facts.notices = [{ id: 'a', kind: 'route', level: 2, lines: [0], stops: [] }]; assert.equal(going.ask(Q, NOON).ways.length, 0); drive(live, 200, 0, NOON + 11 * 60000, 0); assert.equal(going.ask({ ...Q, asked: NOON + 1 }, NOON + 11 * 60000).ways.length > 0, true);
});
test('live news doesn’t touch a trip planned for tomorrow', () => { const { going, facts } = make(); facts.notices = [{ id: 'a', kind: 'route', level: 2, lines: [0], stops: [] }]; const x = going.ask({ ...Q, at: NOON + 86400000 }, NOON).ways[0].runs[0]; assert.equal(clock(x.leave), '12:05 PM'); assert.equal(x.broken, null); });
test('a point on the map is called after the stop beside it', () => { const { going } = make(); assert.equal(going.beside(at(2040, 30)), 'Stop 1'); assert.equal(going.beside(at(1000)), null); });
test('a trip carries the notices of the stops it uses and of its lines as a whole, not of other stops or times', () => {
  const { going, facts } = make(), n = (id, kind, more) => ({ id, kind, label: id, level: 1, title: id, text: '', until: 0, lines: [], stops: [], trips: [], ...more }); facts.notices = [n('Stop closed', 'stops', { lines: [0], stops: [2] }), n('elsewhere', 'stops', { lines: [0], stops: [1] }), n('Detour', 'detour', { lines: [1] }), n('one trip', 'trip', { lines: [0], level: 2 }), n('over by then', 'detour', { lines: [0], until: NOON - 1 }), n('parking', 'facility', { level: 0, stops: [2] }), n('Elevator out', 'facility', { stops: [2], lines: [5] })];
  const r = going.ask(Q, NOON).ways[0].runs[0], rides = r.legs.filter((l) => l.t === 'ride'); assert.deepEqual(r.notices.map((x) => x.id).sort(), ['Detour', 'Elevator out', 'Stop closed']); assert.deepEqual(rides.map((l) => [l.on.trouble, l.off.trouble]), [[null, 'Stop closed'], [null, null]]);
});
