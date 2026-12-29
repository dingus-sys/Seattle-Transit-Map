// What Washington State Ferries itself says: where each boat is in its crossing, room for cars, when to arrive, bulletins; and
// the state's road reports. Pure functions: its JSON in, plain objects out. No wording but its own.
import { alertLevel, alertScope } from './notices.js';
import { dayNumber } from './clock.js';
import { moment } from './when.js';

const at = (x) => { const m = /Date\((\d+)/.exec(String(x || '')); return m ? +m[1] : null; }, same = (a, b) => Math.abs(a - b) < 90000;
const LETTERS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '-' };
/** The words of a piece of HTML. What comes out is still only text: the page writes it as text. */
export const words = (html) => String(html || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<p[^>]*>\s*<a [^>]*>[^<]*<\/a>(?:&nbsp;|\s)*<\/p>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n\n').replace(/<[^>]*>/g, '').replace(/&(#x?[\da-f]+|\w+);/gi, (all, e) => (e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, parseInt(e.slice(/x/i.test(e[1]) ? 2 : 1), /x/i.test(e[1]) ? 16 : 10) || 32)) : LETTERS[e.toLowerCase()] ?? all)).replace(/[ \t\r\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Boats that are in service and heard from in the last five minutes: [{id, name, route: '73', from, to (terminals), docked, planned, left, eta, lat, lon, heading, seen}] */
export function boats(list, now) {
  return (Array.isArray(list) ? list : []).filter((v) => v && v.InService !== false && v.DepartingTerminalID && v.ArrivingTerminalID && Number.isFinite(v.Latitude) && Number.isFinite(v.Longitude) && now - (at(v.TimeStamp) || 0) < 300000).map((v) => ({
    id: String(v.VesselID), name: String(v.VesselName || '').trim(), route: `${v.DepartingTerminalID}${v.ArrivingTerminalID}`, from: v.DepartingTerminalID, to: v.ArrivingTerminalID, names: [v.DepartingTerminalName, v.ArrivingTerminalName].map((n) => String(n || '').trim()), docked: !!v.AtDock, planned: at(v.ScheduledDeparture), left: at(v.LeftDock), eta: at(v.Eta), lat: v.Latitude, lon: v.Longitude, heading: Number.isFinite(v.Heading) ? v.Heading : null, seen: at(v.TimeStamp) }));
}
/** Sailings from each terminal, with room for cars: Map(terminal -> [{at, to: [terminals], cars, off, name}]). cars: places left without a reservation, 0 when full, null when it doesn't say. */
export function sailings(list) {
  return new Map((Array.isArray(list) ? list : []).map((t) => [t.TerminalID, (t.DepartingSpaces || []).flatMap((d) => (d.SpaceForArrivalTerminals || []).map((a) => ({ at: at(d.Departure), to: a.ArrivalTerminalIDs?.length ? a.ArrivalTerminalIDs : [a.TerminalID], cars: a.DisplayDriveUpSpace && Number.isFinite(a.DriveUpSpaceCount) ? Math.max(0, a.DriveUpSpaceCount) : null, off: !!d.IsCancelled, name: String(d.VesselName || '').trim() })))]));
}
/** When to arrive at each terminal: Map(terminal -> [{route: 'Seattle / Bremerton' or '', text}]). */
export function tips(list) { return new Map((Array.isArray(list) ? list : []).map((t) => [t.TerminalID, (t.WaitTimes || []).filter((w) => w.WaitTimeNotes && t.TerminalID !== 19).map((w) => ({ route: w.RouteName || '', text: words(w.WaitTimeNotes) }))])); }

/** The sailing of a timetable trip among those the ferry system lists, or null. */
export const sailing = (list, due, ends) => (list || []).find((s) => s.at && same(s.at, due) && s.to.some((t) => ends.includes(t))) || null;

const ROUTES = { 1: '1621', 3: '74', 5: '73', 6: '812', 7: '145', 8: '1711', 13: '920', 14: '922', 15: '2220' }, ISLANDS = { 10: /\bfriday\s+h(arbor|br)|\/\s*friday\b|\bfriday\s*\//i, 13: /\blopez/i, 15: /\borcas/i, 18: /\bshaw/i }, BETWEEN = ['110', '113', '115', '118', '1310', '1510', '1810', '1315', '1318', '1815'];
/** Which crossings a bulletin is about, by the route numbers it carries; in the San Juan Islands, by the islands its title names. */
export function crossings(ids, title) {
  const out = (ids || []).map((r) => ROUTES[r]).filter(Boolean); if ((ids || []).some((r) => !ROUTES[r] && r !== 29 && r !== 10)) { const named = Object.keys(ISLANDS).filter((k) => ISLANDS[k].test(title)); out.push(...BETWEEN.filter((b) => !named.length || named.some((k) => b.endsWith(k) || b.startsWith(k)))); } return [...new Set(out)];
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A bulletin has only its publishing time. When its title names days ("No service on Dec. 24"), those are when it holds: [from, until (0: open)], or null. */
export function holds(title, published) {
  const re = /\b(Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})\b(?:\s*(?:-|–|to|through|and|&)\s*(\d{1,2})\b(?!:|\s*[ap]\.?m))?/gi, days = [...title.matchAll(re)].flatMap((m) => [m[2], m[3]].filter(Boolean).map((d) => [MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), +d])); if (!days.length) return null;
  const p = new Date(dayNumber(published) * 86400000), number = ([m, d]) => Date.UTC(p.getUTCFullYear() + (m < p.getUTCMonth() - 6 ? 1 : m > p.getUTCMonth() + 6 ? -1 : 0), m, d) / 86400000, first = moment(number(days[0]), '0:00'), last = moment(number(days.at(-1)) + 1, '0:00') - 1000;
  const till = /\b(until|through|thru)\s+(?:\w+day,?\s+)?[a-z]+\.?\s+\d/i.exec(title); if (till && days.length === 1) { const t = /^\d*,?\s+(?:at\s+)?(\d{1,2})(?::(\d\d))?\s*([ap])\.?m/i.exec(title.slice(till.index + till[0].length)); return [published, t ? moment(number(days[0]), `${(+t[1] % 12) + (/p/i.test(t[3]) ? 12 : 0)}:${t[2] || '00'}`) : /until/i.test(till[1]) ? first - 1000 : last]; }
  if (/\b(starting|beginning|effective|from|since|as of)\b/i.test(title) && days.length === 1) return [first, 0]; return last >= first ? [first, last] : null;
}
const HEAD = /^\s*(?:all routes|[A-Za-z.]+(?: [A-Za-z.]+)?(?:\s*\/\s*[A-Za-z.]+(?: [A-Za-z.]+)?)+)\s*[-–:]\s*/i;
/** Its bulletins, like every other agency's notices. find.line(agency, route) -> our number. */
export function bulletins(list, find, now) {
  return (Array.isArray(list) ? list : []).map((b) => {
    const full = String(b.AlertFullTitle || b.RouteAlertText || '').trim(); if (!full) return null; const title = full.replace(HEAD, '').replace(/^\s*update\s*[-–:]\s*/i, '') || full, text = words(b.BulletinText || b.HomepageAlertText), scope = alertScope([{ route: 'wsf' }], 0, title, text), published = at(b.PublishDate) || now, days = scope.kind === 'route' ? holds(title, published) : null; if (days && (days[0] > now + 3600000 || (days[1] && days[1] < now))) scope.kind = null;
    const ids = b.AllRoutesFlag ? Object.keys(ROUTES).map(Number).concat(9) : b.AffectedRouteIDs, lines = crossings(ids, full).map((r) => find.line('95', r)).filter((l) => l != null); return { id: `95:${b.BulletinID}`, kind: scope.kind, label: scope.label || (/\bout of service\b/i.test(title) ? 'Boat out of service' : 'Notice'), level: alertLevel(title + ' ' + text, 0, scope), title: title[0].toUpperCase() + title.slice(1), text, url: 'https://wsdot.wa.gov/travel/washington-state-ferries', until: days?.[1] || 0, lines: [...new Set(lines)], stops: [], trips: scope.trips || [], agency: 'Washington State Ferries' };
  }).filter(Boolean).sort((a, b) => b.level - a.level);
}
/** Road reports in the area of the map that hold now: the same shape, about no line. inside: ([lon, lat]) -> whether it is on the map. */
export function roads(list, inside, now) {
  const here = (p) => p && Number.isFinite(p.Latitude) && Number.isFinite(p.Longitude) && inside([p.Longitude, p.Latitude]);
  return (Array.isArray(list) ? list : []).filter((a) => a.HeadlineDescription && !/^closed$/i.test(a.EventStatus || '') && (!at(a.EndTime) || at(a.EndTime) >= now) && (at(a.StartTime) || 0) <= now + 3600000 && (here(a.StartRoadwayLocation) || here(a.EndRoadwayLocation)))
    .map((a) => ({ id: `road:${a.AlertID}`, kind: 'road', label: a.EventCategory || 'Road report', level: /^(highest|high)$/i.test(a.Priority) ? 2 : /^medium$/i.test(a.Priority) ? 1 : 0, title: words(a.HeadlineDescription), text: words(a.ExtendedDescription), url: '', until: at(a.EndTime) || 0, lines: [], stops: [], trips: [], from: at(a.StartTime) || 0 })).sort((a, b) => b.level - a.level || b.from - a.from);
}
