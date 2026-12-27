// Run with node tools/test_alert_twins.js. Uses the alert poll and page with a local feed fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const src = fs.readFileSync(path.join(__dirname, '..', 'web/app.js'), 'utf8');
const cut = (from, to) => {
  const i = src.indexOf(from), j = src.indexOf(to, i);
  assert.ok(i >= 0 && j > i, from);
  return src.slice(i, j);
};
const now = Date.parse('2026-12-24T07:00:00-08:00') / 1000;
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
const clock = { secs: 7 * 3600 };
const run = new Function('raw', 'now', 'day', 'clock', `
  const Date = class extends globalThis.Date { static now() { return now * 1000; } };
  const pacificAt = (d) => ({ ymd: day.format(d) });
  const pacificNow = () => clock;
  const LIVE = {}, document = {}, ALERT_MS = 60000;
  const RTMAP = new Map([['29_121', { id: '121' }], ['29_122', { id: '122' }]]);
  const LIVESTOP = { own: new Map() }, stopIndex = {};
  const wsfOn = () => false, hasCode = () => false, updateSnow = () => {}, onAlerts = () => {};
  let html;
  const body = () => ({ querySelector: () => null, querySelectorAll: () => [] });
  const setView = (value) => { html = value; }, setPanelShell = () => {}, pageShell = () => {}, bindAlertList = () => {};
  const alertHTML = (a) => '<li>' + a.title + '</li>';
  ${cut('  const alerts =', '  function parseAlerts(')}
  ${cut('  const alertActive =', '  // the whole route is out')}
  ${cut('  function snowSays(text)', '\n  }\n')}\n  }
  ${cut('  // how much it matters: a trip or service', '  // WSF bulletins name')}
  ${cut('  async function pollAlerts()', '  // which routes the current notices')}
  ${cut('  const normStop =', '  function stopAlerts(')}
  ${cut('  function showAlerts(quiet)', '  async function pollAlertsLoop()')}
  ${cut('  const alertCount =', '\n')}
  alerts.sources.set('29', { at: Date.now(), list: readAlerts('29', raw, now) });
  return pollAlerts().then(() => {
    showAlerts();
    return { count: alertCount().n, list: alerts.list, html, cancelledAt };
  });
`);
const origin = 'UW Bothell & Cascadia College';
const title = `Route 121 trip departing at 7:10 AM from ${origin} to Ash Way Park & Ride canceled today`;
const detail = title + ' due to disabled bus';
const period = { s: now - 3600, e: now + 3600 };
const notice = (header, fields = {}) => ({ header, ents: [{ route: '121' }], periods: [period], ...fields });
const load = (...raw) => run(raw, now, day, clock);

test('both feed orders show and count the more informative Route 121 notice once', async () => {
  // The detailed notice stops being active before departure. The other notice still cancels the trip.
  const a = notice(title), b = notice(detail, { periods: [{ ...period, e: now + 300 }] });
  for (const pair of [[a, b], [b, a]]) {
    const { count, list, html, cancelledAt } = await load(...pair);
    assert.equal(count, 1);
    assert.deepEqual(list.map((a) => a.title), [detail]);
    assert.match(html, /<li>[^<]+due to disabled bus<\/li>/);
    assert.equal((html.match(/<li>/g) || []).length, 1);
    assert.equal(cancelledAt({ id: '121' }, origin, clock.secs + 600)?.title, title);
    assert.equal(cancelledAt({ id: '121' }, 'Another stop', clock.secs + 600), null);
  }
});

const trip = (tripId, more = {}) => ({ route: '121', trip: true, tripId, ...more });
test('trip ID matches even without a departure in the headline', async () => {
  const fields = { ents: [trip('a')] };
  const result = await load(notice('Route 121 trip canceled', fields),
    notice('Route 121 trip canceled due to disabled bus', fields));
  assert.deepEqual(result.list.map((a) => a.title), ['Route 121 trip canceled due to disabled bus']);
});

test('the same time, stop and destination match across headline wording', async () => {
  const reworded = "Route 121 trip to Ash Way Park & Ride scheduled at 7:10 AM from " + origin
    + " is canceled today due to a disabled bus";
  const result = await load(notice(title), notice(reworded));
  assert.deepEqual(result.list.map((a) => a.title), [reworded]);
});

const distinct = [
  ['departure times', notice(detail.replace('7:10', '7:20'))],
  ['departure stops', notice(detail.replace(origin, 'Another stop'))],
  ['destinations', notice(detail.replace('Ash Way Park & Ride', 'Downtown'))],
  ['named days', notice(detail.replace('today', 'tomorrow'))],
  ['a future notice', notice(detail, { periods: [{ ...period, s: now + 1800 }] })],
  ['detours', notice('Route 121 is on detour', { effect: 4 })],
  ['more trips', notice(detail, { ents: [trip('a'), trip('b')] })],
  ['more trips in the details', notice(detail, { desc: 'Another trip leaving at 7:20 AM is canceled.' })],
  ['more routes', notice(detail, { ents: [{ route: '121' }, { route: '122' }] })],
  ['an additional unmapped route', notice(detail, { ents: [{ route: '121' }, { route: '123' }] })],
];
for (const [name, other] of distinct) {
  test(`keeps notices with ${name}`, async () => {
    assert.equal((await load(notice(title), other)).list.length, 2);
  });
}
for (const [name, a, b] of [
  ['trip IDs', trip('a'), trip('b')],
  ['direction IDs', trip('a', { dir: 1 }), trip('a', { dir: 2 })],
  ['trip dates', trip('a', { tripDate: '20261224' }), trip('a', { tripDate: '20261225' })],
]) {
  test(`keeps notices with different ${name} even with identical wording`, async () => {
    assert.equal((await load(notice(title, { ents: [a] }), notice(title, { ents: [b] }))).list.length, 2);
  });
}
test('identical notices about several trips still show once', async () => {
  const several = notice('Route 121 trips canceled today', { ents: [trip('a'), trip('b')] });
  assert.equal((await load(several, { ...several })).list.length, 1);
});
