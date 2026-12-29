// Snow. When it snows, Metro moves its buses onto snow routes and says so in its notices; where each one goes is King County's
// "Adverse Weather Reroutes" layer. Nothing is asked of the county until a notice says a line is on its snow route, or someone looks.
import { apart } from './ways.js';
export const PATHS = 'https://services.arcgis.com/Ej0PsM5Aw677QF1W/arcgis/rest/services/TRANSIT_REROUTES_LINE_646/FeatureServer/0/query?where=1%3D1&outFields=RTE_NUM,STATUS,SHUTTLE_RTE&outSR=4326&geometryPrecision=5&f=geojson';
export const PAGE = 'https://kingcounty.gov/en/dept/metro/routes-and-service/snow-routes', CT = 'https://www.communitytransit.org/snow';
/** Lines the agencies mean to keep running when the hills are shut. */
const KEEP = new Set('metro-a-line metro-b-line metro-c-line metro-d-line metro-e-line metro-f-line metro-g-line metro-h-line metro-1 metro-2 metro-3 metro-4 metro-7 metro-8 metro-10 metro-11 metro-12 metro-14 metro-21 metro-24 metro-27 metro-28 metro-31 metro-32 metro-33 metro-36 metro-40 metro-44 metro-48 metro-49 metro-60 metro-62 metro-65 metro-67 metro-70 metro-101 metro-106 metro-124 metro-131 metro-132 metro-150 metro-160 metro-165 metro-181 metro-182 metro-187 metro-255 metro-271 metro-345 metro-348 metro-372 sound-transit-512 sound-transit-522 sound-transit-545 sound-transit-550 sound-transit-554 ct-swift-blue ct-swift-green ct-swift-orange'.split(' '));
export const keeps = (l) => KEEP.has(l.id) || /^(link|rapid)/.test(l.kind);
/** What a notice says about snow routes right now: {route, network (the emergency one)}. Advice before winter, road conditions, a return to normal and plans for a later day don't count. */
export function says(text) {
  const out = { route: false, network: false };
  for (const s of String(text || '').split(/[.!?;\n]+/)) {
    const route = /\bsnow[\s-]+(re-?)?rout(e|es|ed|ing)?\b/i.exec(s), network = /\bemergency snow network\b|\bESN\b/i.exec(s), hit = route || network; if (!hit) continue; const before = s.slice(0, hit.index), after = s.slice(hit.index + hit[0].length);
    if (/\b(if|may|might|could|would|should|learn|check|review|prepare|sign up|plan ahead|know your|find your)\b/i.test(before) || /^\s*(may|might|could)\b/i.test(after)) continue;
    if (/\b(no|not( currently| yet)?( on| in| using| (operating|running|following)( on)?)?( an?| any| its| their| the)?)\s*$/i.test(before) || /^[^,]{0,20}\b(is|are) (not|no longer|inactive)\b/i.test(after)) continue;                 // "there are no snow routes in effect", "is not on its snow route"
    if (/no longer|\b(returned|returning|returns|resumed|resumes|resuming|back)\b.{0,30}\b(regular|normal)\b/i.test(s)) continue;
    if (/\bwill (operate|run|use|shift|switch|move|activate|begin|be)\b.*\b(tomorrow|on (mon|tues|wednes|thurs|fri|satur|sun)day|starting|beginning)\b|\b(tomorrow|on (mon|tues|wednes|thurs|fri|satur|sun)day)\b.*\bwill\b/i.test(s)) continue;
    if (route) out.route = true; if (network && /\b(in effect|activated|active|operating|running|in place|implemented|is on)\b/i.test(s)) out.network = true;
  }
  return out;
}
/** Which lines the notices put on snow routes: {lines: [...], all: Metro named none, so every one it has a path for, network}. */
export function now(notices) {
  const lines = new Set(); let all = false, network = false; for (const n of notices) { const s = says(`${n.title}\n${n.text}`); if (s.network) network = true; if (!s.route) continue; if (n.lines.length) n.lines.forEach((l) => lines.add(l)); else if (n.id.startsWith('1:')) all = true; }
  return { lines: [...lines].sort((a, b) => a - b), all, network };
}
const RIDE = { 671: 'a', 672: 'b', 673: 'c', 674: 'd', 675: 'e', 676: 'f' }, near = (a, b) => apart(a, b) < 200, ends = (a, b) => { const z = a.length - 1, y = b.length - 1; return (near(a[0], b[0]) && near(a[z], b[y])) || (near(a[0], b[y]) && near(a[z], b[0])); };
/** The county's layer as Map(line -> [path, ...]). Left out: other lines' shuttles, and an old version of a piece that starts and ends where a current one does. */
export function paths(geo, lines) {
  const ids = new Map(lines.map((l, i) => [l.id, i])), by = new Map(), out = new Map();
  for (const f of geo?.features || []) { const p = f.properties || {}, g = f.geometry, n = p.RTE_NUM, i = [`metro-${n}`, `sound-transit-${n}`, RIDE[n] && `metro-${RIDE[n]}-line`].map((x) => ids.get(x)).find((x) => x != null); if (!g || p.SHUTTLE_RTE === 'Yes' || i == null) continue; for (const c of g.type === 'MultiLineString' ? g.coordinates : [g.coordinates]) if (c.length > 1) { if (!by.has(i)) by.set(i, []); by.get(i).push({ c, now: p.STATUS === 'Active' }); } }
  for (const [i, all] of by) { const current = all.filter((x) => x.now), seen = new Set(), keep = []; for (const x of all) { if (!x.now && current.some((q) => ends(x.c, q.c))) continue; const k = x.c.join(';'); if (seen.has(k) || seen.has([...x.c].reverse().join(';'))) continue; seen.add(k); keep.push(x.c); } out.set(i, keep); }
  return out;
}
