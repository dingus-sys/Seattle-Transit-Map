// What the page says, held against the timetable itself, for every line and many stops at several moments. No browser.
//   node tools/v2/check-facts.mjs
import fs from 'node:fs';
import { Facts } from '../../app/facts.js';
import { Live } from '../../app/live.js';
import { Times } from '../../app/times.js';
import { Ways } from '../../app/ways.js';
const D = new URL('../../app/data/', import.meta.url), m = JSON.parse(fs.readFileSync(new URL('manifest.json', D))), read = (n) => JSON.parse(fs.readFileSync(new URL(m.files[n].path, D)));
const { lines } = read('lines'), { stops, places } = read('stops'), ways = new Ways(read('network'), lines), times = new Times(read('times'), m.from), live = new Live({ lines, stops, ways, times }), facts = new Facts({ lines, stops, places, ways, times, live, feeds: m.feeds });
let good = 0, bad = 0; const ok = (wrong, what) => { wrong.length ? bad++ : good++; console.log(wrong.length ? 'BAD ' : 'ok  ', what, wrong.length ? `${wrong.length}: ${JSON.stringify(wrong.slice(0, 4))}` : ''); };
const day = (n) => new Date(Date.parse(`${m.from.slice(0, 4)}-${m.from.slice(4, 6)}-${m.from.slice(6)}T00:00:00-08:00`) + n * 86400000).toISOString().slice(0, 10), WHEN = [['a weekday morning', day(2), '09:30'], ['a weekday, early', day(3), '06:00'], ['late afternoon', day(2), '17:10'], ['evening', day(2), '21:00'], ['deep night', day(3), '02:30'], ['a Saturday', day(6), '19:30']];
for (const [name, d, clock] of WHEN) {
  const now = Date.parse(`${d}T${clock}:00-08:00`), next = [], often = [], card = [];
  lines.forEach((l, i) => {
    const dirs = [...new Set(ways.all(i).map((w) => w.dir))], f = facts.service(i, null, now), first = Math.min(...dirs.map((x) => times.next(i, x, now) ?? Infinity));
    if (!f.every && Number.isFinite(first) && f.next !== first) next.push([l.id, f.next && Math.round((f.next - first) / 60000)]);
    for (const dir of dirs) { const g = facts.line(i, dir, now), w = ways.all(i).find((x) => x.dir === dir); if (g.every) { const k = Math.max(0, Math.min(Math.floor(w.stops.length / 2), w.stops.length - 2)), trips = new Set(times.leaving([w.stops[k][0]], now, now + 2 * 3600000).filter((x) => times.rides[x.ride].line === i && times.rides[x.ride].dir === dir).map((x) => `${x.ride}|${x.run.start}|${x.day}`)).size; if (trips && g.every < (120 / (trips + 1)) * 0.6) often.push([l.id, dir, g.every, trips]); }
      g.stops.slice(0, -1).forEach((s) => { if (!s.time) return; const can = times.leaving([s.stop], now - 30000, now + 90 * 60000).filter((x) => times.rides[x.ride].line === i && times.rides[x.ride].dir === dir); if (can.length && can[0].at !== s.time.at && Math.abs(can[0].at - s.time.at) > 31000) card.push([l.id, s.name, Math.round((s.time.at - can[0].at) / 60000)]); }); }
  });
  ok(next, `${name}: "next one leaves at" is the next one, whichever way it goes`); ok(often, `${name}: "every N min" is no more often than the trips there are`); ok(card, `${name}: a line's stop list shows buses you can board`);
}
{ const now = Date.parse(`${day(2)}T17:00:00-08:00`), same = []; places.forEach((p, i) => { for (const g of facts.departures(p.stops, now)) if (!g.off && g.to.toLowerCase().replace(/ station$/, '') === p.name.toLowerCase().replace(/ station$/, '')) same.push([lines[g.line].id, g.to]); }); ok(same, 'no bus at a station says it is going to that station'); }
{ // the timetable pages, counted again straight from the file: every line, both ways, four days (one a holiday), at its first stop, its middle and its last
  const raw = read('times'), off = (n) => (Date.parse(`${day(n)}T12:00:00Z`) - Date.parse(`${day(0)}T12:00:00Z`)) / 86400000, wrong = [], order = [], said = [], shown = new Map(); raw.rides.forEach((r) => { const k = `${r.line}|${r.dir}`; if (!shown.has(k)) shown.set(k, []); shown.get(k).push(r); });
  for (const n of [2, 5, 6, 40]) { const now = Date.parse(`${day(2)}T17:00:00-08:00`), base = facts.table(0, {}, now).today; lines.forEach((l, i) => { for (const dir of [...new Set(ways.all(i).map((w) => w.dir))]) { const w = ways.all(i).find((x) => x.dir === dir).stops, ends = facts.ends.get(l.feed); if (ends && day(n).replace(/-/g, '') > ends) continue;
    for (const stop of new Set([w[0][0], w[w.length >> 1][0], w[w.length - 1][0]])) { const f = facts.table(i, { dir, stop, day: base + n - 2 }, now), mine = []; for (const r of shown.get(`${i}|${dir}`) || []) r.stops.forEach((s, k) => { if (s !== stop) return; const end = k === r.stops.length - 1 || r.noOn.includes(k); if (end !== f.off) return; for (const [shape, cal, ...starts] of r.runs) if (raw.calendars[cal][off(n)] === '1') for (const at of starts) mine.push(Math.floor((at + r.shapes[shape][k]) / 60)); });
      const theirs = f.hours.flatMap((h) => h.times.map((t) => t.at)), a = new Set(mine), b = new Set(theirs); if (a.size !== b.size || [...a].some((x) => !b.has(x))) wrong.push([l.id, dir, stops[stop].name, day(n), a.size, b.size]); if (theirs.some((x, k) => k && x < theirs[k - 1])) order.push([l.id, day(n)]);
      for (const o of f.often) { const t = theirs.filter((x) => x >= o.from && x <= o.to), usual = t.slice(1).map((x, k) => x - t[k]).sort((x, y) => x - y)[(t.length - 1) >> 1]; if (t.length > 2 && Math.abs(usual - o.every) > Math.max(2, o.every * 0.34)) said.push([l.id, dir, day(n), o, usual]); } } } }); }
  ok(wrong, 'the timetable pages list every trip in the file and no other'); ok(order, 'and in order'); ok(said, '“every N min” there is the usual wait in those hours');
}
console.log(`\n${good} good, ${bad} bad`); process.exit(bad ? 1 : 0);
