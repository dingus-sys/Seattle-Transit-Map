// Where every line lies at a zoom, for the whole network at once. No map and no page in here: it runs in the worker and in tests.
//
// A stroke is one kind of service followed through many streets. On each street it has a place in the row (so many pixels
// right of the middle). To get from one place to the next without a jog, the place and the direction are averaged over a
// stretch of the stroke: the line glides through a junction and rounds its corners. Every band uses the same stretch, so
// bands that run together stay exactly parallel. Nothing here looks at any other street: that is why hiding a kind can't
// move a line somewhere else.

export const LAT = 47.6, EARTH = 40075016.686 * Math.cos((LAT * Math.PI) / 180);       // the world's width in meters, measured here
const mercY = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
export const ORIGIN = [(-122.33 + 180) / 360, mercY(47.61)];                            // positions are kept relative to this, so they stay exact in 32 bits
export const project = (lon, lat) => [((lon + 180) / 360 - ORIGIN[0]) * EARTH, (mercY(lat) - ORIGIN[1]) * EARTH];   // meters, y going south
export const metersPerPixel = (z) => EARTH / (512 * 2 ** z);

// width in pixels by zoom: [zoom, width]. Trains, RapidRide and frequent buses lead; the others start as a hairline.
const LEAD = [[9, 1.5], [11, 2.4], [13, 3.9], [15, 5.6], [17, 9]], REST = [[9, 0.5], [11, 0.8], [13, 2.0], [15, 4.2], [17, 7]], WATER = [[9, 1.2], [12, 2.1], [17, 3.4]];
const SIZE = { link1: 1.15, link2: 1.15, linkT: 1.05, sounder: 0.9, streetcar: 0.95, monorail: 0.95, rapidride: 1.05, swiftOR: 1, swiftBL: 1, swiftGN: 1, frequent: 0.95 };
const at = (table, z) => { let i = 1; while (i < table.length - 1 && table[i][0] < z) i++; const [a, b] = [table[i - 1], table[i]], t = Math.min(1, Math.max(0, (z - a[0]) / (b[0] - a[0]))); return a[1] + (b[1] - a[1]) * t; };
let BOLD = 1; /** Thicker lines for whoever wants them: every width times this. */ export const bold = (k) => { BOLD = k; };
export const width = (kind, z, lines = 1) => BOLD * (['ferry', 'wsf', 'watertaxi'].includes(kind) ? at(WATER, z) : at(SIZE[kind] ? LEAD : REST, z) * (SIZE[kind] || 1)) * (1 + Math.min(0.7, Math.log2(Math.max(1, lines)) * 0.22));
const BIKE = [[9, 0.6], [11, 1], [13, 1.7], [15, 3.2], [17, 5.5]]; export const bikeWidth = (z) => BOLD * at(BIKE, z);
export const GAP = 0.9;                                                                  // pixels between two bands
export const glide = (z) => 7 * at(LEAD, z);                                             // half the stretch a line takes to change its place, in pixels

/** Each band's place in its row: [{at, half}] in pixels, right of the middle. A hidden band has half 0 and stands where it closed up. */
export function offsets(row, hidden, z) {
  const wide = row.map(([kind, , lines]) => (hidden.has(kind) ? 0 : width(kind, z, lines.length)));
  const shown = wide.filter((w) => w).length; let x = -(wide.reduce((a, b) => a + b, 0) + GAP * Math.max(0, shown - 1)) / 2;
  return wide.map((w) => { const place = { at: w ? x + w / 2 : x, half: w / 2 }; if (w) x += w + GAP; return place; });
}

const unpack = (p) => { const out = []; let x = 0, y = 0; for (let i = 0; i < p.length; i += 2) { x += p[i]; y += p[i + 1]; out.push(project(x / 1e6, y / 1e6)); } return out; };
const NEAR = [3, 8, 18, 40, 85, 170], LONGEST = 260;                                      // extra points this far (meters) from a corner or junction, and no gap longer than this

/** How far right of the middle a bike lane runs (side 1; left is -1): just outside the bands that show, or its own distance if that is farther. */
export function beside(row, hidden, z, side, shift = 0, own = 0) {
  const shown = offsets(row, hidden, z).filter((p) => p.half), unit = width('frequent', z) + GAP, edge = shown.length ? (side > 0 ? shown[shown.length - 1].at + shown[shown.length - 1].half : shown[0].half - shown[0].at) + side * shift * unit : 0;
  return side * Math.max(edge + (shown.length ? GAP : 0) + bikeWidth(z) / 2, own / metersPerPixel(z));
}

/** The parts that never change: points along every stroke, and which stretch of street each belongs to. Bikes, if given, come first and are kinds of their own ("bike-lane"). */
export function build(network, bikes = null) {
  const streets = network.streets.map((s) => unpack(s.p)), key = (i, last) => { const p = network.streets[i].p; let x = p[0], y = p[1]; if (last) for (let k = 2; k < p.length; k += 2) { x += p[k]; y += p[k + 1]; } return x + ',' + y; };
  const nodes = streets.map((_, i) => [key(i, false), key(i, true)]);
  const X = [], Y = [], S = [], SEG = [], strokes = [], segs = [];
  const order = [...network.strokes.keys()].sort((a, b) => network.kinds.indexOf(network.strokes[a][0]) - network.kinds.indexOf(network.strokes[b][0]) || a - b);   // lowest kind first: this is also the drawing order
  for (const n of order) {
    const [kind, path] = network.strokes[n];
    trace(kind, path.map((x) => { const i = Math.abs(x) - 1; return { ps: x > 0 ? streets[i] : [...streets[i]].reverse(), ends: x > 0 ? nodes[i] : [nodes[i][1], nodes[i][0]], seg: { street: i, way: Math.sign(x), band: network.streets[i].row.findIndex((b) => b[0] === kind) } }; }));
  }
  function trace(kind, parts) {
    const first = X.length, joints = [];
    let s = 0;
    parts.forEach(({ ps, ends, seg }, k) => {
      const mine = segs.push(seg) - 1;
      const cum = [0]; for (let j = 1; j < ps.length; j++) cum.push(cum[j - 1] + Math.hypot(ps[j][0] - ps[j - 1][0], ps[j][1] - ps[j - 1][1]));
      const full = cum[cum.length - 1], marks = new Set(cum), sharp = [0, full];
      for (let j = 1; j < ps.length - 1; j++) { const a = Math.atan2(ps[j][1] - ps[j - 1][1], ps[j][0] - ps[j - 1][0]), b = Math.atan2(ps[j + 1][1] - ps[j][1], ps[j + 1][0] - ps[j][0]); let t = Math.abs(a - b); if (t > Math.PI) t = 2 * Math.PI - t; if (t > 0.3) sharp.push(cum[j]); }
      for (const c of sharp) for (const d of NEAR) { if (c - d > 1) marks.add(c - d); if (c + d < full - 1) marks.add(c + d); }
      let sorted = [...marks].sort((a, b) => a - b); sorted = sorted.filter((m, j) => !j || m - sorted[j - 1] > 0.8 || m === full);
      const list = []; sorted.forEach((m, j) => { if (j) { const from = sorted[j - 1], parts = Math.ceil((m - from) / LONGEST); for (let q = 1; q < parts; q++) list.push(from + ((m - from) * q) / parts); } list.push(m); });
      joints.push([X.length, ends[0]]);
      let j = 1; list.forEach((m, q) => { if (!q && k) return; while (j < cum.length - 1 && cum[j] < m) j++; const t = cum[j] === cum[j - 1] ? 0 : (m - cum[j - 1]) / (cum[j] - cum[j - 1]); X.push(ps[j - 1][0] + (ps[j][0] - ps[j - 1][0]) * t); Y.push(ps[j - 1][1] + (ps[j][1] - ps[j - 1][1]) * t); S.push(s + m); SEG.push(mine); });
      s += full; if (k === parts.length - 1) joints.push([X.length - 1, ends[1]]); else if (k) joints[joints.length - 1][0] = X.length - list.length;
    });
    strokes.push({ kind, first, count: X.length - first, joints, bike: kind.startsWith('bike-') });
  }
  for (const piece of bikes ? bikes.pieces : []) {
    const parts = [];
    for (const step of piece.s) {
      if (step[0] < -1e6) { const ps = unpack(step); parts.push({ ps, ends: [null, null], seg: { side: 0, piece } }); continue; }
      const [n, from, to, side, own = 0] = step, i = Math.abs(n) - 1, all = n > 0 ? streets[i] : [...streets[i]].reverse(), ps = part(all, from, to);
      parts.push({ ps, ends: [null, null], seg: { street: i, way: Math.sign(n), side, own, piece } });
    }
    parts.forEach((p, k) => { const before = parts[k - 1]?.ps; if (before) { const a = before[before.length - 1]; if (Math.hypot(a[0] - p.ps[0][0], a[1] - p.ps[0][1]) > 0.5) p.ps = [a, ...p.ps]; } });      // no gap where it leaves a street for its own line
    trace('bike-' + bikes.routes[piece.route].kind, parts.filter((p) => p.ps.length > 1));
  }
  // a band that forks: the leg that isn't followed further is led into the line that is
  const passing = new Map(); strokes.forEach((st, i) => st.bike || st.joints.slice(1, -1).forEach(([k, node]) => { const id = st.kind + '|' + node; if (!passing.has(id)) passing.set(id, [i, k]); }));
  strokes.forEach((st) => { const [a, b] = [st.joints[0], st.joints[st.joints.length - 1]].map((j) => passing.get(st.kind + '|' + j?.[1])); st.into = [a ? a[1] : -1, b ? b[1] : -1]; delete st.joints; });
  return { rows: network.streets.map((s) => s.row), shift: network.streets.map((s) => s.shift || 0), x: Float64Array.from(X), y: Float64Array.from(Y), s: Float64Array.from(S), seg: Int32Array.from(SEG), segs, strokes };
}

/** The points of a line between two distances along it (meters as DATA.md counts them). */
function part(ps, from, to) {
  const out = [], scale = Math.cos((47.6 * Math.PI) / 180) / Math.cos((LAT * Math.PI) / 180); let s = 0; from *= scale; to *= scale;
  for (let i = 1; i < ps.length; i++) { const [a, b] = [ps[i - 1], ps[i]], d = Math.hypot(b[0] - a[0], b[1] - a[1]), at = (m) => [a[0] + ((b[0] - a[0]) * (m - s)) / d, a[1] + ((b[1] - a[1]) * (m - s)) / d]; if (d) { if (from >= s && from < s + d) out.push(at(from)); else if (s > from && s < to) out.push(a); if (to > s && to <= s + d) { out.push(at(to)); return out; } } s += d; }
  if (out.length) out.push(ps[ps.length - 1]); return out;
}

/** For every point: where the band's middle goes (dx, dy) and its half width along the direction across it (nx, ny), all in pixels at zoom z. */
export function layout(m, z, hidden = new Set(), out = new Float32Array(m.x.length * 4)) {
  const mpp = metersPerPixel(z), L = glide(z) * mpp, R = L * 0.22, { x, y, s, seg } = m, rows = [], unit = width('frequent', z) + GAP, bike = bikeWidth(z) / 2;
  const place = m.segs.map(({ street: i, way, band, side, own }) => {                      // [pixels right of travel, half width] on every stretch
    if (side === 0) return [0, bike]; if (side) return [beside(m.rows[i], hidden, z, side * way, m.shift[i], own) * way, bike];
    const p = (rows[i] ||= offsets(m.rows[i], hidden, z))[band]; return [(p.at + m.shift[i] * unit) * way, p.half];
  });
  const O = new Float64Array(x.length), H = new Float64Array(x.length);                    // place and half width added up along the stroke, so any stretch's average is one subtraction
  for (const st of m.strokes) {
    const a = st.first, b = a + st.count - 1; let last = -1, o = 0, h = 0; O[a] = H[a] = 0;
    for (let i = a + 1; i <= b; i++) { if (seg[i] !== last) { last = seg[i]; [o, h] = place[last]; if (st.bike && hidden.has(st.kind)) h = 0; } const d = s[i] - s[i - 1]; O[i] = O[i - 1] + o * d; H[i] = H[i - 1] + h * d; }
    let lo = a + 1, hi = a + 1, ro = a + 1, rh = a + 1;
    for (let i = a; i <= b; i++) {
      const s0 = Math.max(s[a], s[i] - L), s1 = Math.min(s[b], s[i] + L); while (lo < b && s[lo] < s0) lo++; while (hi < b && s[hi] < s1) hi++;
      const r0 = Math.max(s[a], s[i] - R), r1 = Math.min(s[b], s[i] + R); while (ro < b && s[ro] < r0) ro++; while (rh < b && s[rh] < r1) rh++;
      const t0 = (s0 - s[lo - 1]) / (s[lo] - s[lo - 1] || 1), t1 = (s1 - s[hi - 1]) / (s[hi] - s[hi - 1] || 1), u0 = (r0 - s[ro - 1]) / (s[ro] - s[ro - 1] || 1), u1 = (r1 - s[rh - 1]) / (s[rh] - s[rh - 1] || 1), mix = (A, k, t) => A[k - 1] + (A[k] - A[k - 1]) * t, len = s1 - s0 || 1;
      let ux = mix(x, hi, t1) - mix(x, lo, t0), uy = mix(y, hi, t1) - mix(y, lo, t0), n = Math.hypot(ux, uy);
      if (n < len * 0.05) { const k = Math.max(a + 1, i); ux = x[k] - x[k - 1]; uy = y[k] - y[k - 1]; n = Math.hypot(ux, uy) || 1; }      // turning back on itself: use its own direction
      const nx = -uy / n, ny = ux / n, off = (mix(O, hi, t1) - mix(O, lo, t0)) / len, half = (mix(H, hi, t1) - mix(H, lo, t0)) / len;    // y goes south, so this points right of travel
      out[i * 4] = off * nx + ((mix(x, ro, u0) + mix(x, rh, u1)) / 2 - x[i]) / 2 / mpp; out[i * 4 + 1] = off * ny + ((mix(y, ro, u0) + mix(y, rh, u1)) / 2 - y[i]) / 2 / mpp; out[i * 4 + 2] = nx * half; out[i * 4 + 3] = ny * half;
    }
  }
  for (const st of m.strokes) st.into.forEach((to, e) => {                                  // lead a leg into the line it joins
    if (to < 0) return; const a = st.first, b = a + st.count - 1, end = e ? b : a, step = e ? -1 : 1, gx = out[to * 4] - out[end * 4], gy = out[to * 4 + 1] - out[end * 4 + 1], reach = Math.min(L * 1.6, s[b] - s[a]);
    for (let i = end; i >= a && i <= b; i += step) { const d = Math.abs(s[i] - s[end]) / (reach || 1); if (d >= 1) break; const f = 1 - d * d * (3 - 2 * d); out[i * 4] += gx * f; out[i * 4 + 1] += gy * f; }
  });
  return out;
}
