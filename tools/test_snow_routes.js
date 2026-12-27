// Snow routing: when Metro says routes are on their snow routes, the map draws them (from the county's
// "Adverse Weather Reroutes" layer, mocked here with a cut of the real one) and says so.
// Usage (site served on :8765): node tools/test_snow_routes.js
const fs = require('fs');
const path = require('path');
const { loadPlaywright, routeMapLibre } = require('./pw');

const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const FIXTURE = fs.readFileSync(path.join(__dirname, 'snow_fixture.geojson'), 'utf8');

(async () => {
  const pw = loadPlaywright();
  const browser = await pw.chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  const open = async ({ county = 'ok' } = {}) => {
    // no service worker (it would fetch past the routes below) and no live feeds: a real notice must
    // never arrive in the middle of a test
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => Object.defineProperty(window, 'ATLAS_LIVE', { value: null, writable: false }));
    const page = await ctx.newPage();
    await routeMapLibre(page);
    page.asked = 0;
    await page.route('https://services.arcgis.com/**', (r) => {
      page.asked++;
      return county === 'ok' ? r.fulfill({ body: FIXTURE, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } }) : r.abort();
    });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading').hidden === true, null, { timeout: 120000 });
    return page;
  };
  // notices as readAlerts takes them: [header, desc, routes named ('11') or none], Metro's unless told
  const say = (page, notices, [agency, prefix] = ['1', 'metro-']) => page.evaluate(([notices, agency, prefix]) => {
    const A = window.__atlas, T = A.alertTools, now = Date.now() / 1000;
    const raw = (id) => A.routeById(id).rt[0].split('_')[1];
    T.load(T.readAlerts(agency, notices.map(([header, desc, routes], i) => ({ id: 'n' + i + Math.random(), periods: [], url: '', effect: 4, header, desc,
      ents: routes && routes.length ? routes.map((r) => ({ agency, route: raw(prefix + r) })) : [{ agency }] })), now));
  }, [notices, agency, prefix]);
  const state = async (page) => { await page.waitForTimeout(700); return page.evaluate(() => window.__atlas.snowState()); };
  const panel = (page) => page.evaluate(() => document.querySelector('.sheet')?.innerText || '');

  try {
    const page = await open();
    let s = await state(page);
    check('no snow: nothing drawn and the county layer is not asked', s.routes.length === 0 && !s.all && s.drawn.length === 0 && page.asked === 0, JSON.stringify(s) + ' asked ' + page.asked);

    // ---- wording that is not a snow route
    for (const [what, header, desc] of [
      ['an ad hoc road-condition reroute', 'Route 11 is rerouted off E John St today due to road conditions.', ''],
      ['advice before winter', 'Winter is coming', 'Learn your snow route before it snows. Check snow routes online.'],
      ['Snowflake Lane', 'Route 11 will be rerouted due to the Snowflake Lane and holiday traffic.', ''],
      ['a return to normal', 'Route 11 has returned to regular routing', 'Route 11 is no longer on its snow route.'],
      ['a notice that there are none', 'There are no snow routes in effect.', ''],
      ['a route that is not on its snow route', 'Route 11 is not on its snow route', 'Route 11 is not operating on its snow route today.'],
      ['an emergency network that is not active', 'The Emergency Snow Network is not in effect', ''],
      ['a plan for tomorrow', 'Metro buses will operate on snow routes tomorrow', ''],
      ['the emergency network announced a day ahead', 'Metro will activate its Emergency Snow Network on Tuesday', ''],
    ]) {
      await say(page, [[header, desc, ['11']]]);
      s = await state(page);
      check(`${what} does not switch to snow routes`, s.routes.length === 0 && !s.all && !s.esn && s.drawn.length === 0, JSON.stringify(s));
    }

    // ---- one route on its snow route
    await say(page, [['Route 11 is operating on its snow route', 'Due to icy roads. Buses may be delayed.', ['11']]]);
    s = await state(page);
    check('a route on its snow route is detected and drawn', s.routes.join() === 'metro-11' && s.drawn.join() === 'metro-11' && !s.all, JSON.stringify(s));
    check('the county layer is asked once', page.asked === 1, 'asked ' + page.asked);
    check('only the current snow path is drawn: replaced versions and other routes\' shuttles are left out', s.segments === 1, 'segments ' + s.segments);
    const kind = await page.evaluate(() => { const A = window.__atlas; return { kind: A.alerts().list[0].scope.kind, label: A.alerts().list[0].scope.label, susp: A.alertTools.isRouteSuspended(A.routeById('metro-11')) }; });
    check('its notice reads "Snow route", not a suspension', kind.kind === 'snow' && kind.label === 'Snow route' && !kind.susp, JSON.stringify(kind));
    await say(page, [['Route 11 is not serving E John St', 'Route 11 is not serving stops on E John St because it is on its snow route.', ['11']]]);
    s = await state(page);
    check('"not serving ... because it is on its snow route" still counts', s.routes.join() === 'metro-11', JSON.stringify(s));
    let text = await panel(page);
    check('the home panel says snow routes are running and names the route', /snow routes are running/i.test(text) && /\b11\b/.test(text), text.slice(0, 160).replace(/\n/g, ' '));
    await page.evaluate(() => { location.hash = 'route-metro-11'; });
    await page.waitForTimeout(1500);
    check('its route page says it is on its snow route', /on its snow route/i.test(await panel(page)));
    await page.evaluate(() => { location.hash = 'route-metro-5'; });
    await page.waitForTimeout(1500);
    s = await state(page);
    check('with another route open, route 11\'s snow path is not drawn over it', s.drawn.length === 0 && !/on its snow route/i.test(await panel(page)), JSON.stringify(s));
    await page.evaluate(() => { location.hash = ''; });
    await page.waitForTimeout(1200);
    await page.click('#snowHide');
    s = await state(page);
    check('"Hide on map" takes the paths off and keeps the notice', s.drawn.length === 0 && /snow routes are running/i.test(await panel(page)), JSON.stringify(s));
    await page.click('#snowHide');

    // ---- an agency whose snow routes can't be drawn (Community Transit's real wording)
    await say(page, [['Route 130: Snow route in effect. More at www.communitytransit.org/snow', '', ['130']]], ['29', 'ct-']);
    s = await state(page);
    text = await panel(page);
    const link = await page.evaluate(() => [...document.querySelectorAll('.snow-card a')].map((a) => a.href).join(' '));
    check('a Community Transit snow route is listed with no path promised, and a link to its snow maps',
      s.routes.join() === 'ct-130' && s.drawn.length === 0 && /no snow path to draw for community transit/i.test(text) && !/dashed/i.test(text) && /communitytransit\.org\/snow/.test(link), text.slice(text.search(/snow routes are running/i), 600).replace(/\n/g, ' ') + ' ' + link);
    const snowMap = async (id) => {
      await page.evaluate((id) => { location.hash = 'route-' + id; }, id);
      await page.waitForFunction((id) => { const b = document.querySelector('#routeSnow .snow-banner'); return b && document.querySelector('.sheet').innerText.length > 0 && location.hash === '#route-' + id; }, id, { timeout: 20000 }).catch(() => {});
      return page.evaluate(() => [...document.querySelectorAll('#routeSnow a')].map((a) => a.href).join(' '));
    };
    const m130 = await snowMap('ct-130');
    await say(page, [['Swift Blue: Snow route in effect. More at www.communitytransit.org/snow', '', ['swift-blue']]], ['29', 'ct-']).catch((e) => e);
    const mBlue = await snowMap('ct-swift-blue');
    check('a Community Transit route page links to that route\'s own snow map', /\/snowmaps\/map130_snow\.png$/.test(m130) && /\/snowmaps\/mapSwiftBlue_snow\.png$/.test(mBlue), m130 + ' | ' + mBlue);
    await page.evaluate(() => { location.hash = ''; });
    await say(page, [['Route 11 and the A Line are operating on snow routes', '', ['11', 'a-line']]]);
    const [m11, mA] = [await snowMap('metro-11'), await snowMap('metro-a-line')];
    check('a Metro route page links to that route\'s own map on Metro\'s site', /\/schedules-and-maps\/011\.html#route-map$/.test(m11) && /\/schedules-and-maps\/a-line\.html#route-map$/.test(mA), m11 + ' | ' + mA);
    await page.evaluate(() => { location.hash = ''; });
    await say(page, [['Route 11 is operating on its snow route', '', ['11']]]);

    // ---- it ends
    await say(page, []);
    s = await state(page);
    check('when the notices go, the paths and the card go', s.routes.length === 0 && s.drawn.length === 0 && !/snow routes are running/i.test(await panel(page)), JSON.stringify(s));

    // ---- everything on snow routes
    await say(page, [['All bus routes in Metro\'s snow areas are operating via snow routes', 'As of 4:30 AM, King County Metro is operating all service via designated snow routes until further notice. If your bus does not have a pre-planned snow route, it will operate its regular route.', []]]);
    s = await state(page);
    check('a systemwide notice draws every snow path', s.all && ['metro-11', 'metro-2', 'metro-62', 'metro-a-line'].every((id) => s.drawn.includes(id)), JSON.stringify(s));
    await say(page, []);

    // ---- Emergency Snow Network
    await say(page, [['Metro\'s Emergency Snow Network is in effect today', '', []]]);
    s = await state(page);
    check('the Emergency Snow Network switches the map to the snow routes view', s.esn && s.filter === 'snow', JSON.stringify(s));
    await page.click('#onlyPill');
    await say(page, [['Metro\'s Emergency Snow Network is in effect today', 'Updated.', []]]);
    s = await state(page);
    check('once the rider turns that view off, it stays off', s.filter !== 'snow', JSON.stringify(s));
    await say(page, []);

    // ---- by hand, with no storm
    await page.click('#toolLayersBtn');
    await page.click('[data-f="snow"]');
    s = await state(page);
    check('the Snow Routes view shows the snow paths any time', s.drawn.includes('metro-11') && s.drawn.includes('metro-2'), JSON.stringify(s));
    check('no page errors', page.errors.length === 0, page.errors.join(' | '));

    // ---- the emergency network starts while the rider is on another panel
    const p3 = await open();
    await p3.click('#openLayers');
    await say(p3, [['Metro\'s Emergency Snow Network is in effect today', '', []]]);
    s = await state(p3);
    const view = await p3.evaluate(() => document.getElementById('panel').dataset.view);
    check('the emergency network does not pull the rider off another panel', s.esn && view === 'layers' && s.filter === null, view + ' ' + JSON.stringify(s));
    await p3.click('#back');
    await p3.click('#snowShowNet', { timeout: 5000 }).catch(() => {});
    s = await state(p3);
    check('the home card then opens the snow network view', s.filter === 'snow' && s.drawn.includes('metro-11'), JSON.stringify(s));

    // ---- the county layer cannot be reached
    const p2 = await open({ county: 'down' });
    await say(p2, [['Route 11 is operating on its snow route', '', ['11']]]);
    await p2.waitForTimeout(1200);
    check('if the county layer is unreachable the card says so and nothing breaks', /couldn.t load the snow paths/i.test(await panel(p2)) && p2.errors.length === 0, p2.errors.join(' | '));
  } catch (e) {
    check('the test ran to the end', false, String(e.message || e).split('\n')[0]);
  } finally {
    await browser.close();
    console.log(`${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
  }
})().catch((e) => { console.error(e); process.exit(1); });
