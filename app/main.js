// Puts the page together: the map, what lies on it, and the one card that tells about what you chose.
import { Lines } from './map/lines.js';
import { Labels } from './map/labels.js';
import { Stops, nameSize } from './map/stops.js';
import { Vehicles } from './map/vehicles.js';
import { PAPER, repaint, shield, style } from './map/base.js';
import { Ways } from './ways.js';
import { Words } from './words.js';
import { Over } from './map/over.js';
import { palette } from './colors.js';
import { dress } from './parts.js';
import { Desk } from './desk.js';
import { Areas } from './map/areas.js';
import { Land } from './map/land.js';
import * as store from './store.js';
import * as say from './say.js';

const $ = (id) => document.getElementById(id), root = document.documentElement, HOME = { center: [-122.3135, 47.6612], zoom: 14.6 }, KEEP = 'stm_v2_view';
const app = (window.app = { choices: store.choices(), theme: root.dataset.theme, hidden: new Set(), ready: false }), BIKES = ['unknown', 'sharrow', 'climb', 'lane', 'buffered', 'greenway', 'unpaved', 'offst', 'pbl', 'trail'].map((k) => 'bike-' + k);
const colors = () => (app.colors = palette(app.theme)), hiddenNow = () => new Set([...app.choices.hidden, ...(app.choices.bikes ? [] : BIKES)]); app.color = (kind) => app.colors[kind]; colors(); app.hidden = hiddenNow();

// ---- questions to the worker
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }), waiting = new Map(); let n = 0;
app.ask = (what, args) => new Promise((r) => { waiting.set(++n, r); worker.postMessage({ n, what, args }); });
worker.onmessage = ({ data: d }) => { if (d.n) { if (d.wrong) console.error(d.wrong); waiting.get(d.n)?.(d.answer); waiting.delete(d.n); return; } if (d.picture) { app.picture = d; if (d.heard) app.heard = true; else if (app.heard) app.heard = false; app.vehicles?.set(d.picture); app.desk?.moved(); return; } if (d.news) app.desk?.news(d.news, d.out, d.snow); if (d.ready) { app.serves = d.serves; app.knows = true; begin(); } };
worker.onerror = () => { if (!app.knows) amiss('times'); };
document.addEventListener('visibilitychange', () => worker.postMessage({ awake: !document.hidden }));

// ---- the map (reloaded or come back to, it opens where it was, whatever its address says)
const link = store.fromLink(location.hash), last = (() => { try { return JSON.parse(sessionStorage.getItem(KEEP)); } catch { return null; } })(), q = new URLSearchParams(location.search), at = ((p) => (p?.length === 2 && store.inside(p) ? p : null))(q.get('at')?.split(',').map(Number));
if (q.has('now')) { const by = Date.parse(q.get('now')) - Date.now(), real = Date.now; Date.now = () => real() + by; worker.postMessage({ shift: by }); }          // ?now=2026-12-29T17:10 shows the timetable at that time
const release = window.RELEASE, base = style(app.theme), land = release ? new Land({ pack: release.land, tiles: base.sources.base.tiles[0], letters: base.glyphs }) : null; if (land) { land.protocol(maplibregl); land.dress(base); }
const again = history.state?.trail ? last : null, drawn = (make) => { try { const m = make(); if (m.painter.context.gl instanceof WebGL2RenderingContext) return m; } catch (e) { console.error(e); } amiss('draw'); throw new Error('no WebGL 2'); };
const map = (app.map = drawn(() => new maplibregl.Map({ container: 'map', style: base, center: again?.center || at || link?.pos || last?.center || HOME.center, zoom: again?.zoom || +q.get('z') || link?.zoom || last?.zoom || HOME.zoom, minZoom: 8.6, maxZoom: 18.5, maxBounds: store.AREA, dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false, clickTolerance: 7, fadeDuration: 180 })));
map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation(); map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
map.on('styleimagemissing', (e) => { if (map.hasImage(e.id)) return; if (e.id.startsWith('tag:')) return app.tags.missing(e.id); map.addImage(e.id, e.id.startsWith('shield:') ? shield(e.id) : { width: 1, height: 1, data: new Uint8Array(4) }, e.id.startsWith('shield:') ? { pixelRatio: 2 } : {}); });
map.on('moveend', () => { const c = map.getCenter(); try { sessionStorage.setItem(KEEP, JSON.stringify({ center: [c.lng, c.lat], zoom: map.getZoom() })); } catch { /* it won't keep anything */ } });
land?.watch(map); map.on('webglcontextlost', () => { const back = () => location.reload(); map.once('webglcontextrestored', back); setTimeout(() => document.hidden || back(), 4000); });                         // the graphics chip took the map away: start again where it was
const styled = new Promise((r) => map.once('styledata', r));

// Everything the first map needs is asked for at once by the page itself (tools/v2/page.mjs); stops and timetables wait for it.
const { manifest } = window.DATA, bytes = (n) => window.DATA.get(n), words = new TextDecoder(), read = async (n) => JSON.parse(words.decode(await bytes(n)));
const paper = () => ({ ...app.colors, paper: PAPER[app.theme].edge, ink: PAPER[app.theme].ink }), after = bytes('network').then(() => Promise.all([bytes('stops'), bytes('times')]));
app.rail = new Lines([bytes('network'), bytes('bikes')], app.colors, PAPER[app.theme].edge, () => { app.drawn = performance.now(); begin(); }); app.rail.hidden = new Set(app.hidden); app.rail.bold = app.choices.thick ? 1.5 : 1;
after.then(async ([stops, times]) => worker.postMessage({ start: manifest, files: { network: await bytes('network'), lines: await bytes('lines'), stops, times }, live: !q.has('still') && !q.has('now') }));
const [network, { lines }] = await Promise.all([read('network'), read('lines'), document.fonts.load('700 13px "Instrument Sans"').catch(() => {}), styled]);
Object.assign(app, { manifest, network, lines, ways: new Ways(network, lines) }); dress(lines, app.color);
app.bands = lines.map(() => []); network.streets.forEach((s, i) => s.row.forEach((b, k) => b[2].forEach((l) => app.bands[l].push(i * 64 + k))));

const place = () => { map.addLayer(app.rail, 'water-name'); app.tags = new Labels(map, network, lines, paper(), app.hidden); if (app.choices.numbers) app.tags.dense(true); app.vehicles = new Vehicles(map, app.rail, app.ways, lines, network, app.color); app.vehicles.hidden = unseen(); if (app.picture) app.vehicles.set(app.picture.picture); if (app.choices.landmarks) map.setLayoutProperty('landmarks', 'visibility', 'visible'); };
/** Kinds whose vehicles aren't drawn: all of them when vehicles are switched off. */
const unseen = () => (app.choices.vehicles ? app.hidden : new Set(lines.map((l) => l.kind)));
place();

const EXTRA = { thick: (on) => { app.rail.bold = on ? 1.5 : 1; app.rail.ask(); }, numbers: (on) => app.tags.dense(on), landmarks: (on) => map.setLayoutProperty('landmarks', 'visibility', on ? 'visible' : 'none'), vehicles: () => { app.vehicles.hidden = unseen(); app.vehicles.draw(); }, stops: (on) => { app.spots?.dots_(on); app.desk?.seen(); }, asked: () => app.areas?.show(app.choices), access: () => app.areas?.show(app.choices) };
/** Shows or hides kinds of lines, bikes or one of the extras, and remembers it. */
app.toggle = (what, kinds) => {
  if (what in EXTRA) { app.choices[what] = !app.choices[what]; EXTRA[what](app.choices[what]); } else if (what === 'bikes') app.choices.bikes = !app.choices.bikes; else { const h = new Set(app.choices.hidden), on = kinds.every((k) => h.has(k)); kinds.forEach((k) => (on ? h.delete(k) : h.add(k))); app.choices.hidden = [...h]; }
  store.choose(app.choices); const now = hiddenNow(), were = app.hidden; app.hidden = now; if (now.size === were.size && [...now].every((k) => were.has(k))) return; app.rail.hidden = new Set(now); app.rail.ask(); app.tags.show(now); app.vehicles.hidden = unseen(); app.vehicles.draw(); app.spots?.show(now);
};
app.dress = (theme) => { app.theme = theme; root.dataset.theme = theme; colors(); repaint(map, theme); app.rail.recolor(app.colors, PAPER[theme].edge); app.tags.recolor(paper()); app.vehicles.repaint(); app.spots?.recolor(PAPER[theme]); app.areas?.recolor(paper()); app.desk?.redraw(); app.desk?.shade(); };
addEventListener('storage', () => { const { theme } = store.choices(); if (theme === app.choices.theme) return; app.choices.theme = theme; const now = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); if (now !== app.theme) app.dress(now); });                         // chosen in another tab
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => app.choices.theme || app.dress(e.matches ? 'dark' : 'light'));

function begin() {
  if (app.ready || !app.knows || !app.drawn || !app.vehicles || !app.stops) return; app.ready = true; const { stops, places } = app; app.spots = new Stops(map, { stops, places, lines }, app.serves, PAPER[app.theme], 'tags'); app.spots.show(app.hidden); if (!app.choices.stops) app.spots.dots_(false); app.vehicles.over = new Over(map, nameSize, () => app.spots.boards);
  app.words = new Words($('on'), map, (id) => app.vehicles.spot(id), () => app.desk.walls(), () => app.spots.inView(400).map((s) => map.project(s.pos))); app.vehicles.after = () => { if (!map.isMoving() && app.words.list.some((l) => l.vehicle)) app.words.place(false); }; app.desk = new Desk(app, { $, store, say }); app.desk.begin(link); app.desk.starsOnMap(); setTimeout(ground, 300);
}
/** The areas with rides on request: nobody waits for them. */
async function ground() { const { areas } = await read('areas'); app.areas = new Areas(map, areas, paper(), 'lines'); app.areas.show(app.choices); if (app.desk.page) app.desk.seen(); }
Object.assign(app, await read('stops')); app.bikes = await read('bikes'); begin();
// Without a network the next time: the page's own files, then, once it has nothing else to do, the region's land.
if (release && 'serviceWorker' in navigator) setTimeout(() => { const c = navigator.connection; navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(() => (c?.saveData || /2g|3g/.test(c?.effectiveType || '') ? null : new Promise((r) => setTimeout(r, 6000)).then(() => land.store()))).catch(() => {}); }, 3000);
