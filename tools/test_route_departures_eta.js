// Automated test suite for Route Departures and Live ETA (Transit App UI pattern)
const fs = require('fs');
const assert = require('assert');

console.log('=== TEST SUITE: Route Departures & Live ETA ===');

const appJs = fs.readFileSync('web/app.js', 'utf8');
const appCss = fs.readFileSync('web/app.css', 'utf8');
const sched = JSON.parse(fs.readFileSync('site/data/schedule.json'));
for (const p of sched.patterns) if (p.b != null) { const b = sched.patterns[p.b]; p.c = b.c; p.d = b.d; p.s = b.s; if (p.tp === undefined && b.tp !== undefined) p.tp = b.tp; } // shared-path patterns

const routesData = JSON.parse(fs.readFileSync('site/data/routes.json'));
const stopsData = JSON.parse(fs.readFileSync('site/data/stops.json'));

// 1. Verify CSS styles for Route Departures Card
assert(appCss.includes('.route-departures-card'), 'app.css must define .route-departures-card');
assert(appCss.includes('.rd-card-body'), 'app.css must define .rd-card-body');
assert(appCss.includes('.rd-hero-eta'), 'app.css must define .rd-hero-eta');
assert(appCss.includes('.rd-dep-row'), 'app.css must define .rd-dep-row');
assert(appCss.includes('.stop-row-btn.is-active'), 'app.css must define .stop-row-btn.is-active');
assert(appCss.includes('.stop-active-badge'), 'app.css must define .stop-active-badge');
console.log('PASS 1: CSS definitions for Route Departures Card and stop selection present');

// 2. Verify JS components and handlers in app.js
assert(appJs.includes('function getRouteDeparturesForStop('), 'app.js must define getRouteDeparturesForStop');
assert(appJs.includes('function routeDeparturesCardHTML('), 'app.js must define routeDeparturesCardHTML');
assert(appJs.includes('function handleRouteStopClick('), 'app.js must define handleRouteStopClick');
assert(appJs.includes('function refreshRouteDeparturesCard('), 'app.js must define refreshRouteDeparturesCard');
assert(appJs.includes('id="rdChangeStopBtn"') && appJs.includes('id="rdAllDepsBtn"'), 'app.js must include Change stop and All departures actions inside the route departures card');
assert(appJs.includes('class="route-schedule-details"'), 'app.js must include collapsible Service pattern and timetable details');
assert(appJs.includes('id="routeDepsCardSlot"'), 'app.js must include routeDepsCardSlot in showRoute');
console.log('PASS 2: JavaScript departure functions and UI slots present in app.js');

// 3. Verify Map Click Delegation in app.js
assert(appJs.includes('if (selected && selected.type === "route" && typeof handleRouteStopClick === "function" && handleRouteStopClick(onStation[0].properties.id)) return;'),
  'Station map clicks while in route view must delegate to handleRouteStopClick');
assert(appJs.includes('if (selected && selected.type === "route" && typeof handleRouteStopClick === "function" && handleRouteStopClick(f.properties.id))'),
  'Stop map clicks while in route view must delegate to handleRouteStopClick');
console.log('PASS 3: Map stop/station click delegation to active route stop verified');

// 4. Test Departure Calculation Engine for Route 255 at kcm-9575
const stopIndex = {};
for (const s of stopsData.stops) {
  stopIndex[s.id] = { ...s, key: s.id };
  for (const a of s.alias || []) stopIndex[a] = stopIndex[s.id];
}
for (const s of stopsData.stations) {
  stopIndex[s.id] = { ...s, key: s.id };
  for (const sid of s.stops || []) if (!stopIndex[sid]) stopIndex[sid] = { ...s, key: s.id };
}

const DEP = new Map();
sched.patterns.forEach((p, pi) => {
  (p.s || []).forEach((sid, i) => {
    const st = stopIndex[sid], k = st ? st.key : sid;
    if (!DEP.has(k)) DEP.set(k, []);
    DEP.get(k).push([pi, i]);
  });
});

const byPat = {};
for (const [day, trips] of Object.entries(sched.days)) {
  const m = new Map();
  for (const [pi, s0, du] of trips) {
    if (!m.has(pi)) m.set(pi, []);
    m.get(pi).push([s0, du]);
  }
  byPat[day] = m;
}

const r255 = routesData.routes.find((x) => x.id === 'metro-255');
assert(r255, 'Route metro-255 exists');
const pat = r255.patterns[0];
const stopId = 'kcm-9575'; // NE Campus Pkwy & University Way NE - Bay 2
const st = stopIndex[stopId];
assert(st, 'Stop kcm-9575 exists');

// Simulate departures at 2:26 PM (nowSecs = 51960)
const nowSecs = 51960;
const schedMatches = [];
for (const [pi, i] of DEP.get(st.key) || []) {
  const p = sched.patterns[pi];
  if (!p || !p.f || i >= p.f.length - 1) continue;
  const rObj = routesData.routes[p.r];
  if (!rObj || (rObj.id !== r255.id && rObj.label !== r255.label)) continue;
  for (const [s0, du] of (byPat['weekday'] && byPat['weekday'].get(pi)) || []) {
    const t = s0 + p.f[i] * du - nowSecs;
    if (t < -20 || t > 7200) continue;
    schedMatches.push({ t, waitMin: Math.round(t / 60) });
  }
}
schedMatches.sort((a, b) => a.t - b.t);

assert(schedMatches.length > 0, 'Must produce departures for Route 255 at kcm-9575');
assert(schedMatches[0].waitMin >= 0 && schedMatches[0].waitMin <= 20, 'Soonest departure within 20 min');
console.log('PASS 4: Schedule departure engine produced', schedMatches.length, 'departures. Next in', schedMatches[0].waitMin, 'min');

// 5. Test Link Light Rail 1 Line departures at Westlake
const r1Line = routesData.routes.find((x) => x.id === 'sound-transit-1-line');
assert(r1Line, '1 Line exists');
const westlakePat = r1Line.patterns[0];
const firstStop = westlakePat.stops[0];
const westlakeSt = stopIndex[firstStop] || { key: firstStop, id: firstStop };
const line1Matches = [];
for (const [pi, i] of DEP.get(westlakeSt.key) || []) {
  const p = sched.patterns[pi];
  if (!p || !p.f || i >= p.f.length - 1) continue;
  const rObj = routesData.routes[p.r];
  if (!rObj || (rObj.id !== r1Line.id && rObj.label !== r1Line.label)) continue;
  for (const [s0, du] of (byPat['weekday'] && byPat['weekday'].get(pi)) || []) {
    const t = s0 + p.f[i] * du - nowSecs;
    if (t < -20 || t > 7200) continue;
    line1Matches.push({ t, waitMin: Math.round(t / 60) });
  }
}
line1Matches.sort((a, b) => a.t - b.t);
assert(line1Matches.length > 0, 'Must produce departures for 1 Line');
console.log('PASS 5: 1 Line produced', line1Matches.length, 'departures. Next in', line1Matches[0].waitMin, 'min');

// 6. Verify exact GTFS timepoints vs estimated intermediate stops on Saturday Route 545, E Line, and 101
const tpCode = appJs.slice(appJs.indexOf('  const isPatTimepoint = '), appJs.indexOf('  function stopDirectionLastClock('));
const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
const { isPatTimepoint, exactSchedSec, schedInstant } = new Function('CLOCK', `${tpCode}; return { isPatTimepoint, exactSchedSec, schedInstant };`)(CLOCK);

function satDepsAt(routeId, stopId, nowSecs = 67620) {
  const baseDate = new Date('2026-12-12T18:47:00-08:00');
  const at = { secs: nowSecs, day: 'saturday', prev: 'weekday', date: baseDate };
  const rObj = routesData.routes.find((x) => x.id === routeId);
  assert(rObj, `${routeId} exists`);
  const st = stopIndex[stopId];
  assert(st, `${stopId} exists`);
  const out = [];
  for (const [pi, i] of DEP.get(st.key) || []) {
    const p = sched.patterns[pi];
    if (!p || !p.f || i >= p.f.length - 1 || (p.nb && p.nb.includes(i))) continue;
    if (routesData.routes[p.r]?.id !== rObj.id) continue;
    const isTp = isPatTimepoint(p, i);
    for (const [s0, du] of (byPat['saturday'] && byPat['saturday'].get(pi)) || []) {
      const absSec = exactSchedSec(p, i, s0, du, 0);
      const t = absSec - nowSecs;
      if (t >= -20 && t <= 7200) {
        out.push({ t, absSec, isTp, clock: CLOCK.format(schedInstant(at, absSec)).replace(/\u202f|\u00a0/g, ' ') });
      }
    }
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

const pike545 = satDepsAt('sound-transit-545', 'kcm-700', 18 * 3600 + 47 * 60);
assert(pike545.length >= 3 && pike545.every((d) => d.isTp), '545 at 4th & Pike is a strict timepoint');
const pikeClocks = pike545.slice(0, 3).map((d) => d.clock);
assert.deepStrictEqual(pikeClocks, ['6:55 PM', '7:25 PM', '7:56 PM'], `Expected 545 Sat @ 4th & Pike exact timepoints, got ${pikeClocks}`);
console.log('PASS 6a: Route 545 Saturday @ 4th & Pike exact timepoints:', pikeClocks.join(', '));

const rb545 = satDepsAt('sound-transit-545', 'kcm-21765', 18 * 3600 + 47 * 60);
const rbClocks = rb545.slice(0, 3).map((d) => d.clock);
assert.deepStrictEqual(rbClocks, ['6:47 PM', '7:17 PM', '7:48 PM'], `Expected 545 Sat @ Royal Brougham exact timepoints, got ${rbClocks}`);
const mid545 = satDepsAt('sound-transit-545', 'kcm-640', 18 * 3600 + 47 * 60);
assert(mid545.length > 0 && mid545.every((d) => !d.isTp), '545 intermediate stop kcm-640 is flagged as estimated (not timepoint)');
console.log('PASS 6b: Route 545 Saturday @ Royal Brougham:', rbClocks.join(', '), '& intermediate stop kcm-640 estimated=', !mid545[0].isTp);

const eLineSat = satDepsAt('metro-e-line', 'kcm-575', 18 * 3600 + 47 * 60);
assert(eLineSat.length >= 3 && eLineSat.every((d) => d.isTp), `E Line at kcm-575 must resolve exact Saturday timepoints`);
const r101Sat = satDepsAt('metro-101', 'kcm-390', 18 * 3600 + 47 * 60);
assert(r101Sat.length >= 1 && r101Sat.every((d) => d.isTp), `Route 101 at transfer hub kcm-390 must resolve exact Saturday timepoints`);
const r101Mid = satDepsAt('metro-101', 'kcm-99271', 18 * 3600 + 47 * 60);
assert(r101Mid.length >= 1 && r101Mid.every((d) => !d.isTp), `Route 101 intermediate stop kcm-99271 must be marked estimated`);
console.log('PASS 7: E Line @ kcm-575 and Route 101 @ kcm-390 (tp) / kcm-99271 (est) Saturday departures verified');


console.log('\nALL ROUTE DEPARTURES & LIVE ETA CHECKS PASSED!');
