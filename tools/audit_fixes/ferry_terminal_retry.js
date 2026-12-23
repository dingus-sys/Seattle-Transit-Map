// Ferry terminal conditions retry at once after both requests fail.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function slice(src, from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`SETUP_FAILURE: cannot find ${from} .. ${to}`);
  return src.slice(a, b);
}

// the real ferry loader and renderer, with a controlled clock and JSONP
function load() {
  const src = fs.readFileSync(path.join(process.env.CANDIDATE_ROOT || process.cwd(), 'web', 'app.js'), 'utf8');
  const clock = { now: 1_000_000 };
  const calls = [];
  const box = { dataset: { terminals: '3,7' }, innerHTML: '', querySelectorAll: () => [], contains: () => false };
  const ctx = {
    Date: class extends Date { static now() { return clock.now; } },
    document: { hidden: false },
    LIVE: { wsf: { base: 'https://wsf.invalid', code: 'x' } },
    wsfOn: () => true,
    jsonp: () => new Promise((ok, fail) => calls.push({ ok, fail })),
    $: () => box,
    stopIndex: {}, WSF_TERMINALS_INFO: {},
    CLOCK: { format: () => '' }, esc: String, stripHTML: String,
  };
  vm.createContext(ctx);
  vm.runInContext(
    slice(src, 'const wsfDate', 'async function pollWsf') +
    slice(src, 'async function loadFerryTerminals', 'function ferryTerminalIds') +
    slice(src, 'function fillFerryInfo', 'const WSF_TERMINALS_INFO'), ctx);
  return { clock, calls, box, run: () => ctx.loadFerryTerminals() };
}

const failAll = (calls) => calls.splice(0).forEach((c) => c.fail(new Error('load')));

(async () => {
  // both endpoints down: the next call retries at once
  let t = load();
  let p = t.run();
  assert.strictEqual(t.calls.length, 2, 'SETUP_FAILURE: first load did not request both endpoints');
  assert.ok(t.box.innerHTML.includes('Checking WSF'), 'BUG_REPRODUCED: no checking message during the first load');
  failAll(t.calls);
  await p;
  assert.ok(t.box.innerHTML.includes('currently unavailable'), 'BUG_REPRODUCED: failure not shown as unavailable');
  t.clock.now += 1000;
  p = t.run();
  assert.strictEqual(t.calls.length, 2, 'BUG_REPRODUCED: no retry after both requests failed');
  failAll(t.calls);
  await p;

  // a request slower than 30 seconds is not duplicated
  t = load();
  p = t.run();
  t.clock.now += 31000;
  const again = t.run();
  assert.strictEqual(t.calls.length, 2, 'BUG_REPRODUCED: duplicate fetch while one is in flight');
  t.calls.splice(0).forEach((c) => c.ok([]));
  await Promise.all([p, again]);

  // the 30-second window starts when the success arrives
  t.clock.now += 29000;
  await t.run();
  assert.strictEqual(t.calls.length, 0, 'BUG_REPRODUCED: refetched within 30 seconds of a success');
  t.clock.now += 1000;
  p = t.run();
  assert.strictEqual(t.calls.length, 2, 'BUG_REPRODUCED: no refresh 30 seconds after a success');

  // one endpoint succeeding counts as success
  const [a, b] = t.calls.splice(0);
  a.ok([]); b.fail(new Error('load'));
  await p;
  t.clock.now += 1000;
  await t.run();
  assert.strictEqual(t.calls.length, 0, 'BUG_REPRODUCED: partial success did not throttle');

  console.log('REGRESSION_PASS');
})().catch((e) => { console.error(e.message); process.exit(1); });
