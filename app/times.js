// The timetable: who leaves where and when. Exact dates, no "typical weekday". No page and no network in here.
import { dayNumber, dayStart, fromYmd } from './clock.js';

export class Times {
  /** data: the `times` file. from: 'YYYYMMDD', the first day of every calendar. */
  constructor(data, from) {
    this.rides = data.rides; this.stay = data.stay || []; this.change = data.change || []; this.calendars = data.calendars; this.first = fromYmd(from); this.days = data.calendars[0]?.length || 0; this.at = new Map();
    this.runs = data.rides.map((r) => r.runs.flatMap(([shape, calendar, ...starts]) => starts.map((start) => ({ shape, calendar, start }))).sort((a, b) => a.start - b.start));
    this.long = data.rides.map((r) => Math.max(...r.shapes.map((s) => s[s.length - 1])));
    data.rides.forEach((r, n) => r.stops.forEach((s, i) => { let list = this.at.get(s); if (!list) this.at.set(s, (list = [])); list.push(n, i); }));
  }
  runsOn(run, day) { const k = day - this.first; return k >= 0 && k < this.days && this.calendars[run.calendar][k] === '1'; }
  /** false once we are past the last day the timetable covers. */
  covers(ms) { const k = dayNumber(ms) - this.first; return k >= 0 && k < this.days; }

  /** What a bus says on its front when it leaves a stop: {to, via, then: what it says at the end, when that is something else}. */
  sign(ride, i) { const r = this.rides[ride], t = r.turns || []; let k = -1; while (k + 1 < t.length && t[k + 1][0] <= i) k++; const [to, via] = k < 0 ? [r.to, r.via] : [t[k][1], t[k][2]], last = t.length ? t[t.length - 1][1] : r.to; return { to, via, then: last === to ? null : last }; }
  /** When the next trip of a line starts in one direction, up to a week ahead, or null. */
  next(line, dir, after) {
    const today = dayNumber(after); let best = null; for (let day = today - 1; day < today + 8; day++) { const base = dayStart(day); this.rides.forEach((r, n) => { if (r.line !== line || r.dir !== dir) return; for (const run of this.runs[n]) { const at = base + run.start * 1000; if (best != null && at >= best) break; if (at >= after && this.runsOn(run, day)) { best = at; break; } } }); if (best != null && day >= today) return best; } return best;
  }
  /** Everything you can board at these stops from one moment to another, soonest first: [{ride, run, day, i, at}]. off: instead, everything that only lets people off there. */
  leaving(stops, from, until, limit = Infinity, off = false) {
    const out = [], last = dayNumber(until);
    for (const s of stops) { const list = this.at.get(s) || []; for (let q = 0; q < list.length; q += 2) {
      const n = list[q], i = list[q + 1], ride = this.rides[n]; if ((i === ride.stops.length - 1 || ride.noOn.includes(i)) !== off) continue;
      for (let day = dayNumber(from) - 1; day <= last; day++) { const base = dayStart(day); for (const run of this.runs[n]) { const at = base + (run.start + ride.shapes[run.shape][i]) * 1000; if (at >= until) break; if (at >= from && this.runsOn(run, day)) out.push({ ride: n, run, day, i, at }); } }
    } }
    return out.sort((a, b) => a.at - b.at).slice(0, limit);
  }
  /** The moments a run leaves each of its stops. */
  moments({ ride, run, day }) { const base = dayStart(day) + run.start * 1000; return this.rides[ride].shapes[run.shape].map((s) => base + s * 1000); }
  /** Every run on its way at this moment. slack: also those that started this many ms too early or ended too late. */
  going(now, slack = 0) {
    const out = [], today = dayNumber(now);
    for (let day = today - 1; day <= today; day++) { const at = (now - dayStart(day)) / 1000, s = slack / 1000; this.runs.forEach((runs, n) => { for (const run of runs) { if (run.start > at + s) break; const shape = this.rides[n].shapes[run.shape]; if (run.start + shape[shape.length - 1] >= at - s && this.runsOn(run, day)) out.push({ ride: n, run, day }); } }); }
    return out;
  }
}
