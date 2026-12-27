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
    let photonMode = 'empty';
    page.on('request', (r) => { if (/photon\.komoot\.io/.test(r.url())) geocodes.push(r.url()); });
    await page.route(/photon\.komoot\.io/, (r) => {
      if (photonMode === 'error') return r.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      if (photonMode === 'dup') {
        return r.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            features: [
              { geometry: { coordinates: [-122.333, 47.606] }, properties: { name: '1000 4th Ave', city: 'Seattle', state: 'WA', postcode: '98104' } },
              { geometry: { coordinates: [-122.299, 47.619] }, properties: { name: '1000 4th Ave', city: 'Bellevue', state: 'WA', postcode: '98004' } },
            ],
          }),
        });
      }
      return r.fulfill({ contentType: 'application/json', body: '{"features":[]}' });
    });
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true, null, { timeout: 120000 });
    await page.waitForFunction(() => window.__atlas && window.__atlas.sched && window.__atlas.sched(), null, { timeout: 60000 });

    // ---- search for a route number, numeric stop ID, station, disambiguated address, and error state
    const input = await page.$('#q');
    await input.click();
    geocodes = [];
    await input.fill('545');
    await page.waitForTimeout(900);
    const primaryRows = await page.$$eval('#results > .result', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    const relatedOpen = await page.$eval('#results .search-related-details', (d) => d.open).catch(() => null);
    const rows = primaryRows;
    check('"545": route 545 is the first result', rows.length && /(^|\D)545(\D|$)/.test(rows[0]) && await page.$eval('#results > .result', (e) => !!e.querySelector('.badge, [class*=badge]')), rows[0]);
    check('"545": primary results show route + #545 stops while related places stay folded', primaryRows.length === 3 && relatedOpen === false, `${primaryRows.length} primary, relatedOpen=${relatedOpen}`);
    check('"545": no address lookup for a route number', geocodes.length === 0, geocodes.join(' '));
    geocodes = [];
    await input.fill('7002');
    await page.waitForTimeout(500);
    check('"7002": numeric stop search stays local with zero geocoder calls', geocodes.length === 0, String(geocodes.length));
    await input.fill('Westlake');
    await page.waitForTimeout(300);
    const wlFirst = await page.$eval('#results > .result', (e) => e.textContent.replace(/\s+/g, ' ').trim());
    check('"Westlake": ranks Westlake Station #1', /Westlake.*Station/i.test(wlFirst), wlFirst);
    photonMode = 'dup';
    await input.fill('1000 4th Ave Seattle');
    await page.waitForTimeout(600);
    const dupDescs = await page.$$eval('#results > .result .desc', (els) => els.map((e) => e.textContent.trim()));
    check('disambiguates distant same-title Photon addresses', dupDescs.some((d) => /98104/.test(d)) && dupDescs.some((d) => /98004/.test(d)), dupDescs.join(' | '));
    photonMode = 'error';
    geocodes = [];
    await input.fill('545 Pine');
    await page.waitForRequest(/photon\.komoot\.io/, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    check('"545 Pine": an address with a number is still looked up', geocodes.length > 0);
    check('Photon failure shows honest unavailable status in search results', /unavailable/i.test(await page.$eval('#results', (el) => el.textContent || '')));
    photonMode = 'empty';
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const escKeepFocus = await page.evaluate(() => ({ resHidden: document.getElementById('results').hidden, focused: document.activeElement?.id }));
    check('Escape closes #results while keeping focus on #q', escKeepFocus.resHidden && escKeepFocus.focused === 'q', JSON.stringify(escKeepFocus));
    await input.fill('');
    await page.keyboard.press('Escape');

    // ---- the bike key
    await page.waitForTimeout(500);
    await page.click('#toolLayersBtn');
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
    await page.click('#back');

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
        leaves: q('.trip-soonest-pill'),
        runs: e.querySelectorAll('.trip-run').length,
      };
    }));
    const cards = await readCards();
    if (got && cards.length) {
      const transit = cards.filter((c) => !/Walk only/.test(c.text));
      check('leaving now: the big number is labelled as the trip', cards.every((c) => /\d+ min trip/.test(c.text)), cards[0].text.slice(0, 80));
      if (transit.length) {
        check('leaving now: each transit card says when you are there from now', transit.every((c) => /there in \d+ min/.test(c.text) && /minutes from now/.test(c.aria)), (transit[0] || {}).text);
        // Dec 11: three identical 255 cards at 9:23, 9:53 and 10:23 PM, each saying "in 4 min · 8:58 PM"
        const rides = transit.map((c) => c.ride);
        check('one card per ride: later times of the same ride are on its card, not cards of their own', new Set(rides).size === rides.length, rides.join(' || '));
        const mins = (t) => { const m = /(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(t || ''); return m ? ((+m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0)) * 60 + +m[2] : null; };
        const early = transit.filter((c) => { const leave = mins(c.arrive), bus = mins(c.leaves); return leave != null && bus != null && (bus - leave + 1440) % 1440 > 720; });
        check("each card's departure is its own trip's, never before you leave", early.length === 0, early.map((c) => c.arrive + ' / ' + c.leaves).join(' | '));
      }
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
    // ---- map-pick mode + cancel
    await page.fill('#dirOrig', '');
    await page.click('#dirSuggestions >> text=Choose on map');
    await page.waitForTimeout(150);
    const pickVisible = await page.$eval('#dirPickBanner', (el) => !el.hidden);
    await page.click('#dirPickCancel');
    await page.waitForTimeout(150);
    const pickCanceled = await page.$eval('#dirPickBanner', (el) => el.hidden);
    check('Trip planner Choose on map opens banner and Cancel dismisses cleanly', pickVisible && pickCanceled);
    await page.click('#dirClose');
    await page.waitForTimeout(250);

    // ---- WSF ferry terminal
    await page.evaluate(() => { location.hash = 'station-seattle-wsf-7'; });
    await page.waitForFunction(() => /Colman Dock/i.test(document.querySelector('#taskHeadTitle')?.textContent || ''), null, { timeout: 10000 });
    const ferryText = await page.$eval('#panelBody', (el) => el.textContent || '');
    check('Colman Dock WSF view keeps terminal details clean', /Colman Dock/i.test(ferryText) && /route/i.test(ferryText));
    await page.click('#back');
    await page.waitForTimeout(250);

    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();

    // ---- Fixed clock Dec 12 2026 6:47 PM PST + OBA mocks + stale + 429 + race guard + dark opaque surface
    {
      const fixedCtx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'dark', reducedMotion: 'reduce', serviceWorkers: 'block' });
      const fp = await fixedCtx.newPage();
      const fErr = [];
      fp.on('pageerror', (e) => fErr.push(e.message));
      await routeMapLibre(fp);
      let obaMode = 'mixed';
      let resolveSlowStopA = null;
      await fp.route(/transit-proxy|pugetsound\.onebusaway/, async (route) => {
        const url = route.request().url();
        if (url.includes('arrivals-and-departures-for-stop')) {
          if (obaMode === '429') return route.fulfill({ status: 429, contentType: 'application/json', body: '{}' });
          if (obaMode === 'slow-a' && url.includes('1_21765')) {
            await new Promise((res) => { resolveSlowStopA = res; });
            return route.fulfill({
              contentType: 'application/json',
              body: JSON.stringify({
                code: 200,
                currentTime: Date.parse('2026-12-12T18:47:00-08:00'),
                data: {
                  references: { routes: [], trips: [], stops: [], situations: [] },
                  entry: {
                    stopId: '1_21765',
                    arrivalsAndDepartures: [{
                      routeId: '40_100236', tripId: 'late-stale-a', scheduledDepartureTime: Date.parse('2026-12-12T19:00:00-08:00'),
                      predicted: true, predictedDepartureTime: Date.parse('2026-12-12T19:00:00-08:00'),
                      tripHeadsign: 'STALE STOP A OVERWRITE TEST', vehicleId: 'STALE_A', lastUpdateTime: Date.parse('2026-12-12T18:46:55-08:00')
                    }],
                  },
                },
              }),
            });
          }
          const isStale = obaMode === 'stale';
          const base = Date.parse('2026-12-12T18:47:00-08:00');
          const reqStop = decodeURIComponent((url.match(/for-stop\/([^.?]+)/) || [])[1] || '1_21765');
          const oneOld = obaMode === 'one-old';
          if (oneOld) {
            // a fresh prediction first, then a bus that hasn't reported for 4 min
            const mk = (trip, min, age, veh) => ({ routeId: '40_100236', tripId: trip, scheduledDepartureTime: base + min * 60000, predicted: true, predictedDepartureTime: base + min * 60000, tripHeadsign: 'Redmond', vehicleId: veh, lastUpdateTime: base - age });
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 200, currentTime: base, data: { references: { routes: [], trips: [], stops: [], situations: [] }, entry: { stopId: reqStop, arrivalsAndDepartures: [mk('fresh-1', 6, 10000, '9522'), mk('old-1', 31, 240000, '9523')] } } }) });
          }
          const arrivals = (reqStop === '1_21765' || isStale) ? [{
            routeId: '40_100236', tripId: 'live-545-1948',
            scheduledDepartureTime: Date.parse('2026-12-12T19:48:00-08:00'),
            predicted: true,
            predictedDepartureTime: Date.parse('2026-12-12T19:48:00-08:00'),
            tripHeadsign: 'Redmond',
            vehicleId: '9521',
            lastUpdateTime: isStale ? base - 180000 : base - 10000,
          }] : [];
          return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
              code: 200,
              currentTime: base,
              data: {
                references: { routes: [], trips: [], stops: [], situations: [] },
                entry: { stopId: reqStop, arrivalsAndDepartures: arrivals },
              },
            }),
          });
        }
        return route.abort();
      });
      await fp.goto(SITE + '/index.html#route-sound-transit-545', { waitUntil: 'load' });
      await fp.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.sched?.(), null, { timeout: 120000 });
      await fp.evaluate(() => {
        const fixed = Date.parse('2026-12-12T18:47:00-08:00');
        const RealDate = window.Date;
        function FakeDate(...a) { return a.length ? new RealDate(...a) : new RealDate(fixed); }
        FakeDate.now = () => fixed;
        FakeDate.UTC = RealDate.UTC;
        FakeDate.parse = RealDate.parse;
        FakeDate.prototype = RealDate.prototype;
        window.Date = FakeDate;
        location.hash = 'route-sound-transit-545';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      await fp.waitForFunction(() => /Last trip 11:17/i.test(document.getElementById('panelBody')?.textContent || ''), null, { timeout: 15000 });
      const sat545 = await fp.$eval('#panelBody', (el) => el.textContent.replace(/\s+/g, ' '));
      const sat545Rows = await fp.$$eval('#rdDepList .rd-dep-row', (els) => els.map((e) => e.getAttribute('aria-label')).join(' | '));
      check('Route 545 Saturday Dec 12 6:47 PM shows Every 30 min & Last trip 11:17 PM', /Every 30 min/.test(sat545) && /Last trip 11:17/.test(sat545), sat545.slice(0, 160));
      check('Route 545 Royal Brougham shows mixed Scheduled 7:17 PM + Live prediction 7:48 PM', /Scheduled, 7:17 PM/.test(sat545Rows) && /Live prediction, 7:48 PM/.test(sat545Rows), sat545Rows);

      const pikeBtn = await fp.locator('#stoplist button', { hasText: '4th Ave & Pike St' }).first();
      await pikeBtn.click();
      await fp.waitForTimeout(350);
      const pikeText = await fp.$eval('#routeDepsCardSlot', (el) => el.textContent.replace(/\s+/g, ' '));
      check('Route 545 Saturday @ 4th & Pike shows exact timepoints 6:55, 7:25, 7:56 PM (no 6:54)', /6:55/.test(pikeText) && /7:25/.test(pikeText) && /7:56/.test(pikeText) && !/6:54|7:24|7:55/.test(pikeText), pikeText.slice(0, 220));

      obaMode = 'slow-a';
      await fp.locator('#stoplist button').first().click();
      await fp.waitForTimeout(100);
      obaMode = 'mixed';
      await pikeBtn.click();
      await pikeBtn.focus();
      if (resolveSlowStopA) resolveSlowStopA();
      await fp.waitForTimeout(400);
      const afterRace = await fp.evaluate(() => ({
        card: document.getElementById('routeDepsCardSlot')?.textContent || '',
        focused: document.activeElement?.textContent || '',
        bg: getComputedStyle(document.getElementById('panel')).backgroundColor,
      }));
      check('Slow Stop-A response never overwrites Stop-B & focus stays on selected stop', !/STALE STOP A OVERWRITE/.test(afterRace.card) && /4th Ave & Pike St/.test(afterRace.card) && /Pike St/.test(afterRace.focused));
      const panelAlpha = afterRace.bg.startsWith('rgba(') ? parseFloat(afterRace.bg.split(',')[3]) : /^rgb\(/.test(afterRace.bg) ? 1 : 0;
      check('Dark theme reduced-motion keeps panel background opaque', panelAlpha >= 0.99, afterRace.bg);

      obaMode = 'stale';
      await fp.locator('#stoplist button').nth(2).click();
      await fp.waitForTimeout(400);
      const staleTxt = await fp.$eval('#routeDepsCardSlot', (el) => el.textContent.replace(/\s+/g, ' '));
      check('Stale OBA prediction (>120s) says Live (3 min old) on its own departure and nothing says Live prediction', /Live \(3 min old\)/.test(staleTxt) && !/Live prediction(?!s updated)/.test(staleTxt), staleTxt.slice(0, 200));

      obaMode = 'one-old';
      await fp.locator('#stoplist button').nth(3).click();
      await fp.waitForTimeout(400);
      const oneOldTxt = await fp.$eval('#routeDepsCardSlot', (el) => el.textContent.replace(/\s+/g, ' '));
      check('One old prediction among fresh ones: the card is not "(stale)", that row is', !/\(stale\)/.test(oneOldTxt) && /Stale live|\d min old/.test(oneOldTxt), oneOldTxt.slice(0, 260));

      obaMode = '429';
      await fp.locator('#stoplist button').nth(1).click();
      await fp.waitForTimeout(400);
      const err429 = await fp.$eval('#routeDepsCardSlot', (el) => el.textContent.replace(/\s+/g, ' '));
      check('HTTP 429 falls back cleanly to scheduled timetable with a too-many-requests notice', /too many requests/i.test(err429), err429.slice(0, 180));

      obaMode = 'mixed';
      await fp.evaluate(() => { location.hash = 'station-westlake-st-c03'; });
      await fp.waitForFunction(() => /Westlake/i.test(document.querySelector('#taskHeadTitle')?.textContent || ''), null, { timeout: 10000 });
      await fp.waitForFunction(() => document.querySelectorAll('#stopPanelDeps .dep-group').length >= 2, null, { timeout: 10000 }).catch(() => {});
      const stGroups = await fp.$$eval('#stopPanelDeps .dep-group-head', (els) => els.map((e) => e.textContent.trim()));
      check('Westlake Station groups departures cleanly by line/direction', stGroups.length >= 2, stGroups.slice(0, 4).join(' | '));

      check('Fixed-clock dark suite has zero page errors', fErr.length === 0, fErr.join(' | '));
      await fixedCtx.close();
    }
  } finally {
    await browser.close();
  }
  const ok = results.filter(Boolean).length;
  console.log(`${ok}/${results.length} checks passed.`);
  process.exit(ok === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
