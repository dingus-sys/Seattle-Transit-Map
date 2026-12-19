// The home subtitle turns amber once the timetables are more than STALE_DAYS (14) Seattle calendar
// days old. Dec 17: the age was counted from noon UTC, so before 4-5 AM in Seattle it read a day
// short and the warning came hours late. Clock fixed at 1 AM Seattle time, 14 and 15 days after
// the build: 14 days is not stale, 15 is.
const { loadPlaywright, routeMapLibre } = require('./pw');
const { chromium } = loadPlaywright();
const SITE = process.env.SITE || 'http://127.0.0.1:8765';

(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  let pass = 0, total = 0;
  const check = (name, ok, extra = '') => { total++; if (ok) pass++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
  const built = await (await fetch(SITE + '/data/routes.json')).json().then((r) => r.meta.built);
  const [y, m, d] = built.split('-').map(Number);
  for (const [days, want] of [[14, false], [15, true]]) {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/Los_Angeles' });
    const p = await ctx.newPage();
    // 1:00 AM Pacific (PST, UTC-8) on build day + days
    const at = new Date(Date.UTC(y, m - 1, d + days, 9, 0));
    await p.clock.setFixedTime(at);
    await routeMapLibre(p); await p.route('https://tiles.openfreemap.org/**', (r) => r.abort());
    await p.goto(SITE + '/index.html');
    for (let i = 0; i < 120 && !(await p.evaluate(() => !!(window.__map && window.__atlas && document.getElementById('mapSubtitle')?.title))); i++) await p.waitForTimeout(250);
    const s = await p.evaluate(() => { const e = document.getElementById('mapSubtitle'); return { stale: e.classList.contains('stale'), text: e.textContent }; });
    check(`${days} days after the build, 1 AM in Seattle: ${want ? 'stale' : 'not stale'}`, s.stale === want, s.text);
    await ctx.close();
  }
  await b.close();
  console.log(`${pass}/${total} checks passed.`);
  process.exit(pass === total ? 0 : 1);
})();
