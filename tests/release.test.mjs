import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
const tool = path.join(import.meta.dirname, '../tools/v2/release.mjs'), has = process.env.ESBUILD || fs.existsSync(path.join(os.homedir(), 'Claude/stm-tools/node')) || fs.existsSync(path.join(import.meta.dirname, '../node_modules/.bin/esbuild'));
const build = (env) => { const out = fs.mkdtempSync(path.join(os.tmpdir(), 'release-')), r = spawnSync(process.execPath, [tool, out], { env: { ...process.env, OBA_API_KEY: '', WSP_KEY: '', WSDOT_KEY: '', WSF_ACCESS_CODE: '', WEB_ANALYTICS_TOKEN: '', ...env }, encoding: 'utf8' }); return { r, out, page: fs.existsSync(path.join(out, 'index.html')) ? fs.readFileSync(path.join(out, 'index.html'), 'utf8') : null, done: () => fs.rmSync(out, { recursive: true, force: true }) }; };
test('a key never gets into the published site: it is refused, and the key isn’t printed', { skip: !has }, () => {
  const fine = build({}); assert.equal(fine.r.status, 0, fine.r.stderr); assert.ok(fine.page.includes('RELEASE')); fine.done();
  const word = 'isn’t made or approved', bad = build({ OBA_API_KEY: word }); assert.notEqual(bad.r.status, 0); assert.match(bad.r.stderr, /looks like a key/); assert.ok(!bad.page && !bad.r.stderr.includes(word)); bad.done();
});
test('visits are counted only with a token, only on the real address, and never for browsers that ask not to be', { skip: !has }, () => {
  const off = build({}); assert.ok(!off.page.includes('cloudflareinsights')); off.done(); const on = build({ WEB_ANALYTICS_TOKEN: '0123456789abcdef'.repeat(2) }); assert.match(on.page, /location\.hostname==="dingus-sys\.github\.io"&&!navigator\.globalPrivacyControl/); assert.ok(on.page.includes('cloudflareinsights')); on.done(); const no = build({ WEB_ANALYTICS_TOKEN: 'nonsense' }); assert.notEqual(no.r.status, 0); no.done();
});
