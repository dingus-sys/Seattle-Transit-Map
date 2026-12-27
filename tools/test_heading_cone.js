// The cone on the location dot points where the phone faces. The dot stays upright on screen, so the
// cone's angle is the heading less the map's bearing: Dec 23, compass mode facing east turned the map
// to 90 and the cone by another 90, so it pointed right instead of up. It also turns the short way
// across north (359 to 1 spun it back round the whole circle), and takes only compass-referenced
// readings: a plain `deviceorientation` alpha counts from wherever the phone happened to start.
// The readings and the GPS fix are faked; the angle is measured as drawn, through every transform.
// Usage (site served on :8765): node tools/test_heading_cone.js
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

// degrees between two directions
const off = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
const near = (a, b) => a != null && off(a, b) < 1.5;
const show = (a) => (a == null ? 'no cone' : `${Math.round(a) % 360}°`);

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 820 },
      geolocation: { latitude: 47.61, longitude: -122.335 }, permissions: ['geolocation'] });
    const page = await ctx.newPage();
    await routeMapLibre(page);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      // headless Chromium denies the sensors; note what was asked for
      DeviceOrientationEvent.requestPermission = (absolute) => { window.__askedAbsolute = absolute; return Promise.resolve('granted'); };
      // a first fix that can be made to arrive after the first compass reading, as on a phone
      const watch = navigator.geolocation.watchPosition.bind(navigator.geolocation);
      navigator.geolocation.watchPosition = (ok, err, opts) => watch((p) => setTimeout(() => ok(p), window.__fixDelay || 0), err, opts);
      // which way the cone is drawn, clockwise from screen up: from its point to the middle of its wide end
      window.__coneAngle = () => {
        const cone = document.querySelector('.user-marker.has-heading .user-heading-cone');
        if (!cone) return null;
        const [point, end] = [0, -52].map((top) => {
          const p = cone.appendChild(document.createElement('i'));
          p.style.cssText = `position:absolute;left:0;top:${top}px`;
          const r = p.getBoundingClientRect();
          p.remove();
          return r;
        });
        return (Math.atan2(end.x - point.x, point.y - end.y) * 180 / Math.PI + 360) % 360;
      };
      // one reading: Chromium's absolute event, Safari's webkitCompassHeading, or a relative alpha
      window.__face = (heading, kind = 'absolute') => {
        const type = kind === 'absolute' ? 'deviceorientationabsolute' : 'deviceorientation';
        const e = new DeviceOrientationEvent(type, { alpha: (360 - heading) % 360, absolute: kind === 'absolute' });
        if (kind === 'safari') Object.defineProperty(e, 'webkitCompassHeading', { value: heading });
        window.dispatchEvent(e);
      };
    });
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 60000 });

    const settle = async () => {
      await page.waitForFunction(() => !window.__map.isMoving(), null, { timeout: 15000 });
      // the cone's own 0.12 s turn, until it has ended: a busy computer draws its frames late
      await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms)), cone = () => document.querySelector('.user-heading-cone');
        await wait(100);
        for (let i = 0; i < 100 && cone()?.getAnimations().length; i++) await wait(50);
      });
    };
    const angle = () => page.evaluate(() => window.__coneAngle());
    const bearing = () => page.evaluate(() => (window.__map.getBearing() + 360) % 360);
    const face = async (heading, kind) => { await page.evaluate(([h, k]) => window.__face(h, k), [heading, kind]); await settle(); };
    // a reading, with the turn it starts stopped half way
    const midTurn = (heading) => page.evaluate((h) => {
      window.__face(h);
      const turn = document.querySelector('.user-heading-cone').getAnimations()[0];
      if (!turn) return null;
      turn.pause();
      turn.currentTime = turn.effect.getComputedTiming().duration / 2;
      const a = window.__coneAngle();
      turn.finish();
      return a;
    }, heading);
    const locate = () => page.click('#locateBtn');
    const dotShown = () => page.waitForSelector('.user-marker', { state: 'attached', timeout: 15000 });

    // follow mode, the compass answering before the GPS does
    await page.evaluate(() => { window.__fixDelay = 1000; });
    await locate();
    await page.evaluate(() => window.__face(90));
    await dotShown();
    await page.evaluate(() => { window.__fixDelay = 0; });
    await settle();
    check('asks for the magnetometer too, which the absolute reading needs', await page.evaluate(() => window.__askedAbsolute === true));
    let a = await angle();
    check('a heading known before the first fix shows on the new dot', near(a, 90), show(a));

    await face(45);
    a = await angle();
    check('follow: facing 45 on a north-up map, the cone points 45', near(a, 45), show(a));
    await face(200, 'relative');
    a = await angle();
    check('a relative reading is not taken as a heading', near(a, 45), show(a));
    await face(135, 'safari');
    a = await angle();
    check("Safari's compass reading points the cone", near(a, 135), show(a));

    await face(359);
    let mid = await midTurn(1);
    await settle();
    a = await angle();
    check('across north, 359 to 1: turns the short way', near(mid, 0) && near(a, 1), `half way ${show(mid)}, then ${show(a)}`);
    mid = await midTurn(359);
    await settle();
    a = await angle();
    check('across north, 1 to 359: turns the short way', near(mid, 0) && near(a, 359), `half way ${show(mid)}, then ${show(a)}`);

    // the user turns the map in follow mode (Shift + arrow keys); no new reading arrives
    await face(90);
    await page.focus('.maplibregl-canvas');
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Shift+ArrowRight'); await settle(); }
    let b = await bearing();
    a = await angle();
    check('follow: the user turns the map, and the cone turns with it', b > 20 && near(a, 90 - b), `bearing ${show(b)}, cone ${show(a)}`);
    await face(b - 1);
    mid = await midTurn(b + 1);
    await settle();
    check('on a turned map the cone still turns the short way past screen up', near(mid, 0), `half way ${show(mid)}`);

    // compass mode: the map turns to the heading, so the cone points up
    await locate();
    await face(90);
    b = await bearing();
    a = await angle();
    check('compass: facing 90 turns the map to 90 and the cone points up', near(b, 90) && near(a, 0), `bearing ${show(b)}, cone ${show(a)}`);
    await face(200);
    b = await bearing();
    a = await angle();
    check('compass: turning to 200 turns the map, and the cone stays up', near(b, 200) && near(a, 0), `bearing ${show(b)}, cone ${show(a)}`);
    await face(300, 'relative');
    b = await bearing();
    check('compass: a relative reading does not turn the map', near(b, 200), `bearing ${show(b)}`);

    // dragging the map ends tracking and leaves it turned; follow again from there
    await page.mouse.move(800, 300);
    await page.mouse.down();
    await page.mouse.move(860, 330, { steps: 8 });
    await page.mouse.up();
    await page.waitForSelector('.user-marker', { state: 'detached', timeout: 5000 });
    await settle();
    await locate();
    await dotShown();
    await settle();
    await face(260);
    b = await bearing();
    a = await angle();
    check('follow on a map left turned: the cone points heading less bearing', near(b, 200) && near(a, 60), `bearing ${show(b)}, cone ${show(a)}`);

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
