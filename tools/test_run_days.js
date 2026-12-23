// The days a route is said to run are the days its timetable has trips (Island Transit 4 runs Sundays, and
// said "Mon–Fri only"), and a ferry notice for a Friday isn't tied to the Friday Harbor boats.
// Usage: node tools/test_run_days.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
const cut = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); if (i < 0 || j < 0) throw new Error('not found: ' + from); return src.slice(i, j); };
const results = [];
const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
const { routes: ROUTES } = JSON.parse(fs.readFileSync(path.join(root, 'site/data/routes.json'), 'utf8'));

const { runDays } = new Function(cut('const isEveryday = ', '// is the notice in force this moment?') + '; return { runDays };')();
const route = (...n) => ({ cat: 'bus', sched: Object.fromEntries(['weekday', 'saturday', 'sunday'].map((d, i) => [d, n[i] ? { trips: n[i], mid_n: n[i] > 5 ? 3 : 0 } : null])) });
for (const [trips, want] of [[[30, 30, 30], /Every day/], [[30, 0, 0], /^Mon–Fri only/], [[4, 4, 0], /^Mon–Sat/], [[0, 0, 10], /^Sunday only/],
  [[0, 20, 20], /^Weekends only/], [[0, 46, 0], /^Saturday only/], [[6, 0, 3], /^No Saturday/], [[20, 3, 2], /^7 days · Part-time/]]) {
  const got = runDays(route(...trips));
  check(`${trips.join('/')} trips on a weekday/Saturday/Sunday`, got && want.test(got.pill), got && got.pill);
}
check('no day of service in the timetable says nothing', runDays(route(0, 0, 0)) === null);
const wrong = ROUTES.filter((r) => {
  const on = ['weekday', 'saturday', 'sunday'].map((d) => (r.sched?.[d]?.trips || 0) > 0), d = runDays(r);
  if (!on.some(Boolean)) return d !== null;
  return (/Mon–Fri/.test(d.pill) && (on[1] || on[2])) || (/^Mon–Sat/.test(d.pill) && on[2]) || (/^7 days/.test(d.pill) && !on.every(Boolean));
});
check(`every route's label fits its timetable`, !wrong.length, `${ROUTES.length} routes${wrong.length ? ': ' + wrong.slice(0, 8).map((r) => r.id).join(', ') : ''}`);

const island = new Function('ROUTES', cut('function wsfIslandRoutes(', '// Feed text (WSF bulletins') + '; return wsfIslandRoutes;')(ROUTES);
const harbor = (h) => island(h).some((id) => id.includes('friday'));
for (const h of ['Friday sailings on Dec 25', 'All Routes, Friday, Jan 1 holiday schedule', 'Ed/King Friday service']) check(`"${h}" is not about Friday Harbor`, !harbor(h));
for (const h of ['Friday Harbor', 'Anacortes/Friday Harbor', 'Lopez/Friday', 'Ana/SJs']) check(`"${h}" is`, harbor(h));
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
