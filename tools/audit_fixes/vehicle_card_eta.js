// A vehicle card keeps the arrival time when the feed names no next stop.
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = process.env.CANDIDATE_ROOT || '.';
const src = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');

// Extract the vehicleTripHTML function body
const fnMatch = src.match(/function\s+vehicleTripHTML\s*\(v,\s*head,\s*next\)\s*\{([\s\S]*?)\n\s{2}\}/);
if (!fnMatch) { console.error('SETUP_FAIL: vehicleTripHTML not found'); process.exit(1); }

const fnBody = fnMatch[1];

// Provide minimal stubs for esc and tidyHeadsign
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const tidyHeadsign = s => s;

const vehicleTripHTML = new Function('v', 'head', 'next', 'esc', 'tidyHeadsign', fnBody);

// --- Test 1: ETA present, next is undefined (sentinel), v.next is falsy ---
// This is the bug scenario: fillVehicleTrip calls with 2 args, next=undefined,
// v.eta > 0 but v.next is empty string
const v1 = { head: 'Downtown', next: '', eta: 300 };
const result1 = vehicleTripHTML(v1, 'Downtown', undefined, esc, tidyHeadsign);
assert.ok(
  result1.includes('5 min'),
  'BUG_REPRODUCED: ETA "5 min" is missing when v.next is falsy and next param is undefined. Got: ' + result1
);

// --- Test 2: ETA present, next is undefined, v.next is truthy (should still show ETA) ---
const v2 = { head: 'Uptown', next: 'Main St', eta: 120 };
const result2 = vehicleTripHTML(v2, 'Uptown', undefined, esc, tidyHeadsign);
assert.ok(
  result2.includes('2 min'),
  'BUG_REPRODUCED: ETA "2 min" missing when v.next is truthy. Got: ' + result2
);
assert.ok(
  result2.includes('Main St'),
  'Next stop name should still appear. Got: ' + result2
);

// --- Test 3: next explicitly provided (not undefined) — ETA should be suppressed ---
const v3 = { head: 'Airport', next: 'Oak Ave', eta: 600 };
const result3 = vehicleTripHTML(v3, 'Airport', 'Oak Ave', esc, tidyHeadsign);
assert.ok(
  !result3.includes('10 min'),
  'ETA should be suppressed when next is explicitly provided. Got: ' + result3
);
assert.ok(
  result3.includes('Oak Ave'),
  'Next stop name should appear. Got: ' + result3
);

// --- Test 4: v is null — should produce empty string ---
const result4 = vehicleTripHTML(null, '', undefined, esc, tidyHeadsign);
assert.ok(
  !result4.includes('min'),
  'No ETA when v is null. Got: ' + result4
);

// --- Test 5: v.eta is 0 — no ETA shown ---
const v5 = { head: 'Test', next: '', eta: 0 };
const result5 = vehicleTripHTML(v5, 'Test', undefined, esc, tidyHeadsign);
assert.ok(
  !result5.includes('min'),
  'No ETA when eta is 0. Got: ' + result5
);

console.log('REGRESSION_PASS');
