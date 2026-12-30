// Where every vehicle is now. Positions and lateness come in; out go vehicles that drive along their line's own way, each tied
// to the trip it is making, so one position answers "when does it reach my stop" everywhere. Asks no network itself.
import { flat } from './ways.js';
import { busNumber } from './feeds.js';

export const ROUND = 20000;                                                              // one round of questions, ms
const SILENT = 180000, GONE = 60000, FAST = 35, SEA = 1500, SLIP = 250, plain = (x) => String(x || '').replace(/^\d+_/, '');
const EARLY = 6 * 60000, LATE = 40 * 60000;                                              // a vehicle this far off is on some other trip

export class Live {
  constructor({ lines, stops, ways, times }) {
    Object.assign(this, { lines, ways, times }); this.vehicles = new Map(); this.states = new Map(); this.heard = new Map(); this.fits = new Map(); this.runs = new Map(); this.last = new Map();
    this.byLive = new Map(); lines.forEach((l, i) => l.live.forEach((x) => this.byLive.set(x, i))); this.stopLive = new Map(); stops.forEach((s, i) => s.live.forEach((x) => this.stopLive.set(x, i)));
  }
  agency(line) { return this.lines[line].live[0]?.split('_')[0] || null; }
  heardFrom(line, now) { const a = this.agency(line); return !!a && now - (this.heard.get(a) || 0) < SILENT; }

  /** One agency's positions. */
  take(agency, list, now) {
    this.heard.set(agency, now); this.last.set(agency, { list, now }); const seen = new Set();
    for (const v of list) {
      const line = this.byLive.get(`${agency}_${v.route}`), id = `${agency}_${v.id || v.trip}`; let sail = null; if (line == null || !(v.lat > 45 && v.lat < 50 && v.lon > -126 && v.lon < -120) || (v.time && now / 1000 - v.time > 300) || /schedBased/i.test(v.id)) continue;
      seen.add(id); const old = this.vehicles.get(id), before = old && old.line === line ? old : null, st = this.state(id, now, v.trip), stop = this.stopLive.get(v.stop && !/_/.test(v.stop) ? `${agency}_${v.stop}` : v.stop || st?.stop);
      let pos = [v.lon, v.lat]; const about = { id, agency, line, seen: v.time ? v.time * 1000 : now, number: busNumber(plain(v.id)), full: v.full ?? st?.full ?? before?.full ?? null, missing: 0 }, water = /ferry|wsf|watertaxi/.test(this.lines[line].kind), here = before?.way != null ? this.along(before, now) : null;
      const at = water ? null : this.ways.place(line, pos, { heading: v.bearing ?? st?.heading ?? null, stop: stop ?? null, close: v.stop ? 80 : 600 }, here != null ? { way: before.way, s: here, point: before.point, sure: before.sure } : null);
      if (water && (sail = this.course(line, pos, v.bearing ?? st?.heading ?? before?.heading ?? null))) pos = sail.pos;
      if (!at) { const from = before ? this.position(before, now) : pos, far = Math.hypot(...flat(from).map((x, i) => x - flat(pos)[i])); this.vehicles.set(id, { ...about, way: null, from: far > 1100 ? pos : from, pos, heading: sail?.heading ?? v.bearing ?? st?.heading ?? before?.heading ?? null, sure: true, t0: now, t1: now + ROUND, run: null }); continue; }
      const point = flat(pos); if (here != null && Math.hypot(point[0] - before.point[0], point[1] - before.point[1]) < 1 && at.way === before.way) { Object.assign(before, about, { sure: before.sure || at.sure }); continue; }   // the same report again
      let s0 = at.s, s1 = at.s; if (before?.way != null) { s0 = at.way === before.way ? here : this.ways.near(this.ways.get(line, at.way), flat(this.position(before, now)), 60).reduce((a, b) => (a == null || Math.abs(b.s - at.s) < Math.abs(a - at.s) ? b.s : a), null) ?? at.s; }
      const gone = s1 - s0, took = before ? now - before.fixed : ROUND; if (gone < 0 && gone > -150) s1 = s0; else if (gone < 0 || gone > Math.max(500, (took / 1000) * FAST)) s0 = s1;     // drifting back at a stop: hold still. A jump nobody could drive: put it there
      this.vehicles.set(id, { ...about, way: at.way, s0, s1, t0: now, t1: now + Math.min(30000, Math.max(5000, took)), sure: at.sure || (before?.way === at.way && before.sure), point, fixed: now, run: before?.way === at.way ? before.run : null, late: before?.late ?? null });
    }
    for (const v of this.vehicles.values()) if (v.agency === agency && !seen.has(v.id)) v.missing ||= now;            // missing from one answer: probably still out there
  }
  /** One agency's status: how late, which way, how full. Positions that came just before are read again with it: most buses don't send which way they face. */
  know(agency, list, now) { for (const s of list) this.states.set(`${agency}_${s.id}`, { ...s, got: now }); const last = this.last.get(agency); if (last && now - last.now < 15000) this.take(agency, last.list, now); }
  state(id, now, trip) { const s = this.states.get(id); return s && now - s.got < 600000 && (!trip || !s.trip || s.trip === plain(trip)) ? s : null; }

  /** Where a boat under way stands on the course the map draws for it, and which way it points there. Boats sail beside it, up to a mile off; at a dock each lies in its own slip. */
  course(line, pos, heading) {
    let best = null; for (const w of this.ways.all(line)) for (const h of this.ways.near(w, flat(pos), SEA)) if (h.s > SLIP && h.s < w.length - SLIP && (!best || h.off < best.off)) best = { ...h, w }; if (!best) return null;
    const p = this.ways.point(best.w, best.s), back = heading != null && Math.abs(((p.heading - heading + 540) % 360) - 180) > 90; return { pos: p.pos, heading: heading == null ? null : (p.heading + (back ? 180 : 0)) % 360 };
  }
  along(v, now) { return v.s0 + (v.s1 - v.s0) * Math.min(1, Math.max(0, (now - v.t0) / (v.t1 - v.t0))); }
  position(v, now) { if (v.way != null) return this.ways.point(this.ways.get(v.line, v.way), this.along(v, now)).pos; const t = Math.min(1, Math.max(0, (now - v.t0) / (v.t1 - v.t0))); return [v.from[0] + (v.pos[0] - v.from[0]) * t, v.from[1] + (v.pos[1] - v.from[1]) * t]; }

  /** Where a ride's stops lie on one of its line's ways: {way, meters: [..., null when the way passes it by]} or null. */
  fit(ride) {
    if (this.fits.has(ride)) return this.fits.get(ride); const r = this.times.rides[ride]; let best = null;
    this.ways.all(r.line).forEach((w) => { if (w.dir !== r.dir) return; let k = 0; const meters = r.stops.map((s) => { for (let i = k; i < w.stops.length; i++) if (w.stops[i][0] === s) { k = i + 1; return w.stops[i][1]; } return null; }), n = meters.filter((x) => x != null).length; if (n > 1 && (!best || n > best.n)) best = { way: w.n, meters, n }; });
    if (best && best.n < r.stops.length * 0.5) best = null; this.fits.set(ride, best); return best;
  }
  /** Seconds after its start when a run should be s meters along, or null when it isn't on that stretch. */
  due(run, s) { const f = this.fit(run.ride), t = this.times.rides[run.ride].shapes[run.run.shape]; let a = -1; for (let b = 0; b < t.length; b++) { if (f.meters[b] == null) continue; if (f.meters[b] >= s) { if (a < 0) return s > f.meters[b] - 250 ? t[b] : null; const k = (s - f.meters[a]) / (f.meters[b] - f.meters[a] || 1); return t[a] + (t[b] - t[a]) * k; } a = b; } return s < f.meters[a] + 250 ? t[a] : null; }

  /** Ties each vehicle to the trip it is making. Call after a round. */
  settle(now) {
    for (const [k, e] of this.expected) if (now - e.got > SILENT) this.expected.delete(k);
    for (const [id, v] of this.vehicles) if ((v.missing && now - v.missing > 15 * 60000) || now - (this.heard.get(v.agency) || 0) > 15 * 60000) this.vehicles.delete(id);
    const going = new Map(); for (const run of this.times.going(now, LATE)) { const line = this.times.rides[run.ride].line; let list = going.get(line); if (!list) going.set(line, (list = [])); list.push(run); }
    this.runs = new Map(); const pairs = [];
    for (const v of this.vehicles.values()) {
      if (v.boat && this.here(v, now)) { if (v.run) this.runs.set(this.key(v.run), v); continue; } if (v.way == null || !this.here(v, now)) { v.run = null; continue; } const s = this.along(v, now), st = this.state(v.id, now), told = st?.late != null ? st.late * 1000 : null, was = v.run; v.run = null; v.told = told != null; const dir = this.ways.get(v.line, v.way).dir;
      for (const run of going.get(v.line) || []) { if (this.times.rides[run.ride].dir !== dir || !this.fit(run.ride)) continue; const f = this.fit(run.ride), w = f.way === v.way ? s : this.shift(v.line, v.way, f.way, s), due = w == null ? null : this.due(run, w); if (due == null) continue;
        const e = this.awaited(this.planId(run), now); if (e?.id && (e.id !== v.id || e.on === false)) continue;                       // its agency says another vehicle makes this trip, or this one later
        const late = now - (this.start(run) + due * 1000); if (late < -EARLY || late > LATE) continue; let score = told != null ? Math.abs(late - told) : late < 0 ? -late * 2 : late; if (told != null && score > 6 * 60000) continue; if (was && was.ride === run.ride && was.run === run.run && was.day === run.day) score -= 180000; if (f.way !== v.way) score += 30000; if (e?.on && e.id === v.id) score -= 1e7; pairs.push([score, v, run, told ?? late]); }
    }
    const taken = new Set(); for (const [, v, run, late] of pairs.sort((a, b) => a[0] - b[0])) { const k = this.key(run); if (v.run || taken.has(k)) continue; taken.add(k); v.run = run; v.late = late; this.runs.set(k, v); }
    for (const v of this.vehicles.values()) if (!v.run && !v.boat) { const late = v.told ? this.state(v.id, now)?.late : null; v.late = late == null ? null : late * 1000; }
  }
  /** Boats, whose own system says which sailing each is on: when it left or is due to, and when it gets there. */
  sail(list, now) {
    this.take('95', list.map((b) => ({ id: b.id, route: b.route, lat: b.lat, lon: b.lon, bearing: b.heading, time: b.seen / 1000 })), now);
    for (const b of list) {
      const v = this.vehicles.get('95_' + b.id), from = this.stopLive.get('95_' + b.from), to = this.stopLive.get('95_' + b.to); if (!v || from == null) continue; v.boat = { name: b.name, names: b.names, from, to: to ?? null, docked: b.docked, planned: b.planned, left: b.docked ? null : b.left, eta: b.docked ? null : b.eta }; v.run = null; v.late = null; v.told = true; if (!b.planned) continue;
      const d = this.times.leaving([from], b.planned - 90000, b.planned + 90000).find((x) => this.times.rides[x.ride].line === v.line); if (!d) continue; const run = { ride: d.ride, run: d.run, day: d.day }, r = this.times.rides[d.ride], k = r.stops.indexOf(to), due = this.times.moments(run)[k], at = new Map(), by = new Map(), gone = v.boat.left ?? (now > b.planned ? now : b.planned); v.run = run; v.late = gone - b.planned;
      if (k > 0) { const e = v.boat.eta ?? due + v.late; at.set(to, e); by.set(to, e - due); } if (!v.boat.left) { at.set(from, gone); by.set(from, v.late); } this.expected.set(this.planId(run), { id: v.id, number: '', late: v.late, on: true, at, by, got: now });
    }
  }
  /** The same place, counted along another way of the line. */
  shift(line, from, to, s) { const p = flat(this.ways.point(this.ways.get(line, from), s).pos), hits = this.ways.near(this.ways.get(line, to), p, 40); return hits.length ? hits.reduce((a, b) => (Math.abs(b.s - s) < Math.abs(a.s - s) ? b : a)).s : null; }
  /** What an agency expects of a trip at a stop: when, and which vehicle makes it. p.on: whether that vehicle is on this very trip now; false: it has another one to finish first. */
  expect(d, p, now) {
    const trip = this.planId(d), r = this.times.rides[d.ride], id = p.vehicle ? `${this.agency(r.line)}_${p.vehicle}` : null, was = this.awaited(trip, now), at = was?.at || new Map(), by = was?.by || new Map(); if (p.live) { at.set(r.stops[d.i], p.at); by.set(r.stops[d.i], p.at - p.planned); } this.expected.set(trip, { id, number: busNumber(p.vehicle), late: p.live ? p.at - p.planned : was?.late ?? null, on: p.on ?? null, at, by, got: now }); if (!id) return;
    const v = this.vehicles.get(id), other = this.on(d); if (other && other !== v) this.untie(other); if (p.on == null) return; if (!p.on) { if (v && this.on(d) === v) this.untie(v); return; }
    if (v && this.on(d) !== v && v.line === r.line && v.way != null && this.ways.get(v.line, v.way).dir === r.dir && this.fit(d.ride)) { this.untie(v); v.run = { ride: d.ride, run: d.run, day: d.day }; v.sure = true; v.late = this.state(id, now)?.late != null ? this.state(id, now).late * 1000 : p.at - p.planned; this.runs.set(this.key(d), v); }
  }
  expected = new Map(); awaited(trip, now) { const e = this.expected.get(trip); return e && now - e.got < SILENT ? e : null; }
  key(run) { return `${run.ride}|${run.run.start}|${run.run.calendar}|${run.day}`; }
  untie(v) { if (v.run) this.runs.delete(this.key(v.run)); v.run = null; }
  start(run) { return this.times.moments({ ...run })[0]; }
  on(run) { return this.runs.get(this.key(run)) || null; }
  here(v, now) { return now - (this.heard.get(v.agency) || 0) < SILENT && (!v.missing || now - v.missing < GONE); }

  /** Everything to draw now: vehicles heard from, and the timetable's own for lines nobody is telling us about. */
  picture(now, only = null) {
    const out = []; for (const v of this.vehicles.values()) if (this.here(v, now) && (only == null || v.line === only)) out.push({ id: v.id, line: v.line, from: 'gps', way: v.way, s0: v.s0, s1: v.s1, t0: v.t0, t1: v.t1, a: v.from, b: v.pos, heading: v.sure ? v.heading ?? null : null, sure: v.sure });
    for (const run of this.times.going(now)) { const line = this.times.rides[run.ride].line; if ((only != null && line !== only) || this.heardFrom(line, now)) continue; const f = this.fit(run.ride); if (!f || this.dropped(this.planId(run), now)) continue; const s0 = this.planned(run, f, now), s1 = this.planned(run, f, now + ROUND); if (s0 != null) out.push({ id: this.planId(run), line, from: 'plan', way: f.way, s0, s1: Math.max(s0, s1 ?? s0), t0: now, t1: now + ROUND, sure: true }); }
    return out;
  }
  /** One line's vehicles that we know the way of, heard from or from the timetable: [{id, way, s}]. */
  driving(line, now) { return this.picture(now, line).filter((v) => v.way != null && v.sure).map((v) => ({ id: v.id, way: v.way, s: v.s0 + (v.s1 - v.s0) * Math.min(1, Math.max(0, (now - v.t0) / (v.t1 - v.t0 || 1))) })); }
  /** A trip an agency says won't run, at any one stop, is cancelled everywhere for half an hour or until it says otherwise. */
  drop(id, yes, now) { yes ? this.off.set(id, now) : this.off.delete(id); } dropped(id, now) { return now - (this.off.get(id) ?? -1e15) < 1800000; } off = new Map();
  planId(run) { return `plan:${run.ride}:${run.run.start}:${run.day}`; }
  planned(run, f, at) { const t = (at - this.start(run)) / 1000, shape = this.times.rides[run.ride].shapes[run.run.shape]; let a = -1; for (let b = 0; b < shape.length; b++) { if (f.meters[b] == null) continue; if (shape[b] >= t) return a < 0 ? f.meters[b] : f.meters[a] + ((f.meters[b] - f.meters[a]) * (t - shape[a])) / (shape[b] - shape[a] || 1); a = b; } return a < 0 ? null : f.meters[a]; }
}
