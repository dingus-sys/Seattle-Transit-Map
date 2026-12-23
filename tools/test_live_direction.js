// Every live vehicle shows which way it goes from the first answer, trains included (Nov 29: Link
// trains, and buses in the first rounds, were bare circles). No OneBusAway feed sends a heading or
// a stop, so the only early sign is OneBusAway's vehicle status (its next stop), which used to be
// asked for one agency per round: King County Metro first, Sound Transit one round in thirteen.
// Here three Link trains and a RapidRide D bus stand still (the same fix every round, no heading,
// no stop), the way a train held at a station does. The status of every agency says where each is
// heading (its next stop, and an orientation; one train's orientation is across its track).
// Scenario 1: after the very first poll, every marker points along its line the way it is going.
// Scenario 2: Sound Transit's status fails the first round and answers the next: the trains,
// still on the same fix, must take their direction then (they used to keep the bare circle).
// Usage (site served on :8765): node tools/test_live_direction.js
const { loadPlaywright } = require('./pw.js');
const fs = require('fs');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const MAPLIBRE_JS = process.env.MAPLIBRE_JS || '';

const varint = (n) => { const b = []; do { let x = n & 0x7f; n = Math.floor(n / 128); if (n) x |= 0x80; b.push(x); } while (n); return b; };
const field = (no, wt, body) => [...varint(no * 8 + wt), ...body];
const bytes = (no, buf) => field(no, 2, [...varint(buf.length), ...buf]);
const str = (no, s) => bytes(no, [...Buffer.from(s)]);
const f32 = (no, x) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return field(no, 5, [...b]); };
function feed(vs) {
  const now = Math.floor(Date.now() / 1000);
  const ent = (v) => {
    const vp = [...bytes(1, [...str(1, v.trip), ...str(5, v.route)]), ...bytes(2, [...f32(1, v.lat), ...f32(2, v.lon)]),
      ...field(5, 0, varint(now)), ...bytes(8, str(1, v.id))];
    return bytes(2, [...str(1, 'e' + v.id), ...bytes(4, vp)]);
  };
  return Buffer.from([...bytes(1, [...str(1, '2.0'), ...field(3, 0, varint(now))]), ...vs.flatMap(ent)]);
}

const sched = JSON.parse(fs.readFileSync('site/data/schedule.json'));
const routes = JSON.parse(fs.readFileSync('site/data/routes.json')).routes;
const toM = ([x, y], lat0) => [x * 111320 * Math.cos(lat0 * Math.PI / 180), y * 110540];
// a vehicle on route rid, `frac` of the way along its longest pattern, 300 m short of the next stop
function vehicle(rid, frac, agency, routeRt, id, ori) {
  const ri = routes.findIndex((r) => r.id === rid);
  const pats = sched.patterns.filter((p) => p.r === ri && p.c && p.s);
  const pat = pats.sort((a, b) => b.c.length - a.c.length)[frac < 0 ? 1 : 0] || pats[0];
  const f = Math.abs(frac), lat0 = pat.c[0][1], P = pat.c.map((c) => toM(c, lat0));
  const cum = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const L = cum[cum.length - 1], D = pat.d[pat.d.length - 1];
  const i = pat.d.findIndex((d) => d / D * L > L * f + 300);
  const s = pat.d[i] / D * L - 300;
  let k = 0; while (k < cum.length - 2 && cum[k + 1] < s) k++;
  const t = (s - cum[k]) / ((cum[k + 1] - cum[k]) || 1);
  const lon = pat.c[k][0] + (pat.c[k + 1][0] - pat.c[k][0]) * t, lat = pat.c[k][1] + (pat.c[k + 1][1] - pat.c[k][1]) * t;
  const b = (Math.atan2(P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]) * 180 / Math.PI + 360) % 360;
  const next = agency + '_' + pat.s[i].replace(/^[a-z]+-/, '');
  // OneBusAway's orientation: degrees counterclockwise from east (ori given as a compass bearing)
  const o = ori == null ? (90 - b + 360) % 360 : (90 - ori + 360) % 360;
  return { agency, id, route: routeRt, trip: 'T' + id, lat, lon, b, next, orientation: o, name: `${rid} #${id}` };
}
const trains = [
  vehicle('sound-transit-1-line', 0.35, '40', '100479', '870.1', null),
  vehicle('sound-transit-1-line', -0.6, '40', '100479', '870.2', null),
  vehicle('sound-transit-2-line', 0.7, '40', '2LINE', '870.3', 'across'),
];
trains[2].orientation = (90 - ((trains[2].b + 90) % 360) + 360) % 360; // a flat heading across the track
const buses = [vehicle('metro-d-line', 0.5, '1', '102581', '6056', null)];
const all = [...trains, ...buses];
const angle = (a, b) => Math.abs((((b - a) % 360) + 540) % 360 - 180);

async function run(browser, failStFirst) {
  const page = await (await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1000, height: 760 } })).newPage();
  await page.route(/^https:\/\//, (r) => (/maplibre-gl/.test(r.request().url()) ? r.continue() : r.abort()));
  if (MAPLIBRE_JS) await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
  const cors = { 'Access-Control-Allow-Origin': '*' };
  let stCalls = 0;
  await page.route(/vehicle-positions-for-agency\/(\w+)\.pb/, (r) => {
    const a = r.request().url().match(/agency\/(\w+)\.pb/)[1];
    r.fulfill({ body: feed(all.filter((v) => v.agency === a)), contentType: 'application/x-protobuf', headers: cors });
  });
  await page.route(/vehicles-for-agency\/(\w+)\.json/, (r) => {
    const a = r.request().url().match(/agency\/(\w+)\.json/)[1];
    if (a === '40' && failStFirst && stCalls++ === 0) return r.fulfill({ status: 503, body: 'busy', headers: cors });
    const list = all.filter((v) => v.agency === a).map((v) => ({ vehicleId: `${a}_${v.id}`, tripId: `${a}_${v.trip}`, lastUpdateTime: Date.now(), location: { lat: v.lat, lon: v.lon }, // every real train has one
      tripStatus: { activeTripId: `${a}_${v.trip}`, orientation: v.orientation, nextStop: v.next, scheduleDeviation: 0, predicted: true } }));
    r.fulfill({ body: JSON.stringify({ code: 200, data: { list } }), contentType: 'application/json', headers: cors });
  });
  await page.goto(SITE + '/index.html');
  await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 90000 });
  // the page's own first poll (on load) is round one; then the timer is stopped and round two is run here
  await page.waitForFunction(() => { const s = window.__atlas.liveState(); return s.round >= 1 && !s.polling; }, null, { timeout: 90000 });
  await page.evaluate(() => { clearInterval(window.__atlas.liveState().timer); });
  const points = () => page.evaluate((ids) => {
    const out = {};
    for (const id of ids) {
      const v = window.__atlas.liveState().vehicles.get(id);
      out[id] = v ? { b: v.curB, sure: !!v.sure, pat: !!v.pat } : null;
    }
    return out;
  }, all.map((v) => `${v.agency}_${v.id}`));
  const after = [];
  after.push(await points());
  await page.evaluate(() => window.__atlas.pollLive());
  after.push(await points());
  await page.close();
  return after;
}

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  const judge = (state, list) => list.map((v) => { const x = state[`${v.agency}_${v.id}`]; return { v, x, ok: !!x && x.b >= 0 && angle(x.b, v.b) <= 45 }; });
  const say = (rows) => rows.map(({ v, x }) => `${v.name}: ${x ? (x.b >= 0 ? x.b.toFixed(0) : 'none') : 'missing'} vs ${v.b.toFixed(0)}`).join('; ');
  try {
    let r = await run(browser, false);
    let t = judge(r[0], trains), b = judge(r[0], buses);
    check('standing Link trains point the way they go after the first poll', t.every((x) => x.ok), say(t));
    check('a standing bus points the way it goes after the first poll', b.every((x) => x.ok), say(b));
    r = await run(browser, true);
    t = judge(r[0], trains); b = judge(r[0], buses);
    check('with Sound Transit\'s status down, the bus still points at once', b.every((x) => x.ok), say(b));
    t = judge(r[1], trains);
    check('the trains take their direction when the status answers, on the same fix', t.every((x) => x.ok), say(t));
  } catch (e) {
    console.log('ERROR', e.message); results.push(false);
  } finally {
    await browser.close();
  }
  const ok = results.filter(Boolean).length;
  console.log(`\n${ok}/${results.length} checks passed`);
  process.exit(ok === results.length ? 0 : 1);
})();
