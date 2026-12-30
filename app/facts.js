// What is true about a stop, a vehicle or a line, as plain objects. The one place where the timetable, live positions and the
// agencies' own predictions meet, so every card says the same thing. No wording in here (that is say.js) and no page.
import { apart } from './ways.js';
import { side } from './say.js';
import { Search } from './search.js';
import { dayNumber, dayStart, fromYmd } from './clock.js';
import { Table } from './table.js';
import { sailing } from './ferries.js';
const HOUR = 3600000;

const ORDER = ['link1', 'link2', 'linkT', 'sounder', 'streetcar', 'monorail', 'rapidride', 'swiftBL', 'swiftGN', 'swiftOR', 'frequent'], rank = (k) => { const i = ORDER.indexOf(k); return i < 0 ? 20 : i; };
export class Facts {
  /** feeds: [{id, ends: the last day of its timetable}]. */
  constructor({ lines, stops, places, ways, times, live, feeds = [] }) {
    Object.assign(this, { lines, stops, places, ways, times, live }); this.told = new Map(); this.notices = []; this.ends = new Map(feeds.map((f) => [f.id, f.ends])); const once = new Set(); this.twins = new Set(stops.map((s) => s.name).filter((n) => once.has(n) || !once.add(n)));
    this.ids = new Map(); stops.forEach((s, i) => [s.id, ...(s.was || [])].forEach((x) => this.ids.has(x) || this.ids.set(x, { stop: i }))); places.forEach((p, i) => { this.ids.set(p.id, { place: i }); }); this.lineIds = new Map(); lines.forEach((l, i) => [l.id, ...(l.was || [])].forEach((x) => this.lineIds.has(x) || this.lineIds.set(x, i)));
    this.serves = new Map(); lines.forEach((l, i) => l.ways.forEach((w) => w.stops.forEach(([s]) => { let set = this.serves.get(s); if (!set) this.serves.set(s, (set = new Set())); set.add(i); })));
    times.rides.forEach((r) => r.stops.forEach((s) => { let set = this.serves.get(s); if (!set) this.serves.set(s, (set = new Set())); set.add(r.line); }));
    this.board = new Map(); times.rides.forEach((r) => r.stops.forEach((s, i) => { if (i === r.stops.length - 1 || r.noOn.includes(i)) return; let set = this.board.get(s); if (!set) this.board.set(s, (set = new Set())); set.add(r.line); }));      // where you can get on what
    this.table_ = new Table(times, (l) => { const e = this.ends.get(lines[l].feed); return e ? fromYmd(e) : null; });
    this.words = new Search({ lines, places, stops, serves: this.serves });
  }
  sea = { sailings: new Map(), tips: new Map(), got: 0 }; roads = [];
  /** The ferry system's own number for a dock, or null. */
  terminal(stop) { const x = this.stops[stop].live.find((q) => q.startsWith('95_')); return x ? +x.slice(3) : null; }
  linesStops(i) { return [...new Set(this.ways.all(i).flatMap((w) => w.stops.map((x) => x[0])))]; }
  /** What the ferry system says about one sailing: room for cars, and whether it is cancelled. */
  room(run, i, now) { if (now - this.sea.got > 90000) return null; const r = this.times.rides[run.ride], t = this.terminal(r.stops[i]); return t == null ? null : sailing(this.sea.sailings.get(t), this.times.moments(run)[i], r.stops.slice(i + 1).map((s) => this.terminal(s))); }
  /** What an agency itself expects at a stop replaces the timetable there. */
  predict(stop, id, list, now) { if (!this.told.has(stop)) this.told.set(stop, new Map()); this.told.get(stop).set(id, { list, got: now }); }   // id: one of the numbers the agency knows the stop by

  /** The last day of a line's timetable, once we are past it. */
  over(line, now) { const last = this.ends.get(this.lines[line].feed); return last && dayNumber(now) > fromYmd(last) ? last : null; }
  overAt(lines, now) { return [...new Map(lines.map((i) => [this.lines[i].agency, this.over(i, now)])).entries()].filter((x) => x[1]); }

  /** When a trip is at one of its stops, by the best we know: what its agency expects there, else how late its vehicle is, else the timetable. */
  moment(run, i, now) {
    const due = this.times.moments(run)[i], trip = this.live.planId(run), v = this.live.on(run), e = this.live.awaited(trip, now), told = e?.at?.get(this.times.rides[run.ride].stops[i]), by = told != null && Math.abs(told - due) < 90 * 60000 ? told - due : v?.late ?? e?.late ?? null;
    return { at: due + (by || 0), due, from: by == null ? 'plan' : 'live', late: by == null ? null : Math.round(by / 1000), cancelled: this.live.dropped(trip, now), trip, vehicle: v?.id ?? null, full: v?.full ?? null, number: v?.number || e?.number || null };
  }
  /** Whether the vehicle making a trip is already past one of its stops. */
  passed(run, i, now) { const v = this.live.on(run); if (!v || v.way == null) return false; const f = this.live.fit(run.ride), s = this.live.along(v, now), here = !f ? null : f.way === v.way ? s : this.live.shift(v.line, v.way, f.way, s); return here != null && f.meters[i] != null && f.meters[i] < here - 40; }
  /** Lines that don't run at all now: their agency says so, and none of their vehicles is out. */
  out(now) { const all = new Map(); for (const n of this.notices) if (n.kind === 'route' && n.level > 1) for (const l of n.lines) all.set(l, n.label); if (all.size) for (const v of this.live.vehicles.values()) if (all.has(v.line) && this.live.here(v, now)) all.delete(v.line); return all; }

  /** What a bus says it is going to, at a stop. One signed for the very station you stand at goes on to its last stop: that is what it is going to; null when it only pulls up to another bay. */
  signAt(d, stop) { const s = this.times.sign(d.ride, d.i), p = this.stops[stop].place, bare = (n) => n.toLowerCase().replace(/ station$/, ''); if (p == null || !s.to || bare(s.to) !== bare(this.places[p].name)) return s; const all = this.times.rides[d.ride].stops; if (this.stops[all[all.length - 1]].place === p) return null; return { to: this.stops[all[all.length - 1]].name, via: null, then: null }; }
  /** Departures from some stops: one entry for each line and where it goes, soonest first, each with its next times. A line that only ends there, or only lets people off, comes last, marked `off`. all: list the arrivals of every line. */
  departures(stops, now, hours = 2, near = null, all = false) {
    const out_ = this.out(now), groups = new Map(), until = now + hours * HOUR, from = now - 45 * 60000, boards = (line) => stops.some((s) => this.board.get(s)?.has(line));
    for (const stop of stops) {
      const told = [...(this.told.get(stop)?.values() || [])].flatMap((t) => (now - t.got < 120000 ? t.list : [])), ending = this.times.leaving([stop], from, until, Infinity, true).filter((d) => all || !boards(this.times.rides[d.ride].line)).map((d) => ({ ...d, off: true }));
      for (const d of [...this.times.leaving([stop], from, until), ...ending]) {
        const r = this.times.rides[d.ride], k = told.findIndex((x) => x.line === r.line && (d.off || !x.ends) && Math.abs(x.planned - d.at) < 90000), p = k < 0 ? null : told.splice(k, 1)[0], trip = this.live.planId(d); if (p) { this.live.drop(trip, p.cancelled, now); this.live.expect(d, p, now); }
        const v = this.live.on(d); if (v && this.passed(d, d.i, now)) continue; const { at, from: how, late, cancelled } = this.moment(d, d.i, now), full = p?.full ?? v?.full ?? null, room = d.off ? null : this.room(d, d.i, now);
        if (at < now - 30000 || at >= until) continue; const off = d.off ? (d.i === r.stops.length - 1 ? 'ends' : 'drop') : null, sign = off ? { to: '', via: null, then: null } : this.signAt(d, stop) || (all ? this.times.sign(d.ride, d.i) : null); if (!sign) continue; const key = `${r.line}|${r.dir}|${sign.to}|${sign.via || ''}|${sign.then || ''}|${off || ''}`; let g = groups.get(key + '|' + stop); if (!g) groups.set(key + '|' + stop, (g = { key, line: r.line, dir: r.dir, ...sign, off, stop, shut: out_.get(r.line) || this.closed(stop, r.line), times: [] }));
        g.times.push({ at: Math.max(at, now), from: how, late, cancelled: cancelled || !!room?.off, vehicle: v?.id ?? null, full, trip, ...(room ? { cars: room.cars } : {}), ...(v?.boat || room?.name ? { boat: v?.boat?.name || room.name } : {}) });
      }
    }
    let out = [...groups.values()]; if (stops.length > 1) { const best = new Map(), far = (g) => (near ? apart(near, this.stops[g.stop].at) : 0); for (const g of out) { const o = best.get(g.key); if (!o || !!g.shut < !!o.shut || (!g.shut === !o.shut && far(g) < far(o))) best.set(g.key, g); } out = [...best.values()]; }     // a bus that stops twice at a station is listed once, at the nearer stop
    for (const g of out) { g.times.sort((a, b) => a.at - b.at); g.last = this.lastOne(g, now); } return out.sort((a, b) => !!a.off - !!b.off || !!a.shut - !!b.shut || first(a) - first(b));
  }
  /** When the one shown is the last for more than three hours: {next: the one after it, or null when there is none within a day}. */
  lastOne(g, now) { const on = g.times.filter((t) => !t.cancelled); if (g.off || g.shut || on.length !== 1 || on[0].at - now > 90 * 60000) return null; const mine = (d) => { const r = this.times.rides[d.ride]; return r.line === g.line && r.dir === g.dir; }, more = this.times.leaving([g.stop], on[0].at + 60000, on[0].at + 24 * HOUR).find((d) => mine(d) && this.live.planId(d) !== on[0].trip); return more && more.at - on[0].at < 3 * HOUR ? null : { next: more?.at ?? null }; }
  /** The next time anything leaves, however far ahead (some stops are used only on Saturdays), or null when never in the timetables we have. off: nothing ever leaves here, so the next one that arrives. */
  next(stops, after, off = false) { if (!stops.some((s) => this.serves.has(s))) return null; for (let from = after, n = 0; n < 190; n++, from += 12 * HOUR) { const d = this.times.leaving(stops, from, from + 12 * HOUR, 1, off)[0]; if (d) return d.at; } return null; }
  /** What a stop card says besides its departures: when the next one comes, if none is near, and which agencies' timetables have run out. */
  rest(stops, lines, departures, now) { const off = !stops.some((s) => this.board.has(s)); return { off, later: departures.length ? null : this.next(stops, now, off), over: this.overAt(lines, now) }; }

  /** Degrees buses are heading as they leave a stop, or null when they go different ways. */
  facing(i) {
    let x = 0, y = 0, n = 0; const add = (h) => { if (Number.isFinite(h)) { x += Math.sin(h); y += Math.cos(h); n++; } };
    for (const l of this.serves.get(i) || []) for (const w of this.ways.all(l)) for (const [s, m] of w.stops) if (s === i) add((this.ways.point(w, Math.min(w.length, (m || 0) + 25)).heading * Math.PI) / 180);
    if (!n) for (const { stops: q } of this.times.rides) { const k = q.indexOf(i); if (k < 0 || q.length < 2) continue; const a = this.stops[q[Math.max(0, k - 1)]].at, b = this.stops[q[Math.min(q.length - 1, k + 1)]].at; add(Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1])); }                             // used only on some days: from the stop before to the one after
    return n && Math.hypot(x, y) / n > 0.8 ? (Math.atan2(x, y) * 180) / Math.PI : null;
  }
  /** Degrees away from the street at a stop: people drive on the right here, so to the right of its buses. */
  outward(i) { const k = (this.outs ||= new Map()); if (!k.has(i)) { const h = this.facing(i); k.set(i, h == null ? null : Math.round(h + 450) % 360); } return k.get(i); }
  stop(i, now) {
    const s = this.stops[i], departures = this.departures([i], now); return { t: 'stop', i, id: s.id, name: s.name, side: s.bay ? null : side(this.facing(i)), note: s.note || null, code: s.code || null, bay: s.bay || null, kind: s.kind, pos: s.at, place: s.place, lines: this.linesAt([i]), departures, ...this.rest([i], this.linesAt([i]), departures, now), notices: this.about({ stops: [i], lines: departures.map((d) => d.line) }), ids: [i], docks: this.docks([i]) };
  }
  place(i, now) {
    const p = this.places[i], departures = this.departures(p.stops, now, 2, p.at).map((g) => ({ ...g, bay: this.stops[g.stop].bay || null })); return { t: 'place', i, id: p.id, name: p.name, note: null, code: null, bay: null, kind: p.kind, pos: p.at, place: i, lines: this.linesAt(p.stops), departures, ...this.rest(p.stops, this.linesAt(p.stops), departures, now), notices: this.about({ stops: p.stops, lines: departures.map((d) => d.line) }), ids: p.stops, docks: this.docks(p.stops) };
  }
  /** Ferry terminals among some stops: [{id, tips}]. */
  docks(stops) { return [...new Set(stops.map((s) => this.terminal(s)).filter((t) => t != null))].map((id) => ({ id, name: this.stops[stops.find((s) => this.terminal(s) === id)].name, tips: this.sea.tips.get(id) || [] })); }
  /** What a notice calls it when a line passes a stop by now: "Stop closed", or null. */
  closed(stop, line) { return this.notices.find((n) => n.kind === 'stops' && n.level > 0 && n.stops.includes(stop) && (!n.lines.length || n.lines.includes(line)))?.label || null; }
  /** A stop's own trouble on a line: closed or moved, or null. */
  trouble(stop, line) { return this.notices.find((n) => /^(stops|moved)$/.test(n.kind) && n.stops.includes(stop) && (!n.lines.length || n.lines.includes(line))) || null; }
  linesAt(stops) { return [...new Set(stops.flatMap((s) => [...(this.serves.get(s) || [])]))].sort((a, b) => a - b); }

  vehicle(id, now) {
    if (id.startsWith('plan:')) {
      const [, ride, start, day] = id.split(':').map(Number), run = this.times.runs[ride]?.find((r) => r.start === start && this.times.runsOn(r, day)); if (!run) return null; const going = { ride, run, day }, on = this.live.on(going); if (on) return this.vehicle(on.id, now);
      const r = this.times.rides[ride], f = this.live.fit(ride), e = this.live.awaited(id, now), told = e?.late != null, late = e?.late || 0, at = this.times.moments(going); if (at[at.length - 1] + late < now) return null; const s = f ? this.live.planned(going, f, now - late) : null, { k, ...next } = this.coming({ id, line: r.line, way: f?.way ?? null, run: going, late, sure: true, live: told }, s, now);
      return { t: 'vehicle', id, line: r.line, dir: r.dir, ...this.times.sign(ride, k), pos: s != null ? this.ways.point(this.ways.get(r.line, f.way), s).pos : this.stops[r.stops[k]].at, from: told ? 'told' : 'plan', starts: at[0] + late > now ? at[0] + late : null, busy: !!e?.id && e.on === false, seen: null, late: told ? Math.round(late / 1000) : null, full: null, number: e?.number || '', ...next };
    }
    const v = this.live.vehicles.get(id); if (!v) return null; const w = v.way == null ? null : this.ways.get(v.line, v.way), st = this.live.state(id, now), s = w && this.live.along(v, now), { k, ...next } = this.coming({ ...v, live: true }, s, now), sign = v.run ? this.times.sign(v.run.ride, k) : { to: (v.sure ? w?.to : null) ?? null, via: v.sure ? w?.via ?? null : null, then: null };
    return { t: 'vehicle', id, line: v.line, dir: w?.dir ?? null, ...sign, pos: this.live.position(v, now), from: 'gps', here: this.live.here(v, now), seen: v.seen, late: v.late == null ? null : Math.round((this.expected(v, next.next, now) ?? v.late) / 1000), full: v.full, boat: v.boat ? { ...v.boat, from: v.boat.names[0], to: v.boat.names[1] } : null, people: st?.people && st?.seats ? [st.people, st.seats] : null, number: v.number, ...next, ...(v.boat && !next.next.length && v.boat.to != null ? { next: [{ stop: v.boat.to, name: this.stops[v.boat.to].name, note: null, time: v.boat.eta ? { at: Math.max(now, v.boat.eta), from: 'live' } : null }] } : {}) };
  }
  /** How late its agency expects a vehicle at the first stop ahead that we asked about: what that stop's own card says. */
  expected(v, next, now) { const by = v.run && this.live.awaited(this.live.planId(v.run), now)?.by; return by ? next.map((x) => by.get(x.stop)).find((x) => x != null) ?? null : null; }
  /** The stops a run still has ahead of it, with when: what its agency expects there, where we asked, and as late as that after it. */
  ahead(run, now, late, v = null, s = null) {
    const r = this.times.rides[run.ride], f = this.live.fit(run.ride), at = this.times.moments(run), here = f && s != null ? (f.way === v.way ? s : this.live.shift(v.line, v.way, f.way, s)) : null, told = v?.live ? this.live.awaited(this.live.planId(run), now)?.at : null, says = (k) => { const t = told?.get(r.stops[k]); return t && Math.abs(t - at[k]) < 90 * 60000 ? t - at[k] : null; }, ahead = (k) => (here != null && f.meters[k] != null ? f.meters[k] > here - 30 : at[k] + late > now - 20000), soon = r.stops.findIndex((i, k) => ahead(k) && says(k) != null); let by = soon < 0 ? late : says(soon), last = 0;
    return r.stops.map((i, k) => { by = says(k) ?? by; last = Math.max(last, now, at[k] + by); return { stop: i, k, name: this.stops[i].name, note: this.stops[i].note || null, time: { at: last, from: v?.live ? 'live' : 'plan' }, m: f?.meters[k] ?? null, due: at[k] + by }; }).filter((x) => (here != null && x.m != null ? x.m > here - 30 : x.due > now - 20000));
  }
  /** The stops ahead of a vehicle, how far it is between the last one and the next (gone, 0 to 1), the line's other vehicles ahead of it (at: how many stops down that list), and k: which stop of its trip comes next. */
  coming(v, s, now) {
    if (!v.sure || (v.way == null && !v.run)) return { next: [], others: [], gone: 0, k: 0 }; const f = v.run && this.live.fit(v.run.ride), w = v.way == null ? null : this.ways.get(v.line, v.way), here = f && s != null ? (f.way === v.way ? s : this.live.shift(v.line, v.way, f.way, s)) : null;
    const at = here ?? s, list = v.run && (here != null || !w || s == null) ? this.ahead(v.run, now, v.late, v, s) : w.stops.filter(([, m]) => m > s + 20).map(([i, m]) => ({ stop: i, k: 0, name: this.stops[i].name, note: this.stops[i].note || null, time: null, m })), all = here != null ? f.meters.filter((m) => m != null) : w ? w.stops.map((x) => x[1]) : [];
    const first = list.find((x) => x.m != null)?.m, last = [...all].reverse().find((m) => first != null && m < first), base = here != null ? f.way : v.way;
    const others = !w ? [] : this.live.driving(v.line, now).filter((o) => o.id !== v.id && this.ways.get(v.line, o.way).dir === w.dir).map((o) => ({ id: o.id, x: this.on(v.line, o, base) })).filter((o) => o.x != null && o.x > at + 30).map((o) => ({ id: o.id, at: between(list.map((q) => q.m), o.x) })).filter((o) => o.at != null);
    return { next: list.map(({ m, k, due, ...x }) => x), others, gone: first != null && last != null ? Math.min(1, Math.max(0, (at - last) / (first - last || 1))) : 0, k: list[0]?.k ?? 0 };
  }
  /** How far along one way of its line a vehicle is, when it follows another. */
  on(line, o, way) { return o.way === way ? o.s : this.live.shift(line, o.way, way, o.s); }

  /** How one direction of a line runs now. dir: which; without it, the one that runs, so a morning line's empty direction never stands for the line. */
  service(i, dir, now) {
    const l = this.lines[i], all = this.ways.all(i), dirs = [...new Set(all.map((w) => w.dir))].sort(), last = this.over(i, now), plans = dirs.map((d) => { const w = all.find((x) => x.dir === d), mid = w.stops[Math.max(0, Math.min(Math.floor(w.stops.length / 2), w.stops.length - 2))][0], trips = new Set(), leaves = this.times.leaving([mid], now, now + 200 * 60000).filter((x) => { const r = this.times.rides[x.ride], trip = `${x.ride}|${x.run.start}|${x.run.calendar}|${x.day}`; return r.line === i && r.dir === d && !trips.has(trip) && trips.add(trip); }).map((x) => x.at), every = often(leaves, now); return { d, w, every, soon: leaves[0] ?? Infinity, next: every ? null : this.times.next(i, d, now) }; });          // a trip that comes by twice counts once
    const best = plans.find((p) => p.d === dir) || [...plans].sort((a, b) => (a.every == null) - (b.every == null) || (a.every == null ? (a.next ?? Infinity) - (b.next ?? Infinity) || 0 : 0) || a.d - b.d)[0], { d, w } = best, going = (v) => v.way == null || !v.sure || this.ways.get(i, v.way).dir === d, mine = [...this.live.vehicles.values()].filter((v) => v.line === i && this.live.here(v, now) && going(v));
    return { t: 'line', i, id: l.id, dir: d, dirs: dirs.map((x) => { const y = l.ways.find((q) => q.dir === x); return { dir: x, to: y.to, via: y.via }; }), to: w.to, via: w.via, shut: this.out(now).get(i) || null, every: this.out(now).has(i) ? null : best.every, alone: best.every != null && plans.length > 1 && plans.every((p) => p === best || p.soon > now + 100 * 60000), running: this.live.heardFrom(i, now) ? mine.length : null, next: this.out(now).has(i) ? null : best.next, over: last, runs: this.table_.weekdays(i, dayNumber(now - 3 * HOUR)) };
  }
  /** The same, with its stops, when it next leaves each, and where its vehicles are between them. */
  line(i, dir, now) {
    const f = this.service(i, dir, now), d = f.dir, w = this.ways.all(i).find((x) => x.dir === d);
    return { ...f, onward: this.table_.onward(i, d, dayNumber(now - 3 * HOUR)).filter((x) => x.share >= 0.15).slice(0, 3).map((x) => ({ ...x, name: this.stops[x.stop].name })),
      vehicles: this.live.driving(i, now).filter((v) => this.ways.get(i, v.way).dir === d).map((v) => ({ id: v.id, at: between(w.stops.map((x) => x[1]), this.on(i, v, w.n)) })).filter((v) => v.at != null),
      stops: w.stops.map(([s]) => { const soonest = (list) => list.filter((x) => !x.shut).map((x) => x.times.find((y) => !y.cancelled)).filter(Boolean).sort((a, b) => a.at - b.at)[0], here = this.departures([s], now, 1.5, null, true).filter((x) => x.line === i && x.dir === d), t = soonest(here.filter((x) => !x.off)) || soonest(here);          // one you can board, if any leaves from there
        return { stop: s, name: this.stops[s].name, note: this.stops[s].note || null, time: t ? { at: t.at, from: t.from } : null, trouble: this.trouble(s, i)?.label || null }; }), docks: this.docks(this.linesStops(i)), notices: this.about({ lines: [i] }) };
  }

  /** A line's timetable at one of its stops on one day. Before three in the morning the day is still yesterday's. near: [lon, lat], which stop to start with; stop: this one. */
  table(i, { dir = null, stop = null, day = null, near = null, was = [] } = {}, now) {
    const today = dayNumber(now - 3 * HOUR), all = this.ways.all(i), dirs = [...new Set(all.map((w) => w.dir))].sort(), t = this.table_, serves = (d, s) => all.some((w) => w.dir === d && w.stops.some((x) => x[0] === s)) || (t.of.get(i) || []).some((n) => this.times.rides[n].dir === d && this.times.rides[n].stops.includes(s));
    if (day == null) day = today; if (dir == null || !dirs.includes(dir)) dir = dirs.find((d) => t.trips(i, day, d).length) ?? dirs[0]; const w = all.find((x) => x.dir === dir), order = w.stops.map((x) => x[0]), more = new Set(); for (const n of t.of.get(i) || []) if (this.times.rides[n].dir === dir) for (const s of this.times.rides[n].stops) if (!order.includes(s)) more.add(s);
    if (stop != null && !serves(dir, stop)) stop = this.across(stop, order); if (stop == null) stop = was.find((s) => serves(dir, s)) ?? was.map((s) => this.across(s, order)).find((s) => s != null) ?? (near && order.slice(0, -1).map((s) => [apart(near, this.stops[s].at), s]).filter((x) => x[0] < 4000).sort((a, b) => a[0] - b[0])[0]?.[1]) ?? order[0];
    const name = (s) => ({ i: s, name: this.stops[s].name, note: this.stops[s].bay ? null : this.stops[s].note || null }), last = this.times.first + this.times.days - 1, end = this.ends.get(this.lines[i].feed), until = Math.min(last, end ? fromYmd(end) : last), days = []; for (let d = today; d < today + 7; d++) days.push({ day: d, special: t.special(i, d), none: t.mark(i, d) === '' });
    return { t: 'table', i, dir, dirs: dirs.map((x) => { const y = this.lines[i].ways.find((q) => q.dir === x); return { dir: x, to: y.to, via: y.via }; }), stop: { ...name(stop), place: this.stops[stop].place }, stops: order.map(name), more: [...more].map(name).sort((a, b) => (a.name < b.name ? -1 : 1)), day, today, until, days, special: t.special(i, day), none: t.mark(i, day) === '', known: t.mark(i, day) != null, runs: t.weekdays(i, today), next: t.mark(i, day) === '' ? this.dayAfter(i, day, until) : null, now: (now - dayStart(today)) / 60000, over: this.over(i, now),
      onward: t.onward(i, dir, day).filter((x) => x.share >= 0.15).slice(0, 3).map((x) => ({ ...x, to: this.lines[x.line].ways.find((w) => w.dir === x.dir)?.to || null, name: this.stops[x.stop].name })), ...t.at({ line: i, dir, stop, day, sign: (r, k) => this.times.sign(r, k) }) };
  }
  /** The first day after one on which a line runs. */
  dayAfter(i, day, until) { for (let d = day + 1; d <= until; d++) if (this.table_.mark(i, d)) return d; return null; }
  /** The stop across the street, for a line's other direction: one of the same station, or the nearest within 250 meters. */
  across(stop, order) { const p = this.stops[stop].place, same = p != null && order.find((s) => this.stops[s].place === p); if (same != null && same !== false) return same; const near = order.map((s) => [apart(this.stops[stop].at, this.stops[s].at), s]).sort((a, b) => a[0] - b[0])[0]; return near && near[0] < 250 ? near[1] : null; }

  /** What leaves near a place in the next two hours, stop by stop, the nearest first; a stop only shows what no nearer one has. Within 500 m, or 1200 m when there is nothing that close. */
  near(at, now) {
    const all = this.stops.map((s, i) => [i, this.board.has(i) ? apart(at, s.at) : Infinity]).filter((x) => x[1] <= 1200).sort((a, b) => a[1] - b[1]), close = all.filter((x) => x[1] <= 500), seen = new Set(), done = new Set(), out = [];
    for (const [i, d] of close.length ? close : all) {
      const { place } = this.stops[i], key = place == null ? 's' + i : 'p' + place; if (done.has(key)) continue; done.add(key); const stops = place == null ? [i] : this.places[place].stops, departures = this.departures(stops, now, 2, at).filter((g) => { const k = `${g.line}|${g.dir}`; return !g.off && !g.shut && !seen.has(k); }); if (!departures.length) continue; departures.forEach((g) => seen.add(`${g.line}|${g.dir}`));
      out.push({ t: place == null ? 'stop' : 'place', i: place ?? i, name: place == null ? this.stops[i].name : this.places[place].name, pos: this.stops[i].at, walk: Math.max(1, Math.round((d * 1.27) / 75)), departures: departures.map((g) => ({ ...g, bay: place == null ? null : this.stops[g.stop].bay || null })) }); if (out.length === 8) break;
    }
    return { stops: out, any: all.length > 0, later: out.length ? null : this.next(all.map((x) => x[0]), now, false) };
  }
  /** What each group of kinds is like on an ordinary weekday (the busiest of the next 14 days): [{lines, some, most: minutes between two at midday, for the middle half of its lines that run then, weekend: how many also run on a Saturday or Sunday}]. */
  key(groups) {
    const { times } = this, at = new Map(), day = Array.from({ length: 14 }, (_, k) => times.first + k), busy = day.map((d) => times.rides.reduce((n, r, k) => n + (times.runs[k] || []).filter((x) => times.runsOn(x, d)).length, 0)), best = day[busy.indexOf(Math.max(...busy))], weekend = new Set(), rest = day.filter((d) => [0, 6].includes(new Date(d * 86400000).getUTCDay()));
    times.rides.forEach((r, k) => { for (const run of times.runs[k] || []) { if (!weekend.has(r.line) && rest.some((d) => times.runsOn(run, d))) weekend.add(r.line); const t = run.start + r.shapes[run.shape][r.stops.length >> 1]; if (t < 36000 || t >= 54000 || !times.runsOn(run, best)) continue; const way = `${r.line}|${r.dir}`; at.set(way, (at.get(way) || 0) + 1); } });
    return groups.map((kinds) => { const mine = this.lines.map((l, i) => i).filter((i) => kinds.includes(this.lines[i].kind)), gaps = mine.map((i) => Math.max(0, ...[...at].filter(([w]) => +w.split('|')[0] === i).map((x) => x[1]))).filter((n) => n > 2).map((n) => 300 / n).sort((a, b) => a - b), q = (f) => (gaps.length ? Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * f))]) : null); return { lines: mine.length, midday: gaps.length, some: q(0.25), most: q(0.75), weekend: mine.filter((i) => weekend.has(i)).length }; });
  }
  /** The lines of the night, by what they do on most of the next 28 nights, so one New Year's Eve doesn't count: all: never more than 90 minutes without one from midnight to five; some: at least one trip, 20 minutes or longer between midnight and four (after that the morning begins), on four nights or more. trips: those, on a usual night. */
  night() {
    if (this.nights) return this.nights; const { times } = this, END = 18000, N = 28, late = []; times.rides.forEach((r, k) => { for (const run of times.runs[k] || []) { const end = run.start + r.shapes[run.shape].at(-1); if (end > 86400) late.push([r.line, run, run.start - 86400, end - 86400, 0]); if (run.start < END) late.push([r.line, run, run.start, end, 1]); } });
    const by = new Map(); for (let k = 0; k < N; k++) for (const [line, run, a, b, next] of late) if (b > 0 && a < END && times.runsOn(run, times.first + k + next)) { if (!by.has(line)) by.set(line, Array.from({ length: N }, () => [])); by.get(line)[k].push([Math.max(0, a), Math.min(END, b)]); }
    const all = [], some = []; for (const [i, nights] of by) {
      const trips = nights.map((n) => n.filter(([a, b]) => Math.min(b, 14400) - a >= 1200).length), quiet = nights.map((n) => { let end = 0, most = 0; for (const [a, b] of n.sort((x, y) => x[0] - y[0])) { most = Math.max(most, a - end); end = Math.max(end, b); } return Math.max(most, END - end); }), on = trips.filter(Boolean).sort((a, b) => a - b); if (on.length < 4) continue;
      (quiet.filter((q) => q <= 5400).length > N / 2 ? all : some).push({ i, trips: on[on.length >> 1], nights: on.length < 24 ? 'some' : 'every' });
    }
    const sort = (l) => l.sort((a, b) => rank(this.lines[a.i].kind) - rank(this.lines[b.i].kind) || String(this.lines[a.i].label).localeCompare(String(this.lines[b.i].label), 'en', { numeric: true })); return (this.nights = { all: sort(all), some: sort(some) });
  }
  /** What a trip should know: what is out at the stops and stations it uses, and on its lines as a whole. Not other stops of theirs, not other departures, and nothing that is over by then. */
  onTrip(legs, leave) {
    const rides = legs.filter((l) => l.t === 'ride'), lines = new Set(rides.map((l) => l.line)), uses = new Set(rides.flatMap((l) => [...(l.stay ? [] : [l.on]), l.off]).flatMap(({ stop, place }) => (place == null ? [stop] : [stop, ...this.places[place].stops])));
    return this.everyNotice().filter((n) => n.level > 0 && n.kind !== 'trip' && !(n.until && n.until < leave) && (n.stops.length ? n.stops.some((s) => uses.has(s)) && (n.kind === 'facility' || !n.lines.length || n.lines.some((l) => lines.has(l))) : n.lines.some((l) => lines.has(l))));
  }
  /** Every notice that is out now, the worst first. */
  everyNotice() { return [...this.notices].sort((a, b) => b.level - a.level); }
  about({ lines = [], stops = [] }) { const L = new Set(lines), S = new Set(stops); return this.notices.filter((n) => (n.stops.length ? n.stops.some((s) => S.has(s)) && (!n.lines.length || n.lines.some((l) => L.has(l) || !lines.length)) : n.lines.some((l) => L.has(l)))); }

  /** Lines first, then stations and busy stops, then the rest; nearer ones first among equals. */
  search(text, near = null, limit = 8, stops = false) {
    const found = this.words.find(text).filter((x) => !stops || x.t !== 'line').map(({ t, i, rank, size }) => {
      const x = t === 'line' ? this.lines[i] : t === 'place' ? this.places[i] : this.stops[i], far = near && t !== 'line' ? apart(near, x.at) / 1000 : 0, busy = t === 'stop' ? this.serves.get(i).size : 0; return { t, i, score: (rank + (t === 'stop' && rank > 0 ? 3 : 0)) * 100 + Math.min(80, far * 2) - Math.min(12, busy) * 4 + (t === 'line' ? size - (rank ? 0 : 50) : 0) - (t === 'place' ? 20 : 0) };
    });
    const seen = new Set(), out = []; for (const f of found.sort((a, b) => a.score - b.score || a.i - b.i)) { const s = f.t === 'stop' && this.stops[f.i]; if (s && s.place != null && seen.has('p' + s.place)) continue; seen.add(f.t[0] + f.i); out.push(f); if (out.length >= limit) break; }
    return out.map(({ t, i }) => (t === 'line' ? { t, i, name: this.lines[i].name, agency: this.lines[i].agency } : t === 'place' ? { t, i, name: this.places[i].name, kind: this.places[i].kind, lines: this.linesAt(this.places[i].stops).slice(0, 12) } : { t, i, name: this.stops[i].name, side: this.twins.has(this.stops[i].name) && !this.stops[i].bay ? side(this.facing(i)) : null, note: this.stops[i].note || null, code: this.stops[i].code || null, kind: this.stops[i].kind, lines: this.linesAt([i]).slice(0, 12) }));
  }
}
/** Minutes between departures now, from the next ones, or null when nothing runs now or not evenly enough to say. */
export function often(leaves, now) {
  const gaps = (until) => { const near = leaves.filter((t) => t < now + until * 60000); return near.slice(1).map((t, k) => (t - near[k]) / 60000).filter((g) => g > 0.5); }, middle = (g) => [...g].sort((a, b) => a - b)[Math.floor(g.length / 2)]; let g = gaps(100), m = g.length > 1 ? middle(g) : null;
  if (m == null) { g = gaps(200); if (g.length < 2 || Math.max(...g) - Math.min(...g) > middle(g) * 0.25) return null; m = middle(g); }                                             // seldom but regular: every 45 or 60 minutes
  return leaves[0] - now > Math.max(12, m * 1.2) * 60000 ? null : Math.max(1, Math.round(m));
}
/** How many stops down a list (whole and part) a place is, given each stop's meters; null when it isn't between two of them. */
export function between(meters, s) { if (s == null) return null; let a = -1; for (let b = 0; b < meters.length; b++) { if (meters[b] == null) continue; if (meters[b] >= s) return a < 0 ? (meters[b] - s < 60 ? b : null) : a + ((b - a) * (s - meters[a])) / (meters[b] - meters[a] || 1); a = b; } return a >= 0 && s - meters[a] < 60 ? a : null; }
const first = (g) => (g.times.find((t) => !t.cancelled) || g.times[0]).at;
