// Everything the page knows, kept off the page's own thread: the timetable, live positions, notices. The page asks a question
// ("this stop") and gets a plain object back; when something new came in, it is told so and asks again.
import { Times } from './times.js';
import { Ways, apart } from './ways.js';
import { Live, ROUND } from './live.js';
import { Facts } from './facts.js';
import { Going } from './going.js';
import { Plan } from './plan.js';
import { Water } from './water.js';
import { arrivals, notices, status, vehicles } from './feeds.js';
import { sort } from './notices.js';
import { AGENCIES, BY_REST, KNOWS_MORE, OBA, OWN, ROADS, SEA } from './config.js';
import { REGION } from './places.js';
import { boats, bulletins, roads, sailings, tips } from './ferries.js';
import * as snow from './snow.js';

let facts, live, ways, going, wet, awake = true, round = 0, timer = 0, paused = 0, working = false, manifest; const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), asked = new Map(), byAgency = new Map(), noticed = new Map(), heard = new Map(), failed = new Set(), began = Date.now();
const get = async (url, how, shared = true) => { const r = await fetch(url, { signal: AbortSignal.timeout(9000) }); if (r.status === 429 && shared) { paused = Date.now() + Math.min(300000, Math.max(15000, (+r.headers.get('Retry-After') || 60) * 1000)); throw new Error('asked too often'); } if (!r.ok) throw new Error(url.split('?')[0] + ' ' + r.status); return how === 'json' ? r.json() : new Uint8Array(await r.arrayBuffer()); };
const oba = (path, more = '') => `${OBA}/${path}?key=proxy${more}`;

const answers = {
  stop: ({ i, ask }) => { if (ask) expect(facts.stops[i] ? [i] : []); return facts.stop(i, Date.now()); },
  place: ({ i, ask }) => { const f = facts.place(i, Date.now()); if (ask) expect([...new Set(f.departures.map((d) => d.stop))]); return f; },                      // the stops with the next departures first
  vehicle: ({ id }) => facts.vehicle(id, Date.now()),
  line: ({ i, dir, ask }) => { if (ask) sea(facts.linesStops(i)); return facts.line(i, dir, Date.now()); },
  table: ({ i, ...q }) => facts.table(i, q, Date.now()),
  street: ({ lines }) => lines.map((i) => facts.service(i, null, Date.now())),
  search: ({ text, near, stops }) => facts.search(text, near, 8, stops),
  trip: async ({ stops = [], ...q }) => { const g = planning(); if (!(await (wet ||= water()))) { wet = null; return null; } if (stops.length) expect(stops); return g.ask(q, Date.now()); },
  beside: ({ at }) => planning().beside(at),
  boards: ({ stops, places, hidden = [] }) => { const now = Date.now(), one = (d, big) => { const seen = new Set(), out = []; for (const g of d) { if (g.off || g.shut || hidden.includes(facts.lines[g.line].kind)) continue; const t = g.times.find((x) => !x.cancelled), k = big ? `${g.line}|${g.to}` : g.line; if (!t || t.at - now > 45 * 60000 || seen.has(k)) continue; seen.add(k); out.push({ line: g.line, to: g.to, at: t.at, from: t.from }); if (out.length === (big ? 4 : 3)) break; } return out; }; return { out: stops.map((i) => facts.outward(i)), stops: stops.map((i) => one(facts.departures([i], now, 0.8), false)), places: places.map((i) => one(facts.departures(facts.places[i].stops.filter((s) => facts.stops[s].kind !== 'bus'), now, 0.8), true)) }; },
  id: ({ id, what }) => (what === 'line' ? { line: facts.lineIds.get(id) } : facts.ids.get(id)) || null,
  alerts: () => ({ list: facts.everyNotice(), roads: facts.roads, silent: Date.now() - began < 20000 && !byAgency.size, missing: [...failed] }),
  near: ({ at }) => { const f = facts.near(at, Date.now()); expect(f.stops.slice(0, 3).flatMap((s) => s.departures.slice(0, 2).map((g) => g.stop))); return f; },
  night: () => facts.night(),
  key: ({ groups }) => facts.key(groups),
  saved: ({ id, at }) => { const hit = facts.ids.get(id); if (hit) return hit; if (!Array.isArray(at)) return null; let best = null; facts.stops.forEach((s, i) => { const d = apart([+at[2], +at[1]], s.at); if (d < (s.name === at[0] ? 250 : 60) && (!best || d < best.d)) best = { d, stop: i }; }); return best && { stop: best.stop }; },          // its agency has numbered it anew: the same name, or the same place
  snow: async () => { const s = snow.now(facts.everyNotice()), keep = facts.lines.map((l, i) => i).filter((i) => snow.keeps(facts.lines[i])); if (!s.lines.length && !s.all) return { ...s, keep, paths: [] }; const p = await county(), lines = s.all && p ? [...new Set([...s.lines, ...p.keys()])] : s.lines; return { ...s, lines, keep, failed: !p, paths: p ? lines.filter((i) => p.has(i)).map((i) => ({ i, paths: p.get(i) })) : [] }; },
  brief: ({ i }) => ({ ...facts.service(i, null, Date.now()), notices: facts.about({ lines: [i] }) }),
  covers: () => ({ now: facts.times.covers(Date.now()), feeds: manifest.feeds }),
};

/** Where lines go in snow, from King County; asked for only when some line is on its snow route. */
let snowPaths = null, snowTried = 0; async function county() { if (snowPaths || Date.now() - snowTried < 60000) return snowPaths; snowTried = Date.now(); try { const p = snow.paths(await get(snow.PATHS, 'json', false), facts.lines); if (p.size) snowPaths = p; } catch (e) { /* the page says so */ } return snowPaths; }
/** The trip search is made when it is first needed, and so is the picture of the water it keeps walks away from. */
const planning = () => (going ||= new Going({ facts, plan: new Plan({ lines: facts.lines, stops: facts.stops, places: facts.places, times: facts.times }) }));
async function water() { try { const r = await fetch(new URL('data/' + manifest.files.water, import.meta.url)); if (!r.ok) return false; planning().plan.water = await Water.read(new Uint8Array(await r.arrayBuffer())); return true; } catch (e) { return false; } }

/** Room for cars and when to arrive, from the ferry system, when someone looks at one of its terminals: at most every half minute. */
let terminals = 0, steady = 0; async function sea(stops) {
  if (!stops.some((i) => facts.stops[i].live.some((x) => x.startsWith('95_'))) || Date.now() - terminals < 30000) return; terminals = Date.now(); const ask = (what) => get(`${SEA}/terminals/rest/${what}?apiaccesscode=proxy`, 'json', false);
  try { facts.sea.sailings = sailings(await ask('terminalsailingspace')); facts.sea.got = Date.now(); if (Date.now() - steady > 3600000) { facts.sea.tips = tips(await ask('terminalwaittimes')); steady = Date.now(); } postMessage({ news: 'stop' }); } catch (e) { terminals = Date.now() - 15000; }
}

/** What the agencies expect at some stops: at most four, one after another, each kept half a minute. */
async function expect(stops) {
  sea(stops); let news = false, left = 4; for (const i of stops) for (const id of facts.stops[i].live) {
    const a = id.split('_')[0]; if (!/^\d+$/.test(a) || a === '19' || !left || Date.now() < paused || Date.now() - (asked.get(id) || 0) < 30000) continue; asked.set(id, Date.now()); left--;
    try { const list = arrivals(await get(oba(`where/arrivals-and-departures-for-stop/${id}.json`, '&minutesBefore=0&minutesAfter=90'), 'json')); if (list) { facts.predict(i, id, list.map((x) => ({ ...x, line: live.byLive.get(x.route) })).filter((x) => x.line != null), Date.now()); news = true; } } catch (e) { asked.set(id, Date.now() - 15000); }
  }
  if (news) postMessage({ news: 'stop' });
}

const show = () => { const now = Date.now(); live.settle(now); postMessage({ picture: live.picture(now), now, heard: [...live.heard.values()].some((t) => now - t < 90000) }); };
async function positions(agency) {
  if (agency === '95') { try { const list = boats(await get(`${SEA}/vessels/rest/vessellocations?apiaccesscode=proxy`, 'json', false), Date.now()); if (list.length) { live.sail(list, Date.now()); return; } } catch (e) { /* the boats still come from OneBusAway */ } }
  if (BY_REST.has(agency)) { const list = status(await get(oba(`where/vehicles-for-agency/${agency}.json`), 'json')); if (list) { live.know(agency, list, Date.now()); live.take(agency, list.map((v) => ({ ...v, stop: v.stop, bearing: v.heading, time: v.time / 1000 })), Date.now()); } return; }
  live.take(agency, vehicles(await get(oba(`gtfs_realtime/vehicle-positions-for-agency/${agency}.pb`))), Date.now());
}
async function turn() {
  clearTimeout(timer); if (!awake || working) return; working = true; const began = Date.now(), n = round++, first = n === 0, order = first ? AGENCIES : AGENCIES.map((_, i) => AGENCIES[(i + n) % AGENCIES.length]);
  const own = Promise.allSettled(OWN.map(async (f) => live.take(f.agency, vehicles(await get(f.at)), Date.now())));
  for (const a of order) { if (Date.now() < paused || !awake) break; try { if (first && (a === '1' || a === '40')) { const s = get(oba(`where/vehicles-for-agency/${a}.json`, '&includeReferences=false'), 'json').then(status, () => null); await positions(a); const list = await s; if (list) live.know(a, list, Date.now()); show(); } else await positions(a); } catch (e) { /* this agency is silent this time: its vehicles stay a while, then the timetable takes over */ } await sleep(first ? 120 : 350); }
  await own; if (!first && Date.now() > paused) { const a = n % 2 ? '1' : KNOWS_MORE[(n / 2) % KNOWS_MORE.length]; try { const list = status(await get(oba(`where/vehicles-for-agency/${a}.json`, '&includeReferences=false'), 'json')); if (list) live.know(a, list, Date.now()); } catch (e) { /* the last answer still holds for ten minutes */ } }
  show(); postMessage({ news: 'round', out: [...facts.out(Date.now()).keys()] }); if (n % 3 === 0) warnings(); working = false; timer = setTimeout(turn, Math.max(4000, ROUND - (Date.now() - began)));
}
async function warnings() {
  const find = { line: (a, r) => live.byLive.get(`${a}_${r}`), stop: (a, s) => live.stopLive.get(`${a}_${s}`) };
  const take = async (agency, url) => { if (Date.now() < paused || Date.now() - (noticed.get(agency) || 0) < 55000) return; noticed.set(agency, Date.now()); try { byAgency.set(agency, sort(notices(await get(url)), agency, find, Date.now())); heard.set(agency, Date.now()); failed.delete(agency); } catch (e) { if (Date.now() - (heard.get(agency) || 0) > 900000) { byAgency.delete(agency); failed.add(agency); } } };                // the ones we have stay a quarter of an hour
  for (const a of AGENCIES) { if (a !== '95' || !byAgency.has('95')) await take(a, oba(`gtfs_realtime/alerts-for-agency/${a}.pb`)); await sleep(200); } for (const f of OWN) await take(f.agency, f.notices);
  if (Date.now() - (noticed.get('sea') || 0) > 55000) { noticed.set('sea', Date.now()); try { byAgency.set('95', bulletins(await get(`${SEA}/schedule/rest/alerts?apiaccesscode=proxy`, 'json', false), find, Date.now())); heard.set('95', Date.now()); } catch (e) { /* what the ferries' own feed said stays */ } try { facts.roads = roads(await get(ROADS, 'json', false), ([x, y]) => x >= REGION.west && x <= REGION.east && y >= REGION.south && y <= REGION.north, Date.now()); } catch (e) { /* the last reports stay */ } }
  facts.notices = [...byAgency.values()].flat(); { const s = snow.now(facts.everyNotice()); postMessage({ news: 'notices', out: [...facts.out(Date.now()).keys()], snow: s.lines.length || s.all || s.network ? s : null }); }
}

onmessage = async ({ data: q }) => {
  if (q.shift) { const real = Date.now; Date.now = () => real() + q.shift; return; }                                       // the map as it is at another time (?now=)
  if (q.start) {
    manifest = q.start; const words = new TextDecoder(), read = (n) => JSON.parse(words.decode(q.files[n])), { lines } = read('lines'), network = read('network'), { stops, places } = read('stops'), table = read('times');
    ways = new Ways(network, lines); const times = new Times(table, manifest.from); live = new Live({ lines, stops, ways, times }); facts = new Facts({ lines, stops, places, ways, times, live, feeds: manifest.feeds }); postMessage({ ready: true, serves: [...facts.serves].map(([s, lines]) => [s, [...lines]]) }); show(); if (q.live !== false) turn(); return;
  }
  if ('awake' in q) { awake = q.awake; if (awake && facts) { if (!working) turn(); } else clearTimeout(timer); return; }
  if (!facts) return; let answer = null; try { answer = await answers[q.what](q.args || {}); } catch (e) { postMessage({ n: q.n, answer: null, wrong: String(e && e.stack || e) }); return; } postMessage({ n: q.n, answer });
};
