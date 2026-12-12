// The performance gate's rules, without a browser: a measurement inside its budget passes,
// an intentional regression (more vertices, a slower layout, more bytes) fails, a missing
// required measurement fails, and a budget not set yet only reports.
// Run: node tools/test_perf_eval.js
const assert = require('assert');
const { evaluate, median, percentile } = require('./perf_eval');
const budgets = require('./perf_budgets.json');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('PASS', name); };

const flat = (o, pre = '', out = {}) => { for (const [k, v] of Object.entries(o)) (v && typeof v === 'object' && !Array.isArray(v)) ? flat(v, pre + k + '.', out) : (out[pre + k] = v); return out; };
const set = (o, path, v) => { const ks = path.split('.'); let x = o; for (const k of ks.slice(0, -1)) x = x[k] = x[k] || {}; x[ks.at(-1)] = v; };
// a run exactly at every budget's 80%: what a healthy run looks like
const healthy = {};
for (const [path, b] of Object.entries(budgets.limits)) set(healthy, path, b.max == null ? 1 : b.min != null ? Math.max(b.min, b.max * 0.8) : b.max * 0.8);

t('a run inside every budget passes', () => assert.ok(evaluate(healthy, budgets).ok, JSON.stringify(evaluate(healthy, budgets).rows.filter((r) => !r.ok))));
for (const path of Object.keys(budgets.limits).filter((p) => budgets.limits[p].max != null)) {
  t(`a regression in ${path} fails`, () => {
    const bad = JSON.parse(JSON.stringify(healthy));
    set(bad, path, budgets.limits[path].max === 0 ? 1 : budgets.limits[path].max * 1.5);
    const r = evaluate(bad, budgets);
    assert.ok(!r.ok && r.rows.find((x) => x.path === path && !x.ok), path);
  });
}
t('the whole budget shrunk by half fails a healthy run (PERF_BUDGET_SCALE self-test)', () => assert.ok(!evaluate(healthy, budgets, 0.5).ok));
t('a missing required measurement fails', () => {
  const p = Object.keys(budgets.limits).find((k) => budgets.limits[k].required);
  const bad = JSON.parse(JSON.stringify(healthy)); set(bad, p, undefined);
  assert.ok(!evaluate(bad, budgets).ok);
});
t('a yes/no check that says no fails', () => {
  const p = Object.keys(budgets.limits).find((k) => budgets.limits[k].min === 1);
  const bad = JSON.parse(JSON.stringify(healthy)); set(bad, p, 0);
  assert.ok(!evaluate(bad, budgets).ok, p);
});
t('median and p95', () => { assert.strictEqual(median([5, 1, 3]), 3); assert.strictEqual(percentile([...Array(100).keys()], 0.95), 95); });
void flat;
console.log(`${n}/${n} checks passed.`);
