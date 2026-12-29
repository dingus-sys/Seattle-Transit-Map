import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { clock, dayNumber, dayStart, fromYmd } from '../app/clock.js';
import { Times } from '../app/times.js';
const H = 3600, at = (s) => Date.parse(s);
// one line with three stops: at 23:30, 24:20 (past midnight), 8:00; and its last stop is another line's first
const day = (n) => Array.from({ length: 90 }, (_, i) => (n(i) ? '1' : '0')).join('');
const make = (from, calendars = [day(() => 1)], runs = [[0, 0, 8 * H, 23.5 * H, 24 * H + 1200]], extra = {}) => new Times({ calendars, rides: [{ line: 0, dir: 0, to: 'End', via: null, stops: [1, 2, 3], shapes: [[0, 600, 1200]], waits: {}, noOn: [], noOff: [], runs, ...extra }] }, from);

test('late in the evening, trips after midnight are still coming', () => assert.deepEqual(make('20261227').leaving([1], at('2026-12-29T23:20:00-08:00'), at('2026-12-30T01:00:00-08:00')).map((x) => clock(x.at)), ['11:30 PM', '12:20 AM']));
test('just after midnight, last night’s trips are still there', () => assert.deepEqual(make('20261227').leaving([2], at('2026-12-30T00:10:00-08:00'), at('2026-12-30T02:00:00-08:00')).map((x) => clock(x.at)), ['12:30 AM']));
test('nothing to board at the last stop, or where it takes nobody on', () => { const now = at('2026-12-29T07:00:00-08:00'), end = now + 3 * H * 1000; assert.equal(make('20261227').leaving([3], now, end).length, 0); assert.equal(make('20261227', undefined, undefined, { noOn: [1] }).leaving([2], now, end).length, 0); });
test('New Year’s Day runs its own calendar', () => { const t = make('20261227', [day((i) => i !== 5), day((i) => i === 5)], [[0, 0, 8 * H], [0, 1, 9 * H]]); assert.deepEqual(['2026-12-31', '2027-01-01', '2027-01-02'].map((d) => clock(t.leaving([1], at(d + 'T06:00:00-08:00'), at(d + 'T12:00:00-08:00'))[0].at)), ['8:00 AM', '9:00 AM', '8:00 AM']); });
test('the days the clocks change: 8 AM is 8 AM, and the night before still ends', () => {
  for (const [from, d, z] of [['20270301', '2027-03-14', '-07:00'], ['20261015', '2026-11-01', '-08:00']]) { const t = make(from); assert.equal(clock(t.leaving([1], at(d + 'T07:00:00' + z), at(d + 'T10:00:00' + z))[0].at), '8:00 AM'); }
  assert.equal(new Date(dayStart(fromYmd('20270314'))).toISOString(), '2027-03-14T07:00:00.000Z');                                              // an hour before midnight, so that noon is noon
  assert.equal(make('20270301').leaving([1], at('2027-03-14T00:05:00-08:00'), at('2027-03-14T04:00:00-07:00')).length, 1);
});
test('a computer set to New York sees Seattle’s times', () => { const code = "import {clock,dayNumber,fromYmd} from './app/clock.js'; console.log(clock(Date.parse('2026-12-30T00:10:00-08:00')), dayNumber(Date.parse('2026-12-29T22:00:00-08:00')) === fromYmd('20261229'))"; assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ: 'America/New_York' } }).toString().trim(), '12:10 AM true'); });
test('who is on the way right now, and who was a minute ago', () => { const t = make('20261227'), on = (s, slack) => t.going(at(s), slack).length; assert.equal(on('2026-12-29T08:10:00-08:00'), 1); assert.equal(on('2026-12-29T08:21:00-08:00'), 0); assert.equal(on('2026-12-29T08:21:00-08:00', 120000), 1); assert.equal(on('2026-12-30T00:25:00-08:00'), 1); });
test('after its last day the timetable says so instead of guessing', () => { const t = make('20261227'); assert.ok(t.covers(at('2027-03-26T12:00:00-07:00'))); assert.ok(!t.covers(at('2027-03-27T12:00:00-07:00'))); });
