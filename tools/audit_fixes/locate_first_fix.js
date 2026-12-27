// After any feature has read the rider's position, the first Locate fix must still fly to the
// rider and open "Departures near you"; later fixes only follow; restarting Locate starts over.
const path = require('path');

const SITE = process.env.SITE;
const MAPLIBRE_JS = process.env.MAPLIBRE_JS || '';

// each entry is a way a rider makes the app read the position before tapping Locate
const READERS = {
  'saved trip': async (page) => {
    await click(page, '#toolSavedBtn');
    await click(page, '[data-fav-trip-plan="trip-1"]');
  },
  'plan trip to a place': async (page) => {
    // the delegated "Plan Trip Here" handler used by every card and popup
    await page.evaluate(() => {
      const b = document.createElement('button');
      Object.assign(b.dataset, { dirDestLat: '47.6193', dirDestLon: '-122.3206', dirDestName: 'Capitol Hill' });
      document.body.appendChild(b);
      b.click();
      b.remove();
    });
  },
  'planner current-location button': async (page) => {
    await click(page, '#planTripBtn');
    await click(page, '#dirOrigLoc');
  },
};

const view = (page) => page.evaluate(() => document.getElementById('panel').dataset.view);
const waitView = (page, v) => page.waitForFunction((x) => document.getElementById('panel').dataset.view === x, v, { timeout: 10000 });

// run the element's real click handler
async function click(page, selector) {
  await page.waitForSelector(selector, { state: 'attached', timeout: 10000 });
  await page.$eval(selector, (el) => el.click());
}

async function readPosition(page, name) {
  const before = await page.evaluate(() => window.__reads);
  await READERS[name](page);
  await waitView(page, 'directions');
  await page.waitForFunction((n) => window.__reads > n, before, { timeout: 10000 });
  await click(page, '#dirClose');
  await waitView(page, 'home');
}

// deliver one GPS fix to the running watch and report what the app did with it
function fix(page, latitude, longitude) {
  return page.evaluate(([lat, lon]) => {
    if (!window.__watch) return null;
    window.__flights = [];
    window.__eases = [];
    window.__watch(lat, lon);
    return {
      view: document.getElementById('panel').dataset.view,
      zooms: window.__flights.map((f) => f.zoom),
      follows: window.__eases.filter((e) => e.center && Math.abs(e.center[1] - lat) < 1e-6).length,
      markers: document.querySelectorAll('.user-marker').length,
    };
  }, [latitude, longitude]);
}

async function scenario(browser, name, failures) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    const at = (latitude, longitude) => ({ coords: { latitude, longitude, heading: null, accuracy: 10 } });
    window.__watch = null;
    window.__reads = 0;
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition: (ok) => { window.__reads++; ok(at(47.6113, -122.3377)); },
      watchPosition: (ok) => { window.__watch = (lat, lon) => ok(at(lat, lon)); return 1; },
      clearWatch: () => { window.__watch = null; },
    } });
    localStorage.setItem('stm_favs_v2', JSON.stringify({ routes: [], stops: [], trips: [{
      id: 'trip-1', name: 'Your location → Capitol Hill', summary: 'Walk', type: 'direct', duration: 10,
      orig: { lat: 47.6097, lon: -122.3331, name: 'Your location', isLocation: true },
      dest: { lat: 47.6193, lon: -122.3206, name: 'Capitol Hill', isLocation: false },
    }] }));
  });
  const page = await ctx.newPage();
  if (MAPLIBRE_JS) await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
  await page.route('https://api.pugetsound.onebusaway.org/**', (r) => r.abort());
  await page.goto(SITE + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('loading') && document.getElementById('loading').hidden === true, null, { timeout: 60000 });
  await page.waitForFunction(() => window.__atlas && window.__atlas.sched && window.__atlas.sched(), null, { timeout: 60000 });
  await page.evaluate(() => {
    const map = window.__map;
    const fly = map.flyTo.bind(map), ease = map.easeTo.bind(map);
    map.flyTo = (o, ...rest) => { window.__flights?.push(o); return fly(o, ...rest); };
    map.easeTo = (o, ...rest) => { window.__eases?.push(o); return ease(o, ...rest); };
  });

  const check = (ok, what, got) => { if (!ok) failures.push(`${name}: ${what} ${JSON.stringify(got)}`); };
  const isFirst = (g) => g.view === 'home' && g.zooms.some((z) => z >= 15.5) && g.markers === 1;
  const goHome = async () => {
    if (await view(page) !== 'home') await click(page, '#back');
    await waitView(page, 'home');
  };
  const startLocate = async () => {
    await click(page, '#locateBtn');
    if (!await page.evaluate(() => !!window.__watch)) throw new Error('Locate did not start a position watch');
  };

  await readPosition(page, name);
  await startLocate();
  let got = await fix(page, 47.6113, -122.3377);
  check(isFirst(got), 'first fix did not zoom to the rider, or opened a page over the map', got);

  await goHome();
  got = await fix(page, 47.6150, -122.3300);
  check(got.view === 'home' && got.zooms.length === 0 && got.follows === 1 && got.markers === 1, 'a later fix did not just follow the rider', got);

  await click(page, '#locateBtn'); // follow -> compass
  await click(page, '#locateBtn'); // compass -> off
  const off = await page.evaluate(() => ({ watching: !!window.__watch, markers: document.querySelectorAll('.user-marker').length }));
  check(!off.watching && off.markers === 0, 'turning Locate off left the watch or marker behind', off);

  // restart, both straight away and after another read of the position
  await goHome();
  await startLocate();
  got = await fix(page, 47.6113, -122.3377);
  check(isFirst(got), 'restarted Locate did not treat its fix as the first', got);

  await page.evaluate(() => window.__map.fire('dragstart')); // dragging the map stops tracking
  await goHome();
  await readPosition(page, name);
  await startLocate();
  got = await fix(page, 47.6113, -122.3377);
  check(isFirst(got), 'restart after a drag and another read did not treat its fix as the first', got);

  await ctx.close();
}

async function run() {
  let browser;
  const failures = [];
  try {
    const pw = require(path.join(process.env.CANDIDATE_ROOT, 'tools', 'pw')).loadPlaywright();
    browser = await pw.chromium.launch({ ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } } : {}) });
    for (const name of Object.keys(READERS)) await scenario(browser, name, failures);
    if (failures.length) {
      console.log('BUG_REPRODUCED ' + failures.join('\nBUG_REPRODUCED '));
      process.exitCode = 1;
    } else {
      console.log('REGRESSION_PASS');
    }
  } catch (e) {
    console.log('SETUP_FAILURE ' + e.stack);
    process.exitCode = 2;
  } finally {
    if (browser) await browser.close();
  }
}
run();
