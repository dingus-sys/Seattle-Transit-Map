// What stays readable over the vehicles, close in: the lines' numbers and the stations' names. A vehicle passes under them,
// like a train under a bridge. The map draws both itself, on a sheet below the vehicles, so where one stands the vehicles are cut out.
import { EARTH, project } from './geometry.js';
const EM = 8, GAP = 0.9;                                              // names are at most 8 letters' widths wide and start 0.9 from their dot (stops.js)
export const SIDES = { left: [1, 0], right: [-1, 0], bottom: [0, -1], top: [0, 1] };        // where a name lies from its dot, by the corner that touches it
/** A name in the lines the map breaks it into: widths near the same, each word whole. measure(text) in the size of one letter's height. */
export function lines(name, measure, most = EM) {
  const words = name.split(' '), all = measure(name), n = Math.max(1, Math.ceil(all / most)), goal = all / n, best = [[0, []]];
  for (let i = 1; i <= words.length; i++) for (let j = 0; j < i; j++) { const text = words.slice(j, i).join(' '), w = measure(text), last = i === words.length, bad = (w - goal) ** 2 / (last && w < goal ? 2 : 1), sum = best[j][0] + bad; if (!best[i] || sum < best[i][0]) best[i] = [sum, [...best[j][1], text]]; }
  return best[words.length][1];
}
export class Over {
  /** size(z): how tall the names' letters are. quiet(): places whose name something else carries. */
  constructor(map, size, quiet) { Object.assign(this, { map, size, quiet, list: [], side: new Map(), widths: new Map() }); this.pen = document.createElement('canvas').getContext('2d'); this.pen.font = '700 100px "Noto Sans", "Instrument Sans", system-ui, sans-serif'; map.on('idle', () => this.look()); }
  /** The map's own letters aren't on this computer; the page's are 6 in 100 narrower (measured on six names). */
  width(text) { let w = this.widths.get(text); if (w == null) this.widths.set(text, (w = (this.pen.measureText(text).width / 100) * 1.06)); return w; }
  /** Asks the map what it shows. A few names at a time, so it never holds up a frame. */
  look() {
    clearTimeout(this.next); const { map } = this, z = map.getZoom(); if (z < 13 || !map.getLayer('station-name')) { this.list = []; return; } const tags = [], seen = new Set(), only = map.getLayoutProperty('tags-chosen', 'visibility') === 'visible' && map.getPaintProperty('tags', 'icon-opacity') === 0;
    for (const f of map.queryRenderedFeatures({ layers: only ? ['tags-chosen'] : ['tags'] })) { const c = f.geometry.coordinates, k = c.join(), i = map.getImage(f.properties.icon); if (!i || seen.has(k)) continue; seen.add(k); const w = i.data.width / i.pixelRatio / 2, h = i.data.height / i.pixelRatio / 2; tags.push({ at: project(...c), tag: true, parts: [[-w, -h, w, h]] }); }
    const s = this.size(z), quiet = this.quiet() || new Set(), names = map.queryRenderedFeatures({ layers: ['station-name'] }).filter((f) => !quiet.has(f.id) && !seen.has('n' + f.id) && seen.add('n' + f.id)), found = this.list.filter((l) => !l.tag && names.some((f) => f.id === l.id)); this.list = [...tags, ...found];                       // those already there stand still until they are asked about again
    const some = () => { const end = performance.now() + 3; while (names.length && performance.now() < end) { const f = names.pop(), one = this.name(f, s); this.list = this.list.filter((l) => l.tag || l.id !== f.id); if (one) this.list.push(one); } if (names.length) this.next = setTimeout(some, 30); else this.after?.(); }; some();
  }
  name(f, s) {
    const { map } = this, c = f.geometry.coordinates, p = map.project(c), was = this.side.get(f.id), there = ([x, y]) => map.queryRenderedFeatures([p.x + x * (GAP * s + 6), p.y + y * (GAP * s + 6)], { layers: ['station-name'] }).some((g) => g.id === f.id), side = [...new Set([was, 'right', 'left', 'bottom', 'top'])].find((k) => k && there(SIDES[k])); if (!side) return null; this.side.set(f.id, side);
    const text = lines(f.properties.name, (t) => this.width(t)), wide = text.map((t) => this.width(t) * s), H = 1.2 * s, tall = H * text.length, [dx, dy] = SIDES[side];
    return { id: f.id, at: project(...c), parts: wide.map((w, k) => { const top = (dy ? (dy > 0 ? GAP * s : -GAP * s - tall) : -tall / 2) + k * H, left = dx > 0 ? GAP * s : dx < 0 ? -GAP * s - w : -w / 2; return [left - 3, top - 0.5, left + w + 3, top + H + 0.5]; }) };
  }
  /** Their boxes on the screen now: [[left, top, right, bottom], ...]. */
  boxes(w, h, tagsOnly = false) { const { map } = this, c = map.getCenter(), mid = project(c.lng, c.lat), mpp = EARTH / (512 * 2 ** map.getZoom()), out = []; for (const l of this.list) { if (tagsOnly && !l.tag) continue; const x = (l.at[0] - mid[0]) / mpp + w / 2, y = (l.at[1] - mid[1]) / mpp + h / 2; if (x < -150 || y < -80 || x > w + 150 || y > h + 80) continue; for (const b of l.parts) out.push([x + b[0], y + b[1], x + b[2], y + b[3]]); } return out; }
}
