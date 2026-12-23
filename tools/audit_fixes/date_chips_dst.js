// Quick date chips pick the right day around the autumn clock change.
process.env.TZ = "America/Los_Angeles";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let ctx, picker;
const clicked = [];
try {
  const src = fs.readFileSync(path.join(process.env.CANDIDATE_ROOT, "web/app.js"), "utf8");
  const fn = (name) => {
    const m = src.match(new RegExp(`\\n  function ${name}\\([\\s\\S]*?\\n  }\\n`));
    if (!m) throw new Error("missing " + name);
    return m[0];
  };
  picker = { hidden: false, innerHTML: "" };
  ctx = {
    picker,
    $: (s) => (s === "#dirCustomPicker" ? picker : null),
    NOW: null,
    synced: () => {},
    esc: String,
    document: { activeElement: null },
  };
  vm.createContext(ctx);
  vm.runInContext(`
    let dirTimeValue = "", calViewYear = null, calViewMonth = null;
    const PLANNER_MAX_AHEAD_MS = 90 * 24 * 60 * 60 * 1000;
    function wallNow() { return new Date(...NOW); }
    function syncDirTimeControls() {}
    function scheduleTripPlan() {}
    function closeCustomDatePicker() {}
    ${fn("localDateTimeValue")}
    ${fn("renderCustomDatePicker")}
    ${fn("handleCustomPickerClick")}
    this.open = () => { dirTimeValue = ""; calViewYear = calViewMonth = null; renderCustomDatePicker(); };
    this.value = () => dirTimeValue;
  `, ctx);
} catch (e) {
  console.log("SETUP_FAILURE " + e.stack);
  process.exit(2);
}

// Tap a quick-date chip through the real click handler and return the date it chose.
function tap(now, label) {
  ctx.NOW = now;
  ctx.open();
  const m = picker.innerHTML.match(new RegExp(`data-preset-date="([\\d-]+)"[^>]*>${label}<`));
  if (!m) { console.log("SETUP_FAILURE no chip " + label); process.exit(2); }
  const button = { id: "", dataset: { presetDate: m[1] } };
  ctx.handleCustomPickerClick({ target: { closest: () => button } });
  return ctx.value().slice(0, 10);
}

const cases = [
  [[2026, 10, 1, 9, 0], "Tomorrow", "2026-11-02"],   // Sunday clocks fall back
  [[2026, 9, 30, 9, 0], "Next Mon", "2026-11-02"],   // Friday before
  [[2026, 9, 27, 9, 0], "This Sat", "2026-10-31"],
  [[2027, 2, 14, 9, 0], "Tomorrow", "2027-03-15"],   // spring forward
  [[2026, 11, 31, 9, 0], "Tomorrow", "2027-01-01"],
];
for (const [now, label, want] of cases) {
  const got = tap(now, label);
  if (got !== want) {
    console.log(`BUG_REPRODUCED "${label}" tapped on ${new Date(...now).toDateString()} chose ${got}, expected ${want}`);
    process.exit(1);
  }
}
console.log("REGRESSION_PASS");
