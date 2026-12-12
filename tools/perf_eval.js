// Budgets for tools/perf_budget.js: what a measurement is checked against, and how.
// Kept apart from the browser harness so the rules themselves are tested without a browser
// (tools/test_perf_eval.js), including that a regression really fails them.
//
// tools/perf_budgets.json holds, per measurement, a hard limit for the hosted CI runner ("max")
// and, where one is known, the device target the map is designed for ("target", shown, not gated).
// Structural measurements (vertices, bytes, requests, source replacements) are stable from run to
// run and get tight limits; timings on a shared runner are noisy and get the median of several
// samples and wider limits. A measurement with no budget yet is reported and not gated.

function get(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function evaluate(results, budgets, scale = 1) {
  const rows = [];
  for (const [path, b] of Object.entries(budgets.limits || {})) {
    const v = get(results, path);
    if (v == null || Number.isNaN(v)) {
      rows.push({ path, value: null, max: b.max, ok: !b.required, why: b.required ? 'not measured' : 'not measured (optional)' });
      continue;
    }
    if (b.max == null) { rows.push({ path, value: v, max: null, ok: true, why: 'no budget yet' }); continue; }
    const max = b.max * scale;
    const ok = b.min != null ? v >= b.min / scale && v <= max : v <= max;
    rows.push({ path, value: v, max, min: b.min, target: b.target, ok, why: ok ? '' : `${v} over ${max}` });
  }
  return { ok: rows.every((r) => r.ok), rows };
}

function format(report) {
  const pad = (s, n) => String(s).padEnd(n);
  return report.rows.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${pad(r.path, 44)} ${pad(r.value == null ? '-' : +(+r.value).toFixed(1), 10)} ` +
    `${r.max == null ? '(no budget)' : '<= ' + +(+r.max).toFixed(1)}${r.target != null ? `  device target ${r.target}` : ''}${r.why && !r.ok ? '  ' + r.why : ''}`).join('\n');
}

function median(xs) {
  const s = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
}

function percentile(xs, p) {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null;
}

module.exports = { evaluate, format, median, percentile, get };
