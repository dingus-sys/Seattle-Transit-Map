// Every sentence the page can say. Nothing else in the page writes words about a fact, so two cards can't disagree.
import { clock, date, dayNumber, weekday } from './clock.js';
const RAIL = /^(link1|link2|linkT|sounder)$/, BOAT = /^(ferry|wsf|watertaxi)$/, OWN = { FH: 'First Hill Streetcar', SLU: 'South Lake Union Streetcar', Monorail: 'Seattle Center Monorail' };
export const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** Minutes until a moment, whole ones, as a clock on the wall would count them. */
export const minutes = (at, now) => Math.max(0, Math.floor(at / 60000) - Math.floor(now / 60000));
/** The time you wait for: {big, unit}. "Now" only while it is pulling in: one bus can't be at three stops at once. Under an hour in minutes, then the clock. */
const NOW = 25000;
export function wait(at, now) { if (at - now < NOW) return { big: 'Now', unit: '' }; const m = Math.max(1, minutes(at, now)); if (m < 60) return { big: String(m), unit: 'min' }; const [t, half] = clock(at).split(' '); return { big: t, unit: half }; }
/** A terminal's name on the map: "Lynnwood" for Lynnwood City Center. Downtown Seattle stays what it is. */
export const short = (to) => (/^downtown seattle$/i.test(to) ? to : to.replace(/ (City Center|Downtown)$/, '').replace(/^Downtown (?=[A-Z])/, ''));
export const waitText = (at, now) => { const w = wait(at, now); return w.unit ? `${w.big} ${w.unit}` : w.big; };
/** The times after the first: "18, 33 min" */
export function later(times, now) { const list = times.slice(0, 2).map((t) => [minutes(t.at, now), t]); if (!list.length) return ''; if (list.every(([m]) => m > 0 && m < 60)) return `${list.map(([m]) => m).join(', ')} min`; return waitText(list[0][1].at, now); }                              // a far-off one after a near one only takes room

/** Late or early, in words: {text, tone} or null when we don't know. Early is a warning: it makes people miss the bus. */
export function lateness(seconds) { if (seconds == null) return null; const m = Math.sign(seconds) * Math.round(Math.abs(seconds) / 60); if (m <= -2) return { text: `${-m} min early`, tone: 'early' }; if (m < 3) return { text: 'On time', tone: 'good' }; return { text: `${m} min late`, tone: m < 8 ? 'late' : 'very' }; }
export const seats = (n) => (n == null ? null : { text: ['Plenty of seats', 'Plenty of seats', 'A few seats left', 'Standing room only', 'Packed', 'Full', 'Not picking up'][n], tone: n > 4 ? 'very' : n > 2 ? 'late' : '', level: [0, 1, 2, 3, 4, 4, 4][n] });
export const NOT_TRACKED = 'Timetable, not tracked';
export const ALL_PLANNED = 'Times from the timetable. No vehicle is tracked here now.';

/** What to say about a vehicle, most important first: [{text, tone}]. */
export function state(v, now, what = 'bus') {
  const out = [], late = lateness(v.late), soon = v.starts ? [{ text: `Starts at ${clock(v.starts)}` }] : []; if (v.from === 'plan') return [...soon, { text: 'From the timetable, not tracked', tone: 'soft' }];
  if (v.from === 'told') return [...soon, ...(late && late.tone !== 'good' ? [late] : []), ...(v.busy ? [{ text: `${v.number ? `${what[0].toUpperCase()}${what.slice(1)} ${v.number}` : `Its ${what}`} has another trip to finish first` }] : [])];
  if (v.boat) out.push(...crossing(v.boat, now)); const old = v.seen ? Math.floor((now - v.seen) / 60000) : 0; if (v.here === false) out.push({ text: `Not heard from for ${count(Math.max(1, old), 'min', 'min')}`, tone: 'late' }); else if (old >= 3) out.push({ text: `Position is ${old} min old`, tone: 'soft' });
  if (late && v.here !== false && !(v.boat && (!v.boat.left || late.tone === 'early'))) out[v.boat ? 'push' : 'unshift'](late); const s = seats(v.full); if (s) out.push({ text: v.people ? `${s.text}, ${v.people[0]} of ${v.people[1]} taken` : s.text, tone: s.tone }); return out;
}
/** A vehicle with no stop ahead of it: it has come to its last one, or we can't tell its direction. */
export const noStops = (f) => (f.to ? 'It is at its last stop.' : 'We don’t know yet which way it is going.');
/** The note under a departure, only when something isn't normal. */
export function remark(t) { if (t.cancelled) return { text: 'This trip is cancelled', tone: 'very' }; if (t.from === 'plan') return { text: NOT_TRACKED, tone: 'soft' }; const l = lateness(t.late); if (l && l.tone !== 'good') return { text: l.tone === 'early' ? `Coming ${l.text}` : l.text, tone: l.tone }; const s = seats(t.full); return s && s.level > 2 ? { text: s.text, tone: s.tone } : null; }

/** A line's full name: "1 Line", "RapidRide E", "Route 44", "Fauntleroy to Vashon". */
export const line = (l) => (/^(streetcar|monorail)$/.test(l.kind) ? OWN[l.label] || l.label : RAIL.test(l.kind) && l.label.length < 3 ? `${l.label} Line` : l.kind === 'rapidride' ? `RapidRide ${l.label}` : /^swift/.test(l.kind) ? `Swift ${l.label}` : BOAT.test(l.kind) ? `${ends(l)} ferry` : /^\d/.test(l.label) ? `Route ${l.label}` : l.label);
export const badge = (l) => l.label;
/** Where a line runs: "Ballard – Montlake". The agencies put their own name or the kind of vehicle in front; the badge and the agency already say that. */
export const ends = (l) => (l.name || line({ ...l, kind: '' })).replace(/^(Streetcar|Washington State Ferries|Kitsap Transit (?:fast|foot) ferry|Water Taxi): /, '').replace(/ - /g, ' – ');
/** Who runs it, and that it is a bus where its name could be a boat's: "Kingston/North Viking Fast Ferry" is Kitsap's bus 307. */
export const runBy = (l) => (drawing(l.kind) === 'bus' && /ferry|water taxi/i.test(l.name || '') ? `${l.agency} bus` : l.agency);
/** Where a boat goes, as short as its number on the map: "Bremerton" from Seattle, both ends elsewhere. */
export const sails = (l) => { const both = ends(l).split(' – '), there = both.filter((x) => !/^(Downtown )?Seattle$/.test(x)); return there.length === 1 ? there[0] : both.join(' – '); };
export const boat = (kind) => BOAT.test(kind);
export const drawing = (kind) => (kind === 'streetcar' || kind === 'monorail' ? kind : kind === 'sounder' ? 'rail' : RAIL.test(kind) ? 'train' : BOAT.test(kind) ? 'boat' : 'bus');
/** How a line runs now, most important first: [{text, tone}]. Of one direction, which is named where the line has two and it matters. */
export function service(f, l, now) {
  if (f.shut) return [{ text: f.shut, tone: 'very' }]; const out = [], what = vehicle(l.kind); if (f.every) out.push({ text: `Every ${f.every} min now${f.alone ? `, only to ${f.to}` : ''}` }); if (f.running) out.push({ text: `${count(f.running, what, what + (what === 'bus' ? 'es' : 's'))} on the way${f.dirs.length > 1 ? ` to ${f.to}` : ' now'}` });
  if (!f.every && !f.running && f.next) out.push({ text: `Next one leaves at ${when(f.next, now)}` }); if (f.running === 0 && f.every) out.push({ text: 'None on the way now' }); if (f.runs?.length && f.runs.length < 7) out.push({ text: weekdays(f.runs) }); if (f.over) out.push({ text: over([[l.agency, f.over]]), tone: 'soft' }); else if (!out.length) out.push({ text: 'No trips in the next week', tone: 'soft' }); return out;
}
/** Where our timetable for some agencies stops: [[agency, its last day], ...]. */
export const over = (list) => list.map(([agency, last]) => `We have no ${agency} timetable after ${ymd(last)}.`).join(' ');
const ymd = (s) => date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), 20));
/** When none of our timetables reach today. */
export const OFFLINE = 'No network. The map, timetables and trips still work.', ONLINE = 'The network is back.', LIFTS = 'Are the elevators working?';
export const COUNTED = 'Cloudflare counts visits here, without cookies. The stops, trips and places you look at aren’t sent to it.';
export const put = (iso) => `The timetables were put together on ${new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'long', day: 'numeric', year: 'numeric' })}.`;
export const ALL_OVER = 'Our timetables have run out. Only live positions are right.';
/** A kind of line you have turned off. */
export const hidden = (name) => `${name} ${/s$|and/.test(name) ? 'are' : 'is'} hidden on the map.`;
/** At a stop where a line lets people off and takes nobody on. */
export const OFF = { ends: 'Ends here', drop: 'Drop-off only' };
/** A moment, with its day when that isn't today: "4:11 AM tomorrow". */
export function when(at, now) { const days = dayNumber(at) - dayNumber(now); return clock(at) + (days <= 0 ? '' : days === 1 ? ' tomorrow' : days < 7 ? ` on ${weekday(at)}` : ` on ${date(at)}`); }
/** Where a vehicle is, for those who can't see it on the line: between one stop and the next. */
export const where = (l, a, b) => `${line(l)} ${vehicle(l.kind)} ${b ? `between ${a} and ${b}` : `at ${a}`}`;
export const vehicle = (kind) => ({ train: 'train', rail: 'train', monorail: 'train', streetcar: 'streetcar', boat: 'boat' })[drawing(kind)] || 'bus';
/** When service starts again, for a stop with nothing in the next two hours. */
export function quiet(f, now) { if (!f.later) return f.over.length ? over(f.over) : 'Nothing is scheduled here in the days we know.'; return f.off ? `Nothing arrives in the next two hours. The next one comes at ${when(f.later, now)}.` : `Nothing in the next two hours. The next one leaves at ${when(f.later, now)}.`; }
/** The last day a timetable covers, from "20270320". */
export const until = (last) => `until ${ymd(last)}`;
export const stopLine = (s) => { const out = [s.bay && `Bay ${s.bay}`.replace(/^Bay (bay|platform|zone)/i, '$1'), s.side, s.note && s.note[0].toUpperCase() + s.note.slice(1), s.code && `Stop ${s.code}`].filter(Boolean), low = out.map((x) => x.toLowerCase()); return out.filter((x, i) => low.indexOf(low[i]) === i); };
/** Which way buses leave a stop, from degrees: what tells the two sides of a street apart. */
export const side = (d) => (d == null ? null : ['Northbound', 'Eastbound', 'Southbound', 'Westbound'][Math.round((((d % 360) + 360) % 360) / 90) % 4]);
/** The kinds of bike lines, best kept apart from cars first: [what they have in common, {kind: [name, what it is]}]. */
export const BIKES = [
  ['Away from cars', { trail: ['Trail', 'Paved, shared with people walking'], unpaved: ['Gravel trail', 'Unpaved, shared with people walking'], pbl: ['Protected bike lane', 'Posts, curbs or parked cars between you and traffic'], offst: ['Off-street path', 'Beside the street, on a bridge, or a short link'] }],
  ['Painted on the street', { buffered: ['Buffered bike lane', 'Paint only, with a striped gap beside traffic'], lane: ['Painted bike lane', 'Right beside traffic'], climb: ['Climbing lane', 'On the uphill side only'] }],
  ['Shared with cars', { greenway: ['Neighborhood greenway', 'A calm street with speed humps and few cars'], sharrow: ['Sharrows', 'Bikes and cars use the same lane'], unknown: ['No type recorded', 'On the city’s map without saying what it is'] }]];
export const bike = (kind) => BIKES.map((g) => g[1][kind]).find(Boolean);
const TYPE = / \((Sharrow|Painted Bike Lane|Protected Bike Lane|Neighborhood Greenway|Off-Street Bicycle Facility|Buffered Bike Lane|Unidentified|Multi-Use Trail|Climbing Lane|unpaved)\)$/;
/** A bike line's street or trail, without its type, which is said beside it. */
export const bikeName = (s) => s.replace(TYPE, '');
export const miles = (m) => (m < 0.95 ? `${Math.max(0.1, Math.round(m * 10) / 10)} mile${Math.round(m * 10) === 10 ? '' : 's'}` : m < 9.95 ? `${Math.round(m * 10) / 10} miles` : `${Math.round(m)} miles`).replace(/^1 miles/, '1 mile');
export const KINDS = [['Link light rail', ['link1', 'link2', 'linkT']], ['RapidRide and Swift', ['rapidride', 'swiftOR', 'swiftBL', 'swiftGN']], ['Frequent buses', ['frequent']], ['Other buses', ['local', 'shuttle', 'dart']], ['Rush-hour buses', ['peak']], ['Streetcars', ['streetcar']], ['Seattle Center Monorail', ['monorail']], ['Sounder and Amtrak', ['sounder']], ['Ferries', ['wsf', 'ferry', 'watertaxi']]];

// ---- timetables: minutes after the day's midnight, past 1440 for the night after it
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], noon = (d) => d * 86400000 + 20 * 3600000;
export const minute = (m) => `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${Math.floor(m / 60) % 24 < 12 ? 'AM' : 'PM'}`;
export const hour = (h) => `${((h + 11) % 12) + 1} ${h % 24 < 12 ? 'AM' : 'PM'}`;
export const mark = (n) => 'abcdefghijklmnopqrstuvwxyz'[n - 1] || '*';
export const dayShort = (d, today) => [d === today ? 'Today' : weekday(noon(d)).slice(0, 3), date(noon(d)).replace(/\D+/, '')];
export const dayLong = (d, today) => `${d === today ? 'Today, ' : ''}${weekday(noon(d))}, ${date(noon(d))}`;
/** First and last: "4:35 AM to 12:10 AM". */
export const span = (f) => (f.round ? 'All day and all night' : f.spans.length ? f.spans.map(([a, b]) => (a === b ? `At ${minute(a)}` : `${minute(a)} to ${minute(b)}`)).join(', then ').replace(/then At/g, 'then at') : '');
/** How often through the day: "Every 8 min until 11:08 PM, then every 16 min". */
export function often(list) {
  if (!list.length) return ''; const every = (o) => (o.steady ? `every ${o.every} min` : `about every ${o.every < 13 ? o.every : Math.round(o.every / 5) * 5} min`), joined = list.every((o, i) => !i || o.from === list[i - 1].until), text = joined ? list.map((o, i) => `${i ? 'then ' : ''}${every(o)}${i < list.length - 1 ? ` until ${minute(o.until)}` : ''}`).join(', ') : list.map((o) => `${every(o)} from ${minute(o.from)} to ${minute(o.until)}`).join(', '); return text[0].toUpperCase() + text.slice(1);
}
/** The days of the week a line runs, Sunday 0. */
export function weekdays(list) {
  if (!list) return ''; const k = list.join(''); if (k === '0123456') return 'Runs every day'; if (!k) return ''; if (k === '06') return 'Runs only on weekends'; if (list.length === 1) return `Runs only on ${DAYS[list[0]]}s`; const week = list.map((d) => (d === 0 ? 7 : d)).sort((a, b) => a - b), name = (d) => DAYS[d % 7]; return week.length > 2 && week.at(-1) - week[0] === week.length - 1 ? `Runs ${name(week[0])} to ${name(week.at(-1))}` : `Runs ${week.slice(0, -1).map(name).join(', ')} and ${name(week.at(-1))}`;
}
/** What sets this day apart from others of its name. */
export function special(f) {
  const d = noon(f.day); if (f.none) return { text: `No trips on ${weekday(d)}, ${date(d)}.${f.next ? ` The next ones are on ${weekday(noon(f.next))}, ${date(noon(f.next))}.` : ''}`, tone: f.special === 'none' ? 'warn' : '' }; if (f.special == null) return null; return { text: typeof f.special === 'number' ? `Runs its ${DAYS[f.special]} timetable on this ${weekday(d)}` : `Not its usual ${weekday(d)} timetable`, tone: 'warn' };
}
export const earlier = (n) => `Show ${count(n, 'earlier trip')}`, DONE = 'No more trips today.';
/** The last one for hours: a thing to know before you let it go. */
export const lastOne = (g, now) => (g.last.next == null || dayNumber(g.last.next - 3 * 3600000) > dayNumber(now - 3 * 3600000) ? 'Last one today' : `Last one until ${clock(g.last.next)}`);
/** A bus that changes its number at the end while you stay on. share: how many of them do. */
export const onward = (share, kind) => `${share > 0.95 ? 'Every' : share > 0.5 ? 'Most' : 'Some'} ${vehicle(kind)}${share > 0.95 || vehicle(kind) !== 'bus' ? (share > 0.95 ? '' : 's') : 'es'} ${share > 0.95 ? 'goes' : 'go'} on as`;

// ---- ferries
export const cars = (n) => (n == null ? null : n === 0 ? { text: 'Car deck full', tone: 'very' } : { text: `Room for ${count(n, 'car')}`, tone: n < 20 ? 'late' : 'soft' });
/** Where a boat is in its crossing. */
export function crossing(b, now) {
  if (b.left) return [{ text: `Left ${b.from} at ${clock(b.left)}` }]; if (!b.docked) return []; const late = b.planned && now - b.planned > 150000; return [{ text: `${late ? 'Still at' : 'At'} the dock in ${b.from}${b.planned ? `, ${late ? 'was due to leave' : 'leaves'} at ${clock(b.planned)}` : ''}`, tone: late ? 'late' : '' }];
}
export const till = (at) => `Until ${weekday(at)}, ${date(at)}, ${clock(at)}`;
export const LEVELS = ['Not running as usual', 'Changes', 'Good to know'], MISSING = 'Some agencies’ notices haven’t come through. Check with yours before a trip you can’t miss.', WAITING = 'The agencies’ notices haven’t arrived yet.', QUIET = 'No agency has a notice out now.';
export const CAMERAS = 'Cameras and terminal guide', ARRIVE = 'When to arrive with a car';

// ---- trips
export const ENDS = { from: 'From', to: 'To' }, ASK = { from: 'Where do you start?', to: 'Where to?' }, SWAP = 'Swap start and end', PICKS = 'Places to choose', WAYS = 'Ways to go', RUNS = 'Other times to leave', LOOKING = 'Looking for ways to go…', LOOK = 'Look again', STAY = 'Stay on board';
export const WHEN = { now: 'Leave now', at: 'Leave at', by: 'Arrive by' }, TAGS = { fastest: 'Fastest', fewest: 'Fewest changes', walk: 'Least walking', latest: 'Leaves latest' };
export const HERE = 'Your location', EARLIER = 'Earlier location', ON_MAP = 'A spot on the map', ELSEWHERE = 'Addresses and places', CREDIT = 'Found by Photon in © OpenStreetMap', NO_ADDRESSES = 'Addresses can’t be looked up right now.', FINDING = 'Finding where you are…', OUTSIDE = 'That place is outside the area this map covers.', CANT_SAVE = 'This browser doesn’t let the map save anything.';
export const AIM = { from: 'Press the map where you start', to: 'Press the map where you’re going' }, spot = (by) => (by ? `Near ${by}` : 'Spot on the map');
export const trip = (p) => (p.to ? `Trip to ${p.to.name}` : p.from ? `Trip from ${p.from.name}` : 'Trip');
/** A day to choose, given today's: "Today", "Tomorrow", "Thu, Dec 31". */
export const day = (d, today) => { const noon = d * 86400000 + 20 * 3600000; return d === today ? 'Today' : d === today + 1 ? 'Tomorrow' : `${weekday(noon).slice(0, 3)}, ${date(noon).replace(/^(\w{3})\w*/, '$1')}`; };
/** When to leave; for: the moment asked about, whose day the card already shows. */
export const leaves = (at, now, walk, asked) => { if (walk) return 'Leave any time'; const m = minutes(at, now); return m < 1 ? 'Leave now' : m < 60 ? `Leave in ${m} min` : `Leave at ${when(at, asked ?? now)}`; };
export const lasts = (ms) => { const m = Math.max(1, Math.round(ms / 60000)), h = Math.floor(m / 60); return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; }, long = (ms) => `${lasts(ms)} trip`, waits = (ms) => `Wait ${lasts(ms)}`;
/** The day something ends when that isn't the day asked about: "tomorrow", "on Friday", or ''. The hours before four belong to the evening before. */
export const nextDay = (at, asked, now) => { const late = at - 4 * 3600000; return dayNumber(late) <= dayNumber(asked) ? '' : dayNumber(at) - dayNumber(now) === 1 ? 'tomorrow' : `on ${weekday(at)}`; };
/** The lines of a trip, one after another: "44, then 1 Line". */
export const by = (rides, lines) => (rides.length ? rides.map((r) => line(lines[r.line]).replace(/^Route /, '')).join(', then ') : 'Walk all the way');
export const stop = (s) => s.name + (s.bay ? `, ${stopLine({ bay: s.bay })[0]}` : ''), off = (s) => `Get off at ${stop(s)}`;
export const walk = (l) => `Walk ${l.min} min`, sign = (l) => `to ${l.to}${l.via ? ` via ${l.via}` : ''}`, stretch = (l) => `${count(l.n, 'stop')}, ${lasts(l.arrive - l.leave)}`;
/** How one ride of a trip is doing: {text, tone} or null when it is too far ahead to say. */
export function running(x, at, now) { if (x.cancelled) return { text: 'This trip is cancelled', tone: 'very' }; if (x.from === 'plan') return at - now < 3600000 ? { text: NOT_TRACKED, tone: 'soft' } : null; const l = lateness(x.late), s = seats(x.full); return s && s.level > 2 ? { text: `${l.text}. ${s.text}`, tone: l.tone === 'good' ? s.tone : l.tone } : l; }
/** Why a trip can't be made any more, or that it has begun: {short, long} or null. */
export function trouble(r, lines) {
  const b = r.broken, name = (i) => line(lines[i]); if (b?.what === 'cancelled') return { short: 'Cancelled', long: `${name(b.line)} at ${clock(b.at)} is cancelled.` }; if (b?.what === 'missed') return { short: 'Misses a change', long: `${name(b.after)} would now arrive too late for ${name(b.line)} at ${clock(b.at)}.` };
  if (b?.what === 'late') return { short: 'Too late to catch', long: `You would have had to leave at ${clock(b.at)}.` }; if (r.left) return { short: `Left at ${clock(r.left)}`, long: `${name(r.legs.find((l) => l.t === 'ride').line)} left at ${clock(r.left)}.` }; return null;
}
export const found = (n, first, asked, now) => (n ? `${count(n, 'way')} to go. The first gets there at ${clock(first.runs[0].arrive)}${((d) => d && ` ${d}`)(nextDay(first.runs[0].arrive, asked, now))}.` : '');
/** Why there is no way to go, and what would help. */
export const nothing = (why, p) => ({ there: 'You are there already. Choose another place.', start: `No bus, train or boat stops near ${p.from.name}.`, end: `No bus, train or boat stops near ${p.to.name}.`, soon: 'Nothing gets there by then from now. Choose a later time.', load: 'The timetables didn’t load. Check your connection.', nowhere: 'One of these places isn’t on this map.' })[why] || (p.at == null ? 'No trip we know of goes between these places in the hours ahead. Try another time.' : 'No trip we know of goes between these places then. Try another time.');
export const noPlace = (text, failed) => `Nothing by the name “${text}” on this map.${failed ? ` ${NO_ADDRESSES}` : ''}`;
export const savedTrip = (s) => (s.orig?.name && s.dest?.name ? `${s.orig.name} to ${s.dest.name}` : s.name);
export { clock };

// ---- places, areas, lists
export const GO_HERE = 'Go here', START_HERE = 'Start here', NEAR = 'Near you', MIDDLE = 'Use the middle of the map', MIDDLE_NAME = 'The middle of the map', SPOT = 'A spot on the map', ON_ASK = 'Rides on request';
export const WHERE = { off: 'Show where I am', on: 'Stop showing where I am', turn: 'Stop turning the map' };
export const nearNone = (f) => (f.any ? (f.later ? `Nothing leaves within a 20-minute walk before ${clock(f.later)}.` : 'Nothing leaves within a 20-minute walk in the next two hours.') : 'No stop within a 20-minute walk. This map covers Bellingham to Olympia.');
export const area = (a) => (a.kind === 'flex' ? `Metro Flex, ${a.name}` : a.kind === 'access' ? 'Access paratransit' : 'DART');
export const AREA = { flex: 'A van picks you up anywhere in this area and takes you anywhere else in it, for one bus fare. It comes when you ask, not on a timetable.', dart: 'This bus can leave its street and pick you up inside the shaded area.', access: 'Door-to-door rides for people whose disability keeps them from using the bus. It runs within about three quarters of a mile of all-day bus lines, at the hours those lines run.' };
export const BOOK = { flex: 'Ask for a ride when you need it, in the Metro Flex app or at 206-258-7739.', dart: 'Ask at least two hours ahead, at 1-866-261-3278.', access: 'You apply once. After that, book one to seven days ahead, online or at 206-205-5000.' };
export const BOOKING = { flex: ['https://kingcounty.gov/en/dept/metro/travel-options/metro-flex', 'How Metro Flex works'], dart: ['https://kingcounty.gov/en/dept/metro/travel-options/bus/dart', 'How DART works'], access: ['https://kingcounty.gov/en/dept/metro/travel-options/accessible-services/access-transportation', 'How to apply for Access'] };
export const OPEN = ['Monday to Friday', 'Saturday', 'Sunday'];
export const opening = (s) => (s ? s.replace(/\b(am|pm)\b/gi, (x) => x.toUpperCase()) : 'No rides');
export const SAVED = 'Saved', NOTHING_SAVED = 'Nothing saved yet. Open a line or a stop, or plan a trip, and press the star.';
export const NIGHT = 'Night buses and trains', ALL_NIGHT = 'All night', SOME_NIGHT = 'A few trips after midnight', nightly = (x) => `${count(x.trips, 'trip')} between midnight and 4 AM${x.nights === 'some' ? ', not every night' : ''}`;
export const SNOW = 'Snow routes', SNOW_ON = 'These lines are on their snow routes now.', SNOW_NETWORK = 'Metro’s Emergency Snow Network is running. Only its lines run, on snow routes.', SNOW_OFF = 'No line is on its snow route now.', SNOW_KEEP = 'These lines are meant to keep running in snow', ON_SNOW = 'Its snow route is dashed on the map', ON_SNOW_NO_PATH = 'On its snow route', SNOW_FAILED = 'The snow routes didn’t load. Metro’s page has them.';
export const snowNews = (s, name) => (s.network ? 'Metro’s Emergency Snow Network is running' : s.all || s.lines.length > 4 ? 'Snow routes are running' : `On snow routes: ${s.lines.map(name).join(', ')}`);
/** Pages the search box knows: [page, name, words that mean it]. */
export const GUIDES = [['night', NIGHT, ['night', 'owl', 'late night', 'all night', 'overnight', 'after midnight']], ['snow', SNOW, ['snow', 'winter', 'ice', 'icy']], ['alerts', 'Notices', ['notices', 'alerts', 'delays', 'detours', 'closures', 'cancellations', 'elevators']], ['bikes', 'Bike lines', ['bike', 'bicycle', 'cycling', 'trails']], ['saved', SAVED, ['saved', 'favorites', 'favourites', 'starred', 'my stops']]];
export const KEY = 'Map key', KEY_FOR = 'What the lines, colors and marks mean', SHADE = { light: 'Dark map', dark: 'Light map' }, MARKS_HEAD = 'Marks on the map';
export const kindly = (k) => { const n = count(k.lines, 'line'), mid = k.midday * 2 >= k.lines ? `mostly every ${k.some === k.most ? k.some : `${k.some} to ${k.most}`} min at midday` : 'most of them not at midday'; return `${n}, ${mid}. ${k.weekend === k.lines ? 'All run' : k.weekend ? `${k.weekend} ${k.weekend === 1 ? 'runs' : 'run'}` : 'None run'} on weekends.`; };
export const MARKS = [['live', 'A vehicle where it is now, as it reports it'], ['plan', 'A vehicle where the timetable puts it. It isn’t reporting'], ['oneway', 'Service runs only the way the arrows point'], ['station', 'A station or terminal'], ['stop', 'A stop, once you zoom in'], ['asked', 'Rides on request in this area'], ['out', 'A line that isn’t running']];
export const LOOKS = [['thick', 'Thicker lines'], ['numbers', 'More numbers']];
export const EXTRAS = [['vehicles', 'Vehicles'], ['stops', 'Stops'], ['asked', 'Rides on request'], ['access', 'Access paratransit area'], ['landmarks', 'Parks and landmarks']];
export const SITE = 'Puget Sound Transit Map', SHARE = 'Share', COPIED = 'Link copied', NOT_COPIED = 'This browser didn’t let the map copy the link. It is in the address bar.';
