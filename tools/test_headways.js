// "Every N min" on a date with its own timetable (Christmas, New Year's Day) is worked out in the page.
// On ordinary days the same sum must give the headways the pipeline publishes, for every route.
// No browser: node tools/test_headways.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), read = (f) => JSON.parse(fs.readFileSync(path.join(root, 'site/data', f), 'utf8'));
const src = fs.readFileSync(process.env.APP_JS || path.join(root, 'web/app.js'), 'utf8');
const m = src.match(/\n  function periodDepartures\([\s\S]*?\n  }\n/);
if (!m) { console.log('FAIL: app.js has no periodDepartures'); process.exit(1); }
const SCHED = read('schedule.json'), lines = read('network.json').lines;
for (const p of SCHED.patterns) if (!p.s) p.s = SCHED.patterns[p.b].s;
const count = new Function('SCHED', `${m[0]} return periodDepartures;`)(SCHED);
const results = [];
const check = (what, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${what} ${info}`); };

let n = 0, right = 0;
const off = [];
for (const day of ['weekday', 'saturday', 'sunday']) {
  const by = new Map();
  for (const t of SCHED.days[day]) { const r = SCHED.patterns[t[0]].r; if (!by.has(r)) by.set(r, []); by.get(r).push(t); }
  for (const r of read('routes.json').routes) {
    const trips = by.get(lines.indexOf(r.id)), s = r.sched && r.sched[day];
    if (!trips || !s) continue;
    for (const [k, h0, h1] of [['am', 6, 9], ['mid', 9, 15], ['pm', 15, 18], ['eve', 18, 22]]) {
      if (!s[k] || s[k + '_n'] < 3) continue;
      const c = count(trips, h0, h1), every = c ? Math.round((h1 - h0) * 60 / c) : 0;
      n++;
      if (Math.abs(every - s[k]) <= Math.max(1, 0.15 * s[k])) right++; else off.push(`${r.id} ${day} ${k} ${every} for ${s[k]}`);
    }
  }
}
check('ordinary days: the published headways', n > 2000 && right / n >= 0.99, `${right} of ${n}; ${off.slice(0, 5).join(', ')}`);

// both ways leave at the same minute, every half hour, and share the stop at the middle and an end loop
SCHED.patterns = [{ s: ['a', 'b', 'mid', 'c', 'd', 'x', 'y'] }, { s: ['x', 'y', 'd2', 'c2', 'mid', 'b2', 'a2'] }];
const trips = []; for (let h = 9; h < 15; h += 0.5) trips.push([0, h * 3600, 1], [1, h * 3600, 1]);
check('both ways every 30 min is every 30 min', count(trips, 9, 15) === 12, String(count(trips, 9, 15)));
check('one way only', count(trips.filter((t) => t[0] === 0), 9, 15) === 12);
check('nothing in the period', count(trips, 18, 22) === 0);
const good = results.filter(Boolean).length;
console.log(`${good}/${results.length} passed`);
process.exit(good === results.length ? 0 : 1);
