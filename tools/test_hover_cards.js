// Automated verification test suite for hover cards (+N overflow tags and stops)
// Exercises safe bridge traversal with real mouse movements, route chip interactions,
// corridor view activation, dismissals, wheel forwarding, and boundary clipping checks (also
// after live departures arrive and make a stop card taller).
// Usage: node tools/test_hover_cards.js

const path = require('path');
const fs = require('fs');

const SITE = process.env.SITE || 'http://127.0.0.1:8765';
const MAPLIBRE_JS = process.env.MAPLIBRE_JS || '';

async function run() {
  let pw;
  try {
    pw = require('playwright');
  } catch (e) {
    try { pw = require('./pw').loadPlaywright(); } catch (_) { /* below */ }
    const candidates = [
      path.join(process.env.HOME || '', 'Library/Caches/ms-playwright'),
    ];
    for (const c of candidates) {
      try { pw = require(c); break; } catch (_) {}
    }
    if (!pw) throw new Error('Playwright not found');
  }

  const { chromium } = pw;
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } } : {})
  });

  const results = [];
  const check = (name, ok, info = '') => {
    results.push([ok ? 'PASS' : 'FAIL', name, info]);
    console.log(`${ok ? 'PASS' : 'FAIL'}: ${name} ${info ? '(' + info + ')' : ''}`);
  };

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    if (MAPLIBRE_JS) await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
    await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
    await page.route('https://api.pugetsound.onebusaway.org/**', (r) => r.abort());

    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading') && document.getElementById('loading').hidden === true, null, { timeout: 60000 });
    await page.waitForTimeout(600);

    console.log('\n=== SUITE 1: +N TAG HOVER CARD & SAFE BRIDGE ===');
    // Timetable vehicles glide every second and sit above the tags, so one drifting under the
    // pointer would (correctly) take over the card. Hide them for this suite.
    await page.evaluate(() => { for (const id of ['veh-icon', 'veh-dir', 'veh-label']) if (window.__map.getLayer(id)) window.__map.setLayoutProperty(id, 'visibility', 'none'); });
    // Position map to bring 8-route corridor tag into clear canvas
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.330, 47.600], zoom: 15.0 }));
    await page.waitForTimeout(1000);

    // Aim at a real "+N" item on a placed tag, clear of the panel and the screen edges
    // (fixed pixel positions drift whenever tag placement changes).
    const findMore = () => page.evaluate(() => {
      const panel = document.querySelector('#panel').getBoundingClientRect();
      const ok = (window.__atlas.moreTags ? window.__atlas.moreTags() : [])
        .filter((t) => t.x > panel.right + 40 && t.x < innerWidth - 320 && t.y > 60 && t.y < innerHeight - 160);
      return ok[0] || null;
    });
    const found = await findMore();
    const startX = found ? found.x : 1026, startY = found ? found.y : 441;
    await page.mouse.move(startX, startY);
    await page.waitForTimeout(250);

    const opened = await page.evaluate(() => {
      const tip = document.querySelector('#tip');
      return tip && !tip.hidden && tip.className.includes('tip-live');
    });
    check('+N tag opens interactive live card on hover', opened);

    // Micro-step mouse traversal across the safe bridge onto the first route chip
    const chip0 = await page.evaluate(() => {
      const c = document.querySelector('#tip:not([hidden]) .tip-r');
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const destX = chip0 ? chip0.x : 1040, destY = chip0 ? chip0.y : 470;
    const steps = 15;
    let stayedOpen = true;
    for (let i = 1; i <= steps; i++) {
      const curX = startX + (destX - startX) * (i / steps);
      const curY = startY + (destY - startY) * (i / steps);
      await page.mouse.move(curX, curY);
      await page.waitForTimeout(20);
      const openAtStep = await page.evaluate(() => {
        const tip = document.querySelector('#tip');
        return tip && !tip.hidden;
      });
      if (!openAtStep) { stayedOpen = false; break; }
    }
    check('Safe bridge keeps +N card alive during micro-step pointer traversal', stayedOpen);

    // Check boundary clipping (card must be within viewport and right of left panel)
    const bounds = await page.evaluate(() => {
      const tip = document.querySelector('#tip');
      const r = tip.getBoundingClientRect();
      const panel = document.querySelector('#panel').getBoundingClientRect();
      return {
        left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        panelRight: panel.right,
        unclipped: r.left >= panel.right && r.right <= 1280 && r.top >= 0 && r.bottom <= 820
      };
    });
    check('+N card is fully visible without clipping by panel or screen edge', bounds.unclipped,
      `left=${bounds.left.toFixed(0)}, panelRight=${bounds.panelRight.toFixed(0)}, right=${bounds.right.toFixed(0)}`);

    fs.mkdirSync('shots', { recursive: true });
    await page.screenshot({ path: 'shots/hover-tag-card.png' });

    // Hovering route chip lights up that route
    const hoveredRoute = await page.evaluate(() => {
      // the highlight cross-fades between two slots ("hover", "hover2"): either may hold it
      return ['hover', 'hover2'].some((id) => { const s = window.__map.getSource(id); return s && s._data && s._data.features.length > 0; })
        && window.__atlas.hoverState().key !== '';
    });
    check('Hovering route chip illuminates route path on map', hoveredRoute);

    // Wheel forwarding: mouse wheel over card scrolls/zooms the map
    const z0 = await page.evaluate(() => window.__map.getZoom());
    await page.mouse.wheel(0, -120);
    // MapLibre eases a wheel zoom over the next frames; a software-rendered CI browser can take
    // longer than a fixed 350 ms to draw the first one, so wait (up to 3 s) for the zoom to move
    await page.waitForFunction((z) => window.__map.getZoom() !== z, z0, { timeout: 3000 }).catch(() => {});
    const z1 = await page.evaluate(() => window.__map.getZoom());
    check('Mouse wheel over card zooms the underlying map', z1 !== z0, `z0=${z0.toFixed(2)}, z1=${z1.toFixed(2)}`);

    // Escape key closes the hover card
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    const escaped = await page.evaluate(() => {
      const tip = document.querySelector('#tip');
      return tip.hidden || tip.classList.contains('tip-leaving');
    });
    check('Escape key dismisses the hover card', escaped);

    // The wheel step above zoomed the map, so the tag has moved: put the view back before
    // re-opening the card, then aim at the chip where it is actually drawn.
    await page.mouse.move(40, 800);
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.330, 47.600], zoom: 15.0 }));
    await page.waitForTimeout(1000);
    await page.mouse.move(startX, startY);
    await page.waitForTimeout(250);
    await page.mouse.move(destX, destY);
    await page.waitForTimeout(200);
    const chip = await page.evaluate(() => {
      const c = document.querySelector('#tip:not([hidden]) .tip-r');
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(chip ? chip.x : destX, chip ? chip.y : destY, { steps: 3 });
    await page.waitForTimeout(150);
    await page.mouse.click(chip ? chip.x : destX, chip ? chip.y : destY);
    await page.waitForTimeout(400);
    const selRoute = await page.evaluate(() => location.hash);
    check('Clicking route chip selects the route directly', selRoute.startsWith('#route-'), selRoute);

    // Click back to return
    await page.evaluate(() => {
      location.hash = '';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await page.waitForTimeout(400);

    // Re-open and click card body opens corridor view
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.330, 47.600], zoom: 15.0 }));
    await page.waitForTimeout(800);
    await page.mouse.move(startX, startY);
    await page.waitForTimeout(250);
    // the card's footer ("N routes share this street · Click to view all"), not a route chip
    const foot = await page.evaluate(() => {
      const f = document.querySelector('#tip:not([hidden]) .tt-more');
      if (!f) return null;
      const r = f.getBoundingClientRect();
      return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 };
    });
    const fx = foot ? foot.x : 1120, fy = foot ? foot.y : 490;
    await page.mouse.move((startX + fx) / 2, (startY + fy) / 2, { steps: 3 });
    await page.mouse.move(fx, fy, { steps: 3 });
    await page.waitForTimeout(200);
    await page.mouse.click(fx, fy);
    await page.waitForTimeout(400);
    const corridorOpen = await page.evaluate(() => !!document.querySelector('.corridor-picker'));
    check('Clicking +N card footer/body opens corridor route chooser', corridorOpen);

    // Reset back to home
    await page.evaluate(() => {
      document.querySelector('#back')?.click();
      location.hash = '';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await page.waitForTimeout(400);

    console.log('\n=== SUITE 2: STOP HOVER CARD & SAFE BRIDGE ===');
    // Zoom in to downtown stop (e.g. 3rd & Pike / Pine area)
    await page.evaluate(() => window.__map.jumpTo({ center: [-122.3365, 47.6105], zoom: 16.5 }));
    await page.waitForTimeout(800);

    const stopPoint = await page.evaluate(() => {
      const m = window.__map;
      const fs = m.queryRenderedFeatures({ layers: ['stops'] });
      // a bus estimated from the timetable can sit on a stop at test time and rightly take the hover
      const vp = (((m.getSource('vehicles') || {})._data || {}).features || []).map((v) => m.project(v.geometry.coordinates));
      for (const f of fs) {
        const p = m.project(f.geometry.coordinates);
        if (p.x > 450 && p.x < 1100 && p.y > 150 && p.y < 650 && vp.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 30)) {
          return { x: p.x, y: p.y, name: f.properties.name, id: f.properties.id };
        }
      }
      return null;
    });
    check('Found rendered stop pin in clear canvas area', !!stopPoint, stopPoint ? stopPoint.name : '');

    if (stopPoint) {
      await page.mouse.move(stopPoint.x, stopPoint.y);
      await page.waitForTimeout(250);

      const stopCardOpen = await page.evaluate(() => {
        const tip = document.querySelector('#tip');
        return tip && !tip.hidden && tip.querySelector('.sc-name') !== null;
      });
      check('Hovering stop pin opens stop hover card with name and departures', stopCardOpen);

      // Traversal from stop pin into stop card
      const tipBox = await page.evaluate(() => {
        const r = document.querySelector('#tip').getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + 20, rect: r };
      });

      let stopStayedOpen = true;
      for (let i = 1; i <= 10; i++) {
        const cx = stopPoint.x + (tipBox.x - stopPoint.x) * (i / 10);
        const cy = stopPoint.y + (tipBox.y - stopPoint.y) * (i / 10);
        await page.mouse.move(cx, cy);
        await page.waitForTimeout(20);
        if (await page.evaluate(() => document.querySelector('#tip').hidden)) {
          stopStayedOpen = false;
          break;
        }
      }
      check('Safe bridge keeps stop card alive when moving pointer from pin into card', stopStayedOpen);

      await page.screenshot({ path: 'shots/hover-stop-card.png' });
      const stopBounds = await page.evaluate(() => {
        const r = document.querySelector('#tip').getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= 1280 && r.top >= 0 && r.bottom <= 820;
      });
      check('Stop card is fully visible on screen without clipping', stopBounds);

      // Clicking stop card selects the stop
      await page.mouse.click(tipBox.x, tipBox.y);
      await page.waitForTimeout(400);
      const selectedStop = await page.evaluate(() => document.querySelector('.hero h2')?.innerText);
      check('Clicking stop card body opens the full stop details panel', !!selectedStop, selectedStop);
    }

    console.log('\n=== SUITE 3: LIVE TIMES MAKE THE CARD TALLER ===');
    // The stop card opens with the timetable and swaps in live departures a moment later, which can
    // make it taller. The answer is faked here (on CI the real one reaches the page through the
    // proxy, and it pushed the card off the bottom of the screen on Dec 22).
    // No service worker, so the faked answer is the one the page gets. Reduced motion, so this measures
    // only where the card ends up, not its grow-in animation.
    const tall = await browser.newPage({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    let route = null;
    // Nothing outside the site but MapLibre itself, which the page loads from a CDN unless MAPLIBRE_JS
    // stands in for it (CI sets none).
    await tall.route(/^https:\/\/(?!cdnjs\.cloudflare\.com\/|cdn\.jsdelivr\.net\/)/, (r) => r.abort());
    if (MAPLIBRE_JS) await tall.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
    await tall.route(/arrivals-and-departures-for-stop/, async (r) => {
      await new Promise((done) => setTimeout(done, 1200));
      const now = Date.now();
      const arrivalsAndDepartures = [0, 1, 2, 3].map((i) => ({ routeId: route, tripHeadsign: 'Interlaken Park Via East Madison Street', departureEnabled: true,
        predicted: true, predictedDepartureTime: now + (i + 1) * 240000, scheduledDepartureTime: now + (i + 1) * 240000,
        vehicleId: `1_83238${i}`, occupancyStatus: 'MANY_SEATS_AVAILABLE', lastUpdateTime: now - 150000 }));
      r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ code: 200, currentTime: now, data: { entry: { arrivalsAndDepartures } } }) });
    });
    await tall.goto(SITE + '/index.html', { waitUntil: 'load' });
    await tall.waitForFunction(() => document.getElementById('loading') && document.getElementById('loading').hidden === true && window.__atlas.sched(), null, { timeout: 60000 });
    await tall.evaluate(() => { for (const id of ['veh-icon', 'veh-dir', 'veh-label']) if (window.__map.getLayer(id)) window.__map.setLayoutProperty(id, 'visibility', 'none'); });
    await tall.evaluate(() => window.__map.jumpTo({ center: [-122.3365, 47.6105], zoom: 16.5 }));
    await tall.waitForTimeout(1200);
    const low = await tall.evaluate(() => {
      for (const f of window.__map.queryRenderedFeatures({ layers: ['stops'] })) {
        const p = window.__map.project(f.geometry.coordinates);
        const stop = window.__atlas.stopIndex(f.properties.id);
        const r = stop && (stop.routes || []).map((id) => window.__atlas.routeById(id)).find((x) => x && x.rt);
        if (r && p.x > 450 && p.x < 1000 && p.y > 600 && p.y < 770) return { x: p.x, y: p.y, name: f.properties.name, rt: r.rt[0] };
      }
      return null;
    });
    check('Found a stop pin near the bottom of the screen', !!low, low ? low.name : '');
    if (low) {
      route = low.rt;
      await tall.mouse.move(low.x, low.y);
      await tall.waitForTimeout(400);
      const box = () => tall.evaluate(() => { const r = document.querySelector('#tip').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; });
      const before = await box();
      await tall.waitForFunction(() => /#832380/.test(document.querySelector('#tip').innerText), null, { timeout: 8000 });
      await tall.waitForTimeout(600);
      const after = await box();
      check('The live departures made the card taller', after.height > before.height + 4, `${Math.round(before.height)} -> ${Math.round(after.height)}`);
      check('The taller card is still fully on screen', after.top >= 0 && after.bottom <= 820, `top=${Math.round(after.top)}, bottom=${Math.round(after.bottom)}`);
    }

    console.log('\n=== SUITE 4: THE CARD GROWS IN WHERE IT WILL SIT (animations on) ===');
    // Dec 22: the grow-in's `scale` also scaled the position the card was given by `transform`, so a
    // new card swooped in from the upper left, passed over a pointer that wasn't moving and could
    // then dismiss itself. A new card was also drawn for one frame where the last one had been.
    const anim = await browser.newPage({ viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
    await anim.route(/^https:\/\/(?!cdnjs\.cloudflare\.com\/|cdn\.jsdelivr\.net\/)/, (r) => r.abort());
    if (MAPLIBRE_JS) await anim.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: MAPLIBRE_JS, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
    await anim.goto(SITE + '/index.html', { waitUntil: 'load' });
    await anim.waitForFunction(() => document.getElementById('loading') && document.getElementById('loading').hidden === true && window.__atlas.sched(), null, { timeout: 60000 });
    await anim.evaluate(() => { for (const id of ['veh-icon', 'veh-dir', 'veh-label']) if (window.__map.getLayer(id)) window.__map.setLayoutProperty(id, 'visibility', 'none'); });
    await anim.evaluate(() => window.__map.jumpTo({ center: [-122.3365, 47.6105], zoom: 16.5 }));
    await anim.waitForTimeout(1200);
    // Three stops: one, then one under where the first one's card was, then the lowest and rightmost.
    // All are far enough from the right edge that the card belongs beside the pointer, never on it.
    const stops = await anim.evaluate(() => {
      const m = window.__map;
      const pts = m.queryRenderedFeatures({ layers: ['stops'] })
        .map((f) => { const p = m.project(f.geometry.coordinates); return { x: p.x, y: p.y, name: f.properties.name }; })
        .filter((p) => p.x > 450 && p.x < 980 && p.y > 150 && p.y < 780)
        // a place or a tag on the pin takes the pointer from the stop
        .filter((p) => !m.queryRenderedFeatures([[p.x - 14, p.y - 14], [p.x + 14, p.y + 14]]).some((h) => /^(destinations|poi)/.test(h.layer.id) || h.layer.id === 'badges'));
      const low = pts.slice().sort((a, b) => (b.x + b.y) - (a.x + a.y))[0];
      for (const b of pts) for (const a of pts) if (b.x - a.x > 30 && b.x - a.x < 200 && b.y - a.y > 40 && b.y - a.y < 200) return [a, b, low];
      return null;
    });
    check('Found stop pins to hover, one under another one\'s card', !!stops, stops ? stops.map((s) => s.name).join(' / ') : '');
    if (stops) {
      await anim.evaluate(() => {
        const t = document.getElementById('tip');
        window.__frames = []; window.__grew = 0;
        t.addEventListener('animationstart', (e) => { if (e.animationName === 'tip-enter') window.__grew++; });
        const frame = () => {
          if (!t.hidden) { const r = t.getBoundingClientRect(); window.__frames.push({ l: r.left, t: r.top, r: r.right, b: r.bottom }); }
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      for (const s of stops) {
        await anim.mouse.move(40, 400); // onto the panel: any card goes at once
        await anim.waitForFunction(() => document.getElementById('tip').hidden);
        await anim.evaluate(() => { window.__frames = []; });
        await anim.mouse.move(s.x, s.y); // and the pointer stays here
        await anim.waitForTimeout(1500);
        const seen = await anim.evaluate(() => {
          const t = document.getElementById('tip');
          return { frames: window.__frames, open: !t.hidden && !t.classList.contains('tip-leaving') && !!t.querySelector('.sc-name') };
        });
        const end = seen.frames[seen.frames.length - 1];
        const at = (f) => (f ? `${Math.round(f.l)},${Math.round(f.t)}` : 'no card');
        const over = seen.frames.find((f) => s.x >= f.l && s.x <= f.r && s.y >= f.t && s.y <= f.b);
        const early = end && seen.frames.find((f) => f.l < end.l - 1.5 || f.t < end.t - 1.5);
        check(`${s.name}: the card never covers the still pointer`, !!end && !over,
          over ? `pointer ${Math.round(s.x)},${Math.round(s.y)}, card at ${at(over)}` : '');
        check(`${s.name}: the card never shows up or left of where it ends up`, !!end && !early,
          early ? `at ${at(early)}, ends at ${at(end)}` : at(end));
        check(`${s.name}: the card is still open afterwards`, seen.open);
      }
      check('The cards did grow in (animations are on)', await anim.evaluate(() => window.__grew >= 3));
      // fading out shrinks it too: run that transition to its end and compare. (The finished grow-in
      // used to hold the card at full size and opacity, so it never faded at all.)
      const faded = await anim.evaluate(() => {
        const t = document.getElementById('tip'), a = t.getBoundingClientRect();
        t.classList.add('tip-leaving'); void t.offsetWidth;
        t.getAnimations().forEach((x) => x.finish());
        const b = t.getBoundingClientRect(), opacity = +getComputedStyle(t).opacity;
        t.classList.remove('tip-leaving');
        return { dx: b.left - a.left, dy: b.top - a.top, dw: b.width - a.width, opacity };
      });
      check('A card that has grown in can still fade out', faded.opacity < 0.05, `opacity ${faded.opacity}`);
      check('It shrinks where it is as it fades', faded.dw < -4 && Math.abs(faded.dx) < 1.5 && Math.abs(faded.dy) < 1.5,
        `moved ${faded.dx.toFixed(1)},${faded.dy.toFixed(1)}, width ${faded.dw.toFixed(1)}`);
    }

    const failed = results.filter((r) => r[0] === 'FAIL').length;
    console.log(`\n================================`);
    console.log(`TOTAL: ${results.length - failed}/${results.length} checks passed.`);
    return failed === 0;
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  run()
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { run };
