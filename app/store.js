// What the browser remembers for you. Stars are written exactly as today's site writes them, under the same name, so they
// survive the change to this version and the way back. Nothing here is ever sent anywhere.
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const STARS = 'stm_favs_v2', num = (a, b) => typeof a === 'number' && typeof b === 'number';
/** {routes: [id], stops: [id], at: {id: [name, lat, lon]}, trips: [...]}. What this version doesn't understand stays as it is. */
function kept() { const s = read(STARS) || {}; return { ...s, routes: Array.isArray(s.routes) ? s.routes : [], stops: Array.isArray(s.stops) ? s.stops : [], at: s.at && typeof s.at === 'object' ? s.at : {}, trips: Array.isArray(s.trips) ? s.trips : [] }; }
/** What is saved, without the trips that can't be used. They stay where they are: they aren't ours to throw away. */
export function stars() { const s = kept(); return { ...s, trips: s.trips.filter((t) => whole(t?.orig) && whole(t?.dest)) }; }
/** One end of a saved trip that can still be used: a place on the earth, or "your location". */
function whole(e) { return !!e && (Math.abs(e.lat) <= 90 && Math.abs(e.lon) <= 180 && num(e.lat, e.lon) ? true : !!e.isLocation && e.lat == null); }
/** Adds or takes away a star. ids: every name the thing goes or went by; the first is its name now. Says whether it is starred now, or null when this browser won't save. */
export function star(what, ids, place = null) { const s = kept(), on = s[what].some((x) => ids.includes(x)); s[what] = s[what].filter((x) => !ids.includes(x)); if (what === 'stops') ids.forEach((x) => delete s.at[x]); if (!on) { s[what].push(ids[0]); if (place) s.at[ids[0]] = place; } return write(STARS, s) ? !on : null; }
export const starred = (what, ids) => stars()[what].some((x) => ids.includes(x));

const sameEnd = (saved, e) => (saved?.isLocation && e.here) || (num(saved?.lat, saved?.lon) && Math.abs(saved.lat - e.at[1]) < 0.001 && Math.abs(saved.lon - e.at[0]) < 0.001);
/** Which saved trip goes from one end to the other, or -1. An end: {name, at: [lon, lat], here: "your location"}. */
export const tripAt = (from, to) => kept().trips.findIndex((t) => sameEnd(t?.orig, from) && sameEnd(t?.dest, to));
/** Saves a trip, or forgets it. about: {summary, minutes, rides}. Says whether it is saved now, or null when this browser won't. */
export function starTrip(from, to, about) {
  const s = kept(), i = tripAt(from, to), end = (e) => ({ lat: e.at[1], lon: e.at[0], name: e.name, isLocation: !!e.here }); if (i >= 0) s.trips.splice(i, 1); else s.trips.push({ id: 'trip-' + Date.now(), name: `${from.name} → ${to.name}`, orig: end(from), dest: end(to), summary: about?.summary || '', duration: about?.minutes || null, type: !about || !about.rides ? 'walk' : about.rides === 1 ? 'direct' : about.rides === 2 ? 'transfer' : 'multi' });
  return write(STARS, s) ? i < 0 : null;
}

/** Forgets a saved trip. */
export const forget = (id) => { const s = kept(); s.trips = s.trips.filter((t) => t?.id !== id); return write(STARS, s); };

const CHOICES = 'stm_v2', today = { hidden: [], bikes: false, landmarks: true, vehicles: true, stops: true, asked: true, access: false, thick: false, numbers: false, theme: null };
/** The layers someone switched off on today's site, under the names it gave them. Rush-hour buses were off there from the start, so their absence means nothing. */
const WERE = { link: ['link1', 'link2', 'linkT'], rail: ['sounder'], streetcar: ['streetcar'], monorail: ['monorail'], rapid: ['rapidride', 'swiftOR', 'swiftBL', 'swiftGN'], frequent: ['frequent'], local: ['local', 'shuttle'], dart: ['dart'], water: ['ferry', 'wsf', 'watertaxi'] };
function before() { const was = read('kctm:settings') || {}, set = { thick: was.thickness === 'bold', numbers: was.tags === 'more' }, on = read('kctm:layers4') || read('kctm:layers3') || read('kctm:layers2'); if (!Array.isArray(on) || !on.length) return set; const has = (k) => on.includes(k); return { ...set, hidden: Object.entries(WERE).filter(([k]) => !has(k)).flatMap(([, ks]) => ks), asked: has('dart') || has('flex'), access: has('access'), vehicles: has('live'), stops: has('stops'), landmarks: has('pois') }; }
/** Layers and looks. The first time, the look chosen on today's site is taken over; bikes start off whatever they were (the user's decision of December 28). */
export function choices() { const c = read(CHOICES); if (c && typeof c === 'object') return { ...today, ...c, hidden: Array.isArray(c.hidden) ? c.hidden : [] }; const t = read('kctm:theme'); return { ...today, ...before(), theme: t === 'dark' || t === 'light' ? t : null }; }
export const choose = (c) => write(CHOICES, { ...choices(), ...c });

/** The area this map covers: west, south, east, north. */
export const AREA = [-124.6, 46.4, -120.9, 49.3], inside = ([lon, lat]) => lon >= AREA[0] && lon <= AREA[2] && lat >= AREA[1] && lat <= AREA[3];
/** What a link asks for: {what: 'line'|'stop', id} or {pos: [lon, lat], zoom} or {menu: name} or {outside: true} for a place off this map, or null. */
export function fromLink(hash) {
  let h; try { h = decodeURIComponent(hash.replace(/^#/, '')); } catch { return null; } let m = /^route-([^@]+)/.exec(h); if (m) return { what: 'line', id: m[1] }; m = /^(?:stop|station)-([^@]+)(?:@(-?[\d.]+),(-?[\d.]+))?/.exec(h); if (m) return { what: 'stop', id: m[1], at: m[2] ? [+m[3], +m[2]] : null };
  m = /^loc=(-?[\d.]+),(-?[\d.]+)(?:,([\d.]+)z?)?(?:\/(.{1,80}))?/.exec(h); if (m) return inside([+m[2], +m[1]]) ? { pos: [+m[2], +m[1]], zoom: Math.min(18.5, Math.max(8.6, +m[3] || 15)), name: m[4] || '' } : { outside: true }; if (h === 'layers') return { menu: 'map' }; if (h === 'legend') return { menu: 'key' }; if (/^(alerts|about|saved|night|snow|key)$/.test(h)) return { menu: h }; return null;
}
