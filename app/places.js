// Addresses and places that aren't on the map, from Photon (photon.komoot.io), which searches OpenStreetMap. It is the only thing
// that leaves the page about you: what you type in a search box, and nothing else.
import { apart } from './ways.js';
export const REGION = { west: -123.5, south: 46.8, east: -121.6, north: 48.85 };
const OURS = new Set(['public_transport', 'railway']);                                                         // stops and stations: this map has them itself
const WAYS = { North: 'N', South: 'S', East: 'E', West: 'W', Northeast: 'NE', Northwest: 'NW', Southeast: 'SE', Southwest: 'SW', Avenue: 'Ave', Street: 'St', Boulevard: 'Blvd', Place: 'Pl', Drive: 'Dr', Road: 'Rd', Lane: 'Ln', Court: 'Ct', Parkway: 'Pkwy', Highway: 'Hwy' };
/** A street as its signs write it. */
export const street = (s) => s.split(' ').map((w, i, all) => { const alone = all.length === 1 || (i === 0 && all.length === 2 && !/^(North|South|East|West)/.test(w)); return alone ? w : WAYS[w] || w; }).join(' ');      // "Avenue South" and "Highway 99" keep their first word
/** Photon's answer as [{name, note, at}]: only places on this map, none twice, and two that share a name told apart. */
export function read(json, text = '') {
  const out = []; for (const f of json?.features || []) {
    const p = f.properties || {}, road_ = p.osm_key === 'highway'; if (OURS.has(p.osm_key) || p.osm_value === 'bus_stop') continue; const [lon, lat] = (f.geometry?.coordinates || []).map(Number); if (!(lon >= REGION.west && lon <= REGION.east && lat >= REGION.south && lat <= REGION.north)) continue;
    const road = p.street ? street(p.street) : '', door = [p.housenumber, road].filter(Boolean).join(' '), name = (road_ ? street(p.name || '') : p.name) || door || p.city || text, city = p.city || p.county || '', note = [p.name && door && !name.includes(door) ? door : null, p.locality || p.district, city].filter((x, i, all) => x && x !== name && all.indexOf(x) === i).join(', ');
    if (!out.some((o) => o.name.toLowerCase() === name.toLowerCase() && (apart(o.at, [lon, lat]) < 40 || (o.note === note && (road_ || o.post === p.postcode))))) out.push({ name, note, at: [lon, lat], post: p.postcode });
  }
  const twice = (o) => out.some((x) => x !== o && x.name === o.name && x.note === o.note); for (const o of out.filter(twice)) if (o.post) o.note = `${o.note} ${o.post}`.trim(); return out.map(({ post, ...o }) => o);
}
/** Whether something typed could be an address or a place, and is worth asking about: not a line's number. */
export const worth = (text) => text.trim().length > 2 && !/^[\d\s#]+$/.test(text.trim()) && !/^(route|line|stop|bus)\s*#?\d*$/i.test(text.trim());
export class Places {
  kept = new Map();
  /** [{name, note, at}], or null when Photon doesn't answer; undefined when a newer question took its place. */
  async find(text) {
    const q = text.trim().toLowerCase(); this.now?.abort(); if (this.kept.has(q)) return this.kept.get(q); const mine = (this.now = new AbortController()), late = setTimeout(() => mine.abort('late'), 6000);
    try { const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(text.trim())}&lat=47.6062&lon=-122.3321&limit=6&bbox=${REGION.west},${REGION.south},${REGION.east},${REGION.north}`, { signal: mine.signal }); if (!r.ok) return null; const list = read(await r.json(), text.trim()); if (this.kept.size > 80) this.kept.clear(); this.kept.set(q, list); return list; } catch { return mine.signal.aborted && mine.signal.reason !== 'late' ? undefined : null; } finally { clearTimeout(late); }
  }
}
