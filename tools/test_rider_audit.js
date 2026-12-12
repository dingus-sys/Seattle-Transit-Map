// Defects found walking the site as a rider (release audit, Dec 2026), in a real browser:
//   search: "545" lists route 545 first, no result that only matches inside a longer number, and no
//           address lookup (houses numbered 545 aren't what a rider typing a route number wants)
//   bike key: the filter rows are buttons that say whether they're on, and their names read right
//           ("Show only sharrows", not "sharrowss"; no "unidentifieds"); keyboard focus stays put
//   planner: under "Leaving now" the big number says it is the trip, and the card says how long
//           from now until you're there (a train 2 min away with a 3 min ride is there in 5)
//           one card per ride, with its other times as buttons on it, and each card's departure is its
//           own trip's (Dec 11: three 255 cards, each "in 4 min · 8:58 PM" for buses at 9:28 and later)
// Usage (site served on :8765): node tools/test_rider_audit.js
const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const { loadPlaywright, routeMapLibre } = require('./pw');

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } } : {}) });
  const results = [];
  const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info ? ' (' + info + ')' : ''}`); };
  try {
    // no service worker: a request it makes for the page (the address lookup) never reaches page.route
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
    const layers = ['link', 'rail', 'streetcar', 'monorail', 'rapid', 'frequent', 'local', 'peak', 'water', 'dart', 'flex', 'stops', 'trails'];
    await ctx.addInitScript((layers) => { try { if (!sessionStorage.getItem('ra')) { localStorage.clear(); localStorage.setItem('kctm:layers2', JSON.stringify(layers)); sessionStorage.setItem('ra', '1'); } } catch (e) {} }, layers);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await routeMapLibre(page);
    let geocodes = [];
    // every address lookup the page asks for, answered here with nothing (counted from the request itself,
    // whichever route handler takes it)
    page.on('request', (r) => { if (/photon\.komoot\.io/.test(r.url())) geocodes.push(r.url()); });
    await page.route(/photon\.komoot\.io/, (r) => r.fulfill({ contentType: 'application/json', body: '{"features":[]}' }));
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 120000 });

    // ---- search for a route number
    const input = await page.$('#q');
    await input.click();
    geocodes = [];
    await input.fill('545');
    await page.waitForTimeout(900);
    const rows = await page.$$eval('#results .result', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    check('"545": route 545 is the first result', rows.length && /(^|\D)545(\D|$)/.test(rows[0]) && await page.$eval('#results .result', (e) => !!e.querySelector('.badge, [class*=badge]')), rows[0]);
    check('"545": no result matches only inside a longer number', rows.every((t) => /(^|\D)545(\D|$)/.test(t) || !/\d*545\d*/.test(t)), rows.join(' | '));
    check('"545": no address lookup for a route number', geocodes.length === 0, geocodes.join(' '));
    geocodes = [];
    await input.fill('545 Pine');
    await page.waitForRequest(/photon\.komoot\.io/, { timeout: 5000 }).catch(() => {});
    check('"545 Pine": an address with a number is still looked up', geocodes.length > 0);
    await input.fill('');
    await page.keyboard.press('Escape');

    // ---- the bike key
    await page.waitForTimeout(500);
    const bike = await page.$$eval('.bike-legend-row', (els) => els.map((e) => ({ tag: e.tagName, pressed: e.getAttribute('aria-pressed'), title: e.title, name: e.querySelector('.lbl-name')?.textContent })));
    if (!bike.length) check('bike key is shown with the bike layer on', false, 'no .bike-legend-row');
    else {
      check('bike key rows are buttons with a pressed state', bike.every((b) => b.tag === 'BUTTON' && (b.pressed === 'true' || b.pressed === 'false')), JSON.stringify(bike.slice(0, 2)));
      check('bike key names read right', bike.every((b) => !/sharrowss|unidentifieds|\bss\b/i.test(b.title) && /^Show only [a-z]/.test(b.title)), bike.map((b) => b.title).join(' | '));
      await page.focus('.bike-legend-row');
      const cat = await page.$eval('.bike-legend-row', (e) => e.dataset.bikeCat);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
      const after = await page.evaluate(() => ({ cat: document.activeElement?.dataset?.bikeCat, pressed: document.activeElement?.getAttribute('aria-pressed') }));
      check('Enter on a bike key row turns it on and keeps focus there', after.cat === cat && after.pressed === 'true', JSON.stringify(after));
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
    }

    // ---- the planner, leaving now
    await page.click('#planTripBtn');
    await page.waitForTimeout(300);
    for (const [sel, text] of [['#dirOrig', 'Westlake'], ['#dirDest', 'Pioneer Square']]) {
      await page.fill(sel, text);
      await page.waitForTimeout(500);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
    }
    const got = await page.waitForFunction(() => document.querySelectorAll('.trip-card').length > 0 || /no (trips|service)|nothing runs/i.test(document.getElementById('panelBody')?.textContent || ''), null, { timeout: 60000 }).then(() => true, () => false);
    const readCards = () => page.$$eval('.trip-card', (els) => els.map((e) => {
      const q = (sel) => (e.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
      return {
        text: e.textContent.replace(/\s+/g, ' ').trim(),
        aria: e.querySelector('.trip-card-main')?.getAttribute('aria-label') || '',
        ride: q('.trip-ribbon') + ' | ' + q('.trip-desc'),
        arrive: q('.trip-arrive'),
        leaves: q('.soonest-foot-val'),
        runs: e.querySelectorAll('.trip-run').length,
      };
    }));
    const cards = await readCards();
    if (got && cards.length) {
      const transit = cards.filter((c) => !/Walk only/.test(c.text));
      check('leaving now: the big number is labelled as the trip', cards.every((c) => /\d+ min trip/.test(c.text)), cards[0].text.slice(0, 80));
      check('leaving now: each transit card says when you are there from now', transit.every((c) => /there in \d+ min/.test(c.text) && /minutes from now/.test(c.aria)), (transit[0] || {}).text);
      // Dec 11: three identical 255 cards at 9:23, 9:53 and 10:23 PM, each saying "in 4 min · 8:58 PM"
      const rides = transit.map((c) => c.ride);
      check('one card per ride: later times of the same ride are on its card, not cards of their own', new Set(rides).size === rides.length, rides.join(' || '));
      const mins = (t) => { const m = /(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(t || ''); return m ? ((+m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0)) * 60 + +m[2] : null; };
      const early = transit.filter((c) => { const leave = mins(c.arrive), bus = mins((/\(([^)]+)\)/.exec(c.leaves) || [])[1]); return leave != null && bus != null && (bus - leave + 1440) % 1440 > 720; });
      check("each card's departure is its own trip's, never before you leave", early.length === 0, early.map((c) => c.arrive + ' / ' + c.leaves).join(' | '));
      const idx = cards.findIndex((c) => c.runs > 1);
      if (idx >= 0) {
        const card = (await page.$$('.trip-card'))[idx];
        const before = cards[idx].arrive;
        await (await card.$$('.trip-run'))[1].click();
        await page.waitForTimeout(400);
        const after = (await readCards())[idx];
        const pressed = await page.$$eval('.trip-card', (els, i) => [...els[i].querySelectorAll('.trip-run')].map((b) => b.getAttribute('aria-pressed')), idx);
        check('choosing another time on a card shows that run (times change, its button is pressed)', after.arrive !== before && pressed[1] === 'true' && pressed[0] === 'false' && /active/.test(await card.getAttribute('class')), `${before} -> ${after.arrive} ${pressed}`);
      } else console.log('note: no ride with later times among the cards; the time buttons were not tried');
    } else console.log('note: no trips leaving now at this hour; planner checks skipped');
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
  }
  const ok = results.filter(Boolean).length;
  console.log(`${ok}/${results.length} checks passed.`);
  process.exit(ok === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
