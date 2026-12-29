// The areas where a bus or van comes when you ask: under everything else, a tint and a broken edge.
const inside = ([x, y], ring) => { let on = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [a, b] = ring[i], [c, d] = ring[j]; if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) on = !on; } return on; };
const size = (shape) => shape.reduce((n, p) => n + Math.abs(p[0].reduce((s, [x, y], i, r) => { const q = r[(i + 1) % r.length]; return s + x * q[1] - q[0] * y; }, 0)), 0);
export class Areas {
  constructor(map, areas, colors, before) {
    Object.assign(this, { map, areas, lit: null, on: { asked: true, access: false }, back: false, sizes: areas.map((a) => size(a.shape)) }); const lit = (a, b) => ['case', ['boolean', ['feature-state', 'lit'], false], a, b], z = (a, b) => ['interpolate', ['linear'], ['zoom'], 9.8, 0, 11.2, lit(a, b)];
    this.look = { fill: () => z(0.24, this.back ? 0 : 0.075), edge: () => z(1, this.back ? 0 : 0.5), name: () => (this.back ? 0 : 1) };
    map.addSource('areas', { type: 'geojson', data: { type: 'FeatureCollection', features: areas.map((a, i) => ({ type: 'Feature', id: i, properties: { kind: a.kind }, geometry: { type: 'MultiPolygon', coordinates: a.shape } })) } });
    map.addSource('area-names', { type: 'geojson', data: { type: 'FeatureCollection', features: areas.map((a, i) => ({ a, i })).filter(({ a }) => a.at).map(({ a, i }) => ({ type: 'Feature', id: i, properties: { name: `Metro Flex\n${a.name}` }, geometry: { type: 'Point', coordinates: a.at } })) } });
    map.addLayer({ id: 'area-fill', type: 'fill', source: 'areas', paint: { 'fill-antialias': false, 'fill-opacity': this.look.fill() } }, before); map.addLayer({ id: 'area-edge', type: 'line', source: 'areas', layout: { 'line-join': 'round' }, paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 15, 2.4], 'line-dasharray': [3, 2.4], 'line-opacity': this.look.edge() } }, before);
    map.addLayer({ id: 'area-name', type: 'symbol', source: 'area-names', minzoom: 11, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 15, 13], 'text-max-width': 9, 'text-padding': 10 }, paint: { 'text-halo-width': 2 } }, 'place-city'); this.recolor(colors); this.show();
  }
  recolor(c) { this.colors = c; const of = ['match', ['get', 'kind'], 'dart', c.dart, 'flex', c.shuttle, c.ink]; this.map.setPaintProperty('area-fill', 'fill-color', of); this.map.setPaintProperty('area-edge', 'line-color', of); this.map.setPaintProperty('area-name', 'text-color', c.shuttle); this.map.setPaintProperty('area-name', 'text-halo-color', c.paper); }
  seen(i) { const { kind } = this.areas[i]; return i === this.lit || (kind === 'access' ? this.on.access : this.on.asked); }
  /** Which areas show; one that is lit always does. back: something else is in front, so the rest step back. */
  show(on = this.on, back = this.back) { this.on = on; this.back = back; const f = ['any', ['==', ['id'], this.lit ?? -1], ['match', ['get', 'kind'], [...(on.asked ? ['dart', 'flex'] : []), ...(on.access ? ['access'] : []), '-'], true, false]]; for (const l of ['area-fill', 'area-edge']) this.map.setFilter(l, f); this.map.setLayoutProperty('area-name', 'visibility', on.asked && !back ? 'visible' : 'none'); this.map.setPaintProperty('area-fill', 'fill-opacity', this.look.fill()); this.map.setPaintProperty('area-edge', 'line-opacity', this.look.edge()); }
  light(i, back = this.back) { if (i === this.lit && back === this.back) return; if (this.lit != null) this.map.setFeatureState({ source: 'areas', id: this.lit }, { lit: false }); this.lit = i; if (i != null) this.map.setFeatureState({ source: 'areas', id: i }, { lit: true }); this.show(this.on, back); }
  /** The smallest area shown at a place, or null. */
  pick(at) { if (this.map.getZoom() < 10.4) return null; let best = null; this.areas.forEach((a, i) => { if (this.seen(i) && (best == null || this.sizes[i] < this.sizes[best]) && a.shape.some((p) => inside(at, p[0]) && !p.slice(1).some((h) => inside(at, h)))) best = i; }); return best; }
  of(line) { const i = this.areas.findIndex((a) => a.line === line); return i < 0 ? null : i; }
  /** What it takes on the map: [[west, south], [east, north]]. */
  box(i) { const all = this.areas[i].shape.flatMap((p) => p[0]), x = all.map((q) => q[0]), y = all.map((q) => q[1]); return [[Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)]]; }
}
