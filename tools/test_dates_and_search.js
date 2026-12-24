// Which days a ferry bulletin is about, when a cancelled trip's notice holds, two detours at one stop, and
// how typed searches are read. No browser: node tools/test_dates_and_search.js
process.env.TZ = 'America/Los_Angeles';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'web/app.js'), 'utf8');
const cut = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return src.slice(i, j); };
const p2 = (n) => String(n).padStart(2, '0');
const pacificAt = (d) => ({ ymd: `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`, secs: d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() });
const sec = (x) => new Date(x).getTime() / 1000;
const test = (name, fn) => { fn(); console.log('PASS ' + name); };

const days = new Function('pacificAt', 'wallToInstant', cut('  const MONTHS = ["jan"', '  function wsfAlerts(') + 'return bulletinDays;')(pacificAt, (v) => new Date(v));
const said = (title, at = '2026-12-22T09:00') => days(title, new Date(at).getTime());
test('a bulletin about one later day holds on that day only', () => {
  assert.deepEqual(said('PT/Coup - No service on Dec. 24'), [sec('2026-12-24T00:00'), sec('2026-12-25T00:00') - 1]);
});
test('a range, two named days, a new year, a start and an end', () => {
  assert.deepEqual(said('No service Dec. 24-26'), [sec('2026-12-24T00:00'), sec('2026-12-27T00:00') - 1]);
  assert.deepEqual(said('No service December 31 and January 1'), [sec('2026-12-31T00:00'), sec('2027-01-02T00:00') - 1]);
  assert.deepEqual(said('No service starting Jan 4'), [sec('2027-01-04T00:00'), 0]);
  assert.deepEqual(said('Sea/BI - No service until Friday, Dec. 25', '2026-12-24T08:00'), [sec('2026-12-24T08:00'), sec('2026-12-25T00:00') - 1]);
  assert.deepEqual(said('Sea/BI - No service until Dec. 25 at 5:00 PM', '2026-12-24T08:00'), [sec('2026-12-24T08:00'), sec('2026-12-25T17:00') - 1]);
  assert.deepEqual(said('Service suspended through Dec. 23'), [sec('2026-12-22T09:00'), sec('2026-12-24T00:00') - 1]);
});
test('no day named, or a sailing time beside one', () => {
  assert.equal(said('Sea/BI - Service suspended'), null);
  assert.deepEqual(said('No service Dec. 24 - 6:20 pm update'), [sec('2026-12-24T00:00'), sec('2026-12-25T00:00') - 1]);
});

const active = cut('  const alertActive =', '  // the whole route is out');
const cancelled = (now, alert) => new Function('alerts', 'routeAlerts', 'pacificNow', 'Date', `${active}
  ${cut('  const normStop = ', '  function stopAlerts(')} return cancelledAt;`)({ byRoute: new Map() }, () => [alert], () => pacificAt(new Date(now)), { now: () => new Date(now).getTime() });
test('last night\'s cancelled midnight trip is not the one leaving in five minutes', () => {
  const alert = { scope: { kind: 'trip', label: 'Trip cancelled', trips: [{ t: 0 }] }, start: sec('2026-12-30T00:00'), end: sec('2026-12-30T23:59') };
  assert.equal(cancelled('2026-12-30T23:55', alert)({ id: 'r' }, 'Pine St', 0), null);
  assert.equal(cancelled('2026-12-29T23:55', alert)({ id: 'r' }, 'Pine St', 0), alert);
});

test('two detours that take one route each close a stop with two routes', () => {
  const detour = (r) => ({ scope: { kind: 'detour' }, title: `Route ${r} detour`, routes: new Set([r]) });
  const state = (list) => new Function('alerts', `${active} ${cut('  const stopNoticeState =', '  const stopState =')} return stopNoticeState;`)({ byStop: new Map([['s', list]]) })(['s'], ['240', '105']);
  assert.equal(state([detour('240')]), '');
  // the second notice names the 105 at another stop only
  assert.equal(state([detour('240'), { ...detour('105'), pairs: new Map([['s', new Set(['31'])], ['other', new Set(['105'])]]) }]), '');
  assert.equal(state([detour('240'), detour('105')]), 'closed');
});

const typed = new Function(cut('  function asNamed(', '  function search(q)') + 'return asNamed;')();
test('typed searches', () => {
  assert.equal(typed(' #7002 '), '7002');
  assert.equal(typed('E   Line'), 'e line');
  assert.equal(typed('3rd Ave and Pike St'), '3rd ave & pike st');
  assert.equal(typed('Sand Point'), 'sand point');
});

test('a suspended route loses the trips that leave while it is out, not the ones after', () => {
  const now = '2026-12-30T11:00', alert = { scope: { kind: 'route' }, start: sec('2026-12-30T10:00'), end: sec('2026-12-30T11:10') };
  const run = (live) => new Function('alerts', 'routeAlerts', 'pacificNow', 'wallToInstant', 'live', 'SCHED', 'stopIndex', 'Date', `${active}
    ${cut('  const liveOnRoute = ', '  const stopIdsOf =')} ${cut('  const normStop = ', '  function stopAlerts(')}
    ${cut('  function withoutCancelledRuns(', '\n  }\n')}\n  }\n return withoutCancelledRuns;`)(
    { byRoute: new Map([['r', [alert]]]) }, () => [alert], () => pacificAt(new Date(now)), (v) => new Date(v.slice(0, 16)), { current: live }, { patterns: [{ s: ['a'] }] }, {},
    Object.assign(function (x) { return new Date(x); }, { now: () => new Date(now).getTime(), UTC: Date.UTC }));
  const T = new Map([[0, { s0: [11 * 3600 + 300, 11 * 3600 + 960], du: [600, 600], raw: [0, 1], rawIx: null }]]);
  const net = { pats: [{ route: { id: 'r' }, f: [0, 1] }] }, today = { ymd: '20261230' };
  assert.deepEqual(run([])(T, net, today).get(0).s0, [11 * 3600 + 960]);
  // under way when it began
  const early = new Map([[0, { s0: [10 * 3600 - 300], du: [900], raw: [0], rawIx: null }]]);
  assert.deepEqual(run([])(early, net, today).get(0).s0, []);
  assert.equal(run([])(T, net, { ymd: '20261231' }), T, 'tomorrow is not touched');
  assert.equal(run([{ r: { id: 'r' } }])(T, net, today), T, 'a bus is reporting: it runs');
});
