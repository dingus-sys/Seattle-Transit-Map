// Line numbers on the map. The places come from the data (maker/tags.py); the map library only shows or hides them by zoom,
// so nothing is worked out again after a move. A tag names the lines of the kinds that show, trains first, and counts the rest.

import { signOn } from '../colors.js';
import { boat, sails } from '../say.js';
const FONT = '700 11.5px "Instrument Sans", system-ui, sans-serif', MOST = 3;             // names on one tag
const RANK = ['link1', 'link2', 'linkT', 'sounder', 'streetcar', 'monorail', 'rapidride', 'swiftOR', 'swiftBL', 'swiftGN', 'frequent', 'local', 'peak', 'shuttle', 'dart', 'wsf', 'ferry', 'watertaxi'];

/** What a tag says: [{label, kind}] for the first few lines, and how many more there are. */
export function tagText(row, lines, hidden, most = MOST, out = null) {
  const sea = row.filter(([k]) => boat(k) && !hidden.has(k)).sort((a, b) => RANK.indexOf(a[0]) - RANK.indexOf(b[0])).flatMap(([kind, , ls]) => ls.map((l) => ({ label: sails(lines[l]), kind, l }))), off = (all) => (out && all.every((x) => out.has(x.l)) ? { out: true } : {});
  if (sea.length) { const names = [...new Set(sea.map((x) => x.label))]; return { shown: names.length < 3 && names.join('').length < 28 ? names.map((label) => { const mine = sea.filter((x) => x.label === label); return { label, kind: mine[0].kind, ...off(mine) }; }) : [{ label: 'Ferries', kind: sea[0].kind, ...off(sea) }], more: 0 }; }     // a boat's tag says where it goes: its number would read as a bus
  const on = row.filter(([k]) => !hidden.has(k)).sort((a, b) => RANK.indexOf(a[0]) - RANK.indexOf(b[0])).flatMap(([kind, , ls]) => ls.map((l) => ({ label: lines[l].label, kind, ...(out?.has(l) ? { out: true } : {}) }))), names = on.filter((x, i) => on.findIndex((y) => y.label === x.label) === i);
  return names.length > most ? { shown: names.slice(0, most - 1), more: names.length - most + 1 } : { shown: names, more: 0 };
}
/** [longitude, latitude] of the point some meters along a street. */
export function standing(p, meters) {
  let x = p[0], y = p[1], left = meters; const KY = 0.111195, KX = KY * Math.cos((47.6 * Math.PI) / 180);
  for (let i = 2; i < p.length; i += 2) { const d = Math.hypot(p[i] * KX, p[i + 1] * KY); if (left <= d) return [(x + (p[i] * left) / d) / 1e6, (y + (p[i + 1] * left) / d) / 1e6]; left -= d; x += p[i]; y += p[i + 1]; }
  return [x / 1e6, y / 1e6];
}

export class Labels {
  constructor(map, network, lines, colors, hidden, before) {
    Object.assign(this, { map, network, lines, colors, made: new Set(), places: network.tags.map(([street, meters]) => standing(network.streets[street].p, meters)) });
    map.addSource('tags', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addSource('tags-chosen', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    for (const id of ['tags', 'tags-chosen']) map.addLayer({ id, type: 'symbol', source: id, filter: ['<=', ['get', 'z'], ['+', ['zoom'], 0.01]], layout: { 'icon-image': ['get', 'icon'], 'icon-overlap': 'cooperative', 'symbol-sort-key': ['get', 'z'] }, paint: { 'icon-opacity-transition': { duration: 140 } } }, before);
    // Where a board stands over the map, an empty label of its size stands on it: the map then keeps every number and name out from under it, and fades them itself.
    map.addSource('boards', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } }); map.addImage('nothing', { width: 1, height: 1, data: new Uint8Array(4) });
    map.addLayer({ id: 'boards', type: 'symbol', source: 'boards', layout: { 'icon-image': 'nothing', 'icon-overlap': 'never', 'icon-padding': ['array', 'number', 4, ['get', 'pad']] } });              // above every other name: the map gives room from the top down
    this.show(hidden);
  }
  /** More line numbers: those that would come a zoom step later come now, where there is room. */
  dense(on) { for (const id of ['tags', 'tags-chosen']) this.map.setFilter(id, ['<=', ['get', 'z'], ['+', ['zoom'], on ? 1.01 : 0.01]]); }
  /** What a board would cut through steps aside whole. boards: [{pos, box: [left, top, right, bottom] on the screen}]. */
  under(boards) {
    const features = boards.map(({ pos, box }) => { const p = this.map.project(pos); return { type: 'Feature', properties: { pad: [p.y - box[1], box[2] - p.x, box[3] - p.y, p.x - box[0]].map((v) => Math.round(v) - 2) }, geometry: { type: 'Point', coordinates: pos } }; }), now = JSON.stringify(features);
    if (now !== this.clear) { this.clear = now; this.map.getSource('boards').setData({ type: 'FeatureCollection', features }); }
  }
  /** Only these lines' own numbers (a Set of line numbers), or everything again (null). soft: the others stay, faintly. */
  choose(only, soft) {
    this.only = soft ? null : only;     this.map.setPaintProperty('tags', 'icon-opacity', only ? (soft ? 0.25 : 0) : 1); this.map.setLayoutProperty('tags-chosen', 'visibility', only && !soft ? 'visible' : 'none'); if (!only || soft) return;
    this.map.getSource('tags-chosen').setData({ type: 'FeatureCollection', features: this.features(this.hidden, only) });
  }
  /** Lines that don't run at all now have their number struck out. */
  strike(out) { this.out = out; this.show(this.hidden); if (this.only) this.choose(this.only); }
  show(hidden) { this.hidden = hidden; this.map.getSource('tags').setData({ type: 'FeatureCollection', features: this.features(hidden) }); }
  features(hidden, only = null) {
    const features = [];
    for (let n = 0; n < this.places.length; n++) {
      const [street, , z] = this.network.tags[n], s = this.network.streets[street], row = only ? s.row.map(([k, f, ls]) => [k, f, ls.filter((l) => only.has(l))]).filter((b) => b[2].length) : s.row, { shown, more } = tagText(row, this.lines, hidden, MOST, this.out); if (!shown.length) continue;
      const icon = 'tag:' + shown.map((x) => x.kind + (x.out ? '~' : '=') + x.label).join('|') + (more ? '|+' + more : '');                                                      // its picture is drawn when the map first needs it (missing)
      features.push({ type: 'Feature', properties: { z, icon, street }, geometry: { type: 'Point', coordinates: this.places[n] } });
    }
    return features;
  }
  /** The street whose tag is under a point, or null. */
  pick(p, pad = 0) { const f = this.map.queryRenderedFeatures(pad ? [[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]] : [p.x, p.y], { layers: ['tags', 'tags-chosen'] })[0]; return f ? f.properties.street : null; }
  recolor(colors) { this.colors = colors; const old = [...this.made]; this.made.clear(); for (const id of old) this.missing(id); }
  /** The map asks for a tag's picture the first time one is about to show. */
  missing(id) { const parts = id.slice(4).split('|'), more = parts[parts.length - 1][0] === '+' ? +parts.pop().slice(1) : 0; this.image(id, parts.map((p) => { const i = p.search(/[=~]/); return { kind: p.slice(0, i), label: p.slice(i + 1), out: p[i] === '~' }; }), more); }
  image(id, shown, more) {
    if (this.made.has(id)) return; this.made.add(id); const R = 2, canvas = (this.canvas ||= document.createElement('canvas')), g = (this.pen ||= canvas.getContext('2d', { willReadFrequently: true })); g.font = FONT;          // one sheet that is read back often: asking the graphics chip for each picture costs a dropped frame
   
    const words = [...shown.map((x) => ({ text: x.label, ...signOn(this.colors[x.kind]), out: x.out })), ...(more ? [{ text: '+' + more, fill: null }] : [])], sea = boat(shown[0].kind), widths = words.map((w, i) => Math.max(20, Math.ceil(g.measureText(w.text).width) + 11 + (sea && !i ? 17 : 0))), H = 19, W = widths.reduce((a, b) => a + b, 0) + (words.length - 1) * 1.5;
    canvas.width = (W + 4) * R; canvas.height = (H + 4) * R; g.scale(R, R); g.font = FONT; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = this.colors.paper; g.beginPath(); g.roundRect(0.5, 0.5, W + 3, H + 3, 7.5); g.fill(); let x = 2;                                     // one paper edge around the whole tag
    words.forEach((w, i) => { const first = i === 0, last = i === words.length - 1; g.beginPath(); g.roundRect(x, 2, widths[i], H, [first ? 6 : 2, last ? 6 : 2, last ? 6 : 2, first ? 6 : 2]); g.fillStyle = w.fill || this.colors.paper; g.fill(); g.fillStyle = w.fill ? w.ink : this.colors.ink; g.fillText(w.text, x + widths[i] / 2 + (sea && first ? 8 : 0), 2 + H / 2 + 0.7); if (sea && first) g.fill(new Path2D(`M${x + 5} ${2 + 10.2}h14.5l-2.4 4.3h-9.9zM${x + 7.4} ${2 + 9.2}v-2.6h9.6v2.6zM${x + 10.6} ${2 + 5.8}v-2h2.8v2z`)); if (w.out) { const y = 2 + H / 2; for (const [c, t] of [[w.fill, 4.4], [w.ink, 1.8]]) { g.strokeStyle = c; g.lineWidth = t; g.beginPath(); g.moveTo(x + 2.5, y + 4); g.lineTo(x + widths[i] - 2.5, y - 4); g.stroke(); } } x += widths[i] + 1.5; });
    const image = g.getImageData(0, 0, canvas.width, canvas.height); this.map.hasImage(id) ? this.map.updateImage(id, image) : this.map.addImage(id, image, { pixelRatio: R });
  }
}
