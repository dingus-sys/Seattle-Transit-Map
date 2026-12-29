// The vehicles while zoomed out: drawn by the graphics chip inside the map, so its names and line numbers stay on top of them.
// Close up they are drawn on their own sheet instead (vehicles.js), where they can move often without the map drawing itself again.
const CELL = 128, ROW = 8;                                                               // one picture, and how many in a row of the sheet of pictures
const VERTEX = `#version 300 es
layout(location=0) in vec4 a; layout(location=1) in vec3 b; uniform vec2 half_; out vec2 uv; out float alpha;
void main() { vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1), p = (c - .5) * b.x, turned = vec2(p.x * a.w - p.y * a.z, p.x * a.z + p.y * a.w) + a.xy; uv = (vec2(mod(b.y, ${ROW}.), floor(b.y / ${ROW}.)) + c) / ${ROW}.; alpha = b.z; gl_Position = vec4(turned / half_ - 1., 0., 1.); gl_Position.y *= -1.; }`;
const FRAGMENT = `#version 300 es
precision highp float; in vec2 uv; in float alpha; uniform sampler2D sheet; out vec4 color; void main() { color = texture(sheet, uv, -.6) * alpha; }`;

export class Fleet {
  id = 'fleet'; type = 'custom'; renderingMode = '2d'; cells = new Map();
  /** list(): what to draw now, bottom first: [{sx, sy (screen pixels), turn (degrees or null), big, look, color, alpha}], or null close up. draw(x, look, color): draws a look on a 92 by 92 canvas. */
  constructor(list, draw) { this.list = list; this.draw = draw; }
  onAdd(map, gl) {
    this.map = map; const compile = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }, p = (this.pen = gl.createProgram());
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAGMENT)); gl.linkProgram(p); this.u = { half: gl.getUniformLocation(p, 'half_'), sheet: gl.getUniformLocation(p, 'sheet') };
    this.sheet = gl.createTexture(); this.buffer = gl.createBuffer(); this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (const [i, n, from] of [[0, 4, 0], [1, 3, 16]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 28, from); gl.vertexAttribDivisor(i, 1); } gl.bindVertexArray(null);
    this.paper = document.createElement('canvas'); this.paper.width = this.paper.height = CELL * ROW; this.x = this.paper.getContext('2d', { willReadFrequently: true }); this.repaint();
  }
  /** Forgets the pictures: the colors changed. */
  repaint() { this.cells.clear(); this.fresh = true; this.map?.triggerRepaint(); }
  cell(look, color) {
    const k = look + color; let n = this.cells.get(k); if (n !== undefined) return n; if (this.cells.size >= ROW * ROW) this.cells.clear(); n = this.cells.size; this.cells.set(k, n); const { x } = this; x.save(); x.beginPath(); x.rect((n % ROW) * CELL, Math.floor(n / ROW) * CELL, CELL, CELL); x.clip(); x.clearRect(0, 0, CELL * ROW, CELL * ROW); x.translate((n % ROW) * CELL, Math.floor(n / ROW) * CELL); x.scale(CELL / 92, CELL / 92); this.draw(x, look, color); x.restore(); this.fresh = true; return n;
  }
  render(gl) {
    const all = this.list(); if (!all?.length) return; const data = new Float32Array(all.length * 7); all.forEach((s, i) => { const t = ((s.turn ?? 0) * Math.PI) / 180; data.set([s.sx, s.sy, Math.sin(t), Math.cos(t), 92 * s.big, this.cell(s.look, s.color), s.alpha], i * 7); });
    const box = this.map.getContainer(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.sheet);
    if (this.fresh) { this.fresh = false; gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.paper); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE); gl.useProgram(this.pen); gl.uniform2f(this.u.half, box.clientWidth / 2, box.clientHeight / 2); gl.uniform1i(this.u.sheet, 0);
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, all.length); gl.bindVertexArray(null);
  }
}
