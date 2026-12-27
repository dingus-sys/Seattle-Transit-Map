// The panel's pages and the map's controls, used the way a rider does: the map key switches lines, Layers and the
// quick actions are one tap away on every screen, Back goes to the page before, and nothing covers anything else.
// Usage (site served on :8765): node tools/test_pages_and_controls.js
const { loadPlaywright, routeMapLibre } = require('./pw.js');
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const results = [];
const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info && !ok ? ` (${info})` : ''}`); };

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  const open = async (width, height, hash = '', opts = {}) => {
    const phone = width < 600;
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block', timezoneId: 'America/Los_Angeles', ...opts });
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-29T22:00:00Z')); // a Tuesday, 2:00 PM in Seattle
    await routeMapLibre(page);
    await page.goto(`${SITE}/index.html${hash}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => document.getElementById('loading').hidden === true && window.__atlas.sched?.(), null, { timeout: 120000 });
    await page.waitForTimeout(500);
    return page;
  };
  const view = (page) => page.evaluate(() => document.getElementById('panel').dataset.view);
  const cats = (page, cat) => page.evaluate(async (c) => { await window.__atlas.idle(); return window.__atlas.lastFeats().some((f) => f.properties.cat === c); }, cat);
  // boxes of what is really on screen; the middle of each must be its own, not something on top of it
  const boxes = (page, sels) => page.evaluate((list) => list.map((s) => {
    const el = document.querySelector(s), r = el?.getBoundingClientRect();
    if (!r || !r.width || getComputedStyle(el).visibility === 'hidden') return { s, on: false };
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { s, x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, on: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && (el === top || el.contains(top)) };
  }), sels);
  const overlap = (list) => list.flatMap((a, i) => list.slice(i + 1).filter((b) => a.w && b.w && a.x < b.r - 1 && b.x < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1).map((b) => `${a.s} on ${b.s}`));

  const desktop = async () => {
    const page = await open(1280, 900);
    // ---- the map key
    const key = (k) => page.$eval(`.key-item[data-f="${k}"]`, (e) => e.getAttribute('aria-pressed') === 'true');
    check('rush-hour buses start hidden, and the key says so', !(await key('peak')) && !(await cats(page, 'peak')));
    await page.focus('.key-item[data-f="peak"]');
    await page.keyboard.press('Enter');
    check('a key row switches its lines on, from the keyboard too', await key('peak') && await cats(page, 'peak'));
    check('focus stays on the row', await page.evaluate(() => document.activeElement?.dataset?.f) === 'peak');
    await page.click('.key-item[data-f="streetcar"]');
    await page.click('.key-group[data-f="Trains"]');
    check('a heading hides its whole group', !(await key('link')) && !(await key('rail')) && !(await cats(page, 'link')));
    await page.click('.key-group[data-f="Trains"]');
    check('and brings back what was on before', await key('link') && await key('rail') && !(await key('streetcar')));
    await page.click('.key-item[data-f="streetcar"]');
    await page.click('.key-item[data-f="peak"]');
    const home = await page.evaluate(() => { const p = document.getElementById('panel').getBoundingClientRect(), b = document.getElementById('panelBody'); return { h: p.height, scroll: b.scrollHeight - b.clientHeight }; });
    check('the home panel is only as tall as what is in it', home.h < 760 && home.scroll <= 1, JSON.stringify(home));

    // ---- Layers, its tabs, and the way back
    await page.click('#toolLayersBtn');
    check('Layers opens from the map', await view(page) === 'layers' && (await page.$$('.layer')).length === 16);
    await page.focus('#ltab-layers');
    await page.keyboard.press('ArrowRight');
    check('arrow keys move between its tabs', await page.evaluate(() => document.activeElement?.id === 'ltab-symbols' && document.activeElement.getAttribute('aria-selected') === 'true'));
    await page.click('#ltab-display');
    await page.click('#layersTabPanel [role="radio"]:has-text("Dark")');
    check('the theme is a setting on Display', await page.evaluate(() => document.documentElement.dataset.dark === '1'));
    await page.click('#ltab-layers');
    await page.click('.only-chips [data-f="nightowl"]');
    await page.waitForTimeout(300);
    const pill = await page.$eval('#onlyPill', (e) => ({ hidden: e.hidden, text: e.textContent.trim() }));
    check('a narrowed map says what it shows', !pill.hidden && /Night Owl/.test(pill.text), JSON.stringify(pill));
    await page.click('#onlyPill');
    check('and one press shows every route again', await page.$eval('#onlyPill', (e) => e.hidden) && await page.evaluate(() => !document.querySelector('.view-title')?.textContent.includes('Night Owl')));

    // ---- a filter cleared over an open route, and the keyboard through a redraw
    await page.click('#toolLayersBtn');
    await page.click('.only-chips [data-f="nightowl"]');
    await page.evaluate(() => { location.hash = 'route-metro-44'; });
    await page.waitForSelector('#routeFavBtn');
    await page.click('#onlyPill');
    check('clearing a filter leaves an open route alone', await view(page) === 'route');
    await page.click('#back');
    await page.focus('.key-item[data-f="rapid"]');
    await page.evaluate(() => window.__atlas.alertTools.refresh());
    check('new alerts leave the keyboard where it was', await page.evaluate(() => document.activeElement?.dataset?.f) === 'rapid');
    await page.fill('#q', '44');
    await page.waitForSelector('#results .result');
    const combo = await page.evaluate(() => { const q = document.getElementById('q'); return { open: q.getAttribute('aria-expanded'), on: document.getElementById(q.getAttribute('aria-activedescendant'))?.textContent || '' }; });
    check('search says its list is open and which result is picked', combo.open === 'true' && /44/.test(combo.on), JSON.stringify(combo));
    await page.fill('#q', '');
    // ---- the planner over Layers: a map click is for the map, and closing it leaves nothing picked
    await page.click('#planTripBtn');
    await page.click('#toolLayersBtn');
    await page.mouse.click(800, 450);
    await page.waitForTimeout(400);
    check('a click on the map fills the planner only while it is up', await view(page) !== 'directions', await view(page));
    await page.evaluate(() => { location.hash = 'stop-kcm-500'; });
    await page.waitForSelector('#stopFavBtn');
    await page.evaluate(() => document.getElementById('planTripBtn').click());
    await page.click('#dirClose');
    check('closing the planner goes to the map with nothing picked', await view(page) === 'home' && !(await page.evaluate(() => location.hash)));

    // ---- the keyboard: into a page and back out to its button; a point on the map without a mouse
    await page.focus('#toolSavedBtn');
    await page.keyboard.press('Enter');
    const inside = await page.waitForFunction(() => document.getElementById('panelBody').contains(document.activeElement), null, { timeout: 5000 }).then(() => true, () => false);
    check('a page opened from the keyboard takes the keyboard', inside);
    await page.focus('#back');
    await page.keyboard.press('Enter');
    check('and Back returns it to the button', await page.evaluate(() => document.activeElement?.id) === 'toolSavedBtn', await page.evaluate(() => document.activeElement?.id));
    await page.click('#planTripBtn');
    await page.focus('#dirDest');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    check('Enter takes the middle of the map as a trip\'s end', /Map location/.test(await page.inputValue('#dirDest')), await page.inputValue('#dirDest'));
    await page.click('#dirDestClear');
    await page.waitForTimeout(100);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    check('and a second pick is the same end again', /Map location/.test(await page.inputValue('#dirDest')) && !(await page.inputValue('#dirOrig')));
    await page.click('#dirClose');
    // ---- dark mode in one press, and back
    const dark = () => page.evaluate(() => document.documentElement.getAttribute('data-dark'));
    const wasDark = await dark();
    await page.click('#homeTheme');
    await page.waitForTimeout(300);
    const flipped = await dark();
    await page.click('#homeTheme');
    await page.waitForTimeout(300);
    check('dark mode is one press on the home page, and back again', flipped !== wasDark && await dark() === wasDark);
    // ---- near me, without a position
    await page.click('#toolNearBtn');
    await page.waitForSelector('.nearby-card .dep-eta', { timeout: 15000 }).catch(() => {});
    const near = await page.evaluate(() => ({ title: document.getElementById('taskHeadTitle').textContent, cards: document.querySelectorAll('.nearby-card').length, rows: document.querySelectorAll('.nearby-card .dep-group').length }));
    check('Near me without a position shows departures at the middle of the map', /map/i.test(near.title) && near.cards > 0 && near.rows >= near.cards, JSON.stringify(near));
    check('no page errors on the desktop', !page.errors.length, page.errors.join(' | '));
    await page.context().close();
  };

  const stops = async () => {
    const page = await open(1280, 900, '#stop-kcm-500');
    await page.waitForSelector('.dep-group', { timeout: 15000 });
    const groups = await page.$$eval('.dep-group', (els) => els.map((e) => ({ route: e.dataset.route, head: e.querySelector('.dep-group-head').textContent.trim(), n: e.querySelectorAll('.dep-eta').length, tag: e.tagName })));
    const names = groups.map((g) => `${g.route} ${g.head}`);
    check('a stop lists each line and direction once, with its next few times', groups.length > 5 && new Set(names).size === names.length && groups.every((g) => g.n >= 1 && g.n <= 3 && g.tag === 'BUTTON'), names.join(' | ').slice(0, 300));
    await page.click('.dep-group');
    await page.waitForSelector('.rd-origin-name', { timeout: 15000 });
    const board = await page.$eval('.rd-origin-name', (e) => e.textContent.trim());
    check('a departure opens its route at the same stop', /James St/.test(board), board);
    // ---- a page opened over another goes back to it
    await page.click('#toolLayersBtn');
    await page.click('#back');
    check('Layers opened over a route goes back to the route', await view(page) !== 'layers' && await page.$('.rd-origin-name') !== null);
    await page.goBack();
    await page.waitForSelector('.dep-group');
    await page.goForward();
    await page.waitForSelector('.rd-origin-name');
    check('the browser\'s Forward keeps the way back', await page.$eval('#taskBackLabel', (e) => e.textContent) !== 'Map');
    await page.reload();
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.sched(), null, { timeout: 60000 });
    await page.waitForSelector('.rd-origin-name', { timeout: 15000 });
    await page.evaluate(() => document.querySelector('#panelBody [data-dir-orig-lat], #panelBody [data-dir-dest-lat]')?.click());
    if (await view(page) !== 'directions') await page.evaluate(() => document.getElementById('planTripBtn').click());
    await page.click('[data-plan-time="depart-at"]');
    if (await page.$eval('#dirCustomPicker', (e) => e.hidden)) await page.click('#dirTimeTriggerBtn');
    await page.waitForSelector('#dirCustomPicker:not([hidden])');
    await page.evaluate(() => { location.hash = 'route-metro-40'; });
    await page.waitForSelector('#routeFavBtn');
    check('leaving the planner by the address closes its date picker', await page.evaluate(() => document.getElementById('dirCustomPicker').hidden && document.getElementById('panelBody').getBoundingClientRect().height > 100));
    await page.goBack();
    await page.waitForSelector('.rd-origin-name', { timeout: 15000 });
    await page.click('#back');
    await page.waitForSelector('.dep-group', { timeout: 15000 });
    check('and the route goes back to the stop, also after a reload', /James St/.test(await page.$eval('#panelBody h2', (e) => e.textContent)) && await page.$('.dep-group') !== null);
    await page.click('#back');
    check('and the stop goes back to the map', await view(page) === 'home' && !(await page.evaluate(() => location.hash)));
    check('no page errors on the stop and route pages', !page.errors.length, page.errors.join(' | '));
    await page.context().close();
  };

  const phone = async () => {
    const page = await open(390, 844);
    const all = ['#q', '#planTripBtn', '#toolNearBtn', '#toolSavedBtn', '#toolAlertsBtn', '#toolLayersBtn', '#locateBtn', '#zoomIn', '#zoomOut'];
    const rest = await boxes(page, all);
    check('phone at rest: search, planner, near me, saved, alerts, layers and location are all on screen', rest.every((b) => b.on), rest.filter((b) => !b.on).map((b) => b.s).join(' '));
    const small = rest.filter((b) => b.s !== '#q' && (b.w < 40 || b.h < 40));
    check('and big enough for a finger', !small.length, small.map((b) => `${b.s} ${b.w}x${b.h}`).join(' '));
    const free = await page.evaluate(() => { let n = 0, on = 0; for (let y = 6; y < innerHeight; y += 12) for (let x = 6; x < innerWidth; x += 12) { n++; if (document.elementFromPoint(x, y)?.classList.contains('maplibregl-canvas')) on++; } return on / n; });
    check('and the map has at least three quarters of the screen', free > 0.75, free.toFixed(3));
    // ---- the planner's suggestions and picking on the map
    await page.click('#planTripBtn');
    await page.fill('#dirOrig', 'Westlake');
    await page.waitForTimeout(700);
    const sug = await page.evaluate(() => [...document.querySelectorAll('#dirSuggestions [role="option"], #dirSuggestions button')].slice(0, 3).map((e) => { const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.left + 30, r.top + r.height / 2); return e.contains(t); }));
    check('planner suggestions can be seen and pressed', sug.length === 3 && sug.every(Boolean), JSON.stringify(sug));
    await page.fill('#dirOrig', '');
    await page.click('#dirSuggestions >> text=Choose on map');
    await page.waitForTimeout(500);
    const pick = await boxes(page, ['#dirPickText', '#dirPickCancel']);
    check('choosing on the map keeps the instruction and Cancel on screen', pick.every((b) => b.on), JSON.stringify(pick));
    await page.click('#dirPickCancel');
    await page.fill('#dirOrig', 'Westlake');
    await page.waitForTimeout(700);
    await page.press('#dirOrig', 'Enter');
    await page.click('#dirOrig');
    await page.waitForTimeout(300);
    const again = await page.$$eval('#dirSuggestions .name', (els) => els.map((e) => e.textContent));
    check('a filled field still offers your location and the map', again.includes('Choose on map') && again.includes('Your current location'), again.join(' | '));
    await page.click('#dirClose');
    await page.waitForTimeout(400);
    check('the planner goes back to the map', await view(page) === 'home');
    // ---- a narrowed map: its pill and the vehicle count side by side
    await page.click('#toolLayersBtn');
    await page.click('.only-chips [data-f="nightowl"]');
    await page.waitForTimeout(500);
    const top = overlap(await boxes(page, ['#onlyPill', '#liveHud', '#toolLayersBtn', '#locateBtn', '#zoomIn', '#panel']));
    check('the "only" pill covers no other control', !top.length, top.join(' | '));
    check('no page errors on the phone', !page.errors.length, page.errors.join(' | '));
    await page.context().close();
  };

  const sizes = async (list) => {
    for (const [w, h] of list) {
      const page = await open(w, h);
      const b = await boxes(page, ['#panel', '#toolLayersBtn', '#locateBtn', '#zoomIn', '#zoomOut', '#liveHud']);
      const over = overlap(b), off = b.filter((x) => x.s !== '#panel' && !x.on).map((x) => x.s);
      check(`${w}x${h}: the controls are on screen and clear of the panel and each other`, !over.length && !off.length, [...over, ...off].join(' | '));
      check(`${w}x${h}: nothing runs off the side`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      // larger text: every size a third bigger
      await page.evaluate(() => { const cs = getComputedStyle(document.documentElement); for (const k of ['caption2', 'caption', 'footnote', 'subhead', 'body', 'title3', 'title2', 'title']) { const v = parseFloat(cs.getPropertyValue(`--fs-${k}`)); if (v) document.documentElement.style.setProperty(`--fs-${k}`, `${v * 1.33}px`); } });
      await page.waitForTimeout(200);
      const cut = await page.evaluate(() => { const p = document.getElementById('panel').getBoundingClientRect(); return [...document.querySelectorAll('#panel button, #panel input')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > p.right + 1 || r.left < p.left - 1); }).map((e) => e.id || e.textContent.trim().slice(0, 20)); });
      check(`${w}x${h}: with larger text, no button leaves the panel`, !cut.length, cut.join(', '));
      await page.context().close();
    }
  };

  const only = process.argv[2]; // one part by name, while working on it
  const part = (name, fn) => (only && only !== name ? null : fn().catch((e) => check(`${name}: ran to the end`, false, e.message.split('\n').slice(0, 12).join(' / '))));
  await Promise.all([part('desktop', desktop), part('stops', stops), part('sizes', () => sizes([[320, 568], [667, 375], [2560, 1300]]))]);
  await part('phone', phone);
  await browser.close();
  const good = results.filter(Boolean).length;
  console.log(`${good}/${results.length} passed`);
  process.exit(good === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
