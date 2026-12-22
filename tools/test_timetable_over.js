// An agency whose published timetable is over: its routes stay on the map with no departures,
// every place that would say when the next bus comes says there is no timetable, and no date past
// the end borrows a sample day's trips. The ended state is made from the committed data, with
// Everett Transit standing in, so this holds whatever the weekly refresh brings.
// Usage (site served on :8765): node tools/test_timetable_over.js
const fs = require('fs');
const path = require('path');
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const DATA = path.join(__dirname, '..', 'site', 'data');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f)));

const AGENCY = 'everett';
const day = (ymd, add = 0) => new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6) + add));
const ymdOf = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
const nice = (ymd) => day(ymd).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const noon = (ymd) => new Date(day(ymd).getTime() + 20 * 3600e3); // midday in Seattle

const sched = read('schedule.json');
const catalog = read('routes.json');
const stops = read('stops.json').stops;
const mine = new Set(catalog.routes.map((r, i) => (r.id.startsWith(AGENCY + '-') ? i : -1)).filter((i) => i >= 0));
const routeId = catalog.routes[[...mine][0]].id;
const stop = stops.find((s) => s.routes && s.routes.length && s.routes.every((id) => id.startsWith(AGENCY + '-')));
const start = sched.horizon[0];
// the first Tuesday two weeks into the data, and a timetable that stopped the Saturday before it
let today = ymdOf(day(start, 14));
while (day(today).getUTCDay() !== 2) today = ymdOf(day(today, 1));
const last = ymdOf(day(today, -3));

// what the build writes once the feed has nothing left: routes marked, no trips, paths kept
function builtAfterTheEnd() {
  const s = structuredClone(sched), c = structuredClone(catalog);
  const gone = ([pi]) => mine.has(s.patterns[pi].r);
  for (const k of Object.keys(s.days)) s.days[k] = s.days[k].filter((t) => !gone(t));
  for (const v of s.variants) v.add = v.add.filter((t) => !gone(t));
  s.ends = { ...s.ends, [AGENCY]: last };
  for (const i of mine) Object.assign(c.routes[i], { ends: last, midHeadway: null, sched: { weekday: null, saturday: null, sunday: null } });
  return { s, c };
}
// data built while the agency still had trips, saying when they stop
function builtBeforeTheEnd() {
  const s = structuredClone(sched);
  s.ends = { ...s.ends, [AGENCY]: last };
  return { s, c: structuredClone(catalog) };
}

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info && !ok ? ' (' + info + ')' : ''}`); };

  async function open(data, date, hash) {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 860 }, timezoneId: 'America/Los_Angeles' });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(noon(date));
    page.on('pageerror', (e) => check('no page error', false, e.message));
    await routeMapLibre(page);
    const json = (body) => (r) => r.fulfill({ body: JSON.stringify(body), contentType: 'application/json' });
    await page.route(/data\/schedule\.json/, json(data.s));
    await page.route(/data\/routes\.json/, json(data.c));
    await page.goto(`${SITE}/index.html#${hash}`);
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.sched(), null, { timeout: 90000 });
    await page.waitForTimeout(1500);
    await page.evaluate(() => document.querySelectorAll('.sheet details').forEach((d) => { d.open = true; }));
    const text = async () => (await page.evaluate(() => document.querySelector('.sheet').innerText)).replace(/\s+/g, ' ');
    return { ctx, page, text };
  }
  // trips the page has for the date it is showing, by agency
  const tripsToday = (page) => page.evaluate((agency) => {
    const A = window.__atlas, s = A.sched(), key = A.pacificAt(new Date()).day;
    let ours = 0, others = 0;
    for (const [pi] of s.days[key]) (s.patterns[pi].route.id.startsWith(agency + '-') ? ours++ : others++);
    return { ours, others };
  }, AGENCY);
  const said = `No timetable published after ${nice(last)}`;
  const borrowed = /Next service|does not operate|Every \d+ min|Mon–Fri only|7 Days|No (weekday|saturday|sunday|special schedule) service/i;

  try {
    let v = await open(builtAfterTheEnd(), today, `route-${routeId}`);
    let t = await v.text();
    check('route page says there is no timetable after the last date', t.includes(said), t.slice(0, 600));
    check('route page claims no next service, days or headway', !borrowed.test(t), (t.match(borrowed) || [])[0]);
    check('route page does not say it is showing scheduled times', !/showing scheduled times|Live unavailable · Timetable/.test(t), t.slice(0, 700));
    check('route page keeps its stops', /Stops/i.test(t) && (await v.page.locator('#stoplist li').count()) > 1);
    check('the ended route keeps a path for live buses', await v.page.evaluate((id) => {
      const s = window.__atlas.sched();
      return s.patterns.some((p) => p.route.id === id && p.pts.length > 1);
    }, routeId));
    await v.ctx.close();

    v = await open(builtAfterTheEnd(), today, `stop-${stop.id}`);
    t = await v.text();
    check('stop page says there is no timetable', t.includes(said), t.slice(0, 600));
    check('stop page does not say "no departures in the next ... "', !/No departures in the next|No upcoming departures/.test(t));
    check('its route rows say "No timetable"', (await v.page.locator('.sheet .route-row .hw').allInnerTexts()).every((x) => x === 'No timetable'));
    await v.ctx.close();

    v = await open(builtAfterTheEnd(), today, 'route-metro-1');
    t = await v.text();
    check('another agency\'s route is unaffected', !t.includes('No timetable'), t.slice(0, 300));
    await v.ctx.close();

    // older data, a date past the 90 days it looked ahead: a sample day stands in for it
    const past = ymdOf(day(start, 95));
    v = await open(builtBeforeTheEnd(), past, `route-${routeId}`);
    const n = await tripsToday(v.page);
    check('a date past the end has none of the agency\'s trips', n.ours === 0 && n.others > 1000, JSON.stringify(n));
    t = await v.text();
    check('and its route page says there is no timetable', t.includes(said), t.slice(0, 600));
    await v.ctx.close();

    v = await open(builtBeforeTheEnd(), ymdOf(day(last, -4)), `route-${routeId}`);
    const b = await tripsToday(v.page);
    t = await v.text();
    check('before the end its trips and page are as usual', b.ours > 0 && !t.includes('No timetable'), JSON.stringify(b));
    await v.ctx.close();
  } catch (e) {
    check('test ran', false, e.message);
  } finally {
    await browser.close();
  }
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
