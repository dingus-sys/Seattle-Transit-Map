// Keeps the land under the lines coming when its server doesn't answer: first what was seen before, then the copy that comes with the site
// (zooms 0 to 12 of the whole region in one file, closer ones in blocks). While the server answers, none of this is in the way.
export const KEPT = 'stm-land', PACK = 'stm-pack-', MOST = 700, WAIT = 3500, REST = 60000, FACES = { 'Noto Sans Regular': 'regular', 'Noto Sans Bold': 'bold', 'Noto Sans Italic': 'italic' };
const LATER = Symbol('later');

/** Which file of the copy has a tile. */
export const block = (z, x, y, { from, shift }) => (z < from ? 'base' : `d-${(x << (14 - z)) >> shift}-${(y << (14 - z)) >> shift}`);
/** The tiles a view shows: [[z, x, y], …]. */
export function shown(b, zoom) {
  const z = Math.max(0, Math.min(14, Math.floor(zoom))), n = 2 ** z, X = (lon) => Math.floor(((lon + 180) / 360) * n), Y = (lat) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n); }, out = [];
  for (let x = X(b.getWest()); x <= X(b.getEast()); x++) for (let y = Y(b.getNorth()); y <= Y(b.getSouth()); y++) out.push([z, x, y]); return out;
}
/** One packed file: a list of where each tile is, then the tiles themselves, each zipped. */
export class Pack {
  constructor(buffer) { const n = new DataView(buffer).getUint32(0, true); this.b = buffer; this.at = 4 + n; this.list = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n))); }
  async tile(key) { const e = this.list[key]; return e ? new Response(new Blob([new Uint8Array(this.b, this.at + e[0], e[1])]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : null; }
}

export class Land {
  /** pack: { at: 'tiles/ab12/', from, shift, blocks: [names] }; tiles: the server's address with {z}/{x}/{y}; letters: with {fontstack}/{range}. */
  constructor({ pack, tiles, letters, box = globalThis.caches, get = (...a) => fetch(...a), online = () => navigator.onLine !== false, clock = () => performance.now() }) { Object.assign(this, { pack, tiles, letters, box, get, online, clock }); this.packs = new Map(); this.broke = this.slow = -REST; this.away = false; this.have = null; }
  async saved(key) { try { return (await (await this.box.open(KEPT)).match('land/' + key)) || null; } catch { return null; } }
  /** The server's answer; { got } when it takes too long (the asking goes on); null when it doesn't answer at all. */
  async ask(url) {
    if (!this.online() || this.clock() - this.broke < REST) return null; let t; const got = this.get(url).then(async (r) => { if (!r.ok) throw new Error(r.status); const b = await r.arrayBuffer(); this.answers?.(); return b; }); got.catch(() => { this.broke = this.clock(); }); if (this.clock() - this.slow < REST) return { got };
    try { const first = await Promise.race([got, new Promise((r) => { t = setTimeout(r, WAIT, LATER); })]); if (first !== LATER) return first; this.slow = this.clock(); return { got }; } catch { return null; } finally { clearTimeout(t); }
  }
  /** A file of the copy: saved before, or from the site. onlySaved: never over the network. */
  file(name, onlySaved) {
    const url = this.pack.at + name; if (!this.packs.has(name)) { const p = (async () => { const cache = await this.box?.open(PACK + this.pack.at).catch(() => null), hit = await cache?.match(url); if (hit) return hit.arrayBuffer(); if (onlySaved || !this.online()) throw new Error('not here'); const r = await this.get(url); if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })(); this.packs.set(name, p); p.catch(() => this.packs.delete(name)); if (this.packs.size > 12) for (const k of this.packs.keys()) if (k !== 'base.bin') { this.packs.delete(k); break; } } return this.packs.get(name);
  }
  async packed(z, x, y, onlySaved) {
    const name = block(z, x, y, this.pack), key = `${z}/${x}/${y}`; if (name !== 'base' && !this.pack.blocks.includes(name)) return null;
    try { const b = await this.file(name + '.bin', onlySaved); return await (b.read ||= new Pack(b)).tile(key); } catch { return null; }
  }
  async tile(z, x, y) {
    const key = `${z}/${x}/${y}`, live = await this.ask(this.tiles.replace('{z}/{x}/{y}', key)); if (live instanceof ArrayBuffer) return live;
    const kept = await this.saved(key); if (kept) return kept.arrayBuffer(); const mine = await this.packed(z, x, y, !!live); if (mine) return mine;
    if (live) return live.got.catch(() => this.packed(z, x, y)).then((b) => b || this.gone(z)); return this.gone(z);
  }
  /** No tile to be had: close in, the map stretches the one above it. */
  gone(z) { if (z >= this.pack.from) throw new Error('no tile'); return new ArrayBuffer(0); }
  async letter(face, range) {
    const live = await this.ask(this.letters.replace('{fontstack}', encodeURIComponent(face)).replace('{range}', range)); if (live instanceof ArrayBuffer) return live; const kept = await this.saved(`${face}/${range}`); if (kept) return kept.arrayBuffer();
    return this.file(`${FACES[face.split(',')[0]] || 'regular'}-${range}.pbf`).catch(() => (live ? live.got.catch(() => new ArrayBuffer(0)) : new ArrayBuffer(0)));
  }

  // ---- on the map
  protocol(lib) { lib.addProtocol('land', async ({ url }) => { const [, what, a, b, c] = url.match(/^land:\/\/(\w+)\/([^/]+)\/([^/]+)(?:\/([^/]+))?/), data = what === 'tile' ? await this.tile(+a, +b, +c) : await this.letter(decodeURIComponent(a), b); return { data }; }); }
  /** Where a new map should get its land from. */
  dress(style) { style.sources.base.tiles = [this.tiles]; if (!this.online()) { this.away = true; style.sources.base.tiles = ['land://tile/{z}/{x}/{y}']; style.glyphs = 'land://font/{fontstack}/{range}'; } return style; }
  watch(map) {
    this.map = map; let seen = false; const swap = (away) => { if (this.away === away) return; this.away = away; map.getSource('base').setTiles([away ? 'land://tile/{z}/{x}/{y}' : this.tiles]); map.setGlyphs(away ? 'land://font/{fontstack}/{range}' : this.letters); };
    map.on('sourcedata', (e) => { if (e.sourceId === 'base' && e.tile?.state === 'loaded') seen = true; });
    map.on('error', async (e) => { if (this.away || !(e.sourceId === 'base' || /openfreemap/.test(e.error?.url || e.error?.message || ''))) { if (!e.sourceId) console.error(e.error); clearTimeout(this.up); this.up = setTimeout(() => map.fire('data', { dataType: 'source', sourceId: 'base' }), 40); return; }                         // a tile that isn't there: the map looks again, and takes the one above it
      if (e.error?.status === 404 && (await this.moved())) { map.getSource('base').setTiles([this.tiles]); return; } this.broke = this.clock(); swap(true); });
    setTimeout(() => { if (!seen && !document.hidden) swap(true); }, WAIT); setInterval(() => { if (this.away && this.online() && !document.hidden) { const c = map.getCenter(); this.ask(this.tiles.replace('{z}/{x}/{y}', shown({ getWest: () => c.lng, getEast: () => c.lng, getNorth: () => c.lat, getSouth: () => c.lat }, 12)[0].join('/'))); } }, 20000); this.answers = () => { if (!this.away || this.back) return; this.back = setTimeout(() => { this.back = 0; if (this.online()) swap(false); }, 1500); };
    addEventListener('online', () => { this.broke = this.slow = -REST; if (this.away) swap(false); }); addEventListener('offline', () => swap(true)); map.on('idle', () => { clearTimeout(this.soon); this.soon = setTimeout(() => this.keep().catch(() => {}), 2500); }); return this;
  }
  /** The server gives each day's map its own address and drops old ones: ask for today's. */
  async moved() { if (this.told) return false; this.told = true; try { const { tiles: [t] } = await (await this.get(this.letters.split('fonts/')[0] + 'planet')).json(); if (!t || t === this.tiles) return false; this.tiles = t; return true; } catch { return false; } }
  /** Keeps the tiles and letters of the place you look at, the newest few hundred. They come from the browser's own store, not again over the network. */
  async keep() {
    if (this.away || !this.box || !this.online()) return; const cache = await this.box.open(KEPT); this.have ||= new Set((await cache.keys()).map((r) => decodeURIComponent(new URL(r.url).pathname.split('/land/')[1] || '')));
    const want = shown(this.map.getBounds(), this.map.getZoom()).map((t) => [t.join('/'), this.tiles.replace('{z}/{x}/{y}', t.join('/'))]); for (const face of Object.keys(FACES)) want.push([`${face}/0-255`, this.letters.replace('{fontstack}', encodeURIComponent(face)).replace('{range}', '0-255')]);
    for (const [key, url] of want.slice(0, 80)) { if (this.have.has(key)) continue; const r = await this.get(url, { cache: 'force-cache', priority: 'low' }); if (r.ok) { await cache.put('land/' + key, r); this.have.add(key); } }
    if (this.have.size > MOST) for (const r of (await cache.keys()).filter((k) => /\/land\/\d/.test(k.url)).slice(0, this.have.size - MOST)) { await cache.delete(r); this.have.delete(decodeURIComponent(new URL(r.url).pathname.split('/land/')[1])); }
  }
  /** Saves the region's own copy for a day without a network. Asked for once the page has nothing else to do. */
  async store() { const name = PACK + this.pack.at, cache = await this.box.open(name), files = ['base.bin', ...Object.values(FACES).map((f) => f + '-0-255.pbf')]; for (const f of files) { const url = this.pack.at + f; if (await cache.match(url)) continue; const r = await this.get(url, { priority: 'low' }); if (!r.ok) throw new Error(r.status); await cache.put(url, r); } for (const k of await this.box.keys()) if (k.startsWith(PACK) && k !== name) await this.box.delete(k); }
}
