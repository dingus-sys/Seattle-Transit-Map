// The way each line drives: from a place in the world to meters along that way, and back. Used by the worker (to place a
// vehicle) and by the page (to draw it), so both mean the same thing by "1,200 m along".
const KY = 111195, KX = KY * Math.cos((47.6 * Math.PI) / 180);
export const flat = ([lon, lat]) => [lon * KX, lat * KY];
export const apart = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
const turn = (a, b) => Math.abs(((b - a + 540) % 360) - 180);

export class Ways {
  constructor(network, lines) { this.streets = network.streets; this.lines = lines; this.made = new Map(); this.shapes = new Map(); }
  street(i) { let s = this.shapes.get(i); if (!s) { const p = this.streets[i].p, pts = []; let x = 0, y = 0, len = 0; for (let k = 0; k < p.length; k += 2) { x += p[k]; y += p[k + 1]; const q = [(x / 1e6) * KX, (y / 1e6) * KY]; if (k) len += Math.hypot(q[0] - pts[pts.length - 1][0], q[1] - pts[pts.length - 1][1]); pts.push(q); } this.shapes.set(i, (s = { pts, len })); } return s; }
  /** {pts, at: meters at each point, path, from: meters where each street of the path starts, length, stops: [[stop, meters]], dir, to, via} */
  get(line, n) {
    const id = line * 64 + n; let w = this.made.get(id); if (w) return w; const way = this.lines[line].ways[n], pts = [], at = [], from = []; let s = 0;
    for (const x of way.path) { from.push(s); const list = this.street(Math.abs(x) - 1).pts, one = x > 0 ? list : [...list].reverse(); one.forEach((q, i) => { if (i) s += Math.hypot(q[0] - one[i - 1][0], q[1] - one[i - 1][1]); if (i || !pts.length) { pts.push(q); at.push(s); } }); }
    this.made.set(id, (w = { pts, at, path: way.path, from, length: s, stops: way.stops, dir: way.dir, to: way.to, via: way.via, n })); return w;
  }
  all(line) { return this.lines[line].ways.map((_, n) => this.get(line, n)); }
  /** The point at some meters along a way, and the direction there (degrees from north). */
  point(w, s) {
    s = Math.max(0, Math.min(w.length, s)); let lo = 0, hi = w.at.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (w.at[m] <= s) lo = m; else hi = m; }
    const a = w.pts[lo], b = w.pts[hi], t = (s - w.at[lo]) / (w.at[hi] - w.at[lo] || 1); return { pos: [(a[0] + (b[0] - a[0]) * t) / KX, (a[1] + (b[1] - a[1]) * t) / KY], heading: ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360 };
  }
  /** Every place on a way within reach of a point (it can pass the same street twice): [{s, off}]. */
  near(w, q, reach = 120) {
    const out = []; let run = null;
    for (let k = 1; k < w.pts.length; k++) { const a = w.pts[k - 1], dx = w.pts[k][0] - a[0], dy = w.pts[k][1] - a[1]; if (Math.abs(q[0] - a[0]) > reach + Math.abs(dx) + 1 || Math.abs(q[1] - a[1]) > reach + Math.abs(dy) + 1) { run = null; continue; }
      const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))), off = Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]); if (off > reach) { run = null; continue; }
      const s = w.at[k - 1] + (w.at[k] - w.at[k - 1]) * t; if (!run) out.push((run = { s, off })); else if (off < run.off) { run.s = s; run.off = off; } }
    return out;
  }
  /** Which of a line's ways a vehicle is on, and how far along. told: {heading, stop, close}; before: its last {way, s, point}. sure: we know which way it goes. */
  place(line, pos, told = {}, before = null) {
    const ways = this.all(line), q = flat(pos), serves = (w) => w.stops.some(([x]) => x === told.stop), tells = told.stop != null && ways.some(serves) && ways.some((w) => !serves(w)); let best = null;
    for (const w of ways) for (const h of this.near(w, q)) {
      let score = h.off + w.n * 0.5, sure = ways.every((o) => o.dir === w.dir);
      if (tells) { if (w.stops.some(([x, m]) => x === told.stop && m >= h.s - told.close)) { score -= 15; sure = true; } else score += 150; }           // a way that doesn't reach that stop from here is the other direction's
      if (before?.point) { const back = this.near(w, before.point).reduce((a, b) => (!a || Math.abs(b.s - h.s) < Math.abs(a.s - h.s) ? b : a), null); if (back) { const gone = h.s - back.s; if (gone < -20) score += 400; else if (gone > 20) { score -= 30; sure = true; } } }
      if (told.heading != null) { if (turn(this.point(w, h.s).heading, told.heading) > 100) score += 300; else { score -= 10; sure = true; } }
      if (before && before.way === w.n) { score += Math.min(200, Math.abs(h.s - before.s) / 20) - 25; sure ||= before.sure; }
      if (!best || score < best.score) best = { way: w.n, s: h.s, off: h.off, score, sure };
    }
    return best;
  }
}
