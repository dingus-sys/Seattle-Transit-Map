// The day and time you pick for a trip. Always Seattle's clock, whatever the computer's own zone. No page in here.
import { clock, dayNumber, dayStart } from './clock.js';
const M = 60000, DAY = 86400000;
/** Seattle's day and time of a moment: {day, time: '17:05'}. */
export function wall(ms) { const [, h, m, half] = /(\d+):(\d+) ([AP])/.exec(clock(ms)); return { day: dayNumber(ms), time: `${String((+h % 12) + (half === 'P' ? 12 : 0)).padStart(2, '0')}:${m}` }; }
/** The moment a Seattle clock shows a day and time, or null when that isn't a time. In the hour that is skipped in March, the moment right after. */
export function moment(day, time) { const m = /^(\d{1,2}):(\d{2})/.exec(time || ''); if (!m || +m[1] > 23 || +m[2] > 59 || !Number.isFinite(day)) return null; const want = (+m[1] * 60 + +m[2]) * M; let at = dayStart(day) + want; for (let n = 0; n < 2; n++) { const w = wall(at), [h, k] = w.time.split(':').map(Number), off = (w.day - day) * DAY + (h * 60 + k) * M - want; if (!off) break; at -= off; if (n && off < 0) break; } return at; }
/** What the time starts at when you turn a choice on: a quarter of an hour from now, or an hour from now to be there by, on the next five minutes. */
export const start = (now, by) => Math.ceil((now + (by ? 60 : 15) * M) / (5 * M)) * 5 * M;
/** The days you can choose: today and as far as the timetable goes. */
export const days = (now, last) => { const today = dayNumber(now); return Array.from({ length: Math.max(1, Math.min(91, last - today + 1)) }, (_, i) => today + i); };
