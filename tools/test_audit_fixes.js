// One check per bug the Mac audit fixed (tools/audit_fixes/*.js). Serve the site on :8765 first, or set SITE.
//   node tools/test_audit_fixes.js            all of them
//   node tools/test_audit_fixes.js date       only the ones whose name has "date"
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const root = path.join(__dirname, "..");
const dir = path.join(__dirname, "audit_fixes");
const only = process.argv[2] || "";
const env = { ...process.env, CANDIDATE_ROOT: root, SITE: process.env.SITE || "http://127.0.0.1:8765" };
const names = fs.readdirSync(dir).filter((f) => f.endsWith(".js") && f.includes(only)).sort();

// current_location_late loads the page 11 times: 110 s on a busy laptop, over 240 s on a slow GitHub runner
const LIMIT_MS = 600000;

const runOne = (name) => new Promise((done) => {
  execFile(process.execPath, [path.join(dir, name)], { env, encoding: "utf8", timeout: LIMIT_MS, maxBuffer: 1 << 26 }, (err, stdout, stderr) => {
    const out = (stdout || "") + (stderr || "") + (err && err.killed ? `\nstopped after ${LIMIT_MS / 1000} s without finishing` : "");
    const ok = !err && /^REGRESSION_PASS/m.test(out);
    console.log(`${ok ? "PASS" : "FAIL"} ${name.replace(/\.js$/, "")}`);
    if (!ok) console.log(out.trim().split("\n").slice(0, 25).join("\n"));
    done(ok);
  });
});

(async () => {
  // three at a time: most of them open a browser
  const queue = [...names], results = [];
  await Promise.all([0, 1, 2].map(async () => { while (queue.length) results.push(await runOne(queue.shift())); }));
  const passed = results.filter(Boolean).length;
  console.log(`${passed}/${names.length} passed`);
  process.exit(passed === names.length && names.length > 0 ? 0 : 1);
})();
