// Run with Node against the checked-in network, without the browser.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const geom = new Function(read('web/geom.js') + ';return KCTMGeom;')();
const app = read('web/app.js');
const { cat, dkey } = new Function(app.slice(app.indexOf('  const CAT = {'), app.indexOf('  const isRailRoute')) + ';return { cat: CAT, dkey };')();
const net = JSON.parse(read('site/data/network.json'));
const routes = new Map(JSON.parse(read('site/data/routes.json')).routes.map((r, rank) => [r.id, { ...r, rank }]));
const lines = net.lines.map((id) => ({ ...routes.get(id), cat: dkey(routes.get(id)) }));
const engine = geom.createEngine({ edges: net.edges, lines, cat, gap: 0 });
const params = (z, u, cap, selIdx) => ({ z, zs: z, zNow: z, u, capU: cap / u, selIdx,
  keyOn: Object.fromEntries(Object.keys(cat).map((k) => [k, true])),
  view: [-100000, -150000, 100000, 150000], tags: { gap: 560, every: 1200, any: 88, busZ: 10 },
  wscale: z === 10 ? { local: 0.82, peak: 0.738, shuttle: 0.7216, dart: 0.7216 } : {},
  theme: 'l', colors: { local: '#444' } });
const meters = (p) => geom.toM(...p);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const ends = (c) => [c[0], c.at(-1)];

function select(id, z, u, cap) {
  const i = net.lines.indexOf(id);
  assert(i >= 0, id);
  const { selFeats } = engine.build(params(z, u, cap, i));
  return {
    edge: (match) => net.edges.findIndex((e) => e.l.includes(i) && match(e.c)),
    drawn: (e) => {
      assert(e >= 0, `mapped edge for ${id}`);
      return selFeats.find((f) => f.properties.e === e)?.geometry.coordinates;
    },
  };
}

function distanceToLine(p, line) {
  let nearest = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    nearest = Math.min(nearest, dist(p, [a[0] + t * dx, a[1] + t * dy]));
  }
  return nearest;
}

test('WTA 3 keeps the shared cut between its airport loop and approach at z18', () => {
  const junction = [-122.53072, 48.7941];
  const route = select('wta-3', 18, 3.6, 70);
  const loop = route.drawn(route.edge((c) => ends(c).every((p) => same(p, junction))));
  const approach = route.drawn(route.edge((c) => ends(c).filter((p) => same(p, junction)).length === 1));
  assert(loop && approach);
  const gap = Math.min(...ends(loop).flatMap((a) => ends(approach).map((b) => dist(meters(a), meters(b)))));
  const px = gap / (geom.MPP0 / 2 ** 18);
  assert(px <= 2, `gap at the shared cut is ${px.toFixed(1)} px`);
  assert(!same(...ends(loop)), 'the joined loop must keep both of its original cuts');
});

test('a standalone NAS Whidbey Island shuttle loop stays closed', () => {
  const junction = [-122.630318, 48.293898];
  const route = select('island-naswi-am', 18, 3.6, 70);
  const loop = route.drawn(route.edge((c) => ends(c).every((p) => same(p, junction))));
  assert(loop && loop.length > 3);
  assert.deepEqual(...ends(loop));
});

test('Annapolis Foot Ferry reaches its mapped near reversal', () => {
  const turn = [-122.61658, 47.5477];
  const route = select('kt-annapolis-foot-ferry', 18, 3.6, 70);
  const drawn = route.drawn(route.edge((c) => c.some((p) => same(p, turn))));
  assert(drawn);
  const miss = distanceToLine(meters(turn), drawn.map(meters));
  assert(miss <= 6, `drawn ferry misses the mapped turn by ${miss.toFixed(1)} m`);
});

test('Sound Transit 574 still draws its Lakewood turnaround at z10', () => {
  const junction = [-122.479457, 47.16305];
  const route = select('sound-transit-574', 10, 0.92, 9);
  const drawn = route.drawn(route.edge((c) => ends(c).every((p) => same(p, junction))));
  assert(drawn, 'turnaround disappeared');
  const [origin, ...points] = drawn.map(meters);
  const fromOrigin = points.map(([x, y]) => [x - origin[0], y - origin[1]]);
  const area = Math.abs(fromOrigin.slice(1).reduce((sum, [x, y], i) => {
    const [ax, ay] = fromOrigin[i];
    return sum + ax * y - ay * x;
  }, 0)) / 2;
  assert(area > 500, `turnaround encloses only ${area.toFixed(0)} m²`);
});
