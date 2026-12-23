// "N running now" says how many are live and how many are timetable.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the real updateLiveUI from web/app.js against a stand-in chip.
let run;
try {
  const src = fs.readFileSync(path.join(process.env.CANDIDATE_ROOT, 'web', 'app.js'), 'utf8');
  const start = src.indexOf('function updateLiveUI()');
  const end = src.indexOf('let liveAnimRaf', start);
  if (start < 0 || end < 0) throw new Error('updateLiveUI not found');
  const code = src.slice(start, end);
  run = (mode, running) => {
    const span = { textContent: null };
    const chip = { hidden: true, querySelector: () => span };
    vm.runInNewContext(code + '\nupdateLiveUI();', {
      document: { getElementById: (id) => (id === 'liveChip' ? chip : null) },
      selected: { type: 'route', id: 'a' },
      enabled: new Set(['live']),
      live: { mode, current: running },
      liveStatusText: () => '',
    });
    if (span.textContent === null) throw new Error('chip text was not written');
    return span.textContent;
  };
  run('live', []);
} catch (e) {
  console.log('SETUP_FAILURE: ' + e.message);
  process.exit(1);
}

const gps = { r: { id: 'a' } };
const est = { r: { id: 'a' }, est: true };
const other = { r: { id: 'b' }, est: true };
const cases = [
  ['live', [gps, est, est], '3 running now (1 live, 2 timetable)'],
  ['live', [gps, gps, est, other], '3 running now (2 live, 1 timetable)'],
  ['live', [est, est], '2 running now (timetable)'],
  ['live', [gps, gps, other], '2 running now'],
  ['est', [est, est], '2 running now (timetable)'],
  ['est', [gps, est], '2 running now (1 live, 1 timetable)'],
  ['est', [gps], '1 running now'],
  ['est', [], 'None running right now (timetable)'],
  ['live', [other], 'None running right now'],
];
for (const [mode, running, want] of cases) {
  const got = run(mode, running);
  assert.strictEqual(got, want, `BUG_REPRODUCED: mode=${mode} expected "${want}", got "${got}"`);
}
console.log('REGRESSION_PASS');
