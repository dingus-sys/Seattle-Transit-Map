// A stop's page lists each bus once: the agency's late bus replaces its timetable trip even though the two
// word its sign differently, the other way's buses at the same minute stay, and two buses running close
// together are both there. Then the planner: "Kent Station" is the Sounder station, and a late train's
// card and its first step give the same time. Real browser, made-up agency answers, clock held at a Wednesday noon.
// Usage (site served on :8765): node tools/test_stop_live_match.js
const { loadPlaywright, routeMapLibre } = require('./pw');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const NOON = Date.parse('2027-01-13T12:00:00-08:00'), MIN = 60000;
const clockOf = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
const msOf = (clock) => { const [, h, m] = clock.match(/(\d+):(\d+)/); return NOON + ((h % 12) * 60 + +m) * MIN; };

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  const open = async (answer) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
    await page.clock.setFixedTime(NOON);
    await routeMapLibre(page);
    await page.route(/openfreemap|photon|wsdot|passio|ridewta/, (r) => r.abort());
    await page.route(/transit-proxy|onebusaway|workers\.dev/, async (r) => {
      const stop = (r.request().url().match(/arrivals-and-departures-for-stop\/([^.?]+)/) || [])[1];
      const list = stop && answer ? await answer(decodeURIComponent(stop)) : null;
      if (!list) return r.abort();
      return r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ code: 200, currentTime: NOON, data: { references: {}, entry: { arrivalsAndDepartures: list } } }) });
    });
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 90000 });
    return page;
  };
  const trip = (routeId, head, sch, late, n) => ({ routeId, tripId: 'trip-' + n, tripHeadsign: head, scheduledDepartureTime: sch, predictedDepartureTime: sch + late * MIN, predicted: true,
    vehicleId: '1_' + (8200 + n), lastUpdateTime: NOON, departureEnabled: true, tripStatus: { lastKnownLocation: { lat: 47.6, lon: -122.33 }, lastLocationUpdateTime: NOON } });
  const groups = async (page, stop) => {
    await page.evaluate((s) => { location.hash = 'stop-' + s; }, stop);
    await page.waitForSelector('.dep-group', { timeout: 60000 });
    await page.waitForTimeout(1500);
    return page.evaluate(() => [...document.querySelectorAll('.dep-group')].map((g) => ({
      head: `Route ${g.querySelector('.badge').textContent.trim()} to ${g.querySelector('.dep-group-head').textContent.replace(/\s+/g, ' ').trim()}`,
      rows: [...g.querySelectorAll('.sc-row')].map((r) => r.title.match(/(Live prediction|Scheduled|Estimated)\D*(\d+:\d+ [AP]M)/).slice(1).join(' ')),
    })).filter((g) => /Route 40 /.test(g.head)));
  };
  try {
    const plain = await open(null);
    const table = await groups(plain, 'kcm-500');
    await plain.close();
    const south = table.find((g) => /Downtown Seattle/.test(g.head)), north = table.find((g) => /Northgate/.test(g.head));
    const times = south.rows.map((r) => msOf(r.split(' ').slice(-2).join(' ')));
    const gap = Math.round((times[1] - times[0]) / MIN);
    const page = await open((stop) => (stop === '1_500' ? [
      trip('1_102574', 'Downtown Seattle', times[0], gap - 1, 1), // so late that the next bus is a minute behind it
      trip('1_102574', 'Downtown Seattle', times[1], 0, 2),
    ] : []));
    const now = await groups(page, 'kcm-500');
    const s = now.filter((g) => !/Northgate/.test(g.head)), n = now.find((g) => /Northgate/.test(g.head));
    check('one group for the buses the agency and the timetable name differently', s.length === 1, s.map((g) => g.head).join(' | '));
    const want = [`Live prediction ${clockOf(times[1] - MIN)}`, `Live prediction ${clockOf(times[1])}`];
    check('a late bus is there once, at its live time, with the next bus close behind it', JSON.stringify(s[0].rows.slice(0, 2)) === JSON.stringify(want), s.map((g) => g.rows.join(', ')).join(' | '));
    check('the timetable goes on after them', s[0].rows[2] === south.rows[2], `${s[0].rows[2]} for ${south.rows[2]}`);
    check("the other way's buses stay", n && JSON.stringify(n.rows) === JSON.stringify(north.rows), n && n.rows.join(', '));
    // the small stop card: a live answer for one route leaves the other routes' timetable departures in
    // it (Dec 27: they vanished until the live route's buses had gone), and a bus that left early is not listed again
    const small = await page.evaluate(async ({ sch }) => {
      const a = window.__atlas, plain = (h) => { const d = document.createElement('div'); d.innerHTML = h; return [...d.querySelectorAll('.sc-row')].map((r) => ({ r: r.dataset.route, t: r.querySelector('.num').textContent, live: /Live/.test(r.textContent) })); };
      const st = a.stopIndex('kcm-500'), keys = [st.key], ids = ['kcm-500'];
      const cache = a.depCache().byStop, had = new Map(cache);
      cache.clear(); const table = plain(a.depRowsHTML(keys, ids, { limit: 40 }));
      had.forEach((v, k) => cache.set(k, v));
      const mixed = plain(a.depRowsHTML(keys, ids, { limit: 40 }));
      const e = cache.get('1_500'), first = e.list[0];
      e.list = [{ ...first, sch, at: Date.now() - 60000 }]; // left a minute ago, ahead of its timetable time
      const early = plain(a.depRowsHTML(keys, ids, { limit: 40 }));
      return { table, mixed, early };
    }, { sch: times[0] });
    const others = (l) => l.filter((x) => !/-40$/.test(x.r)).map((x) => x.r + ' ' + x.t);
    check('a stop card keeps the routes that have no live time', others(small.table).length > 0 && small.mixed.some((x) => x.live)
      && others(small.table).slice(0, 3).every((x) => others(small.mixed).includes(x)), JSON.stringify({ table: others(small.table).slice(0, 4), mixed: others(small.mixed).slice(0, 4) }));
    const s40 = (l) => l.filter((x) => /-40$/.test(x.r) && x.t === clockOf(times[0])).length;
    check('a bus that left early is not listed again as scheduled', s40(small.table) > s40(small.early), `${s40(small.table)} in the timetable, ${s40(small.early)} after it left`);
    await page.close();

    // stop 531, across 3rd Ave, is drawn as part of 500 and has its own answer
    const due = msOf(north.rows[0].split(' ').slice(-2).join(' '));
    const both = await open((stop) => (stop === '1_531' ? [trip('1_102574', 'Northgate Station Fremont', due, 3, 4)] : []));
    const across = (await groups(both, 'kcm-500')).find((g) => /Northgate/.test(g.head));
    check('a stop merged from both sides of the street has live times for both', across && across.rows.some((r) => r === `Live prediction ${clockOf(due + 3 * MIN)}`)
      && !across.rows.includes(north.rows[0]), across && across.rows.join(', '));
    await both.close();

    let release; const card = new Promise((r) => { release = r; });
    const plan = await open(async () => { const sch = await card; return [trip('40_100479', 'Federal Way Downtown', sch, 5, 3)]; });
    await plan.click('#planTripBtn');
    await plan.fill('#dirDest', 'Kent Station');
    await plan.waitForTimeout(500);
    const first = await plan.$eval('#dirSuggestions', (e) => e.innerText.trim().split('\n')[0]);
    check('"Kent Station" offers the Sounder station first', first === 'Kent Sounder Station', first);
    for (const [id, name] of [['#dirOrig', 'Northgate'], ['#dirDest', 'Kent Des Moines']]) { await plan.fill(id, name); await plan.waitForTimeout(400); await plan.press(id, 'Enter'); await plan.waitForTimeout(400); }
    await plan.waitForSelector('.step-soonest', { timeout: 60000 });
    const text = (sel) => plan.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim());
    const before = await text('.step-soonest');
    release(msOf(before.match(/\d+:\d+ [AP]M/)[0]));
    await plan.waitForFunction(() => document.querySelector('.trip-soonest-pill.is-live'), null, { timeout: 30000 }).catch(() => {});
    const pill = await text('.trip-card.active .trip-soonest-pill'), step = await text('.step-soonest');
    const at = clockOf(msOf(before.match(/\d+:\d+ [AP]M/)[0]) + 5 * MIN);
    check("a late train's card gives its live time and how late it is", pill.includes(`${at}, 5 min late`), pill);
    check('and so does its first step', step.includes(`${at}, 5 min late`), step);
  } finally {
    await browser.close();
  }
  const good = results.filter(Boolean).length;
  console.log(`${good}/${results.length} passed`);
  process.exit(good === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
