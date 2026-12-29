import assert from 'node:assert/strict';
import test from 'node:test';
import { build, layout, metersPerPixel } from '../app/map/geometry.js';
import { Picker } from '../app/map/pick.js';
// two streets crossing: a bus street going east with a frequent and a local band, and a train going north over it
const NET = { kinds: ['local', 'frequent', 'link1'], streets: [
  { p: [-122320000, 47660000, 10000, 0], row: [['frequent', 0, [0]], ['local', 0, [1]]], shift: 0 },
  { p: [-122315000, 47655000, 0, 10000], row: [['link1', 0, [2]]], shift: 0 }], strokes: [['frequent', [1]], ['local', [1]], ['link1', [2]]] };
const m = build(NET), z = 15, d = layout(m, z), n = m.x.length, still = new Float32Array(n * 3); for (let i = 0; i < n; i++) still.set([m.x[i], m.y[i], m.s[i]], i * 3);
const p = new Picker({ still, seg: m.seg, segs: Int32Array.from(m.segs.flatMap((g) => [g.street, g.band, g.way, 0])), strokes: m.strokes }), px = metersPerPixel(z), TOP = { local: 0, frequent: 1, link1: 2 }, rank = (k) => TOP[k];
const [cx, cy] = [(Math.min(...m.x) + Math.max(...m.x)) / 2, m.y[0]], find = (dx, dy, hold, r = rank) => p.find([cx - 200 + dx * px, cy + dy * px], z, d, 1, r, 7, hold);
test('each band answers for itself', () => { assert.equal(find(0, -3).kind, 'frequent'); assert.equal(find(0, 3).kind, 'local'); });                    // going east, left is north, and y grows southward
test('too far from everything, nothing', () => { assert.equal(find(0, -40), null); assert.ok(find(0, -11)); });
test('where a train passes over a bus, the train answers', () => { const x = m.x[m.strokes.find((s) => s.kind === 'link1').first]; assert.equal(p.find([x, cy - 2 * px], z, d, 1, rank).kind, 'link1'); });
test('between two lines the last answer is kept until the pointer is on the other one', () => { const h = find(0, -3); assert.equal(find(0, 0.2, h).kind, 'frequent'); assert.equal(find(0, 3, h).kind, 'local'); });
test('a hidden kind never answers', () => assert.equal(find(0, 3, null, (k) => (k === 'local' ? -1 : TOP[k])).kind, 'frequent'));
