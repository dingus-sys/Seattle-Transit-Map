// A trip someone is planning or already making. It is looked for once; after that the same ways stay where they are and only
// what is true about them changes: how late each bus is, when to leave, whether a change still works. No wording, no page.
import { apart, flat } from './ways.js';
const M = 60000, SLACK = 2 * M, NEAR = 6 * 3600000;

export class Going {
  constructor({ facts, plan }) { Object.assign(this, { facts, plan, live: facts.live, times: facts.times, ways: facts.ways, lines: facts.lines, stops: facts.stops }); this.key = ''; this.found = null; }

  /** What live data changes in the timetable, the way the search wants it: {late: Map(ride -> Map('start|day' -> seconds, false: cancelled)), out: Set of lines that don't run at all}. */
  changes(now) {
    const late = new Map(), set = (ride, start, day, by) => { let m = late.get(ride); if (!m) late.set(ride, (m = new Map())); m.set(`${start}|${day}`, by); }, { live } = this;
    for (const v of live.vehicles.values()) if (v.run && v.late != null && live.here(v, now)) set(v.run.ride, v.run.run.start, v.run.day, Math.round(v.late / 1000));
    for (const [id] of live.expected) { const e = live.awaited(id, now); if (e?.late != null) { const [, ride, start, day] = id.split(':').map(Number); set(ride, start, day, Math.round(e.late / 1000)); } }
    for (const [id] of live.off) if (live.dropped(id, now)) { const [, ride, start, day] = id.split(':').map(Number); set(ride, start, day, false); }
    return { late, out: new Set(this.facts.out(now).keys()) };
  }
  /** The stops that a chosen stop or station is: there is no walk to it. */
  own({ t, i }) { return t === 'stop' ? [i] : t === 'place' ? this.plan.places[i].stops : []; }
  /** from, to: {at: [lon, lat], t and i when it is a stop or a station}. at: the moment asked for, or null for now; by: be there by then; asked: when it was asked, so the same question keeps its answer. */
  ask({ from, to, at = null, by = false, asked }, now) {
    const key = JSON.stringify([from, to, at, by, asked]); if (key !== this.key) { const t = at ?? asked, near = Math.abs(t - now) < NEAR, { late, out } = near ? this.changes(now) : { late: null, out: null }; this.found = this.plan.find({ from: from.at, to: to.at, own: { from: this.own(from), to: this.own(to) }, at: t, by, now, late, out }); this.key = key; const beside = (e) => [...this.plan.around(e.at, 800)].map(([s]) => s); this.over = this.facts.overAt(this.facts.linesAt([...beside(from), ...beside(to)]), t); }
    const { ways, walk, why } = this.found; return { t: 'trip', id: 'trip', why, walk, asked, over: this.over, ways: ways.map((w) => ({ way: w.way, tags: w.tags, runs: w.runs.map((r) => this.state(r, now)) })) };
  }
  /** A trip as it stands now. left: its first bus has gone. broken: {what: 'cancelled' | 'missed' | 'late', line, after: the late one before it, at} when it can't be made any more. */
  state(x, now) {
    const legs = []; let at = null, broken = null, leave = null, left = null, before = null, foot = 0;
    for (const l of x.legs) {
      if (l.t === 'walk') { legs.push({ t: 'walk', m: l.m, min: Math.max(1, Math.round(l.sec / 60)), a: l.a, b: l.b, to: l.stop == null ? null : this.spot(l.stop) }); if (at == null) foot += l.sec * 1000; else at += l.sec * 1000; continue; }
      const r = this.times.rides[l.ride], on = this.facts.moment(l, l.on, now), off = this.facts.moment(l, l.off, now), arrive = Math.max(on.at, off.at - (r.waits[l.off] || 0) * 1000), sign = this.times.sign(l.ride, l.on);
      if (at == null) { const late = on.at - on.due; leave = Math.floor((on.at - Math.max(0, Math.min(SLACK, late)) - foot) / M) * M; if (on.at < now - M / 2 || this.facts.passed(l, l.on, now)) left = on.at; }              // a late bus often makes up a little: don't leave to the last second
      if (on.cancelled) broken ||= { what: 'cancelled', line: l.line, at: on.due }; else if (at != null && !l.stay && on.at < at - M / 2) broken ||= { what: 'missed', line: l.line, after: before, at: on.at };
      legs.push({ t: 'ride', line: l.line, dir: r.dir, ...sign, stay: l.stay, on: this.spot(r.stops[l.on], l.line), off: this.spot(r.stops[l.off], l.line), leave: on.at, arrive, n: l.off - l.on, trip: on.trip, vehicle: on.vehicle, live: { from: on.from, late: on.late, cancelled: on.cancelled, full: on.full, number: on.number }, path: this.path(l) }); at = arrive; before = l.line;
    }
    if (!broken && !left && leave < now - 2 * M) broken = { what: 'late', at: leave }; return { key: x.key, way: x.way, leave, arrive: Math.ceil(at / M) * M, rides: x.rides, walk: x.walk, legs, left, broken, notices: this.facts.onTrip(legs, leave) };
  }
  spot(i, line = null) { const s = this.stops[i]; return { stop: i, trouble: line == null ? null : this.facts.trouble(i, line)?.label || null, name: s.name, bay: s.bay || null, place: s.place, pos: this.plan.spots[i] }; }
  /** Where a ride lies on its line: {way, from, to: meters along it}, or the stops one after another when the line as drawn doesn't go there. */
  path({ ride, on, off }) {
    const r = this.times.rides[ride], f = this.live.fit(ride); if (f && f.meters[on] != null && f.meters[off] != null) return { way: f.way, from: f.meters[on], to: f.meters[off] };
    const a = flat(this.stops[r.stops[on]].at), b = flat(this.stops[r.stops[off]].at); let best = null; for (const w of this.ways.all(r.line)) if (w.dir === r.dir) for (const p of this.ways.near(w, a)) for (const q of this.ways.near(w, b)) if (q.s > p.s && (!best || p.off + q.off < best.off)) best = { way: w.n, from: p.s, to: q.s, off: p.off + q.off };
    return best ? { way: best.way, from: best.from, to: best.to } : { stops: r.stops.slice(on, off + 1).map((s) => this.stops[s].at) };
  }
  /** What to call a point someone pressed on the map: the stop beside it, or null. */
  beside(at) { let best = null; for (const [i, d] of this.plan.around(at, 300)) if (!best || d < best.d) best = { i, d }; return best && this.stops[best.i].name; }
}
