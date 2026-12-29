// One line's whole timetable, for any day and any of its stops. Works out what it says; the words are in say.js.
const MIN = 60, DAY = 1440, middle = (g) => [...g].sort((a, b) => a - b)[Math.floor(g.length / 2)];

/** The six days on which nearly every agency changes what it runs. */
const holiday = (day) => { const d = new Date(day * 86400000), m = d.getUTCMonth() + 1, n = d.getUTCDate(), w = d.getUTCDay(); return (m === 1 && n === 1) || (m === 7 && n === 4) || (m === 12 && n === 25) || (m === 11 && w === 4 && n > 21 && n < 29) || (m === 5 && w === 1 && n > 24) || (m === 9 && w === 1 && n < 8); };
export class Table {
  /** ends: (line) -> the last day its agency's timetable covers, or null. */
  constructor(times, ends = () => null) { this.times = times; this.ends = ends; this.of = new Map(); times.rides.forEach((r, n) => { let list = this.of.get(r.line); if (!list) this.of.set(r.line, (list = [])); list.push(n); }); this.marks = new Map(); }
  /** Every trip of a line on a day: [{ride, run}]. */
  trips(line, day, dir = null) { const { rides, runs } = this.times; return (this.of.get(line) || []).filter((n) => dir == null || rides[n].dir === dir).flatMap((n) => runs[n].filter((run) => this.times.runsOn(run, day)).map((run) => ({ ride: n, run }))); }
  /** A day's trips as one short text: two days with the same one have the same timetable. '' when none run, null outside the days we know. */
  mark(line, day) {
    if (day < this.times.first || day >= this.times.first + this.times.days || day > (this.ends(line) ?? Infinity)) return null; const k = line + '|' + day; if (!this.marks.has(k)) this.marks.set(k, this.trips(line, day).map((t) => `${t.ride}.${t.run.shape}.${t.run.start}`).sort().join()); return this.marks.get(k);
  }
  /** Days of the week it runs, Sunday 0: those on which it runs more often than not in the next five weeks, holidays left out, or in the week before when there are none ahead. null while a day of the week can't be judged: a timetable about to end says nothing about the days after it. */
  weekdays(line, from) {
    const out = []; for (let n = 0; n < 7; n++) { let on = 0, all = 0; for (const w of [0, 1, 2, 3, 4, -1]) { if (w < 0 && all) break; const d = from + n + w * 7, m = holiday(d) ? null : this.mark(line, d); if (m == null) continue; all++; if (m) on++; } if (!all) return null; if (on * 2 > all) out.push(weekday(from + n)); } return out.sort((a, b) => a - b);
  }
  /** What sets a day apart from the same weekday a week before and after: 'none' (it doesn't run), a weekday whose timetable it runs (0 to 6), 'other', or null: nothing. */
  special(line, day) {
    const own = this.mark(line, day); if (own == null) return null; const near = [day - 7, day + 7].map((d) => this.mark(line, d)).filter((m) => m != null), dow = weekday(day); if (!near.length || near.includes(own)) return null;
    if (dow > 0 && dow < 6 && [1, 2, 3, 4, 5].some((w) => { const m = this.mark(line, day - dow + w); return m != null && m !== own; })) for (const w of [0, 6]) for (const d of [day - dow + w, day - dow + w - 7]) { const m = this.mark(line, d); if (m && m === own && weekday(d) === w) return w; }
    const after = [day + 7, day + 14].map((d) => this.mark(line, d)); if (!own) return near.some(Boolean) ? 'none' : null; return near.length > 1 || (after[0] != null && after[0] === after[1] && this.mark(line, day + 1) === this.mark(line, day + 8)) ? 'other' : null;      // different from both weeks beside it, or it alone in its week: not the week before a new timetable
  }
  /** A line's day at one stop: {hours: [{hour, times: [{at: minutes after midnight, note, ride, start}]}], notes: [sign], main: sign, off, spans: [[first, last]], often: [{from, until, every, steady}], round}. hour goes past 23 for trips after midnight. */
  at({ line, dir, stop, day, sign }) {
    const { rides } = this.times, list = []; let boards = false; for (const t of this.trips(line, day, dir)) { const r = rides[t.ride]; r.stops.forEach((s, i) => { if (s !== stop) return; const off = i === r.stops.length - 1 || r.noOn.includes(i); if (!off) boards = true; list.push({ ...t, i, off, at: Math.floor((t.run.start + r.shapes[t.run.shape][i]) / MIN) }); }); }
    const seen = new Set(), mine = list.filter((x) => x.off !== boards).sort((a, b) => a.at - b.at).map((x) => ({ ...x, sign: sign(x.ride, x.i) })).filter((x) => { const k = x.at + '|' + JSON.stringify(x.sign); return !seen.has(k) && seen.add(k); }), count = new Map(), hours = []; for (const x of mine) { x.key = JSON.stringify(x.sign); count.set(x.key, (count.get(x.key) || 0) + 1); }
    const signs = [...count].sort((a, b) => b[1] - a[1]).map((x) => x[0]); for (const x of mine) { const hour = Math.floor(x.at / 60); if (hours.at(-1)?.hour !== hour) hours.push({ hour, times: [] }); hours.at(-1).times.push({ at: x.at, note: signs.indexOf(x.key), ride: x.ride, start: x.run.start }); }
    const all = [...new Set(mine.map((x) => x.at))], spans = apart(all), next = this.times.runs && all.length ? this.first(line, dir, stop, day + 1) : null; return { hours, notes: signs.map((s) => JSON.parse(s)), off: !boards && list.length > 0, spans, often: often(all), round: spans.length === 1 && all.length > 12 && next != null && Math.max(...gaps([...all, next + DAY])) <= 65 && next + DAY - all[0] >= DAY - 65, count: all.length };
  }
  first(line, dir, stop, day) { let best = null; for (const t of this.trips(line, day, dir)) { const r = this.times.rides[t.ride], i = r.stops.indexOf(stop); if (i < 0) continue; const at = Math.floor((t.run.start + r.shapes[t.run.shape][i]) / MIN); if (best == null || at < best) best = at; } return best; }
  /** The line whose number a bus changes to at the end of its trip, while you stay on board: [{line, dir, stop, share: of the day's trips}], the most common first. */
  onward(line, dir, day) {
    if (!this.next) { this.next = new Map(); for (const [a, s, b, t] of this.times.stay) { const k = a + '|' + s; let x = this.next.get(k); if (!x) this.next.set(k, (x = [])); x.push([b, t]); } }
    const all = this.trips(line, day, dir), to = new Map(), { rides } = this.times; for (const t of all) { const on = (this.next.get(t.ride + '|' + t.run.start) || []).find(([b, s]) => this.times.runs[b].some((r) => r.start === s && this.times.runsOn(r, day))); if (!on || rides[on[0]].line === line) continue; const r = rides[on[0]], k = r.line + '|' + r.dir, x = to.get(k) || { line: r.line, dir: r.dir, stop: rides[t.ride].stops.at(-1), n: 0 }; x.n++; to.set(k, x); }
    return [...to.values()].map(({ n, ...x }) => ({ ...x, share: n / all.length })).sort((a, b) => b.share - a.share);
  }
}
const weekday = (day) => (((day + 4) % 7) + 7) % 7;                                                          // day 0 was a Thursday
export { weekday };
const gaps = (t) => t.slice(1).map((x, i) => x - t[i]);
/** The parts of a day it runs in: a pause of two and a half hours, or of an hour and a half when it comes often, ends one. */
function apart(t) { if (!t.length) return []; const g = gaps(t), usual = g.length ? middle(g) : 0, out = [[t[0], t[0]]]; g.forEach((x, i) => { if (x >= 150 || (x >= 90 && x > usual * 3.5)) { if (x < usual * 1.5) out.at(-1)[1] = t[i + 1]; else out.push([t[i + 1], t[i + 1]]); } else out.at(-1)[1] = t[i + 1]; }); return out; }
/** How often it comes through the day, in at most four stretches; nothing when it comes too seldom or too unevenly for that to mean anything. */
export function often(t) {
  const out = []; for (const [a, b] of apart(t)) {
    const mine = t.filter((x) => x >= a && x <= b), g = gaps(mine); if (g.length < 3) continue; let parts = []; mine.slice(0, -1).forEach((x, i) => { const h = Math.floor(x / 60), p = parts.at(-1); if (p && p.h === h) { p.g.push(g[i]); p.until = mine[i + 1]; } else parts.push({ h, from: x, until: mine[i + 1], g: [g[i]] }); });
    const far = (i) => { const x = middle(parts[i].g), y = middle(parts[i + 1].g); return Math.max(x, y) / Math.min(x, y) - Math.min(parts[i].g.length, parts[i + 1].g.length) * 0.0001; };
    const join = (i) => { parts.splice(i, 2, { from: parts[i].from, until: parts[i + 1].until, g: [...parts[i].g, ...parts[i + 1].g] }); };
    for (;;) { if (parts.length < 2) break; let best = 0; for (let i = 1; i < parts.length - 1; i++) if (far(i) < far(best)) best = i; const thin = parts.findIndex((p) => p.g.length < 3); if (far(best) <= 1.34 || parts.length > 4) join(best); else if (thin >= 0) join(thin === 0 ? 0 : thin === parts.length - 1 ? thin - 1 : far(thin - 1) < far(thin) ? thin - 1 : thin); else break; }
    for (const p of parts) { const s = [...p.g].sort((x, y) => x - y), every = middle(s), low = s[Math.floor(s.length * 0.15)], high = s[Math.ceil(s.length * 0.85) - 1]; if (every <= 75) out.push({ from: p.from, until: p.until, every, steady: high - low <= Math.max(2, every * 0.15), to: high }); }
  }
  return out;
}
