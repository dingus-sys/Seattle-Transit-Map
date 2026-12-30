// Stops and stations on the map, and which one is under the pointer. Picked by distance to where they are drawn, never by asking
// the map library: today's site missed about 4 presses in 10 because a press had to land on the drawn dot itself.
import { KINDS } from '../say.js';
const GROUP = new Map(KINDS.flatMap(([, kinds], g) => kinds.map((k) => [k, g]))), FONT = ['Noto Sans Bold'];
export const FROM = 13.4, STATIONS = 9.4;                                                // the zoom from which they show
const SIZE = [[9, 1.6], [11, 2.6], [13, 4.2], [15, 6], [17, 8]], DOT = [[13, 1.2], [14, 2.1], [15, 3.1], [16, 4.4], [18, 7]];
const at = (t, z) => { let i = 1; while (i < t.length - 1 && t[i][0] < z) i++; const [a, b] = [t[i - 1], t[i]], k = Math.min(1, Math.max(0, (z - a[0]) / (b[0] - a[0]))); return a[1] + (b[1] - a[1]) * k; }, grow = (t, k = 1) => ['interpolate', ['linear'], ['zoom'], ...t.flatMap(([z, r]) => [z, r * k])];

/** How tall a station's name is written at a zoom. */
export const nameSize = (z) => at([[11, 10.5], [15, 13]], Math.max(11, Math.min(15, z)));
/** What a name says on the map, where the line beside it already says what stops there. */
export const plainly = (name) => name.replace(/ \((Monorail|Streetcar)\)$/, '');
/** Places whose name only repeats a more important one's beside them ("Westlake", "Westlake Hub", "Westlake Center"): theirs waits until there is room. list: [{name, at, rank}]. */
export const echoes = (list) => new Set(list.filter((a) => list.some((b) => b !== a && b.rank < a.rank && plainly(a.name).startsWith(plainly(b.name)) && Math.hypot((a.at[0] - b.at[0]) * 74979, (a.at[1] - b.at[1]) * 111195) < 300)));

/** A small gold star with a white edge, drawn once. */
const star = () => { const n = 32, e = document.createElement('canvas'); e.width = e.height = n; const g = e.getContext('2d'); g.translate(n / 2, n / 2); g.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + (k * Math.PI) / 5, r = k % 2 ? 5.6 : 12; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); g.lineJoin = 'round'; g.lineWidth = 6; g.strokeStyle = '#fff'; g.stroke(); g.fillStyle = '#c77700'; g.fill(); return g.getImageData(0, 0, n, n); };

export class Stops {
  /** serves: [[stop, [line, ...]], ...] for every stop that has any service, on whatever days. */
  constructor(map, { stops, places, lines }, serves, paper, before) {
    Object.assign(this, { map, stops, places, hidden: new Set() }); const groups = stops.map(() => new Set()); for (const [s, on] of serves) for (const l of on) groups[s].add(GROUP.get(lines[l].kind)); this.groups = groups;
    const have = new Set(serves.map((x) => x[0])), on = new Map(serves), rank = (p) => { const kinds = new Set(p.stops.flatMap((x) => (on.get(x) || []).map((l) => lines[l].kind))); return [...kinds].some((k) => /^link/.test(k)) ? 0 : p.kind === 'boat' ? 1 : [...kinds].some((k) => /sounder|monorail/.test(k)) ? 2 : 3; }, f = (list, id, pick) => ({ type: 'FeatureCollection', features: list.map((s, i) => ({ s, i })).filter(({ s, i }) => pick(s, i)).map(({ s, i }) => ({ type: 'Feature', id: i, properties: { i, name: id === 'p' ? plainly(s.name) : s.name, ...(id === 'p' ? { rank: rank(s), ...(echo.has(i) ? { echo: 1 } : {}) } : {}), ...Object.fromEntries([...(id === 'p' ? new Set(s.stops.flatMap((x) => [...groups[x]])) : groups[i])].map((g) => ['g' + g, 1])) }, geometry: { type: 'Point', coordinates: s.at } })) });
    const said = places.map((p, i) => ({ i, name: p.name, at: p.at, rank: rank(p) })), echo = new Set([...echoes(said)].map((x) => x.i));
    this.dots = stops.map((s, i) => i).filter((i) => have.has(i) && stops[i].kind === 'bus'); this.stations = places.map((p, i) => i).filter((i) => places[i].stops.some((s) => have.has(s))); const st = new Set(this.stations), dot = new Set(this.dots);
    map.addSource('stops', { type: 'geojson', data: f(stops, 's', (s, i) => dot.has(i)) }); map.addSource('stations', { type: 'geojson', data: f(places, 'p', (p, i) => st.has(i)) }); map.addSource('walks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } }); map.addSource('marks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const quick = { 'circle-opacity-transition': { duration: 160 }, 'circle-stroke-opacity-transition': { duration: 160 }, 'circle-pitch-alignment': 'map' };
    map.addLayer({ id: 'stops', type: 'circle', source: 'stops', minzoom: FROM, paint: { 'circle-radius': grow(DOT), 'circle-stroke-width': grow([[13, 0.8], [15, 1.3], [18, 2.4]]), ...quick } }, 'place-city');
    map.addLayer({ id: 'walks', type: 'line', source: 'walks', layout: { 'line-cap': 'round' }, paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 15, 5], 'line-dasharray': [0.01, 1.8] } }, 'place-city');
    map.addLayer({ id: 'marks', type: 'circle', source: 'marks', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'big'], 1], 7, 2.2], 14, ['case', ['==', ['get', 'big'], 1], 8, 4], 17, ['case', ['==', ['get', 'big'], 1], 10, 6]], 'circle-stroke-width': ['case', ['==', ['get', 'big'], 1], 4, 2] } }, 'place-city');
    map.addLayer({ id: 'stations', type: 'circle', source: 'stations', minzoom: STATIONS, paint: { 'circle-radius': grow(SIZE), 'circle-stroke-width': grow([[9, 1.2], [13, 2.2], [17, 3.4]]), ...quick } }, 'place-city');
    map.addLayer({ id: 'station-name', type: 'symbol', source: 'stations', minzoom: 11.4, layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 15, 13], 'text-max-width': 8, 'text-variable-anchor': ['right', 'left', 'bottom', 'top'], 'text-radial-offset': 0.9, 'text-justify': 'auto', 'text-padding': 4, 'symbol-sort-key': ['get', 'rank'] }, paint: { 'text-halo-width': 2, 'text-opacity': ['case', ['boolean', ['feature-state', 'board'], false], 0, 1] } }, before);                // under the line numbers, which never give way, and before every other name
    if (map.getLayer('place-hood')) map.setFilter('place-hood', ['all', map.getFilter('place-hood'), ['!', ['in', ['get', 'name'], ['literal', [...new Set(this.places.filter((p) => p.kind === 'rail').map((p) => p.name))]]]]]);          // the station says it already
    map.addSource('starred', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } }); if (!map.hasImage('star')) map.addImage('star', star(), { pixelRatio: 2 });
    map.addLayer({ id: 'starred', type: 'symbol', source: 'starred', minzoom: 10.5, layout: { 'icon-image': 'star', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.7, 15, 1], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-offset': [11, -11] } }, 'place-city');
    this.show(this.hidden);
    this.recolor(paper);
  }
  recolor(c) { this.paper = c; for (const l of ['stops', 'stations']) { this.map.setPaintProperty(l, 'circle-color', c.edge); this.map.setPaintProperty(l, 'circle-stroke-color', l === 'stops' ? c.street : c.ink); } this.map.setPaintProperty('walks', 'line-color', ['coalesce', ['get', 'c'], c.ink]); this.map.setPaintProperty('marks', 'circle-color', c.edge); this.map.setPaintProperty('marks', 'circle-stroke-color', ['coalesce', ['get', 'c'], c.ink]); this.map.setPaintProperty('station-name', 'text-color', c.label); this.map.setPaintProperty('station-name', 'text-halo-color', c.land); }
  /** Saved stops carry a star. */
  starred(list) { this.map.getSource('starred').setData({ type: 'FeatureCollection', features: list.map((x) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: (x.t === 'place' ? this.places : this.stops)[x.i].at } })) }); }
  /** Bus stops can be switched off; stations stay. */
  dots_(on) { this.off = !on; this.map.setLayoutProperty('stops', 'visibility', on ? 'visible' : 'none'); }
  /** A stop whose every kind of line is hidden has nothing to say: it goes too. */
  show(hidden) { this.hidden = hidden; const on = KINDS.map(([, ks], g) => (ks.every((k) => hidden.has(k)) ? -1 : g)).filter((g) => g >= 0); this.on = new Set(on); const f = on.length === KINDS.length ? ['literal', true] : ['any', ...on.map((g) => ['has', 'g' + g])], near = (z) => ['any', ['<', ['get', 'rank'], 3], ['>=', ['zoom'], z]]; this.map.setFilter('stops', f); this.map.setFilter('stations', ['all', f, near(12.6)]); this.map.setFilter('station-name', ['all', f, near(14.5), ['any', ['!', ['has', 'echo']], ['>=', ['zoom'], 15.4]]]); }          // streetcar stops wait until there is room
  /** Stations whose name a label over the map already carries: the map doesn't write it a second time. */
  named(now) { for (const i of this.boards || []) if (!now.has(i)) this.map.setFeatureState({ source: 'stations', id: i }, { board: false }); for (const i of now) if (!this.boards?.has(i)) this.map.setFeatureState({ source: 'stations', id: i }, { board: true }); this.boards = now; }
  showing(set) { return !this.on || [...set].some((g) => this.on.has(g)); }
  /** Lets the others step back around something chosen. marks: [{pos, big, c}] stand out; walks: [{line: [place, ...], c}] are dotted. */
  dim(v, marks = [], walks = []) { this.map.getSource('walks').setData({ type: 'FeatureCollection', features: walks.map((w) => ({ type: 'Feature', properties: w.c ? { c: w.c } : {}, geometry: { type: 'LineString', coordinates: w.line } })) }); for (const l of ['stops', 'stations']) for (const p of ['circle-opacity', 'circle-stroke-opacity']) this.map.setPaintProperty(l, p, v ? 0.28 : 1); this.map.getSource('marks').setData({ type: 'FeatureCollection', features: marks.map((m) => ({ type: 'Feature', properties: { big: m.big ? 1 : 0, ...(m.c ? { c: m.c } : {}) }, geometry: { type: 'Point', coordinates: m.pos } })) }); }
  /** The stop nearest to a point of the screen, if it is within reach pixels of the edge of its dot: {t, i, off} or null. Stations win a close call. */
  pick(p, reach) {
    const z = this.map.getZoom(), b = this.map.unproject([p.x - 40, p.y + 40]), c = this.map.unproject([p.x + 40, p.y - 40]); let best = null;
    const look = (t, list, things, radius, sets) => { for (const i of list) { const q = things[i].at; if (q[0] < b.lng || q[0] > c.lng || q[1] < b.lat || q[1] > c.lat || !sets(i)) continue; const s = this.map.project(q), off = Math.hypot(s.x - p.x, s.y - p.y) - radius - (t === 'place' ? 3 : 0); if (off <= reach && (!best || off < best.off)) best = { t, i, off }; } };
    if (z >= STATIONS) look('place', this.stations, this.places, at(SIZE, z), (i) => this.places[i].stops.some((s) => this.showing(this.groups[s]))); if (z >= FROM && !this.off) look('stop', this.dots, this.stops, at(DOT, z), (i) => this.showing(this.groups[i])); return best;
  }
  /** Those in view, stations first, nearest the middle first. */
  inView(most) { const b = this.map.getBounds(), m = this.map.getCenter(), d = (q) => (q[0] - m.lng) ** 2 * 0.45 + (q[1] - m.lat) ** 2, near = (t, list, things) => list.filter((i) => b.contains(things[i].at)).map((i) => ({ t, i, pos: things[i].at, d: d(things[i].at) })).sort((x, y) => x.d - y.d); return [...near('place', this.stations, this.places), ...(this.off ? [] : near('stop', this.dots, this.stops))].slice(0, most); }
}
