// What each service alert is filed as, on real notices from every agency's feed (Dec 23, 2026, in
// alert_fixture.json; each label was read and agreed by hand), and which of them close a stop.
// No browser: runs app.js's own functions. Usage: node tools/test_alert_scope.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
const cut = (from, to) => {
  const i = src.indexOf(from), j = src.indexOf(to, i);
  if (i < 0 || j < 0) throw new Error(`app.js no longer has "${i < 0 ? from : to}"`);
  return src.slice(i, j);
};
const code = cut('  function snowSays(text)', '\n  }\n') + '\n  }\n'
  + cut('  // how much it matters: a trip or service', '  // Agency feed alerts -> {')
  + cut('  const alertActive =', '  // the whole route is out')
  + cut('  const stopIdsOf =', '  const stopIsSuspended =');
const make = (alerts, stopIndex) => vm.runInNewContext(`(() => { ${code}; return { alertLevel, alertScope, stopState }; })()`, { alerts, stopIndex });
const { alertLevel, alertScope } = make({}, {});

let pass = 0, fail = 0;
const check = (name, ok, got) => { if (ok) pass++; else { fail++; console.log(`FAIL ${name}${got === undefined ? '' : `: got ${got}`}`); } };

const parseAlerts = vm.runInNewContext(`(() => {
  ${cut('  function varint(r)', '  function parseVehicles(u8)')}
  ${cut('  function parseAlerts(u8)', '  // how much it matters: a trip or service')}
  return parseAlerts;
})()`, { TextDecoder });
// All fixture fields have short, length-delimited payloads.
const field = (number, value) => {
  const bytes = Buffer.from(value);
  return Buffer.concat([Buffer.from([number * 8 + 2, bytes.length]), bytes]);
};
const trip = (route) => field(4, Buffer.concat([field(1, 'trip-1'), ...(route ? [field(5, route)] : [])]));
const alertEntity = (id, selector) => field(2, Buffer.concat([
  field(1, id), field(5, Buffer.concat([field(5, selector), field(10, field(1, field(1, id)))])),
]));
const route = field(2, '100263');
const unrelated = alertEntity('other alert', field(2, '100479'));
const feed = (selector) => Buffer.concat([field(1, field(1, '2.0')), alertEntity('trip alert', selector), unrelated]);
const expectTripFeed = (name, selector) => {
  try {
    const [first, second, ...rest] = parseAlerts(feed(selector));
    const entity = first?.ents[0];
    check(name, first?.id === 'trip alert' && entity?.route === '100263' && entity.trip && entity.tripId === 'trip-1'
      && second?.id === 'other alert' && second.ents[0]?.route === '100479' && !rest.length, JSON.stringify([first, second, ...rest]));
  } catch (error) {
    check(name, false, error.message);
  }
};
expectTripFeed('outer trip-selector route alone preserves both alerts', Buffer.concat([route, trip()]));
expectTripFeed('nested trip route alone preserves both alerts', trip('100263'));
expectTripFeed('duplicate trip-selector route preserves both alerts', Buffer.concat([route, trip('100263')]));
expectTripFeed('outer route takes precedence over nested route', Buffer.concat([route, trip('100479')]));

const list = JSON.parse(fs.readFileSync(path.join(__dirname, 'alert_fixture.json'), 'utf8'));
for (const a of list) {
  const s = alertScope(a.ents, a.effect, a.title, a.desc), level = alertLevel(`${a.title} ${a.desc}`, a.effect, s);
  check(`"${a.title.slice(0, 80)}" is ${a.want.kind}, "${a.want.label}", level ${a.want.level}`,
    s.kind === a.want.kind && s.label === a.want.label && level === a.want.level, `${s.kind}, "${s.label}", level ${level}`);
}

// which notices close a stop: `serves` is every route that calls there
const scopeOf = (title, desc, ents = [{ route: 'x', stop: 's1' }], effect = 0) => alertScope(ents, effect, title, desc);
const state = (title, desc, routes, serves) => make(
  { byStop: new Map([['s1', [{ title, desc, routes: new Set(routes), scope: scopeOf(title, desc), periods: [[0, 0]] }]]]) },
  { s1: { id: 's1', routes: serves } }).stopState('s1');
const stops = [
  ['an elevator out leaves the stop open', 'The elevator at SR 520 & Evergreen Point Rd (WB) is out of service until further notice.', '', ['255', '270'], ['255', '270'], ''],
  ['a closed car park leaves the station open', 'Starting Monday, March 16, Sound Transit will close Kent Station’s northwest Sounder surface parking lot.', 'This closure will last the year.', ['S'], ['S'], ''],
  ['a closed stop is closed', 'Stop #45070 Union Ave NE & NE 8th St (NB) closed from Mon Nov 2 to Mon Jan 4 due to construction.', 'Affected routes:\n105\n\nGet on/off at:\nStop #54148 Union Ave NE & NE 7th St (NB)', ['105'], ['105', '240'], 'closed'],
  ['one with a temporary stop has moved', 'Stop #11400 15th Ave E & E Aloha St (SB) closed due to bus stop maintenance work.', 'Get on/off at:\nTemporary stop on 15th Ave E & E Aloha St', ['10'], ['10'], 'moved'],
  ['a detour of one route leaves the others', 'Route 240 is rerouted off 123rd Ave SE due to a road closure.', 'Affected stops:\nStop #65432 123rd Ave SE & SE 68th Pl (NB)', ['240'], ['240', '105'], ''],
  ['a detour of its only route closes it', 'Route 240 is rerouted off 123rd Ave SE due to a road closure.', 'Affected stops:\nStop #65432 123rd Ave SE & SE 68th Pl (NB)', ['240'], ['240'], 'closed'],
  ['a route leaving the stop for good leaves the others', 'Beginning Sat Oct 10, Route 62 to Sand Point will no longer serve stop #1530 S Jackson St & 5th Ave S (WB).', '*All other service will continue to serve this bus stop as usual.', ['62'], ['62', '7', '14'], ''],
];
for (const [name, title, desc, routes, serves, want] of stops) { const got = state(title, desc, routes, serves); check(name, got === want, `"${got}"`); }

// wording the captured day did not have
const words = [
  ['Route 67 trip to Northgate scheduled at 3:43 PM from Campus Pkwy is cancelled today', 'trip', '1 trip cancelled'],
  ['Route 11 is not operating today due to snow', 'route', 'Route suspended'],
  ['1 Line: free shuttle buses replace trains between Northgate and Roosevelt', 'segment', 'Shuttle for part of the line'],
  ['Valley Shuttle delayed up to 20 minutes', 'delay', 'Delays'],
  ['Escalator closed at Capitol Hill Station', 'facility', 'Escalator out'],
  ['ST Express runs a Sunday schedule on New Year\'s Day', 'schedule', 'Holiday schedule'],
  ['Route 48 holiday trips cancelled on Dec 24 at 5:10 PM from Mount Baker TC', 'trip', '1 trip cancelled'],
];
for (const [title, kind, label] of words) { const s = scopeOf(title, '', [{ route: 'x' }]); check(`"${title}"`, s.kind === kind && s.label === label, `${s.kind}, "${s.label}"`); }

// a notice about one direction of a route does not suspend the route; about both, it does
for (const [name, ents, kind, label] of [
  ['one direction suspended', [{ route: 'x', dir: 1 }], 'segment', 'One direction suspended'],
  ['two routes, one direction each', [{ route: 'x', dir: 1 }, { route: 'y', dir: 2 }], 'segment', 'One direction suspended'],
  ['both directions suspended', [{ route: 'x', dir: 1 }, { route: 'x', dir: 2 }], 'route', 'Route suspended'],
  ['one route whole, another one way', [{ route: 'x' }, { route: 'y', dir: 2 }], 'route', 'Route suspended'],
]) { const s = alertScope(ents, 1, 'Route 1 suspended', ''); check(name, s.kind === kind && s.label === label, `${s.kind}, "${s.label}"`); }

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
