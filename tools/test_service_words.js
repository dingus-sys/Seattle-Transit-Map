// Route-card wording. No browser: node tools/test_service_words.js
// Exact words are checked on real timetables frozen in service_words_fixture.json: agencies change their hours, and
// a build carries no date before its own (Christmas left the data on Dec 27 and failed the publish). The rules those
// words follow are checked on every route of the current data too.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
const read = (f) => JSON.parse(fs.readFileSync(path.join(root, 'site/data', f), 'utf8'));
const src = fs.readFileSync(process.env.APP_JS || path.join(root, 'web/app.js'), 'utf8');
const cut = (from, to) => {
  const i = src.indexOf(from), j = src.indexOf(to, i);
  assert.ok(i >= 0 && j > i, from);
  return src.slice(i, j);
};
const { routes: ROUTES, meta: META } = read('routes.json');
const lineIndex = (routes) => Object.fromEntries(routes.map((r, i) => [r.id, i]));
const unpack = (sched) => {
  for (const p of sched.patterns) {
    if (p.b == null) continue;
    p.s = sched.patterns[p.b].s;
    if (p.tp === undefined) p.tp = sched.patterns[p.b].tp;
  }
  return Object.assign(sched, { byPat: {} });
};
const SCHED = unpack(read('schedule.json'));
const FROZEN = JSON.parse(fs.readFileSync(path.join(__dirname, 'service_words_fixture.json'), 'utf8'));
unpack(FROZEN.schedule);

const hasDetails = src.includes('  function routeScheduleHTML(');
const load = new Function('SCHED', 'ROUTES', 'LINEIDX', 'META', 'Date', `
  const poiIconSVG = () => "", isRouteSuspended = () => false, CAT_NAME = {}, dayLabel = () => "";
  ${cut('  const esc = ', '\n')}
  ${cut('  const nWord = ', '\n')}
  ${cut('  const CLOCK = ', '\n')}
  ${cut('  const isEveryday = ', '  // is the notice in force')}
  ${cut('  const PT_FMT = ', '  // ---- where the water')}
  ${cut('  function planNextDay(', '  // Turn a RAPTOR journey')}
  ${cut('  function periodDepartures(', '  const routeTitle = ')}
  ${cut(hasDetails ? '  const serviceDays = ' : '  function isLateNightSpan(', '  const SPECIAL_FILTERS = ')}
  ${cut('  const isPatTimepoint = ', '  const schedInstant = ')}
  ${cut('  const fmtH = ', '\n')}
  ${cut('  function getPugetSoundNow(', '  const dayLabel = ')}
  ${cut('    function routeServiceDesc(', '    let moveRaf = ')}
  ${hasDetails ? cut('  function routeScheduleHTML(', '  function showRoute(r') : `function routeScheduleHTML(r) {
    ${cut('  function showRoute(r) {', '    const tileFreqLabel = ').split('\n').slice(1).join('\n')}
    return '<span class="v">' + (freq.endsWith('<small> min</small>') ? 'Every ' : '') + freq
      + '</span><span class="v sm">' + span + '</span>';
  }`}
  return { routeBadgesHTML, scheduleTable, routeServiceDesc, routeScheduleHTML };
`);
let now;
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
}
const atNoon = (ymd) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}T12:00:00-08:00`;
const word = (html, rx) => (html.match(rx)?.[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const headway = (html) => word(html, /class="freq-pill headway"[^>]*>(.*?)<\/span>/);
const hours = (html) => word(html, /class="freq-pill span"[^>]*>(.*?)<\/span>/);
const hover = (html) => word(html, /class="tt-cat">(.*?)<\/span>/);
const todayMarks = (html) => [html.includes('sched-today-pill'), word(html, /class="sched-now-val">(.*?)<\/span>/)];

const app = load(SCHED, ROUTES, lineIndex(ROUTES), META, FixedDate);
if (process.argv.includes('--snapshot')) {
  const dates = process.argv.slice(process.argv.indexOf('--snapshot') + 1);
  const snapshot = ROUTES.map((r) => {
    const sample = (dates.length ? dates : Object.values(SCHED.dates)).map((d) => {
      now = atNoon(d);
      const badges = app.routeBadgesHTML(r), details = app.routeScheduleHTML(r);
      return {
        hours: [hours(badges), word(details, /class="v sm">(.*?)<\/span>/), word(app.scheduleTable(r), /First \/ last<\/th>(.*?)<\/tr>/)],
        frequency: [headway(badges), word(details, /class="v">(.*?)<\/span>/)],
        hover: hover(app.routeServiceDesc(r)),
      };
    });
    now = atNoon('20261225');
    return { id: r.id, sample, today: todayMarks(app.scheduleTable(r)) };
  });
  console.log(JSON.stringify(snapshot));
  process.exit(0);
}

const test = (name, fn) => { fn(); console.log('PASS ' + name); };
const frozen = load(FROZEN.schedule, FROZEN.routes, lineIndex(FROZEN.routes), META, FixedDate);
const real = (id, day) => {
  now = atNoon(FROZEN.schedule.dates[day] || day);
  const route = FROZEN.routes.find((r) => r.id === id);
  assert.ok(route, id);
  return {
    badges: frozen.routeBadgesHTML(route),
    desc: hover(frozen.routeServiceDesc(route)),
    table: frozen.scheduleTable(route),
    tiles: frozen.routeScheduleHTML(route),
  };
};

test('Sound Transit 547 shows its one stretch overnight in the badge, tile and First / last row', () => {
  const { badges, table, tiles } = real('sound-transit-547', 'weekday');
  const windows = 'Midnight – 5:20 AM';
  assert.equal(hours(badges), windows);
  assert.equal(word(tiles, /class="v sm">(.*?)<\/span>/), windows);
  assert.match(table, /First \/ last<\/th><td class=\"sched-windows\"><span>Midnight\s– 5:20\sAM<\/span><\/td>/);
});
test('Sound Transit 547 uses the adjacent weekday, weekend and holiday timetables', () => {
  for (const [date, expected] of [
    ['20261227', 'Midnight – 6:20 AM and 11:30 PM – 5:20 AM'],
    ['20261226', '11:30 PM – 5:20 AM and midnight – 6:20 AM'],
    ['20261224', 'Midnight – 5:20 AM and midnight – 6:20 AM'],
    ['20261225', 'Midnight – 6:20 AM and 11:30 PM – 5:20 AM'],
  ]) {
    const { badges, tiles, table } = real('sound-transit-547', date);
    assert.equal(hours(badges), expected, date);
    assert.equal(word(tiles, /class="v sm">(.*?)<\/span>/), expected, date);
    assert.match(table, /11:30\sPM\s– 5:20\sAM/);
  }
});
test('RapidRide E keeps 24 hours and the crescent icon', () => {
  const { badges, table } = real('metro-e-line', 'weekday');
  assert.equal(hours(badges), '24 hours · Night Owl');
  assert.match(badges, /M6 \.278a\.768/);
  assert.match(table, /First \/ last<\/th><td>24 hours<\/td>/);
});
test('Monorail Today and NOW appear on a sample weekday and disappear on Christmas', () => {
  assert.deepEqual(todayMarks(real('monorail-monorail', 'weekday').table), [true, '10 min']);
  const { table } = real('monorail-monorail', '20261225');
  assert.deepEqual(todayMarks(table), [false, '']);
  assert.match(table, /No service today/);
});
test('Route 65, with over two hours between buses before morning, is not called 24 hours', () => {
  for (const day of ['weekday', 'saturday', 'sunday']) assert.doesNotMatch(real('metro-65', day).badges, /24 hours/);
});
test('Clallam 40 has one Saturday trip and weekday trips outside rush hour', () => {
  assert.equal(headway(real('clallam-40', 'saturday').badges), '1 trip a day');
  assert.equal(headway(real('clallam-40', 'weekday').badges), '3 trips (Weekday)');
});
test('WTA 190 Saturday has an average 20-minute midday headway', () => {
  assert.equal(real('wta-190', 'saturday').desc, 'Frequent bus · About every 20 min midday');
});

const sec = (h, m = 0) => h * 3600 + m * 60;
const trip = (h, m = 0, pi = 0) => [pi, sec(h, m), sec(0, 10)];
function fixture(trips, row, options = {}) {
  const cat = options.cat || 'peak', r = { id: 'fixture', cat, sched: { weekday: row, saturday: row } };
  const f = load({
    patterns: [{ r: 0, s: ['a', 'b'], f: [0, 1] }, { r: 0, s: ['b', 'a'], f: [0, 1] }],
    days: { weekday: trips, saturday: trips, sunday: options.sunday || [] },
    special: options.variant ? { 20261225: 0 } : {}, variants: options.variant ? [options.variant] : [],
    byPat: {},
  }, [r], { fixture: 0 }, META, FixedDate);
  now = atNoon(options.date || '20261230');
  return { badges: f.routeBadgesHTML(r), desc: hover(f.routeServiceDesc(r)), table: f.scheduleTable(r) };
}
const row = (trips, fields = {}) => ({ trips: trips.length, first: '5:20 AM', last: '12:00 AM', ...fields });
const hourly = Array.from({ length: 24 }, (_, h) => trip(h));

test('a same-direction gap of exactly two hours, including at midnight, rules out 24 hours', () => {
  const times = hourly.slice(0, -1);
  const opposite = [trip(22, 30, 1), trip(23, 30, 1)];
  assert.match(hours(fixture(hourly, row(hourly)).badges), /^24 hours/);
  assert.doesNotMatch(hours(fixture([...times, ...opposite], row(times)).badges), /24 hours/);
  times[22] = trip(22, 1);
  assert.match(hours(fixture(times, row(times)).badges), /^24 hours/);
});
test('a single midnight departure can be its own window', () => {
  const trips = [trip(5, 20), trip(6, 20), trip(24)];
  assert.equal(hours(fixture(trips, row(trips)).badges), '5:20 AM – 6:20 AM and midnight');
});
test('trips past midnight join the early ones only when the wait between them is short', () => {
  const night = [trip(5), trip(6), trip(12), trip(13), trip(18), trip(25), trip(27)];
  assert.equal(hours(fixture(night, row(night)).badges), '1:00 AM – 6:00 AM, 12:00 PM – 1:00 PM and 6:00 PM');
  const apart = [trip(5), trip(6), trip(12), trip(25)];
  assert.equal(hours(fixture(apart, row(apart)).badges), '5:00 AM – 6:00 AM, 12:00 PM and 1:00 AM');
});
test('a holiday shift with the same trip count loses the markers, but identical trips keep them', () => {
  const trips = [trip(10), trip(12)], weekday = row(trips, { mid: 180, mid_n: 2 });
  assert.deepEqual(todayMarks(fixture(trips, weekday, {
    date: '20261225', variant: { base: 'weekday', drop: [0], add: [trip(10, 15), trip(12)] },
  }).table), [false, '']);
  assert.deepEqual(todayMarks(fixture(trips, weekday, {
    date: '20261225', variant: { base: 'sunday', drop: [], add: [] }, sunday: trips.map((t) => [...t]),
  }).table), [true, '2 trips']);
});
test('rush hour requires two weekday trips and excludes the end of the peak period', () => {
  const trips = [trip(6), trip(15)];
  const peak = row(trips, { am_n: 1, pm_n: 1 });
  assert.equal(headway(fixture(trips, peak).badges), 'Rush hour only');
  assert.equal(headway(fixture([trip(6), trip(18)], peak).badges), '2 trips (Weekday)');
  assert.equal(headway(fixture(trips, peak, { date: '20261226' }).badges), '2 trips (Saturday)');
});
test('a 20-minute average with a gap can say midday, and an even timetable keeps all day', () => {
  const regular = Array.from({ length: 48 }, (_, i) => [0, sec(6, i * 20), sec(0, 10)]);
  const irregular = regular.map((t) => t[1] === sec(11, 20) ? trip(11, 45) : t).sort((a, b) => a[1] - b[1]);
  const midday = regular.filter((t) => t[1] >= sec(9) && t[1] < sec(15));
  const w = row(regular, { mid: 20, mid_n: 18 });
  assert.equal(fixture(regular, w, { cat: 'frequent' }).desc, 'Frequent bus · Every 20 min all day');
  assert.equal(fixture(midday, w, { cat: 'frequent' }).desc, 'Frequent bus · Every 20 min midday');
  assert.equal(fixture(irregular, w, { cat: 'frequent' }).desc, 'Frequent bus · About every 20 min midday');
});

// The current data: no route, date or time is named here, so a new timetable can't fail these by being new.
test('every route now on the map gives the same hours in its badge and its tile', () => {
  let seen = 0;
  for (const day of Object.values(SCHED.dates)) for (const r of ROUTES) {
    now = atNoon(day);
    const badge = hours(app.routeBadgesHTML(r)).replace(' · Night Owl', '');
    if (badge !== '24 hours' && !/\d [AP]M – |^Midnight – /.test(badge)) continue; // "Last trip 11:15 PM" and the like
    seen++;
    assert.equal(word(app.routeScheduleHTML(r), /class="v sm">(.*?)<\/span>/), badge, `${r.id} on ${day}`);
  }
  assert.ok(seen, 'no route shows its hours');
});
test('a route with no trips on a date its sample day has them shows no Today or NOW', () => {
  const trips = (list) => new Set(list.map(([pi]) => SCHED.patterns[pi].r));
  const sample = Object.fromEntries(['weekday', 'saturday', 'sunday'].map((k) => [k, trips(SCHED.days[k])]));
  const done = new Set();
  for (const [date, v] of Object.entries(SCHED.special)) {
    const { drop, add } = SCHED.variants[v], runs = trips(add);
    const kind = { 0: 'sunday', 6: 'saturday' }[new Date(atNoon(date)).getUTCDay()] || 'weekday';
    for (const i of drop) {
      const key = `${v} ${kind} ${i}`;
      if (runs.has(i) || !sample[kind].has(i) || done.has(key)) continue;
      done.add(key);
      now = atNoon(date);
      assert.deepEqual(todayMarks(app.scheduleTable(ROUTES[i])), [false, ''], `${ROUTES[i].id} on ${date}`);
    }
  }
});
