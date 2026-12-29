// The new trip search against today's (web/app.js on site/data) on the same trips: who arrives first, how long it takes.
//   node tools/v2/plan-compare.mjs [how many=120] [seed=7]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Plan } from '../../app/plan.js';
import { Times } from '../../app/times.js';
import { Water } from '../../app/water.js';
import { clock } from '../../app/clock.js';
const [many = 120, seed = 7] = process.argv.slice(2).map(Number), manifest = JSON.parse(readFileSync('app/data/manifest.json')), read = (n) => JSON.parse(readFileSync('app/data/' + manifest.files[n].path)), { lines } = read('lines'), { stops, places } = read('stops'), times = new Times(read('times'), manifest.from);
const dir = mkdtempSync(join(tmpdir(), 'plan-')); execFileSync('python3', ['-c', `
import sys, json; sys.path.insert(0, '.')
import base64
from maker.water import dots, water
d = json.load(open('site/data/water.json')); open(sys.argv[1] + '/old', 'wb').write(bytes(1 if v > 127 else 0 for v in dots(base64.b64decode(d['png']), d['w'], d['h']))); open(sys.argv[1] + '/new', 'wb').write(water('site/data/water.json'))`, dir]);
const w = JSON.parse(readFileSync('site/data/water.json')), wet = await Water.read(new Uint8Array(readFileSync(dir + '/new'))), plan = new Plan({ lines, stops, places, times, water: wet });
let r = seed; const rnd = () => ((r = (r * 48271) % 2147483647) / 2147483647), used = stops.map((s, i) => i).filter((i) => times.at.has(i)), DAYS = ['2026-12-30', '2027-01-02', '2027-01-03', '2027-01-01', '2027-01-05'], HOURS = ['05:10', '07:45', '12:20', '16:40', '19:30', '22:50', '00:15'];
const queries = []; while (queries.length < many) { const a = stops[used[Math.floor(rnd() * used.length)]].at, b = stops[used[Math.floor(rnd() * used.length)]].at, km = Math.hypot((a[0] - b[0]) * 75, (a[1] - b[1]) * 111); if (km < 0.8 || km > 32) continue; const off = () => (rnd() - 0.5) * 0.004, k = queries.length; queries.push({ id: k, mode: k % 4 === 3 ? 'arrive' : 'leave', orig: { lat: a[1] + off(), lon: a[0] + off() }, dest: { lat: b[1] + off(), lon: b[0] + off() }, epochMs: Date.parse(`${DAYS[k % 5]}T${HOURS[k % 7]}:00-08:00`) }); }
const now = Date.parse('2026-12-29T12:00:00-08:00'); writeFileSync(dir + '/q.json', JSON.stringify({ water: { z: w.z, x0: w.x0, y0: w.y0, px: w.px, w: w.w, h: w.h }, now, queries })); const old = JSON.parse(execFileSync('node', ['tools/planner_vs_gtfs_run.js', dir + '/q.json', dir + '/old'], { maxBuffer: 1e9 }));
let same = 0, better = 0, worse = 0; const took = [], took0 = old.map((o) => o.ms).sort((a, b) => a - b), bad = [];
for (const q of queries) {
  const t = performance.now(), by = q.mode === 'arrive', n = plan.find({ from: [q.orig.lon, q.orig.lat], to: [q.dest.lon, q.dest.lat], at: q.epochMs, by, now }); took.push(performance.now() - t); const o = old[q.id], base = q.epochMs - o.secs * 1000, all = n.ways.flatMap((x) => x.runs), was = o.options.map((x) => ({ leave: base + x.departSec * 1000, arrive: base + x.arrivalSec * 1000, x }));
  const pick = (l) => (by ? Math.max(-Infinity, ...l.map((x) => x.leave)) : Math.min(Infinity, ...l.map((x) => x.arrive))), a = pick(all), b = pick(was), d = a === b ? 0 : by ? (b - a) / 60000 : (a - b) / 60000;
  if (Math.abs(d) <= 1.5) same++; else if (d < 0) better++; else { worse++; bad.push([d, q, all, was]); }
}
took.sort((a, b) => a - b); const p = (l, f) => l[Math.floor(l.length * f)].toFixed(0);
console.log(`${many} trips: the same ${same}, new one better ${better}, worse ${worse}. New: ${p(took, 0.5)} ms in the middle, ${p(took, 0.95)} ms at 95%, ${took.at(-1).toFixed(0)} at most. Today's: ${p(took0, 0.5)}, ${p(took0, 0.95)}, ${p(took0, 0.999)}`);
for (const [d, q, all, was] of bad.sort((a, b) => b[0] - a[0]).slice(0, 8)) { console.log(`\n${d === Infinity ? 'nothing found' : d.toFixed(0) + ' min worse'}: ${q.mode} ${new Date(q.epochMs).toISOString()} ${q.orig.lat.toFixed(4)},${q.orig.lon.toFixed(4)} to ${q.dest.lat.toFixed(4)},${q.dest.lon.toFixed(4)}`); console.log('  old', was.slice(0, 2).map((x) => `${clock(x.leave)}-${clock(x.arrive)} ${x.x.legs.map((l) => `${l.route} ${l.board}>${l.alight} ${l.dep}`).join(' + ')}`).join('\n      ')); console.log('  new', all.slice(0, 2).map((x) => `${clock(x.leave)}-${clock(x.arrive)} ${x.legs.map((l) => (l.t === 'walk' ? `walk ${l.m}` : `${lines[l.line].id} ${stops[times.rides[l.ride].stops[l.on]].id}>${stops[times.rides[l.ride].stops[l.off]].id}`)).join(' + ')}`).join('\n      ')); }
