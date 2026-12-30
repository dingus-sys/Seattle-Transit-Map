// The city moving. Vehicles are drawn on their own sheet over the map, so driving doesn't make the map draw itself again.
// Each one rides the middle of its line as the line is drawn right now, turned with the street, on the right side of it.
import { EARTH, ORIGIN, project } from './geometry.js';
import { far, top } from '../drawings.js';
import { Fleet } from './fleet.js';
import { FAINT } from './lines.js';
import { boat, drawing } from '../say.js';

const SIZE = [[9, 0.14], [10.5, 0.2], [12, 0.33], [13.3, 0.7], [15, 0.96], [17, 1.3]], TINY = 0.5, NUMBERS = 13.3, SHEET = 92, FADE = 400, FACE = '"Instrument Sans", system-ui, sans-serif';
const at = (t, z) => { let i = 1; while (i < t.length - 1 && t[i][0] < z) i++; const [a, b] = [t[i - 1], t[i]], k = Math.min(1, Math.max(0, (z - a[0]) / (b[0] - a[0]))); return a[1] + (b[1] - a[1]) * k; };

export class Vehicles {
  /** where: the Lines layer. ways: Ways of the same data. color(kind) -> '#rrggbb'. */
  constructor(map, where, ways, lines, network, color) {
    Object.assign(this, { map, where, ways, lines, network, color, list: new Map(), leaving: [], pictures: new Map(), band: new Map(), only: null, chosen: new Set(), pointed: null, hidden: new Set(), shown: [], numbered: new Set() });
    const c = (this.canvas = document.createElement('canvas')); c.className = 'vehicles'; c.setAttribute('aria-hidden', 'true'); map.getCanvasContainer().append(c); this.x = c.getContext('2d'); this.still = matchMedia('(prefers-reduced-motion: reduce)');
    map.on('resize', () => this.size()); map.on('render', () => this.draw(true));
    this.fleet = new Fleet(() => (map.getZoom() < NUMBERS ? this.small() : null), (y, look, color) => { const [what, on, plan, tiny] = look.split(' '); tiny ? far(y, color, what) : top(y, color, what, SHEET, !!on, !!plan); }); map.addLayer(this.fleet, 'water-name'); this.size(); this.beat();
  }
  size() { const r = devicePixelRatio || 1, c = this.map.getContainer(), w = c.clientWidth, h = c.clientHeight; if (this.w === w && this.h === h && this.r === r) return; Object.assign(this, { w, h, r }); this.canvas.width = w * r; this.canvas.height = h * r; this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px'; this.pictures.clear(); this.draw(); }
  /** The latest picture from the worker. Those no longer in it fade out where they stood. */
  set(list) { const now = performance.now(), next = new Map(); for (const v of list) { const old = this.list.get(v.id); next.set(v.id, { ...v, born: old ? old.born : now, was: old?.was }); } if (this.list.size) for (const [id, v] of this.list) if (!next.has(id)) this.leaving.push({ ...v, gone: now }); this.list = next; this.draw(); }
  /** Only these lines' vehicles (a Set of line numbers) or all (null). chosen: the one a card is about, or a Set of them. */
  focus(only, chosen = null) { this.only = only; this.chosen = new Set(chosen instanceof Set ? chosen : chosen == null ? [] : [chosen]); this.draw(); }

  // redraws often enough that no vehicle moves more than half a pixel at a time, and no oftener
  beat() { const step = () => { const z = this.map.getZoom(), rest = this.still.matches ? 4000 : Math.min(250, Math.max(33, 500 / (12 * 2 ** (z - 16)))); this.timer = setTimeout(() => { if (document.hidden) return step(); requestAnimationFrame(() => { if (!this.map.isMoving()) this.draw(); step(); }); }, this.fading ? 33 : rest); }; step(); }

  /** Where a vehicle is drawn now: [x, y in meters from the map's origin, degrees from north or null]. */
  stand(v, now) {
    const t = this.still.matches ? 1 : Math.min(1, Math.max(0, (now - v.t0) / (v.t1 - v.t0 || 1)));
    if (v.way == null) return [...project(v.a[0] + (v.b[0] - v.a[0]) * t, v.a[1] + (v.b[1] - v.a[1]) * t), v.heading ?? null];
    const w = this.ways.get(v.line, v.way), s = Math.max(0, Math.min(w.length, v.s0 + (v.s1 - v.s0) * t)), mpp = EARTH / (512 * 2 ** this.map.getZoom()), reach = Math.min(60, 13 * mpp), near = mpp < 14, a = near && this.on(v, w, s - reach), b = near && this.on(v, w, s + reach), p = this.on(v, w, s); if (!p) { const q = this.ways.point(w, s); return [...project(...q.pos), v.sure ? q.heading : null]; }
    let dx = p[2], dy = p[3]; if (a && b && Math.hypot(b[0] - a[0], b[1] - a[1]) > reach * 0.4) { const n = Math.hypot(b[0] - a[0], b[1] - a[1]); dx = (b[0] - a[0]) / n; dy = (b[1] - a[1]) / n; }
    const aside = v.sure ? Math.max(0, Math.min(3, this.map.getZoom() - 13)) * mpp : 0; return [p[0] - dy * aside, p[1] + dx * aside, v.sure ? (Math.atan2(dx, -dy) * 180) / Math.PI : null];        // y goes south, so (-dy, dx) is to the right
  }
  on(v, w, s) {
    s = Math.max(0, Math.min(w.length, s)); let lo = 0, hi = w.from.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (w.from[m] <= s) lo = m; else hi = m - 1; }
    const x = w.path[lo], street = Math.abs(x) - 1, k = street * 1024 + v.line; let id = this.band.get(k); if (id === undefined) { const b = this.network.streets[street].row.findIndex((r) => r[2].includes(v.line)); this.band.set(k, (id = b < 0 ? null : street * 64 + b)); } if (id == null) return null;
    const long = (w.from[lo + 1] ?? w.length) - w.from[lo], f = Math.min(1, (s - w.from[lo]) / (long || 1)); return this.where.along(id, x > 0 ? f : 1 - f, x > 0 ? 1 : -1);
  }

  picture(kind, color, size, on, plan) {
    const step = Math.round(size * 20) / 20, k = `${kind}${color}${step}${on ? 1 : 0}${plan ? 'p' : ''}`; let c = this.pictures.get(k); if (!c) { c = document.createElement('canvas'); const px = Math.ceil(SHEET * step * this.r); c.width = c.height = px; const x = c.getContext('2d'); x.scale(px / SHEET, px / SHEET); top(x, color, kind, SHEET, on, plan); if (this.pictures.size > 400) this.pictures.clear(); this.pictures.set(k, c); } return c;
  }
  /** Those in view right now, bottom first. */
  gather() {
    const { w, h, map } = this, now = Date.now(), tick = performance.now(), z = map.getZoom(), c = map.getCenter(), mid = project(c.lng, c.lat), mpp = EARTH / (512 * 2 ** z), size = at(SIZE, z), edge = 50;
    this.leaving = this.leaving.filter((v) => tick - v.gone < FADE); this.fading = this.leaving.length > 0; const shown = [];
    for (const v of [...this.leaving, ...this.list.values()]) {
      const kind = this.lines[v.line].kind; if (this.hidden.has(kind) || (this.only && !this.only.has(v.line) && !this.chosen.has(v.id))) continue; if (v.was && Math.hypot(Math.max(0, Math.abs(v.was[0] - mid[0]) / mpp - w / 2), Math.max(0, Math.abs(v.was[1] - mid[1]) / mpp - h / 2)) * mpp > edge * mpp + 300 + 0.05 * Math.abs(now - v.was[2])) continue;   // was too far away to be here now
      const p = this.stand(v, now), sx = (p[0] - mid[0]) / mpp + w / 2, sy = (p[1] - mid[1]) / mpp + h / 2; v.was = [p[0], p[1], now]; if (sx < -edge || sy < -edge || sx > w + edge || sy > h + edge) continue;
      const age = tick - (v.gone ?? v.born); if (age < FADE) this.fading = true; const alpha = (v.gone ? 1 - age / FADE : Math.min(1, age / FADE)); shown.push({ v, kind, sx, sy, turn: p[2], alpha, gone: !!v.gone, rank: this.chosen.has(v.id) ? 9 : v.id === this.pointed ? 8 : /^link|sounder/.test(kind) ? 3 : 1 });
    }
    shown.sort((a, b) => a.rank - b.rank || (a.v.id < b.v.id ? -1 : 1)); this.shown = shown.filter((s) => !s.gone); return shown.map((s) => { const on = s.rank > 7; return Object.assign(s, { on, big: on ? Math.max(size * 1.12, 0.5) : size, plan: s.v.from === 'plan' && size >= TINY }); });
  }
  /** Zoomed out: for the map to draw under its names. Those on lines that step back step back with them. */
  small() { if (!this.where.next) return null; const quiet = Math.min(1, Math.max(0.5, 0.5 + (this.map.getZoom() - 11) * 0.28)); return this.gather().map((s) => ({ ...s, color: this.color(s.kind), look: `${s.turn == null ? 'dot' : drawing(s.kind)} ${s.on ? 'on' : ''} ${s.plan ? 'plan' : ''} ${s.big < TINY ? 'tiny' : ''}`, alpha: Math.max(0, Math.min(1, s.alpha)) * (FAINT[s.kind] && !s.on && !this.only ? quiet : 1) })); }
  /** inside: the map has just drawn itself. */
  draw(inside) {
    const { x, r, map } = this; if (!x || !this.where.next) return; const z = map.getZoom(); if (z < NUMBERS && !inside) { map.triggerRepaint(); return; } if (this.clean !== true || z >= NUMBERS) { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, this.canvas.width, this.canvas.height); } this.clean = z < NUMBERS; if (this.clean) { this.numbered = new Set(); this.after?.(); return; } const shown = this.gather();
    const over = this.over?.boxes(this.w, this.h) || [], paint = (s) => { const { big } = s, pic = this.picture(s.turn == null ? 'dot' : drawing(s.kind), this.color(s.kind), big, s.on, s.plan), turn = ((s.turn ?? 0) * Math.PI) / 180, e = (SHEET * big) / 2; x.globalAlpha = Math.max(0, Math.min(1, s.alpha)); x.setTransform(r * Math.cos(turn), r * Math.sin(turn), -r * Math.sin(turn), r * Math.cos(turn), s.sx * r, s.sy * r); x.drawImage(pic, -e, -e, e * 2, e * 2); };
    for (const s of shown) if (s.rank < 8) paint(s);
    if (over.length) { x.setTransform(r, 0, 0, r, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'destination-out'; x.beginPath(); for (const b of over) x.roundRect(b[0], b[1], b[2] - b[0], b[3] - b[1], 5); x.fill(); x.globalCompositeOperation = 'source-over'; }          // names and numbers stay whole: the vehicle passes under them
    for (const s of shown) if (s.rank > 7) paint(s);
    x.setTransform(r, 0, 0, r, 0, 0); this.numbers(shown, z, over); x.globalAlpha = 1; this.after?.();
  }
  /** The line's number on the vehicle, upright, where it fits without covering another. The ones shown keep their place, so numbers don't blink. */
  numbers(shown, z, over) {
    const { x } = this, k = Math.min(1.1, 0.82 + (z - NUMBERS) * 0.1), F = `700 ${13 * k}px ${FACE}`, taken = [...over], next = new Set(); x.font = F; x.textAlign = 'center'; x.textBaseline = 'middle';
    for (const s of [...shown].sort((a, b) => b.rank - a.rank || (this.numbered.has(b.v.id) ? 1 : 0) - (this.numbered.has(a.v.id) ? 1 : 0))) {
      if (s.gone) continue; const l = this.lines[s.v.line], text = l.label.length > 5 || boat(l.kind) ? '' : l.label; if (!text) continue; const wide = Math.max(21 * k, x.measureText(text).width + 10 * k), high = 18 * k, b = [s.sx - wide / 2, s.sy - high / 2, s.sx + wide / 2, s.sy + high / 2]; if (s.rank < 8 && taken.some((t) => b[0] < t[2] + 1 && b[2] > t[0] - 1 && b[1] < t[3] + 1 && b[3] > t[1] - 1)) continue; taken.push(b); next.add(s.v.id);
      const on = s.rank === 9; x.globalAlpha = Math.max(0, Math.min(1, s.alpha)); x.beginPath(); x.roundRect(b[0], b[1], wide, high, 5.5 * k); x.fillStyle = on ? '#0c1b2e' : '#fff'; x.fill(); x.fillStyle = on ? '#fff' : '#0c1b2e'; x.fillText(text, s.sx, s.sy + 0.7);
    }
    this.numbered = next;
  }
  /** The vehicle under a point: its body, not only its middle. {id, off} or null. */
  pick(p, reach) {
    const z = this.map.getZoom(), size = at(SIZE, z), under = z >= NUMBERS && this.over?.boxes(this.w, this.h, true).some((b) => p.x > b[0] && p.x < b[2] && p.y > b[1] && p.y < b[3]); let best = null; for (const s of this.shown) { if (under && s.rank < 9) continue; const a = ((s.turn ?? 0) * Math.PI) / 180, dx = p.x - s.sx, dy = p.y - s.sy, side = Math.abs(dx * Math.cos(a) + dy * Math.sin(a)), long = Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)), what = drawing(s.kind), L = (s.turn == null ? 9 : /^(train|rail|monorail)$/.test(what) ? 36 : what === 'bus' ? 25 : 30) * size, W = (s.turn == null ? 9 : 9) * size, body = Math.hypot(Math.max(0, long - L), Math.max(0, side - W)), number = this.numbered.has(s.v.id) ? Math.hypot(Math.max(0, Math.abs(dx) - 12), Math.max(0, Math.abs(dy) - 9)) : 99, off = Math.min(body, number) - s.rank * 0.01; if (off <= reach && (!best || off <= best.off)) best = { id: s.v.id, off }; } return best;
  }
  /** Where one is on the screen, or null. */
  spot(id) { const v = this.list.get(id); if (!v) return null; const p = this.stand(v, Date.now()), c = this.map.getCenter(), m = project(c.lng, c.lat), mpp = EARTH / (512 * 2 ** this.map.getZoom()); return { x: (p[0] - m[0]) / mpp + this.w / 2, y: (p[1] - m[1]) / mpp + this.h / 2 }; }
  repaint() { this.pictures.clear(); this.fleet.repaint(); this.draw(); }
}
