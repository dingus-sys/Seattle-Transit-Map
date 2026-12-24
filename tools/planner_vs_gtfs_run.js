// The map's side of tools/planner_vs_gtfs.py: runs the real planTransitTrip / planArriveBy from web/app.js
// on site/data, without a browser.  node tools/planner_vs_gtfs_run.js queries.json water.bin > answers.json
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const readJSON = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const app = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
const cut = (a, b) => {
  const i = app.indexOf(a), j = app.indexOf(b, i + 1);
  if (i < 0 || j < 0) throw new Error('web/app.js changed: no block ' + a);
  return app.slice(i, j);
};
const blocks = [
  cut('  function poiIconSVG(', '  function poiKindFromBadge('),
  cut('  const depTimeSummary = ', '  const routeTitle = '),
  cut('  const isPatTimepoint = ', '  function stopDirectionLastClock('),
  cut('  const PT_FMT = ', '  function pacificNow()'),           // schedDayKey, pacificAt
  cut('  const WATER_WALK_MAX_M', '  let schedPromise = null;').replace(/function loadWater\(\)[\s\S]*?(?=  function isWater)/, ''),
  cut('  function buildDepIndex()', '  const isPatTimepoint = '),
  cut('let plannerStopsCache = null;', '  function renderTripOnMap('),
].join('\n');

const ROUTES = readJSON('site/data/routes.json').routes;
const STOPS = readJSON('site/data/stops.json');
const NET = readJSON('site/data/network.json');
const SCHED = readJSON('site/data/schedule.json');
for (const p of SCHED.patterns) if (p.b != null) { const b = SCHED.patterns[p.b]; p.c = b.c; p.d = b.d; p.s = b.s; if (p.tp === undefined && b.tp !== undefined) p.tp = b.tp; }
const RBY = Object.fromEntries(ROUTES.map((r) => [r.id, r]));
const LINEIDX = Object.fromEntries(NET.lines.map((id, i) => [id, i]));
const stopIndex = {};
for (const s of STOPS.stops) { stopIndex[s.id] = { ...s, kind: 'stop', key: s.id }; for (const a of s.alias || []) stopIndex[a] = stopIndex[s.id]; }
for (const s of STOPS.stations) { stopIndex[s.id] = { ...s, key: s.id }; for (const sid of s.stops) if (!stopIndex[sid]) stopIndex[sid] = { ...s, key: s.id }; }

const [queryFile, waterFile] = process.argv.slice(2);
const input = JSON.parse(fs.readFileSync(queryFile, 'utf8'));
const W = input.water, mask = fs.readFileSync(waterFile);
// "now" is fixed before every query date, so Arrive by never calls a departure past and runs repeat
class FixedDate extends Date { static now() { return input.now; } }
const placeName = (sid) => ((stopIndex[sid] && stopIndex[sid].name) || '').replace(/\s*[-–]\s*Bay\s*\w+$/i, '').replace(/\s+Bay\s+\w+$/i, '');
const patternDest = (p) => (p && (p.h || placeName(p.s[p.s.length - 1]))) || '';

const planner = new Function('SCHED_', 'ROUTES', 'RBY', 'LINEIDX', 'STOPS', 'NET', 'stopIndex', 'Date', 'WATER_', 'patternDest', 'placeName', `
  const SCHED = SCHED_;
  const alerts = { byRoute: new Map() }; // no notices: the timetable alone is compared
  let DEP = null, map = null, selected = null, netDim = 1;
  const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
  const pacificNow = () => { throw new Error('every query carries its time'); };
  const toM = () => [0, 0], cumLen = () => [], stopIdsOf = (s) => [s.id, ...(s.stops || [])], liveDepartures = () => [];
  let WATER = WATER_;
  function setNetDim() {} function focusOff() {} function highlightDartArea() {}
  ${blocks}
  buildDepIndex();
  return { planTransitTrip, planArriveBy, pacificAt };
`)(SCHED, ROUTES, RBY, LINEIDX, STOPS, NET, stopIndex, FixedDate, { ...W, m: mask }, patternDest, placeName);

// which positions of the pattern a leg boards and leaves at
function sids(leg) {
  const p = leg.schedTrip.pattern, n = leg.numStops;
  for (let b = 0; b + n < p.s.length; b++) {
    if (stopIndex[p.s[b]] === leg.boardStop && stopIndex[p.s[b + n]] === leg.alightStop
      && JSON.stringify(p.s.slice(b + 1, b + n)) === JSON.stringify(leg.intermediateStopIds)) return [p.s[b], p.s[b + n]];
  }
  return [leg.boardStop.id, leg.alightStop.id];
}
function legsOf(it) {
  if (it.type === 'walk') return [];
  const raw = it.type === 'multi' ? it.legs : it.type === 'direct'
    ? [{ route: it.route, boardStop: it.boardStop, alightStop: it.alightStop, schedTrip: it.schedTrip, numStops: it.numStops, intermediateStopIds: it.intermediateStopIds }]
    : [{ route: it.r1, boardStop: it.boardStop, alightStop: it.transferStop1, schedTrip: it.schedTrip1, numStops: it.numStops1, intermediateStopIds: it.intermediateStops1 },
      { route: it.r2, boardStop: it.transferStop2, alightStop: it.alightStop, schedTrip: it.schedTrip2, numStops: it.numStops2, intermediateStopIds: it.intermediateStops2,
        stayOn: it.stayOn, transferWalkDist: it.transferWalkDist }];
  return raw.map((l) => { const [board, alight] = sids(l); return { route: l.route.id, board, alight, dep: l.schedTrip.depSec, arr: l.schedTrip.arrSec, walk: l.transferWalkDist || 0, stayOn: !!l.stayOn }; });
}
const slim = (it) => ({ type: it.type, departSec: it.departSec, arrivalSec: it.arrivalSec, walk1: it.walk1Dist || 0, walk2: it.walk2Dist || 0, tags: it.tags, legs: legsOf(it) });

const out = input.queries.map((q) => {
  const at = planner.pacificAt(new FixedDate(q.epochMs));
  const t = Date.now();
  const plan = q.mode === 'arrive' ? planner.planArriveBy(q.orig, q.dest, at) : planner.planTransitTrip(q.orig, q.dest, at);
  return { id: q.id, day: at.day, prev: at.prev, secs: at.secs, ms: Date.now() - t, walk: plan.directWalk ? slim(plan.directWalk) : null,
    options: (plan.options || []).map(slim), noStopsAt: plan.noStopsAt || null, tooSoon: !!plan.tooSoon };
});
process.stdout.write(JSON.stringify(out));
