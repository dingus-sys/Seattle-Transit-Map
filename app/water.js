// Where the water is (maker/water.py): a straight walk over a bay is no walk.
const MOST = 140, STEP = 25;                                                             // meters of open water a footbridge or a pier may cross
export class Water {
  constructor(head, bits) { [this.z, this.x0, this.y0, this.px, this.w, this.h] = head; this.bits = bits; }
  static async read(bytes) { const u = bytes.slice(0, 24), head = new Uint32Array(u.buffer, u.byteOffset, 6), out = new Response(new Blob([bytes.slice(24)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))); return new Water(head, new Uint8Array(await out.arrayBuffer())); }
  at([lon, lat]) {
    const n = 2 ** this.z, r = (lat * Math.PI) / 180, x = Math.floor((((lon + 180) / 360) * n - this.x0) * this.px), y = Math.floor((((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - this.y0) * this.px);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return false; const i = y * this.w + x; return ((this.bits[i >> 3] >> (i & 7)) & 1) === 1;
  }
  /** Whether the straight line between two places, d meters long, lies over open water for too long. */
  between(a, b, d) { if (d < 100) return false; const n = Math.max(4, Math.ceil(d / STEP)); let run = 0; for (let k = 0; k <= n; k++) { const t = k / n; if (this.at([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) { run += d / n; if (run > MOST) return true; } else run = 0; } return false; }
}
