// Compass mode turns the map and everything else keeps working. Dec 23: each compass reading called
// map.setBearing, which stops the map first, so the pan that follows the position was cancelled a
// few milliseconds after it began (the map stayed put), a zoom button or a flight to a stop barely
// moved, pinch and drag were reset under the fingers, and each reading's movestart put away hover
// cards. Readings arrive every 33 ms here, as from a phone in the hand.
// The sensors and the position are faked in the page. Not with Playwright's setGeolocation: moving
// that way sends a "position unavailable" error first, and the app stops tracking on any error.
// Usage (site served on :8765): node tools/test_compass_follow.js
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const START = [-122.335, 47.61];

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const errors = [];
  const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };

  const open = async (phone) => {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: phone ? { width: 390, height: 820 } : { width: 1280, height: 820 },
      hasTouch: phone, isMobile: phone });
    const page = await ctx.newPage();
    await routeMapLibre(page);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript((start) => {
      DeviceOrientationEvent.requestPermission = () => Promise.resolve('granted');
      // the watch answers only when the test says where the phone is
      navigator.geolocation.watchPosition = (ok) => {
        window.__fix = ([longitude, latitude] = start) => ok({ coords: { longitude, latitude, heading: null } });
        return 1;
      };
      navigator.geolocation.clearWatch = () => {};
      // hold the phone facing `heading`: a reading every 33 ms, with `jitter` degrees of hand shake
      window.__face = (heading, jitter = 1) => {
        clearInterval(window.__compass);
        let n = 0;
        window.__compass = setInterval(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute',
          { alpha: (360 - heading + jitter * (n++ % 2)) % 360, absolute: true })), 33);
      };
    }, START);
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 60000 });
    return { ctx, page };
  };

  const camera = (page) => page.evaluate(() => {
    const c = window.__map.getCenter();
    return { lon: c.lng, lat: c.lat, zoom: window.__map.getZoom(), bearing: (window.__map.getBearing() + 360) % 360,
      tracking: !!document.querySelector('.user-marker') };
  });
  // the camera as soon as `want` holds, or as it is after `ms`
  const eventually = async (page, want, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const c = await camera(page);
      if (want(c) || Date.now() > end) return { ...c, ok: want(c) };
      await page.waitForTimeout(100);
    }
  };
  const at = ([lon, lat]) => (c) => Math.abs(c.lon - lon) < 1e-4 && Math.abs(c.lat - lat) < 1e-4;
  const facing = (c, heading) => Math.abs(((((c.bearing - heading) % 360) + 540) % 360) - 180) < 2;
  const show = (c) => `centre ${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}, zoom ${c.zoom.toFixed(2)}, bearing ${c.bearing.toFixed(0)}${c.tracking ? '' : ', not tracking'}`;
  const still = (page) => page.waitForFunction(() => !window.__map.isMoving(), null, { timeout: 15000 });

  // follow mode, then compass mode facing east
  const compass = async (page) => {
    await page.click('#locateBtn');
    await page.evaluate(() => window.__fix());
    await eventually(page, at(START));
    await still(page);
    await page.click('#locateBtn');
    await page.evaluate(() => window.__face(90));
    await eventually(page, (c) => facing(c, 90));
  };

  try {
    let { ctx, page } = await open(false);
    await compass(page);

    await page.click('#toolNearBtn');
    await page.waitForSelector('.nearby-card [data-route]', { timeout: 15000 });
    let want = [-122.335, 47.62];
    await page.evaluate((p) => window.__fix(p), want);
    let c = await eventually(page, at(want));
    check('the map follows the position while readings arrive', c.ok && c.tracking && facing(c, 90), show(c));
    want = [-122.32, 47.615];
    await page.evaluate((p) => { window.__face(200); window.__fix(p); }, want);
    c = await eventually(page, (k) => at(want)(k) && facing(k, 200));
    check('and follows again while the phone turns to 200', c.ok, show(c));

    // what the pointer is on stays put away only when the map is really moved
    await page.evaluate(() => window.__face(90, 0));
    await eventually(page, (k) => facing(k, 90));
    await still(page);
    const lit = () => page.evaluate(() => window.__atlas.hoverState().key);
    await page.mouse.move(640, 400); // off whatever row the pointer was left on
    await page.locator('.nearby-card [data-route]').first().hover();
    const before = await lit();
    await page.waitForTimeout(1500);
    const after = await lit();
    check('a route lit from the departures panel stays lit', before && after === before, `${before || 'nothing'} then ${after || 'nothing'}`);
    await page.mouse.move(1275, 5);
    await page.waitForTimeout(400);
    const onLine = await page.evaluate(() => {
      for (let y = 150; y < 700; y += 7) {
        for (let x = 480; x < 1150; x += 7) {
          const p = window.__atlasPick({ x, y });
          if (p && !p.stop && document.elementFromPoint(x, y)?.classList.contains('maplibregl-canvas')) return { x, y };
        }
      }
      return null;
    });
    if (onLine) await page.mouse.move(onLine.x, onLine.y, { steps: 3 });
    const cardUp = () => page.evaluate(() => { const t = document.getElementById('tip'); return !t.hidden && !t.classList.contains('tip-leaving'); });
    const shown = await page.waitForFunction(() => !document.getElementById('tip').hidden, null, { timeout: 5000 }).then(() => true, () => false);
    await page.waitForTimeout(1500);
    check('a hover card on a line stays up', onLine && shown && await cardUp(), !onLine ? 'no line found' : shown ? '' : 'never shown');
    await page.mouse.move(1275, 5);

    const z = (await camera(page)).zoom;
    await page.click('#zoomIn');
    c = await eventually(page, (k) => Math.abs(k.zoom - z - 1) < 0.01);
    check('the zoom button zooms in one level', c.ok, `${z.toFixed(2)} to ${c.zoom.toFixed(2)}`);

    const route = await page.locator('.nearby-card [data-route]').first().getAttribute('data-route');
    await page.evaluate(() => {
      const fly = window.__map.flyTo.bind(window.__map);
      window.__map.flyTo = (o, e) => { window.__flewTo = o.center; return fly(o, e); };
    });
    await page.locator('.nearby-stop-name[data-stop]').last().click();
    const stop = await page.evaluate(() => window.__flewTo);
    c = await eventually(page, at(stop || [0, 0]));
    check('picking a nearby stop flies all the way to it', c.ok && facing(c, 90), stop ? show(c) : 'no flight');

    // a route is fitted to the screen north-up; the compass must still hold every frame drawn on the way
    await still(page);
    const z1 = (await camera(page)).zoom;
    await page.evaluate((id) => {
      window.__swing = 0;
      window.__map.on('render', () => { window.__swing = Math.max(window.__swing, Math.abs(((window.__map.getBearing() - 90 + 540) % 360) - 180)); });
      location.hash = 'route-' + id;
    }, route);
    c = await eventually(page, (k) => k.zoom < z1 - 0.5);
    await still(page);
    const swing = await page.evaluate(() => window.__swing);
    check('fitting a picked route keeps the map turned to the heading', c.ok && swing < 2, `zoom ${z1.toFixed(2)} to ${c.zoom.toFixed(2)}, swung ${swing.toFixed(0)}° off the heading`);

    await still(page);
    await page.mouse.move(800, 400);
    await page.mouse.down();
    for (let i = 1; i <= 15; i++) { await page.mouse.move(800 + i * 8, 400 + i * 4); await page.waitForTimeout(40); }
    await page.mouse.up();
    c = await eventually(page, (k) => !k.tracking, 5000);
    check('dragging the map with the mouse ends tracking', c.ok, show(c));
    await ctx.close();

    // compass mode tapped while the first flight to the position is still on its way
    ({ ctx, page } = await open(false));
    await page.click('#locateBtn');
    await page.evaluate(() => window.__face(90));
    await page.waitForTimeout(500);
    const midFlight = await page.evaluate(() => {
      window.__fix();
      const moving = window.__map.isMoving();
      document.getElementById('locateBtn').click();
      return moving;
    });
    c = await eventually(page, (k) => at(START)(k) && k.zoom > 15.49 && facing(k, 90));
    check('compass tapped mid-flight: the flight still arrives', midFlight && c.ok, midFlight ? show(c) : 'the flight had not started');
    await page.click('#locateBtn');
    c = await eventually(page, (k) => facing(k, 0) && !k.tracking);
    check('leaving compass mode turns the map back north', c.ok, show(c));
    await ctx.close();

    // on a phone, with touch
    ({ ctx, page } = await open(true));
    await compass(page);
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const gesture = async (frames) => {
      await touch('touchStart', frames(0));
      for (let i = 1; i <= 20; i++) { await touch('touchMove', frames(i)); await page.waitForTimeout(40); }
      await touch('touchEnd', []);
    };
    const z0 = (await camera(page)).zoom;
    await gesture((i) => [[195, 270 - i * 6], [195, 330 + i * 6]]);
    c = await eventually(page, (k) => k.zoom > z0 + 1, 5000);
    check('two fingers pinch the map in', c.ok, `${z0.toFixed(2)} to ${c.zoom.toFixed(2)}`);
    await page.waitForTimeout(800);
    await gesture((i) => [[300 - i * 9, 300]]);
    c = await eventually(page, (k) => !k.tracking, 5000);
    check('one finger drags the map and ends tracking', c.ok, show(c));
    await ctx.close();

    check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('ran to the end', false, e.message.split('\n')[0]);
  } finally {
    await browser.close();
  }
  const passed = results.filter(Boolean).length;
  console.log(`${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
