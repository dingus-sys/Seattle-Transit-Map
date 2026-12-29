// What line is under the pointer. Reads the same numbers the graphics chip draws from, so it can't disagree with the picture,
// and looks in a grid, so it takes well under a millisecond: no question to the map library, no waiting.
import { metersPerPixel } from './geometry.js';
const CELL = 260, key = (cx, cy) => (cx + 32768) * 65536 + cy + 32768;

/** x, y: points in meters. seg: which stretch of street each point belongs to. segs: [street, band, way, flow, ...] flat; for a bike lane street is -1 and band its piece. strokes: [{kind, first, count}]. */
export class Picker {
  constructor({ still, seg, segs, strokes }) {
    Object.assign(this, { still, seg, segs, strokes }); const at = new Map(), n = still.length / 3; this.stroke = new Int32Array(n);
    strokes.forEach((s, k) => { this.stroke.fill(k, s.first, s.first + s.count); for (let i = s.first; i < s.first + s.count - 1; i++) { const q = key(Math.floor((still[i * 3] + still[i * 3 + 3]) / 2 / CELL), Math.floor((still[i * 3 + 1] + still[i * 3 + 4]) / 2 / CELL)); let list = at.get(q); if (!list) at.set(q, (list = [])); list.push(i); } });
    this.grid = at; this.spread = 60;                                                    // pixels a band can lie from its street, at most
  }
  /** Where a point of a band is drawn: meters. d: the layout, grow: its measure at this zoom. */
  drawn(i, d, step) { return [this.still[i * 3] + d[i * 4] * step, this.still[i * 3 + 1] + d[i * 4 + 1] * step]; }
  /** The band nearest to a point, within `reach` pixels of its edge: {kind, street, band, way, stroke, point, off} or null. rank(kind): what lies on top; -1 is hidden. hold: the last answer, kept while it is still about as near. */
  find([x, y], z, d, grow, rank, reach = 7, hold = null) {
    const px = metersPerPixel(z), step = px * grow, R = (reach + this.spread * Math.min(1, 2 ** (z - 15) + 0.35)) * px + CELL / 2; let best = null, held = null;
    for (let cx = Math.floor((x - R) / CELL); cx <= Math.floor((x + R) / CELL); cx++) for (let cy = Math.floor((y - R) / CELL); cy <= Math.floor((y + R) / CELL); cy++) for (const i of this.grid.get(key(cx, cy)) || []) {
      const s = this.strokes[this.stroke[i]], top = rank(s.kind); if (top < 0) continue;
      const [ax, ay] = this.drawn(i, d, step), [bx, by] = this.drawn(i + 1, d, step), ux = bx - ax, uy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy || 1)));
      const half = (Math.hypot(d[i * 4 + 2], d[i * 4 + 3]) * (1 - t) + Math.hypot(d[i * 4 + 6], d[i * 4 + 7]) * t) * grow; if (half < 0.05) continue;
      const off = Math.hypot(x - ax - ux * t, y - ay - uy * t) / px - half; if (off > reach) continue;
      const q = this.seg[i + 1] * 4, hit = { kind: s.kind, street: this.segs[q], band: this.segs[q + 1], way: this.segs[q + 2], stroke: this.stroke[i], point: i, off: Math.max(0, off), top };
      if (!best || hit.off < best.off - 0.01 || (hit.off <= best.off + 0.01 && hit.top > best.top)) best = hit;
      if (hold && hit.kind === hold.kind && hit.street === hold.street && hit.band === hold.band && (hit.street >= 0 || hit.stroke === hold.stroke) && (!held || hit.off < held.off)) held = hit;
    }
    return held && best && best.off > 0 && held.off <= best.off + 1.5 ? held : best;
  }
}
