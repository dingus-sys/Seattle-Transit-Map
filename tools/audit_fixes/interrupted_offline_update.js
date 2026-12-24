// A service worker update with a missing script must leave the previous shell available offline.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlaywright } = require('../pw.js');

const root = process.env.CANDIDATE_ROOT || path.join(__dirname, '..', '..');
const site = (process.env.SITE || 'http://127.0.0.1:8765').replace(/\/$/, '');
const source = fs.readFileSync(path.join(root, 'web', 'sw.js'), 'utf8');
const primary = 'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.js';
const mirror = 'https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js';

async function update(page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    let timer;
    const state = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('service worker update did not finish')), 10000);
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        worker.addEventListener('statechange', () => {
          if (['activated', 'redundant'].includes(worker.state)) resolve(worker.state);
        });
      }, { once: true });
    });
    return Promise.all([registration.update(), state]).then(([, result]) => result).finally(() => clearTimeout(timer));
  });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(root, 'site', '.offline-update-'));
  const url = `${site}/${path.basename(dir)}/`;
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), body);
  const release = (version) => {
    write('sw.js', source.replace('/*SW_VERSION*/', version));
    // SimpleHTTPRequestHandler compares Last-Modified at second resolution.
    const modified = new Date(version === 'first' ? '2000-01-01' : '2000-01-02');
    fs.utimesSync(path.join(dir, 'sw.js'), modified, modified);
    write('index.html', `<!doctype html><title>${version}</title>
      <link rel="stylesheet" href="maplibre-gl.css?v=1"><link rel="stylesheet" href="app.css?v=1">
      <script src="${primary}" crossorigin="anonymous"></script>
      <script>window.maplibregl || document.write('<script src="${mirror}" crossorigin="anonymous"><\\/script>');</script>
      <script src="geom.js?v=1"></script><script src="app.js?v=${version}"></script>`);
  };

  let browser;
  try {
    release('first');
    write('probe.html', '<!doctype html><title>Update test</title>');
    write('app.css', '');
    write('maplibre-gl.css', '');
    write('geom.js', 'window.geomReady = true;');
    const { chromium } = loadPlaywright();
    browser = await chromium.launch();
    const context = await browser.newContext();
    let offline = false, failNewScript = true, workerFailures = 0;
    await context.route('**/*', (route) => {
      const req = route.request(), address = req.url();
      if (offline) return route.abort('internetdisconnected');
      if (address === mirror) return route.fulfill({ contentType: 'application/javascript',
        headers: { 'Access-Control-Allow-Origin': '*' }, body: 'window.maplibregl = {};' });
      if (!address.startsWith(url)) return route.abort();
      if (!address.includes('/app.js?')) return route.continue();
      const version = new URL(address).searchParams.get('v');
      if (version === 'second' && failNewScript) {
        if (req.serviceWorker()) workerFailures++;
        return route.fulfill({ status: 503 });
      }
      return route.fulfill({ contentType: 'application/javascript',
        body: `if (window.geomReady && window.maplibregl) window.runningRelease = ${JSON.stringify(version)};` });
    });

    const probe = await context.newPage();
    await probe.goto(url + 'probe.html');
    await probe.evaluate(() => navigator.serviceWorker.register('sw.js'));
    await probe.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

    async function reopen(expected, message) {
      const page = await context.newPage();
      const response = await page.goto(url + '#route-metro-7');
      assert.ok(response.fromServiceWorker(), 'SETUP_FAILURE: navigation bypassed the worker');
      const actual = await page.evaluate(() => ({ html: document.title, app: window.runningRelease || null }));
      await page.close();
      assert.deepEqual(actual, { html: expected, app: expected }, message);
    }

    offline = true;
    await reopen('first', 'SETUP_FAILURE: first release did not open offline');
    offline = false;

    release('second');
    const brokenState = await update(probe);
    assert.ok(workerFailures > 0, 'SETUP_FAILURE: the installing worker did not receive the script 503');
    // The previous worker may see the new HTML on a normal navigation during the rollout.
    await probe.goto(url);
    assert.equal(await probe.title(), 'second', 'SETUP_FAILURE: the online navigation did not get the new HTML');
    offline = true;
    await reopen('first', 'BUG_REPRODUCED: a partial update replaced the runnable offline shell');
    assert.equal(brokenState, 'redundant', 'the incomplete worker must not activate');
    offline = false;

    failNewScript = false;
    assert.equal(await update(probe), 'activated', 'a complete retry should activate');
    offline = true;
    await reopen('second', 'the complete replacement should open offline');
    console.log('REGRESSION_PASS');
  } finally {
    if (browser) await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
