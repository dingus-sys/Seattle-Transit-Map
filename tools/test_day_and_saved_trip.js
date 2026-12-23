// "Tomorrow" around a clock change, and a saved trip whose location arrives late. No browser.
// node tools/test_day_and_saved_trip.js
process.env.TZ = 'America/Los_Angeles';
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(process.env.APP_JS || path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
const fn = (name) => {
  const m = src.match(new RegExp(`\\n  function ${name}\\([\\s\\S]*?\\n  }\\n`));
  if (!m) throw new Error('missing ' + name);
  return m[0];
};
let bad = 0, n = 0;
const check = (what, got, want) => { n++; const ok = got === want; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}${ok ? '' : ` (got ${got}, want ${want})`}`); };

// the clocks go back on Nov 7, 2027 (25 h) and forward on Mar 14, 2027 (23 h)
const show = new Function('NOW', 'D', `const wallNow = () => new Date(NOW); ${fn('formatDirTimeDisplay')} return formatDirTimeDisplay(new Date(D)).split(' · ')[0];`);
check('25-hour day: the next morning is Tomorrow', show('2027-11-07T00:20:00', '2027-11-08T09:00:00'), 'Tomorrow');
check('23-hour day: late on the eve, the next day is Tomorrow', show('2027-03-13T23:30:00', '2027-03-14T09:00:00'), 'Tomorrow');
check('23-hour day: and the day after it is not', show('2027-03-13T23:30:00', '2027-03-15T09:00:00'), 'Mon, Mar 15');
check('an ordinary day', show('2027-06-01T12:00:00', '2027-06-02T09:00:00'), 'Tomorrow');

const next = new Function('NOW', `const ymd = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
  const pacificAt = (date) => ({ day: ymd(date), secs: date.getHours() * 3600 + date.getMinutes() * 60, date });
  ${fn('planNextDay')} return planNextDay(pacificAt(new Date(NOW)));`);
check('25-hour day at 12:20 AM: the day after is Monday the 8th', next('2027-11-07T00:20:00'), '2027-11-8');
check('25-hour day at 11 PM', next('2027-11-07T23:00:00'), '2027-11-8');
check('23-hour day: 11:30 PM on its eve', next('2027-03-13T23:30:00'), '2027-3-14');
check('an ordinary evening', next('2027-06-01T23:59:00'), '2027-6-2');

(async () => {
  const run = async (after) => {
    const replies = [], opened = [];
    const ctx = vm.createContext({ Promise, userCoords: null, panelView: 'home', tripSerial: 0, text: '', $: () => ({ value: ctx.text }), openTripPlanner: (t) => opened.push(t.orig.name),
      navigator: { geolocation: { getCurrentPosition: (ok) => replies.push(ok) } } });
    const start = /openSavedTrip/.test(src) ? `let savedTripSeq = 0; ${fn('openSavedTrip')}` // the version before: no check at all
      : 'function openSavedTrip(t) { return Promise.all([resolveSavedEnd(t.orig), resolveSavedEnd(t.dest)]).then(([orig, dest]) => openTripPlanner({ orig, dest })); }';
    vm.runInContext(`${fn('resolveSavedEnd')} ${start} this.open = openSavedTrip;`, ctx);
    const trip = (name) => ({ orig: { lat: 1, lon: 2, name: 'Your location', isLocation: true }, dest: { lat: 3, lon: 4, name } });
    const waits = [ctx.open(trip('Work'))];
    after(ctx, waits, trip);
    for (const ok of replies) ok({ coords: { latitude: 47.6, longitude: -122.3 } });
    await Promise.all(waits);
    return opened.length;
  };
  check('a saved trip opens when the location arrives', await run(() => {}), 1);
  check('a location that arrives after the rider opened a route opens nothing', await run((c) => { c.panelView = 'route'; }), 0);
  check('a location that arrives after the rider typed another place opens nothing', await run((c) => { c.text = 'Pike'; }), 0);
  check('a location that arrives after the planner was closed and opened again opens nothing', await run((c) => { c.tripSerial++; }), 0);
  const same = (() => { // from "Your location", saved downtown and opened again in Ballard
    const helpers = (src.match(/\n  const sameEnd = [^\n]*\n  const favTripIndex = [^\n]*\n/) || [''])[0];
    return new Function('trips', 'o', 'd', `const getFavs = () => ({ trips }); ${helpers} ${fn('isFavTrip')} return isFavTrip(o, d);`);
  })();
  const me = (lat) => ({ lat, lon: -122.3, name: 'Your location', isLocation: true }), work = { lat: 47.7, lon: -122.2, name: 'Work' };
  check('a trip saved from "Your location" is still saved somewhere else', same([{ orig: me(47.6), dest: work }], me(47.66), work), true);
  check('the same trip from a fixed place far away is not', same([{ orig: me(47.6), dest: work }], { lat: 47.66, lon: -122.3, name: 'Home' }, work), false);
  check('nor is one to another place', same([{ orig: me(47.6), dest: work }], me(47.6), { lat: 47.5, lon: -122.2, name: 'Gym' }), false);
  const early = src.includes('function earlyStatus(') ? new Function('f', 'h', `${fn('earlyStatus')} return earlyStatus(f, h).title;`) : (f) => `Service begins soon at ${f}`;
  check('4:07 AM first train, at 5 AM', early('4:07 AM', 5), 'Running since 4:07 AM');
  check('4:07 AM first train, at 3:30 AM', early('4:07 AM', 3.5), 'Service begins soon at 4:07 AM');
  check('a 4:30 PM first trip, at 5 AM', early('4:30 PM', 5), 'Service begins at 4:30 PM');
  check('two saved trips tapped: only the last one opens', await run((c, w, t) => { w.push(c.open(t('Home'))); }), 1);
  console.log(`${n - bad}/${n} passed`);
  process.exit(bad ? 1 : 0);
})();
