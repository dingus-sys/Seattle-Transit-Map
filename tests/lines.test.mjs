// Hiding a kind closes the gap on its own streets and moves nothing else.   node --test tests/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { beside, bikeWidth, build, layout, offsets, project, width } from '../app/map/geometry.js';

const DEG = 1e6, A = [-122.3, 47.6], flat = (...ps) => ps.flatMap((p, i) => (i ? [Math.round((p[0] - ps[i - 1][0]) * DEG), Math.round((p[1] - ps[i - 1][1]) * DEG)] : [Math.round(p[0] * DEG), Math.round(p[1] * DEG)]));
const P = (x, y) => [A[0] + x / 74970, A[1] + y / 111195];                                // meters east and north of A
const row = (...kinds) => kinds.map((k) => [k, 0, [0]]);
// a street going north with three kinds, a street crossing it with two, and one far away
const NET = { kinds: ['local', 'frequent', 'rapidride', 'link1'], streets: [
  { p: flat(P(0, 0), P(0, 400)), row: row('local', 'frequent', 'link1'), shift: 0 }, { p: flat(P(0, 400), P(0, 800)), row: row('frequent', 'link1'), shift: 0 },
  { p: flat(P(-400, 400), P(0, 400)), row: row('rapidride', 'local'), shift: 0 }, { p: flat(P(0, 400), P(400, 400)), row: row('rapidride'), shift: 0 },
  { p: flat(P(3000, 0), P(3000, 500)), row: row('local', 'frequent'), shift: 0 }],
  strokes: [['frequent', [1, 2]], ['link1', [1, 2]], ['local', [1, -3]], ['rapidride', [3, 4]], ['local', [5]], ['frequent', [5]]] };

test('hiding any kinds never changes the order of the others', () => {
  const kinds = ['a', 'b', 'c', 'd'], r = row(...kinds);
  for (let bits = 0; bits < 16; bits++) { const hidden = new Set(kinds.filter((_, i) => (bits >> i) & 1)), o = offsets(r, hidden, 15); for (let i = 1; i < 4; i++) assert.ok(o[i].at >= o[i - 1].at, `${bits}`); o.forEach((p, i) => assert.equal(p.half === 0, hidden.has(kinds[i]))); }
});
test('a row stands evenly around the middle of its street', () => { for (const hidden of [new Set(), new Set(['b'])]) { const o = offsets(row('a', 'b', 'c'), hidden, 14).filter((p) => p.half); assert.ok(Math.abs(o[0].at - o[0].half + o[o.length - 1].at + o[o.length - 1].half) < 1e-9); } });
test('bands in a row never overlap', () => { const o = offsets([['frequent', 0, [1, 2, 3]], ['local', 0, [4]], ['link1', 0, [5]]], new Set(), 16); for (let i = 1; i < o.length; i++) assert.ok(o[i].at - o[i].half >= o[i - 1].at + o[i - 1].half); });

const lines = (z, hidden) => { const m = build(NET), d = layout(m, z, hidden); return m.strokes.map((s) => ({ kind: s.kind, street: [...m.seg.subarray(s.first, s.first + s.count)].map((k) => m.segs[k].street + 1), pts: [...Array(s.count)].map((_, i) => { const k = (s.first + i) * 4; return [m.x[s.first + i], m.y[s.first + i], ...d.subarray(k, k + 4)]; }) })); };
test('a street without the hidden kind doesn\'t move, in any view', () => {
  for (const z of [11, 13, 15, 17]) for (const kind of ['link1', 'rapidride']) {
    const before = lines(z, new Set()), after = lines(z, new Set([kind]));
    before.forEach((s, n) => { if (s.kind === kind) return; if (s.street.every((x) => !NET.streets[Math.abs(x) - 1].row.some((b) => b[0] === kind))) assert.deepEqual(after[n].pts, s.pts, `${s.kind} at ${z}`); });
  }
});
test('bands that run on together stay parallel through a junction', () => {
  const [f, l] = ['frequent', 'link1'].map((k) => lines(15, new Set(['local'])).find((s) => s.kind === k && Math.abs(s.street[0]) === 1));
  const gap = f.pts.map((p, i) => Math.hypot(p[2] - l.pts[i][2], p[3] - l.pts[i][3])); assert.ok(Math.max(...gap) - Math.min(...gap) < 0.05, `${Math.min(...gap)} to ${Math.max(...gap)}`);
});
test('a line never jumps sideways from one point to the next', () => {
  for (const z of [11, 12.5, 14, 16, 18]) for (const s of lines(z, new Set())) for (let i = 1; i < s.pts.length; i++) { const [a, b] = [s.pts[i - 1], s.pts[i]], mpp = 40075016.686 * Math.cos(47.6 * Math.PI / 180) / 512 / 2 ** z, along = Math.hypot(b[0] - a[0], b[1] - a[1]) / mpp; assert.ok(Math.hypot(b[2] - a[2], b[3] - a[3]) < 0.9 * along + 1.2, `${s.kind} at ${z}: ${Math.hypot(b[2] - a[2], b[3] - a[3]).toFixed(1)} px over ${along.toFixed(1)}`); }
});
test('right of travel is right: going north, the last band of a row lies to the east', () => { const s = lines(16, new Set()).find((x) => x.kind === 'link1'); assert.ok(s.pts[3][2] > 1); });
test('positions come out where they are', () => { const [x, y] = project(-122.33, 47.61); assert.ok(Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6); assert.ok(Math.abs(project(-122.32, 47.61)[0] - 751) < 2); });
test('others are thinner than the leaders, most of all zoomed out', () => { for (const z of [10, 13, 16]) assert.ok(width('local', z) < width('frequent', z)); assert.ok(width('local', 10) / width('frequent', 10) < width('local', 16) / width('frequent', 16)); });
test('a bike lane keeps its side and stays clear of the row, whatever is hidden', () => {
  const kinds = ['a', 'b', 'c'], r = row(...kinds);
  for (const z of [11, 14, 17]) for (const side of [1, -1]) for (let bits = 0; bits < 8; bits++) {
    const hidden = new Set(kinds.filter((_, i) => (bits >> i) & 1)), at = beside(r, hidden, z, side); assert.equal(Math.sign(at), side);
    for (const p of offsets(r, hidden, z).filter((q) => q.half)) assert.ok(side * (at - p.at) >= p.half + bikeWidth(z) / 2, `${z} ${side} ${bits}`);
  }
});
test('a trail beside a road keeps its own distance once that is farther than the row', () => { const near = beside(row('a'), new Set(), 12, 1, 0, 20), far = beside(row('a'), new Set(), 18, 1, 0, 20); assert.ok(near < 6); assert.ok(far > 40); });
test('hiding Link moves no bike lane on another street', () => {
  const bikes = { routes: [{ name: 'x', kind: 'lane', miles: 1 }], pieces: [{ route: 0, name: 'x', s: [[5, 0, 400, 1]] }, { route: 0, name: 'x', s: [[-5, 50, 450, -1]] }] }, m = build(NET, bikes), show = (h) => { const d = layout(m, 16, h); return m.strokes.filter((s) => s.bike).map((s) => [...d.subarray(s.first * 4, (s.first + s.count) * 4)]); };
  assert.equal(show(new Set()).length, 2); assert.deepEqual(show(new Set()), show(new Set(['link1']))); assert.ok(show(new Set())[0][0] > 0 && show(new Set())[1][0] > 0, 'both on the east side, whichever way they were written down');
});
