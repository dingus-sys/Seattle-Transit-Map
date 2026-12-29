// Seattle time, whatever the computer's own clock says.
const ZONE = 'America/Los_Angeles', PARTS = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const TIME = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' }), DAY = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, weekday: 'long' }), DATE = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'long', day: 'numeric' });
const parts = (ms) => Object.fromEntries(PARTS.formatToParts(new Date(ms)).map((p) => [p.type, +p.value]));

export const clock = (ms) => TIME.format(new Date(ms)).replace(/\u202f/g, ' ');
export const weekday = (ms) => DAY.format(new Date(ms));
export const date = (ms) => DATE.format(new Date(ms));
/** The Seattle date as a whole number of days, so dates can be subtracted. */
export const dayNumber = (ms) => { const p = parts(ms); return Date.UTC(p.year, p.month - 1, p.day) / 86400000; };
/** When a timetable day starts: twelve hours before noon, which is midnight except on the two days the clocks change. */
const starts = new Map();
export function dayStart(number) {
  if (!starts.has(number)) { const probe = number * 86400000 + 20 * 3600000; starts.set(number, probe - parts(probe).hour * 3600000); }      // 20:00 in London is noon or 1 PM here
  return starts.get(number);
}
export const fromYmd = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) / 86400000;
