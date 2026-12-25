// The searched-place pin and the location dot are placed by MapLibre with `transform` on the marker
// element, so a stylesheet must not ease or write `transform` there: the pin trailed the map after a
// pan (200 px off just after a 200 px one) and its hover lift never showed (Dec 23). The pin's drawn
// tip is on its point, stays there through a pan and a zoom, and lifts on hover.
// Usage: node tools/test_pin.js   (site served on :8765)

const { loadPlaywright, routeMapLibre } = require('./pw');

const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const AT = [-122.3365, 47.6105];
const NAME = 'Pin Test Hall';

async function run() {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const results = [];
  const check = (name, ok, info = '') => {
    results.push(!!ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}: ${name} ${info ? '(' + info + ')' : ''}`);
  };
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 820 }, serviceWorkers: 'block',
      geolocation: { longitude: AT[0], latitude: AT[1] }, permissions: ['geolocation'],
    });
    const page = await context.newPage();
    await routeMapLibre(page);   // every other outside host is blocked, live data too
    await page.route(/photon\.komoot\.io/, (r) => r.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { features: [{ geometry: { coordinates: AT }, properties: { name: NAME, city: 'Seattle' } }] },
    }));
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading') && document.getElementById('loading').hidden === true && window.__atlas.sched(), null, { timeout: 90000 });

    // search an address and take the only answer: that drops the pin and flies to it
    await page.fill('#q', NAME);
    await page.locator('#results .result', { hasText: NAME }).first().click({ timeout: 30000 });
    await page.waitForSelector('.place-pin-marker');
    await page.waitForFunction(() => !window.__map.isMoving(), null, { timeout: 15000 });
    await page.waitForTimeout(500);

    // How far a marker is from where the map puts its point. `move` runs first, in the same task as
    // the measurement, so nothing has had a frame to catch up in.
    const off = (selector, move) => page.evaluate(([selector, at, move]) => {
      const map = window.__map, el = document.querySelector(selector);
      if (move === 'pan') map.panBy([200, 0], { duration: 0 });
      if (move === 'zoom') map.jumpTo({ zoom: map.getZoom() + 1, center: [at[0] + 0.001, at[1]] });
      const c = map.getContainer().getBoundingClientRect(), p = map.project(at);
      const drawn = el.querySelector(':scope > svg'), r = (drawn || el).getBoundingClientRect();
      // a pin is anchored by its tip (bottom middle), the dot by its middle
      return { dx: r.left + r.width / 2 - c.left - p.x, dy: (drawn ? r.bottom : r.top + r.height / 2) - c.top - p.y };
    }, [selector, AT, move || '']);
    const px = (o) => `${o.dx.toFixed(1)},${o.dy.toFixed(1)} px`;
    const on = (o, max = 1.5) => Math.abs(o.dx) <= max && Math.abs(o.dy) <= max;
    const settle = () => page.waitForTimeout(600);

    let o = await off('.place-pin-marker');
    check("The pin's tip is on its point", on(o), px(o));
    o = await off('.place-pin-marker', 'pan');
    check('Straight after a 200 px pan the pin is still on its point', on(o), px(o));
    await settle();
    o = await off('.place-pin-marker', 'zoom');
    check('Straight after a zoom the pin is still on its point', on(o), px(o));
    await settle();

    const drawn = page.locator('.place-pin-marker > svg');

    // The pin's shadow follows its shape. A shadow drawn inside the SVG was cut off at the image's
    // edges and left a box round the lower half (Dec 24). Over plain white, the brightness must not
    // step across the image's left, right or bottom edge.
    const plain = await page.addStyleTag({ content: '.maplibregl-canvas{visibility:hidden}.maplibregl-map{background:#fff!important}' });
    const box = await drawn.boundingBox();
    const clip = { x: Math.floor(box.x) - 4, y: Math.floor(box.y) - 4, width: Math.ceil(box.width) + 8, height: Math.ceil(box.height) + 8 };
    const png = (await page.screenshot({ clip, scale: 'css' })).toString('base64');
    const step = await page.evaluate(async ([png, clip, box]) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + png;
      await img.decode();
      const g = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d');
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, img.width, img.height).data;
      const lum = (x, y) => { const i = 4 * (y * img.width + x); return (data[i] + data[i + 1] + data[i + 2]) / 3; };
      const left = Math.round(box.x - clip.x), right = Math.round(box.x + box.width - clip.x);
      const top = box.y - clip.y, bottom = Math.round(top + box.height);
      let worst = 0;
      const jump = (a, b) => { worst = Math.max(worst, Math.abs(a - b)); };
      // the lower sides, where the pin itself is well inside the image
      for (let y = Math.round(top + box.height * 0.65); y < bottom - 1; y++) {
        jump(lum(left - 1, y), lum(left, y));
        jump(lum(right - 1, y), lum(right, y));
      }
      // the bottom, either side of the tip
      for (const [from, to] of [[0.1, 0.3], [0.7, 0.9]]) {
        for (let x = Math.round(left + box.width * from); x < left + box.width * to; x++) jump(lum(x, bottom - 1), lum(x, bottom));
      }
      return worst;
    }, [png, clip, box]);
    check("The pin's shadow has no hard edge", step <= 8, `largest step ${step.toFixed(0)} of 255`);
    await plain.evaluate((el) => el.remove());

    const rest = await drawn.boundingBox();
    await page.mouse.move(rest.x + rest.width / 2, rest.y + rest.height / 3);
    // Wait for the lift itself: the test browser redraws the map slowly after the shadow check hid
    // it, and a fixed 600 ms read the pin before its first frame (9 runs in 12, Dec 24).
    await page.waitForFunction((w) => document.querySelector('.place-pin-marker > svg').getBoundingClientRect().width >= w * 1.1,
      rest.width, { timeout: 8000 }).catch(() => {});   // the check below reports it
    await settle();
    const lifted = await drawn.boundingBox();
    check('Hovering the pin lifts it', lifted.width >= rest.width * 1.1, `${rest.width.toFixed(1)} -> ${lifted.width.toFixed(1)} px wide`);
    o = await off('.place-pin-marker');
    check('The lifted pin grows from its tip, not away from its point', Math.abs(o.dx) <= 1.5 && Math.abs(o.dy) <= 5, px(o));
    await page.mouse.move(5, 5);
    await settle();
    const after = await drawn.boundingBox();
    check('It settles back when the pointer leaves', Math.abs(after.width - rest.width) < 0.5 && Math.abs(after.y - rest.y) < 0.5, `${after.width.toFixed(1)} px wide`);

    await page.mouse.click(after.x + after.width / 2, after.y + after.height / 3);
    const card = await page.locator('.poi-map-pop h3', { hasText: NAME }).waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('A click on the pin opens its card', card);

    await page.click('#locateBtn');
    await page.waitForSelector('.user-marker');
    await page.waitForTimeout(2000);
    await page.waitForFunction(() => !window.__map.isMoving(), null, { timeout: 15000 });
    o = await off('.user-marker', 'pan');
    check('Straight after a pan the location dot is still on its point', on(o), px(o));
  } finally {
    await browser.close();
  }
  const passed = results.filter(Boolean).length;
  console.log(`TOTAL: ${passed}/${results.length} checks passed.`);
  return passed === results.length;
}

if (require.main === module) {
  run()
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { run };
