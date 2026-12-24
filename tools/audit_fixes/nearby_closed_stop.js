// "Departures near you" must say a closed stop is closed, not count down to buses there.
const path = require('path');

const SITE = process.env.SITE;
const NOW = new Date('2026-12-23T12:00:00-08:00').getTime(); // Wednesday noon Pacific, held still
const setup = (m) => { throw new Error(m); };
class Bug extends Error {}
const expect = (ok, message) => { if (!ok) throw new Bug(message); };

(async () => {
  const helpers = require(path.join(process.env.CANDIDATE_ROOT, 'tools', 'pw.js'));
  const browser = await helpers.loadPlaywright().chromium.launch();

  const open = async () => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 820 }, serviceWorkers: 'block',
      geolocation: { latitude: 47.6760, longitude: -122.3764 }, permissions: ['geolocation'],
    });
    const page = await ctx.newPage();
    const origin = new URL(SITE).origin;
    await page.route((u) => u.origin !== origin && !/maplibre/.test(u.href), (r) => r.abort());
    await helpers.routeMapLibre(page);
    page.on('pageerror', (e) => console.log('pageerror: ' + e.message));
    await page.clock.setFixedTime(new Date(NOW));
    await page.goto(SITE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('loading')?.hidden === true && window.__atlas?.sched(), null, { timeout: 60000 });
    // let the startup alert poll finish so it cannot replace a notice loaded afterwards
    await page.waitForFunction(() => { const a = window.__atlas.alerts(); return a.got > 0 && !a.polling; }, null, { timeout: 15000 }).catch(() => {});
    return page;
  };
  const locate = async (page) => {
    await page.click('#locateBtn');
    await page.waitForSelector('.nearby-card', { timeout: 20000 });
  };
  const cards = (page) => page.$$eval('.nearby-card', (all) => all.map((c) => ({
    stop: c.querySelector('[data-stop]').dataset.stop,
    rows: [...c.querySelectorAll('.nearby-dep-row')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()),
    text: c.textContent.replace(/\s+/g, ' ').trim(),
  })));

  try {
    const first = await open();
    await locate(first);
    const before = await cards(first);
    const index = before.findIndex((c) => c.rows.length);
    if (index < 0) setup('no nearby stop with departures: ' + JSON.stringify(before));
    const target = before[index];
    await first.context().close();

    const page = await open();
    // the notice goes through the real alert reader
    const state = await page.evaluate((id) => {
      const A = window.__atlas, T = A.alertTools, s = A.stopIndex(id);
      const oba = [s.id, ...(s.stops || [])].map(A.obaStop).filter(Boolean);
      const list = oba.flatMap((o, i) => {
        const [agency, ...rest] = o.split('_');
        return T.readAlerts(agency, [{ id: 'closed' + i, periods: [], ents: [{ stop: rest.join('_') }], effect: 1, url: '',
          header: 'Stop closed', desc: 'This stop is temporarily closed.' }], Date.now() / 1000);
      });
      T.load(list);
      return T.stopState(id);
    }, target.stop);
    if (state !== 'closed') setup(`the closure notice did not close stop ${target.stop}: "${state}"`);
    await locate(page);
    const after = await cards(page);
    const hit = after.find((c) => c.stop === target.stop) || setup('closed stop no longer listed');
    expect(!hit.rows.length, `closed stop ${target.stop} still lists departures: ${JSON.stringify(hit.rows.slice(0, 2))}`);
    expect(/Stop temporarily closed/.test(hit.text), `closed stop is not marked closed: ${hit.text}`);
    // other stops are as they were
    const open2 = before.filter((c) => c.stop !== target.stop && c.rows.length);
    for (const b of open2) {
      const a = after.find((c) => c.stop === b.stop);
      expect(a && JSON.stringify(a.rows) === JSON.stringify(b.rows), `a stop with no notice changed: ${b.stop}`);
    }
    console.log('REGRESSION_PASS');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  if (e instanceof Bug) { console.log('BUG_REPRODUCED ' + e.message); process.exit(1); }
  console.log('SETUP_FAILURE ' + e.stack); process.exit(2);
});
