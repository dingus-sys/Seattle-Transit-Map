// Every line, drawn by the graphics chip as one layer of the map. The worker says where the lines lie at a zoom; the chip
// glides from one answer to the next. Moving the map asks nothing: the same shapes are only seen from elsewhere.
import { EARTH, ORIGIN, glide, project, width } from './geometry.js';
import { Picker } from './pick.js';

const BIKES = ['unknown', 'sharrow', 'climb', 'lane', 'buffered', 'greenway', 'unpaved', 'offst', 'pbl', 'trail'].map((k) => 'bike-' + k);
const STAGES = [['ferry', 'wsf', 'watertaxi'], BIKES, ['dart', 'shuttle', 'peak', 'local', 'frequent', 'swiftGN', 'swiftBL', 'swiftOR', 'rapidride'], ['monorail', 'streetcar'], ['sounder', 'linkT', 'link2', 'link1']];   // drawn in this order, each with an edge around it, so a train passes over a bus
const TOP = new Map(STAGES.flat().map((k, i) => [k, i]));                                 // what lies above what
export const FAINT = { local: 1, peak: 1, shuttle: 1, dart: 1 };                                // these step back when zoomed out
const DASH = { peak: [3, 1.4], 'bike-offst': [1.6, 1.1], 'bike-climb': [2.8, 1.5], 'bike-greenway': [3.4, 1.4], 'bike-sharrow': [1.2, 1.3], 'bike-unknown': [1.8, 1.6], 'bike-unpaved': [2.4, 1.4] };   // drawn and left out, in line widths
const EASE = 170;                                                                        // milliseconds

const VERTEX = `#version 300 es
layout(location=0) in vec3 at; layout(location=1) in vec4 a; layout(location=2) in vec4 b;
uniform mat4 M; uniform float px, grow, t, extra, least; uniform vec3 cap; out float across, half_, along; flat out vec2 away;
void main() {
  vec4 d = mix(a, b, t) * grow; float h = length(d.zw), side = (gl_VertexID & 1) == 0 ? 1. : -1.; vec2 n = h > 1e-4 ? d.zw / h : vec2(0.);
  half_ = h < .05 ? 0. : max(h, least) + extra; float reach = half_ + 1.; across = side * reach;
  along = at.z; away = vec2(0.);
  if (cap.x > 0.) { gl_Position = M * vec4(at.xy + d.xy * px, 0., 1.); vec2 o = (M * vec4(-side * n.y, side * n.x, 0., 0.)).xy * cap.yz; away = o / max(length(o), 1e-9); gl_PointSize = 2. * reach * cap.x; return; }   // the round end of a line: an even point is where it starts, an odd one where it stops
  gl_Position = M * vec4(at.xy + (d.xy + n * side * reach) * px, 0., 1.);
}`;
const FRAGMENT = `#version 300 es
precision highp float; in float across, half_, along; flat in vec2 away; uniform vec4 ink; uniform vec2 dash; uniform vec3 arrow; uniform vec2 only; out vec4 color;
void main() { if (along < only.x || along > only.y) discard; if (away != vec2(0.)) { vec2 p = (gl_PointCoord - .5) * vec2(2., -2.) * (half_ + 1.); color = vec4(ink.rgb, 1.) * (ink.a * clamp(half_ - length(p) + .5, 0., 1.) * clamp(dot(p, away) + .5, 0., 1.) * min(1., half_ * 2.)); return; } if (arrow.x != 0.) { float w = half_ * .74, u = mod(along * arrow.x + abs(across) * arrow.z * .85, arrow.y) - arrow.y * .5; float m = smoothstep(.75, 0., abs(u / arrow.z) - max(.9, half_ * .24)) * smoothstep(.5, -.5, abs(across) - w); color = vec4(ink.rgb, 1.) * (ink.a * m); return; }
  float a = half_ > 0. ? clamp(half_ - abs(across) + .5, 0., 1.) * min(1., half_ * 2.) : 0.; if (dash.y > 0.) { float m = mod(along, dash.x + dash.y), e = fwidth(along); a *= clamp(min(m, dash.x - m) / e + .5, 0., 1.); } color = vec4(ink.rgb, 1.) * (ink.a * a); }`;

export class Lines {
  id = 'lines'; type = 'custom'; renderingMode = '2d';
  hidden = new Set(); zoom = 0; started = 0; asked = 0; busy = false;
  /** files: promises of the network's and the bike lines' bytes. colors: {kind: '#rrggbb'}, edge: the color around the lines (the paper). ready(): called once the lines are on the map. */
  constructor(files, colors, edge, ready) {
    this.colors = colors; this.edge = edge; this.ready = ready;
    this.worker = new Worker(new URL('./lines-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }) => (data.still ? this.receive(data) : this.settle(data)); Promise.all(files).then((load) => this.worker.postMessage({ load }));
  }
  onAdd(map, gl) { this.map = map; this.gl = gl; this.program(gl); if (this.waiting) this.receive(this.waiting); map.on('zoom', this.watch); }
  onRemove(map) { map.off('zoom', this.watch); this.worker.terminate(); }
  watch = () => { if (Math.abs(this.map.getZoom() - this.wanted) > 0.3) this.ask(); };

  toggle(kinds, show) { for (const k of kinds) show ? this.hidden.delete(k) : this.hidden.add(k); this.ask(); }
  /** Lights up some of the bands and lets the rest step back. want: {sets: [{bands: Set of street * 64 + band, color, cuts: Map(band -> [from, to] as fractions of its street)}], fade: 0-1 for the others} or null. */
  choose(want) {
    if (!this.strokes) { this.later = want; return; } const now = performance.now(); for (const last of this.picked) if (last.to) { last.v = this.strength(last, now); last.since = now; last.to = 0; }
    this.fadeFrom = this.fading(now); this.fadeTo = want ? want.fade : 1; this.fadeSince = now;
    for (const set of want ? want.sets : []) { const { gl } = this, index = [], ends = new Map(), tip = (i, v) => { const { still } = this.data, k = `${Math.round(still[i * 3])},${Math.round(still[i * 3 + 1])}`; ends.set(k, ends.has(k) ? -1 : v); }; for (const id of set.bands) for (const [first, end] of this.ranges.get(id) || []) { tip(first, first * 2); tip(end, end * 2 + 1); for (let i = first; i < end; i++) { const v = i * 2; index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3); } } const count = index.length; index.push(...[...ends.values()].filter((v) => v >= 0)); const buffer = gl.createBuffer(); gl.bindVertexArray(null); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(index), gl.STATIC_DRAW); this.picked.push({ buffer, count, tips: index.length - count, color: set.color, v: 0, since: now, to: 1 }); for (const [id, [a, b]] of set.cuts || []) { const r = this.ranges.get(id)?.[0]; if (!r) continue; const { still, seg, segs } = this.data, way = segs[seg[r[1]] * 4 + 2], s0 = still[r[0] * 3 + 2], s1 = still[r[1] * 3 + 2], at = (f) => s0 + (s1 - s0) * (way > 0 ? f : 1 - f), some = []; for (let i = r[0]; i < r[1]; i++) { const v = i * 2; some.push(v, v + 1, v + 2, v + 2, v + 1, v + 3); } const part = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(some), gl.STATIC_DRAW); this.picked.push({ buffer: part, count: some.length, color: set.color, only: [Math.min(at(a), at(b)), Math.max(at(a), at(b))], v: 0, since: now, to: 1 }); } }
    this.map.triggerRepaint();
  }
  picked = []; fadeFrom = 1; fadeTo = 1; fadeSince = 0;
  ease(since, now, long) { const t = Math.min(1, (now - since) / long); return 1 - (1 - t) ** 3; }
  strength(p, now) { return p.v + (p.to - p.v) * this.ease(p.since, now, p.to ? 110 : 160); }
  fading(now) { return this.fadeFrom + (this.fadeTo - this.fadeFrom) * this.ease(this.fadeSince, now, this.fadeTo < this.fadeFrom ? 120 : 220); }
  /** What lies under a point of the screen, or null. */
  pick({ x, y }, reach, hold) { if (!this.next) return null; const p = this.map.unproject([x, y]), z = this.map.getZoom(); return this.picker.find(project(p.lng, p.lat), z, this.next, glide(z) / glide(this.zoom), (k) => (this.hidden.has(k) ? -1 : TOP.get(k)), reach, hold); }
  recolor(colors, edge) { this.colors = colors; this.edge = edge; this.map.triggerRepaint(); }
  ask() { if (!this.strokes) return; this.wanted = Math.round(this.map.getZoom() * 2) / 2; if (this.busy) { this.again = true; return; } this.busy = true; this.worker.postMessage({ zoom: this.wanted, hidden: [...this.hidden], bold: this.bold, ask: ++this.asked }); }

  /** The middle of a band as it is drawn now: meters [x, y, going x, going y], at a fraction of a street, counted in the street's own direction. */
  along(id, fraction, wanted = 1) {
    const r = this.ranges?.get(id)?.[0]; if (!r || !this.next) return null; const { still, seg, segs } = this.data, way = segs[seg[r[1]] * 4 + 2], f = way > 0 ? fraction : 1 - fraction, S = still[r[0] * 3 + 2] + (still[r[1] * 3 + 2] - still[r[0] * 3 + 2]) * f; let lo = r[0], hi = r[1]; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (still[m * 3 + 2] <= S) lo = m; else hi = m; }
    const s0 = still[lo * 3 + 2], k = (S - s0) / (still[hi * 3 + 2] - s0 || 1), z = this.map.getZoom(), px = (EARTH / (512 * 2 ** z)) * (glide(z) / glide(this.zoom)), t = this.progress(), d = (i, c) => this.now[i * 4 + c] * (1 - t) + this.next[i * 4 + c] * t, X = (i) => still[i * 3] + d(i, 0) * px, Y = (i) => still[i * 3 + 1] + d(i, 1) * px, ax = X(lo), ay = Y(lo), bx = X(hi), by = Y(hi), n = (Math.hypot(bx - ax, by - ay) || 1) * way * wanted;
    return [ax + (bx - ax) * k, ay + (by - ay) * k, (bx - ax) / n, (by - ay) / n];
  }

  program(gl) {
    const compile = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = (this.pen = gl.createProgram()); gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAGMENT)); gl.linkProgram(p);
    this.u = Object.fromEntries(['M', 'px', 'grow', 't', 'extra', 'ink', 'dash', 'arrow', 'least', 'only', 'cap'].map((n) => [n, gl.getUniformLocation(p, n)]));
  }
  receive(data) {
    if (!this.gl) { this.waiting = data; return; }
    const { gl } = this, n = data.still.length / 3, still = new Float32Array(n * 6); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) still[i * 6 + k] = still[i * 6 + 3 + k] = data.still[i * 3 + k];
    this.points = n; this.strokes = data.strokes; this.runs = {}; let total = 0; for (const s of data.strokes) total += (s.count - 1) * 6;
    const index = new Uint32Array(total); let q = 0;
    for (const stage of STAGES) for (const kind of stage) { const from = q; for (const s of data.strokes) if (s.kind === kind) for (let i = s.first; i < s.first + s.count - 1; i++) { const v = i * 2; index[q++] = v; index[q++] = v + 1; index[q++] = v + 2; index[q++] = v + 2; index[q++] = v + 1; index[q++] = v + 3; } this.runs[kind] = [from * 4, q - from]; }
    this.data = data; this.picker = new Picker(data); this.ranges = new Map(); const { seg, segs } = data, t0 = performance.now(), ways = STAGES.map(() => ({ 1: [], '-1': [] })), stageOf = (k) => STAGES.findIndex((s) => s.includes(k));                   // which points draw which band of which street
    for (const s of data.strokes) { const mine = ways[stageOf(s.kind)]; let from = s.first; for (let i = s.first + 1; i <= s.first + s.count; i++) if (i === s.first + s.count || (i > s.first + 1 && seg[i] !== seg[i - 1])) { const g = seg[i - 1] * 4, id = segs[g] < 0 ? -1 - segs[g + 1] : segs[g] * 64 + segs[g + 1], list = this.ranges.get(id); list ? list.push([from, i - 1]) : this.ranges.set(id, [[from, i - 1]]); const flow = segs[g + 3]; if (flow) for (let k = from; k < i - 1; k++) { const v = k * 2; mine[flow].push(v, v + 1, v + 2, v + 2, v + 1, v + 3); } from = i - 1; } }
    this.oneWay = ways.map((stage) => [1, -1].filter((w) => stage[w].length).map((w) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(stage[w]), gl.STATIC_DRAW); return [w, b, stage[w].length]; }));
    this.sorting = performance.now() - t0; this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao); this.buffers = [0, 1, 2].map(() => gl.createBuffer());
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[0]); gl.bufferData(gl.ARRAY_BUFFER, still, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    for (const i of [1, 2]) { gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[i]); gl.bufferData(gl.ARRAY_BUFFER, n * 32, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0); }
    const ends = [], free = (s) => [s.into?.[0] >= 0 ? -1 : s.first * 2, s.into?.[1] >= 0 ? -1 : (s.first + s.count - 1) * 2 + 1].filter((v) => v >= 0); this.tips = {}; for (const kind of STAGES.flat()) { if (DASH[kind]) continue; const from = ends.length; for (const s of data.strokes) if (s.kind === kind) ends.push(...free(s)); this.tips[kind] = [from * 4, ends.length - from]; }
    this.capped = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.capped); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(ends), gl.STATIC_DRAW);
    const e = (this.all = gl.createBuffer()); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, e); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW); gl.bindVertexArray(null);
    this.now = new Float32Array(n * 4); this.next = null; this.ask();
  }
  progress(time = performance.now()) { const t = Math.min(1, (time - this.started) / EASE); return t * t * (3 - 2 * t); }
  settle({ layout, zoom }) {
    const { gl, now, next } = this, both = new Float32Array(this.points * 8), t = next ? this.progress() : 1, k = this.zoom ? 1 : 0;
    if (next) for (let i = 0; i < now.length; i++) now[i] += (next[i] - now[i]) * t; else now.set(layout);                               // from wherever the lines are right now
    const f = next ? glide(zoom) / glide(this.zoom) : 1; if (f !== 1) for (let i = 0; i < now.length; i++) now[i] *= f;                 // ...in the new zoom's measure
    const send = (buffer, d) => { for (let i = 0, n = this.points; i < n; i++) { const a = i * 4, b = i * 8; both[b] = both[b + 4] = d[a]; both[b + 1] = both[b + 5] = d[a + 1]; both[b + 2] = both[b + 6] = d[a + 2]; both[b + 3] = both[b + 7] = d[a + 3]; } gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferSubData(gl.ARRAY_BUFFER, 0, both); };
    send(this.buffers[1], now); send(this.buffers[2], layout); if (next) this.worker.postMessage({ back: next.buffer }, [next.buffer]);
    this.next = layout; this.zoom = zoom; this.started = matchMedia('(prefers-reduced-motion: reduce)').matches || !k ? -1e9 : performance.now(); this.busy = false; this.map.triggerRepaint();
    if (this.again) { this.again = false; this.ask(); } if (this.ready) { this.ready(); this.ready = null; } if (this.later) { this.choose(this.later); this.later = null; }
  }
  render(gl, matrix) {
    if (!this.next) return; const z = this.map.getZoom(), world = 512 * 2 ** z, M = Float64Array.from(matrix), s = 1 / EARTH; for (let r = 0; r < 4; r++) { M[12 + r] += M[r] * ORIGIN[0] + M[4 + r] * ORIGIN[1]; M[r] *= s; M[4 + r] *= s; }
    const time = performance.now(), t = this.progress(time), rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255), faint = Math.min(1, Math.max(0.42, 0.42 + (z - 11) * 0.26));
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.useProgram(this.pen); gl.bindVertexArray(this.vao);
    gl.uniformMatrix4fv(this.u.M, false, Float32Array.from(M)); gl.uniform1f(this.u.px, EARTH / world); gl.uniform1f(this.u.grow, glide(z) / glide(this.zoom)); gl.uniform1f(this.u.t, t);
    const { width: W, height: Y } = gl.canvas, cap = [W / (gl.canvas.clientWidth || W), W, Y]; gl.uniform3f(this.u.cap, 0, 1, 1);
    const dash = (EARTH / (512 * 2 ** Math.round(z))) * glide(Math.round(z)) / 7;                  // the pattern keeps its size on the ground between two zoom levels, so it never crawls
    const draw = (kind, extra, ink) => { const [from, count] = this.runs[kind] || [0, 0]; if (count) { gl.uniform1f(this.u.extra, extra); gl.uniform4f(this.u.ink, ...ink); const [on, gap] = (!extra && DASH[kind]) || [0, 0]; gl.uniform2f(this.u.dash, on * dash, gap * dash); gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, from); const [f, n] = this.tips[kind] || [0, 0]; if (n) { gl.uniform3f(this.u.cap, ...cap); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.capped); gl.drawElements(gl.POINTS, n, gl.UNSIGNED_INT, f); gl.uniform3f(this.u.cap, 0, 1, 1); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.all); } } };
    const back = this.fading(time); gl.uniform3f(this.u.arrow, 0, 1, 1); gl.uniform1f(this.u.least, 0); gl.uniform2f(this.u.only, -1e9, 1e9);
    const near = Math.min(1, (z - 14.2) * 2.5), every = (EARTH / (512 * 2 ** Math.round(z))) * 88;
    const arrows = (n, alpha) => { if (near <= 0) return; gl.uniform1f(this.u.extra, 0); gl.uniform2f(this.u.dash, 0, 0); for (const [w, b, count] of this.oneWay[n]) { gl.uniform4f(this.u.ink, 1, 1, 1, 0.85 * near * alpha); gl.uniform3f(this.u.arrow, w, every, EARTH / world); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0); } gl.uniform3f(this.u.arrow, 0, 1, 1); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.all); };
    const paper = rgb(this.edge); for (const [n, stage] of STAGES.entries()) { for (const k of stage) draw(k, Math.min(1.6, 0.5 + (z - 9) * 0.16), [...paper, (FAINT[k] ? faint * 0.9 : 0.95) * back]); for (const k of stage) draw(k, 0, [...rgb(this.colors[k]), (FAINT[k] ? faint : 1) * back]); if (stage.includes('monorail') && z > 11.5) draw('monorail', -0.31 * width('monorail', z), [...paper, back * Math.min(1, z - 11.5)]); arrows(n, back); }   // the monorail runs on a beam: two edges with light between
    gl.uniform2f(this.u.dash, 0, 0); this.picked = this.picked.filter((p) => { const v = this.strength(p, time); if (p.to || v > 0.01) return true; gl.deleteBuffer(p.buffer); return false; });
    const least = Math.max(1.2, glide(z) / 13); for (const p of this.picked) { const v = this.strength(p, time); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.buffer); gl.uniform1f(this.u.least, least); gl.uniform2f(this.u.only, ...(p.only || [-1e9, 1e9])); for (const [extra, ink] of [[2, paper], [0.35, rgb(p.color)]]) { gl.uniform1f(this.u.extra, extra); gl.uniform4f(this.u.ink, ...ink, v); gl.drawElements(gl.TRIANGLES, p.count, gl.UNSIGNED_INT, 0); if (p.tips) { gl.uniform3f(this.u.cap, ...cap); gl.drawElements(gl.POINTS, p.tips, gl.UNSIGNED_INT, p.count * 4); gl.uniform3f(this.u.cap, 0, 1, 1); } } }
    gl.uniform1f(this.u.least, 0); gl.uniform1f(this.u.extra, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.all); gl.bindVertexArray(null); if (t < 1 || time - this.fadeSince < 230) this.map.triggerRepaint();
  }
}
