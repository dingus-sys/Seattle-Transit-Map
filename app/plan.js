// The best ways between two places by the timetable. The search is RAPTOR (Delling, Pajor and Werneck, "Round-Based Public
// Transit Routing", 2015): round k finds the earliest you can be at every stop with k rides, so one search gives the best trip for
// each number of rides. Nothing is guessed: a trip that isn't in the timetable is never offered. No page, no words, no network.
import { dayNumber, dayStart } from './clock.js';
import { apart } from './ways.js';

const RIDES = 4, PACE = 80 / 60, CHANGE = 120, BENT = 1.2;                               // meters a second on foot; seconds to change; streets are never a straight line
const NEAR = 360, STATION = 650, ALONE = 2500, SAME = [60, 50];                          // the longest walk between two stops, or at a station or dock; walking all the way; between a station's own platforms
const WIDE = [1000, 1800, 3500], CLOSE = [450, 800, 1500], MIN = 60, HOUR = 3600, HUBS = /^(link|sounder|ferry|wsf|watertaxi|monorail)/;
const secs = (m) => Math.round((m * BENT) / PACE), floor = (t) => Math.floor(t / MIN) * MIN, ceil = (t) => Math.ceil(t / MIN) * MIN;

export class Plan {
  constructor({ lines, stops, places, times, water = null }) {
    Object.assign(this, { lines, stops, places, times, water }); this.n = stops.length; this.feet = new Map(); this.days = new Map(); this.cells = new Map();
    this.hub = stops.map((s, i) => s.kind !== 'bus' || (this.times.at.get(i) || []).some((n, k) => k % 2 === 0 && HUBS.test(lines[times.rides[n].line].kind)));
    this.spots = stops.map((s) => (s.kind === 'boat' && s.place != null ? places[s.place].at : s.at));          // people board a boat from the shore
    stops.forEach((s, i) => { if (!times.at.has(i)) return; const k = cell(this.spots[i]); let c = this.cells.get(k); if (!c) this.cells.set(k, (c = [])); c.push(i); });
    this.on = new Map(); for (const [a, x, b, y] of times.stay || []) { const k = `${a}|${x}`; let l = this.on.get(k); if (!l) this.on.set(k, (l = [])); l.push([b, y]); }
    this.rules = new Map(); for (const [a, b, x, y, t] of times.change || []) if (t > CHANGE && a === b) { let l = this.rules.get(a); if (!l) this.rules.set(a, (l = [])); l.push([x, y, t]); }
    this.noOn = times.rides.map((r) => new Set(r.noOn)); this.noOff = times.rides.map((r) => new Set(r.noOff));
  }
  dry(a, b, d) { return !this.water || !this.water.between(a, b, d); }
  /** Stops with service within some meters of a place: [[stop, meters as the crow flies]]. */
  around(at, most) { const out = [], [x, y] = at, dx = most / 75000, dy = most / 111000; for (let i = Math.floor((x - dx) / 0.006); i <= Math.floor((x + dx) / 0.006); i++) for (let j = Math.floor((y - dy) / 0.004); j <= Math.floor((y + dy) / 0.004); j++) for (const s of this.cells.get(`${i},${j}`) || []) { const d = apart(at, this.spots[s]); if (d <= most) out.push([s, d]); } return out; }
  /** The stops you could start from or end at, looking further only when there are none: Map(stop -> [seconds, meters]). own: the stops the place itself is made of, where you are already. */
  ends(at, reach, own = []) { const e = this.ends_(at, reach); for (const s of own) if (this.times.at.has(s)) e.set(s, [0, 0]); return e; }
  ends_(at, reach) { for (const most of reach) { const near = this.around(at, most).filter(([s, d]) => this.dry(at, this.spots[s], d)); if (near.length) return new Map(near.map(([s, d]) => [s, [secs(d), Math.round(d * BENT)]])); } return new Map(); }
  /** Where you can walk to change: [[stop, seconds, meters]]. */
  walks(s) {
    let out = this.feet.get(s); if (out) return out; const here = this.spots[s], { place } = this.stops[s]; out = place == null ? [] : this.places[place].stops.filter((q) => q !== s && this.times.at.has(q)).map((q) => [q, ...SAME]); const own = new Set(out.map((x) => x[0]));
    for (const [q, d] of this.around(here, STATION)) if (q !== s && !own.has(q) && d * BENT <= (this.hub[s] || this.hub[q] ? STATION : NEAR) && this.dry(here, this.spots[q], d)) out.push([q, Math.max(60, secs(d)), Math.round(d * BENT)]); this.feet.set(s, out); return out;
  }
  /** Seconds to get from one line to another at a stop: ours, or the agency's own if it asks for more. */
  change(a, b, s) { let t = CHANGE; for (const [x, y, n] of this.rules.get(s) || []) if ((x < 0 || x === a) && (y < 0 || y === b) && n > t) t = n; return t; }

  /** One ride's trips on a day and the nights around it, sorted into rows in which no trip overtakes another. late: Map(ride -> Map('start|day' -> seconds late, or false when it doesn't run)). */
  rows(n, day, late) {
    const own = late?.get(n), kept = this.keep(day, own ? late : null); let rows = kept.get(n); if (rows) return rows; const { shapes } = this.times.rides[n], all = []; rows = [];
    for (let d = day - 1; d <= day + 1; d++) { const base = dayStart(d) / 1000; for (const run of this.times.runs[n]) if (this.times.runsOn(run, d)) { const by = own?.get(`${run.start}|${d}`) ?? 0; if (by !== false) all.push({ s: base + run.start + by, o: shapes[run.shape], run, day: d, n }); } }
    const gaps = new Map(), gap = (a, b) => { const k = a.run.shape * 100000 + b.run.shape; let g = gaps.get(k); if (g == null) { g = -Infinity; for (let i = 0; i < a.o.length; i++) g = Math.max(g, a.o[i] - b.o[i]); gaps.set(k, g); } return g; };
    for (const t of all.sort((a, b) => a.s - b.s)) { let row = rows.find((r) => t.s - r[r.length - 1].s >= gap(r[r.length - 1], t)); if (!row) rows.push((row = [])); row.push(t); } kept.set(n, rows); return rows;
  }
  /** The rows made so far: those of the timetable for the last few days asked about, those changed by live data as long as that data is the same. */
  keep(day, late) { const all = late ? (this.lateFor === late ? this.lated : ((this.lateFor = late), (this.lated = new Map()))) : this.days; let m = all.get(day); if (!m) { if (all.size > 3) all.clear(); all.set(day, (m = new Map())); } return m; }
  /** The trip a vehicle goes on as at the end of this one, with everyone aboard, or null when the timetable doesn't say or two could be meant. */
  after(t, day, late) { let out = null; for (const [n, start] of this.on.get(`${t.n}|${t.run.start}`) || []) for (const row of this.rows(n, day, late)) for (const x of row) if (x.run.start === start && x.day === t.day) { if (out) return null; out = x; } return out; }

  /** The earliest arrivals from t0 on, one for each number of rides that gets there sooner than fewer do. */
  search({ start, end, t0, day, late, without = null, change = true }) {
    const { rides } = this.times; let was = new Array(this.n), marked = [], best = Infinity; const found = [], reach = this.reach(end); for (const [s, [sec, m]] of start) { was[s] = { t: t0 + sec, s, m, sec }; marked.push(s); }
    for (let k = 1; k <= RIDES && marked.length; k++) {
      const last = k === RIDES || !change, now = was.slice(), queue = new Map(), got = new Set(), more = []; for (const s of marked) { const l = this.times.at.get(s); for (let q = 0; q < l.length; q += 2) if (!(queue.get(l[q]) <= l[q + 1])) queue.set(l[q], l[q + 1]); }
      const reached = (t, i, b, from, stay) => {
        const r = rides[t.n], s = r.stops[i], at = t.s + t.o[i] - (r.waits[i] || 0); if (at >= best) return; if (!(now[s]?.t <= at) && !this.noOff[t.n].has(i) && (!last || end.has(s))) { now[s] = { t: at, s, trip: t, b, a: i, from, stay }; got.add(s); }
        if (i === r.stops.length - 1 && (stay || 0) < 3) { const on = this.after(t, day, late); if (on) more.push([on, { t: at, s, trip: t, b, a: i, from, stay }, (stay || 0) + 1]); }
      };
      for (const [n, first] of queue) {
        const r = rides[n], end_ = r.stops.length - 1; if (without?.has(r.line) || (last && first >= (reach.get(n) ?? -1))) continue;
        for (const row of this.rows(n, day, late)) {
          let j = row.length, b = -1, from = null;
          for (let i = first; i <= end_; i++) {
            const s = r.stops[i]; if (b >= 0) reached(row[j], i, b, from, 0); const p = was[s]; if (!p || i === end_ || j === 0 || this.noOn[n].has(i)) continue; const need = p.t + (p.trip || p.from ? this.change((p.trip || p.from.trip) && rides[(p.trip || p.from.trip).n].line, r.line, s) : 0);
            if (row[j - 1].s + row[j - 1].o[i] < need) continue; let lo = 0, hi = j - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (row[m].s + row[m].o[i] < need) lo = m + 1; else hi = m; } j = lo; b = i; from = p;
          }
        }
      }
      for (let q = 0; q < more.length; q++) { const [t, from, stay] = more[q]; if (without?.has(rides[t.n].line)) continue; for (let i = 1; i < t.o.length; i++) reached(t, i, 0, from, stay); }
      const rode = [...got], labels = rode.map((s) => now[s]); if (!last) labels.forEach((l) => { for (const [q, sec, m] of this.walks(l.s)) { const t = l.t + sec; if (t < best && !(now[q]?.t <= t)) { now[q] = { t, s: q, from: l, sec, m }; got.add(q); } } });
      let to = null; for (const l of labels) { const e = end.get(l.s); if (e && l.t + e[0] < best) { best = l.t + e[0]; to = l; } } if (to) found.push({ label: to, end: end.get(to.s) }); if (!change) break; was = now; marked = [...got];
    }
    return found;
  }
  /** How far along each ride there is still a stop to get off at: on the last ride nothing else matters. */
  reach(end) { if (this.reachOf === end) return this.reaches; const out = new Map(); for (const s of end.keys()) { const l = this.times.at.get(s) || []; for (let q = 0; q < l.length; q += 2) out.set(l[q], Math.max(out.get(l[q]) ?? -1, l[q + 1])); } this.reachOf = end; this.reaches = out; return out; }

  /** What was found, as one trip: moments in ms, walks in meters. */
  trip({ label, end }, from, to) {
    const legs = [], { rides } = this.times, ms = (t) => Math.round(t * 1000); let l = label, first = null;
    for (; l; l = l.from) { if (l.trip) { const t = l.trip, r = rides[t.n]; legs.unshift({ t: 'ride', line: r.line, ride: t.n, run: t.run, day: t.day, on: l.b, off: l.a, leave: ms(t.s + t.o[l.b]), arrive: ms(l.t), stay: !!l.stay }); } else if (l.from) legs.unshift({ t: 'walk', m: l.m, sec: l.sec, a: this.spots[l.from.s], b: this.spots[l.s], stop: l.s }); else first = l; }
    const go = legs[0], leave = floor(go.leave / 1000 - first.sec) * 1000, done = ceil(label.t + end[0]) * 1000, on = rides[go.ride].stops[go.on]; if (first.m > 0) legs.unshift({ t: 'walk', m: first.m, sec: first.sec, a: from, b: this.spots[on], stop: on }); if (end[1] > 0) legs.push({ t: 'walk', m: end[1], sec: end[0], a: this.spots[label.s], b: to, stop: null });
    const mine = legs.filter((x) => x.t === 'ride'), way = mine.map((x) => x.line).join('>'); return { key: `${way}@${mine.map((x) => `${rides[x.ride].stops[x.on]}-${rides[x.ride].stops[x.off]}`).join('>')}#${mine[0].run.start}.${mine[0].day}`, way, leave, arrive: done, rides: mine.filter((x) => !x.stay).length, walk: legs.reduce((n, x) => n + (x.t === 'walk' ? x.m : 0), 0), legs };
  }

  /** from, to: [lon, lat]. own: {from, to}: their own stops, when one is a stop or a station. at: when to leave, or, with by, when to be there. late and out: what live data changes (see rows), and lines that don't run at all.
   *  Returns ways to go, the best first: [{tags, runs: [trip, ...later ones]}], the walk all the way if that is sensible, and why nothing was found. */
  find({ from, to, own = {}, at, by = false, now = -Infinity, late = null, out = null }) {
    const crow = apart(from, to), far = crow * BENT; if (![crow, at].every(Number.isFinite)) return { ways: [], walk: null, why: 'nowhere' }; if (crow < 60) return { ways: [], walk: null, why: 'there' };
    const m = Math.round(far), walked = far <= ALONE && this.dry(from, to, crow) ? { m, sec: Math.round(far / PACE) } : null, on = (leave) => walked && { m, leave: floor(leave) * 1000, arrive: ceil(leave + walked.sec) * 1000 };
    const about = { from, to, own, late, without: out, wide: { start: this.ends(from, WIDE, own.from), end: this.ends(to, WIDE, own.to) }, close: null, walked }, nothing = !about.wide.start.size ? 'start' : !about.wide.end.size ? 'end' : null; if (nothing) return { ways: [], walk: on(by ? at / 1000 - (walked?.sec || 0) : at / 1000), why: nothing };
    if (by) return this.by(about, at / 1000, now / 1000, on); const ways = this.leaving(about, at / 1000); return { ways: this.together(ways), walk: on(at / 1000), why: ways.length ? null : 'none' };
  }
  /** The ways to go from a moment on. */
  leaving(about, t0) {
    const { from, to, late, without, wide, walked } = about, day = dayNumber(t0 * 1000), seen = new Map(), look = (ends, more = {}) => this.search({ ...ends, t0, day, late, without, ...more }).map((f) => this.trip(f, from, to)), foot = walked && ceil(t0 + walked.sec) * 1000;
    const keep = (list) => { for (const x of list) if (!(foot && x.arrive >= foot && x.walk >= walked.m * 0.6) && !(seen.get(x.key)?.arrive <= x.arrive)) seen.set(x.key, x); return list; }, soonest = (list) => [...list].sort((a, b) => a.arrive - b.arrive)[0];       // never ride a little way when walking is as quick
    const main = keep(look(wide)), first = soonest(main); about.close ||= { start: this.ends(from, CLOSE, about.own.from), end: this.ends(to, CLOSE, about.own.to) }; if (about.close.start.size && about.close.end.size) keep(look(about.close, { change: false })); if (!first) return this.best([...seen.values()]);
    const long = first.legs.filter((l) => l.t === 'ride').sort((a, b) => b.arrive - b.leave - (a.arrive - a.leave))[0].line; keep(look(wide, { without: new Set([...(without || []), long]) }));                       // another way: without the line the first one rides longest
    let last = first, later = 0; if (first.leave / 1000 - t0 < 3 * HOUR) for (let k = 0; k < 7 && later < 2; k++) {                                                                                                   // the ones after it, and a later one that still catches the same connection
      const next = look(wide, { t0: last.leave / 1000 + MIN }).filter((x) => x.leave > last.leave).sort((a, b) => a.arrive - b.arrive)[0]; if (!next || next.leave > first.leave + 4 * HOUR * 1000) break; if (next.arrive > first.arrive + MIN * 1000) { next.later = true; later++; } if (!seen.has(next.key)) seen.set(next.key, next); last = next; }
    return this.best([...seen.values()]);
  }
  /** Those worth offering: none that another beats on every count, none that gets there far later, the best six. */
  best(list) {
    const M = MIN * 1000, beats = (b, a) => b.arrive <= a.arrive + M && b.rides <= a.rides && b.walk <= a.walk + 50 && b.leave >= a.leave && (b.arrive < a.arrive - M || b.rides < a.rides || b.walk + 50 < a.walk || b.leave > a.leave), order = (a, b) => a.arrive - b.arrive || a.rides - b.rides || a.walk - b.walk;
    let out = list.filter((a) => !list.some((b) => b !== a && beats(b, a))).sort(order); if (!out.length) return out; const top = out[0], slack = Math.max(30 * M, (top.arrive - top.leave) / 2), runs = new Map(); out = out.filter((x) => x.later || x.arrive <= top.arrive + slack);
    out = out.filter((x) => { const r = runs.get(x.way) || []; if (r.some((y) => Math.abs(y.leave - x.leave) < 8 * M)) return false; runs.set(x.way, [...r, x]); return true; }); const tag = (x, t) => (x.tags ||= []).push(t), pick = (f) => [...out].sort(f)[0];
    tag(pick(order), 'fastest'); tag(pick((a, b) => a.rides - b.rides || order(a, b)), 'fewest'); tag(pick((a, b) => a.walk - b.walk || order(a, b)), 'walk'); return [...out.filter((x) => x.tags), ...out.filter((x) => !x.tags)].slice(0, 6).sort(order);
  }
  /** The latest you can leave and still be there in time. The later you leave the later you arrive, so halving finds it. */
  by(about, end, now, on) {
    const { late, without, wide, walked } = about, soonest = (t0) => { const f = this.search({ ...wide, t0, day: dayNumber(t0 * 1000), late, without }); return f.length ? Math.min(...f.map((x) => ceil(x.label.t + x.end[0]))) : Infinity; }, foot = walked && end - walked.sec >= now - 30 ? on(end - walked.sec) : null;
    let lo = 0, hi = end; for (const back of [3, 10, 26]) { lo = Math.max(end - back * HOUR, now); if (soonest(lo) <= end) break; if (lo === now || back === 26) return { ways: [], walk: foot, why: lo === now ? 'soon' : 'none' }; }
    while (hi - lo > MIN) { const m = Math.floor((lo + hi) / 2); if (soonest(m) <= end) lo = m; else hi = m; }
    const seen = new Map(); for (const back of [0, 20 * MIN, 50 * MIN]) for (const x of this.leaving(about, Math.max(lo - back, now))) if (x.arrive <= end * 1000 && x.leave >= (now - MIN) * 1000 && !(seen.get(x.way)?.leave >= x.leave)) seen.set(x.way, { ...x, tags: undefined, later: undefined });
    const M = MIN * 1000, all = [...seen.values()], beats = (b, a) => b.leave >= a.leave - M && b.rides <= a.rides && b.walk <= a.walk + 50 && (b.leave > a.leave + M || b.rides < a.rides || b.walk + 50 < a.walk), out = all.filter((a) => !all.some((b) => b !== a && beats(b, a))).sort((a, b) => b.leave - a.leave || a.rides - b.rides).slice(0, 6);
    if (!out.length) return { ways: [], walk: foot, why: 'soon' }; const tag = (x, t) => (x.tags ||= []).push(t), top = out[0]; tag(top, 'latest'); const few = [...out].sort((a, b) => a.rides - b.rides || b.leave - a.leave)[0], less = [...out].sort((a, b) => a.walk - b.walk || b.leave - a.leave)[0]; if (few.rides < top.rides) tag(few, 'fewest'); if (less.walk + 50 < top.walk) tag(less, 'walk');
    return { ways: this.together(out), walk: foot, why: null };
  }
  /** Trips of the same lines, one after another, are one way to go. */
  together(list) { const by = new Map(); for (const x of list) { const w = by.get(x.way); if (w) { w.runs.push(x); w.tags.push(...(x.tags || [])); } else by.set(x.way, { way: x.way, tags: [...(x.tags || [])], runs: [x] }); } for (const w of by.values()) w.runs.sort((a, b) => a.leave - b.leave); return [...by.values()]; }
}
const cell = ([x, y]) => `${Math.floor(x / 0.006)},${Math.floor(y / 0.004)}`;
