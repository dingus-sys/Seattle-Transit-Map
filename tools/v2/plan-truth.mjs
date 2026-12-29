// The new planner's side of tools/planner_vs_gtfs.py, which works the same trips out from the agencies' own files with nothing of ours.
//   PLANNER_RUN=tools/v2/plan-truth.mjs PLANNER_DATES=20261230,20270102,20270103 python3 tools/planner_vs_gtfs.py --feeds <folder with the agencies' zip files> -n 150        (the Python with Pillow)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Plan } from '../../app/plan.js';
import { Times } from '../../app/times.js';
import { Water } from '../../app/water.js';
const at = (n) => new URL('../../' + n, import.meta.url), input = JSON.parse(readFileSync(process.argv[2])), manifest = JSON.parse(readFileSync(at('app/data/manifest.json'))), read = (n) => JSON.parse(readFileSync(at('app/data/' + manifest.files[n].path)));
const { lines } = read('lines'), { stops, places } = read('stops'), times = new Times(read('times'), manifest.from), dir = mkdtempSync(join(tmpdir(), 'truth-'));
execFileSync('python3', ['-c', `import sys; sys.path.insert(0, '.'); from maker.water import water; open(sys.argv[1] + '/w', 'wb').write(water('site/data/water.json'))`, dir], { cwd: at('.') });
const plan = new Plan({ lines, stops, places, times, water: await Water.read(new Uint8Array(readFileSync(dir + '/w'))) }), known = new Set(JSON.parse(readFileSync(at('site/data/routes.json'))).routes.map((r) => r.id)), route = (i) => [lines[i].id, ...lines[i].was].find((x) => known.has(x)) || lines[i].id;
const ids = (i) => [stops[i].id, ...stops[i].was];
const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
process.stdout.write(JSON.stringify(input.queries.map((q) => {
  const [h, m, s] = day.format(q.epochMs).split(':').map(Number), secs = h * 3600 + m * 60 + s, base = q.epochMs - secs * 1000, sec = (t) => Math.round((t - base) / 1000), t0 = performance.now();
  const f = plan.find({ from: [q.orig.lon, q.orig.lat], to: [q.dest.lon, q.dest.lat], at: q.epochMs, by: q.mode === 'arrive', now: input.now }), ms = Math.round(performance.now() - t0);
  const slim = (r) => { const legs = []; let walk = 0; for (const l of r.legs) { if (l.t === 'walk') { walk = l.m; continue; } const ride = times.rides[l.ride]; legs.push({ route: route(l.line), board: stops[ride.stops[l.on]].id, alight: stops[ride.stops[l.off]].id, boards: ids(ride.stops[l.on]), alights: ids(ride.stops[l.off]), dep: sec(l.leave), arr: sec(l.arrive), walk: legs.length ? walk : 0, stayOn: !!l.stay }); walk = 0; } const [a] = r.legs, z = r.legs.at(-1); return { type: 'multi', departSec: sec(r.leave), arrivalSec: sec(r.arrive), walk1: a.t === 'walk' ? a.m : 0, walk2: z.t === 'walk' ? z.m : 0, tags: [], legs }; };
  return { id: q.id, day: '', prev: '', secs, ms, walk: f.walk ? { type: 'walk', departSec: secs, arrivalSec: secs + Math.round((f.walk.arrive - f.walk.leave) / 1000 || f.walk.min * 60), walk1: f.walk.m, walk2: 0, tags: [], legs: [] } : null, options: f.ways.flatMap((w) => w.runs).map(slim), noStopsAt: null, tooSoon: f.why === 'soon' };
})));
