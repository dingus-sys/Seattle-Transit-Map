// Two sailings use the same pattern. The one leaving later is the only one to meet the deadline.
const path = require('path');
const { loadPlaywright, routeMapLibre } = require(path.join(process.env.CANDIDATE_ROOT, 'tools', 'pw.js'));
const SITE = process.env.SITE;

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const now = new Date('2026-12-29T05:00:00-08:00');
    await page.clock.setFixedTime(now);
    await routeMapLibre(page);
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden && window.__atlas?.sched(), null, { timeout: 60000 });
    const got = await page.evaluate(() => {
      const A = window.__atlas, S = A.sched();
      const from = A.stopIndex('lopez-island-wsf-13'), to = A.stopIndex('friday-harbor-wsf-10');
      if (A.walkable(from.lat, from.lon, to.lat, to.lon)) throw new Error('the water mask did not load');
      const now = A.pacificAt(new Date());
      const deadline = A.pacificAt(new Date('2026-12-29T08:00:00-08:00'));
      const hhmm = (sec) => Math.floor(sec / 3600) * 100 + Math.floor(sec % 3600 / 60);
      const sailings = new Map();
      for (const [pi, start, duration] of S.days[deadline.day]) {
        const p = S.patterns[pi];
        const b = p.s.indexOf('wsf-13'), a = p.s.lastIndexOf('wsf-10');
        if (b < 0 || a <= b) continue;
        const dep = hhmm(start + duration * p.f[b]);
        const arr = hhmm(start + duration * p.f[a] - (p.w?.[a] || 0));
        if (!sailings.has(pi)) sailings.set(pi, []);
        sailings.get(pi).push(dep + '-' + arr);
      }
      const pair = [...sailings].find(([, trips]) => trips.includes('650-830') && trips.includes('710-745'));
      if (!pair) throw new Error('the checked-in pair of sailings changed');
      const summarize = (plan) => plan.options.map((o) => ({ route: o.route?.id,
        pi: o.schedTrip?.pi, dep: hhmm(o.schedTrip.depSec), arr: hhmm(o.arrivalSec) }));
      return { expectedPattern: pair[0], departAt: summarize(A.planTransitTrip(from, to, now)),
        arriveBy: summarize(A.planArriveBy(from, to, deadline)) };
    });
    const sailing = (o) => o?.route === 'wsf-friday-harbor-lopez-island' && o.pi === got.expectedPattern && o.dep === 710 && o.arr === 745;
    if (!got.departAt.some(sailing)) throw new Error('Depart at did not find the 7:10 sailing: ' + JSON.stringify(got.departAt));
    if (!sailing(got.arriveBy[0])) {
      console.log('BUG_REPRODUCED Arrive by 8:00 AM misses the 7:10–7:45 AM sailing: ' + JSON.stringify(got.arriveBy));
      process.exitCode = 1;
    } else {
      console.log('REGRESSION_PASS');
    }
  } finally {
    await browser.close();
  }
})().catch((e) => { console.log('SETUP_FAILURE ' + e.stack); process.exitCode = 2; });
