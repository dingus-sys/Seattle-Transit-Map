// The day of the switch, and the way back, in one browser: today's site, then this one, then today's again at the same address.
//   node tools/v2/check-switch.mjs <folder with today's site> <folder with this one> [zen|chrome]      (both made by tools/v2/make-site.sh)
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Check, sleep } from './checks.mjs';
const [was, now, who = 'chrome'] = process.argv.slice(2), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-')), up = path.join(dir, 'up'), PORT = 8790, URL0 = `http://localhost:${PORT}/`, put = (from) => { const next = path.join(dir, 'next' + Date.now()); fs.symlinkSync(path.resolve(from), next); fs.renameSync(next, up); };
put(was); const server = spawn(process.execPath, [path.join(import.meta.dirname, 'serve.mjs'), up, String(PORT), '--cache=no'], { stdio: 'ignore' }); await sleep(600);
const c = new Check(who), old = () => c.until('window.__atlas&&window.__map?.loaded()', 60000), fresh = () => c.until('window.app?.ready&&window.RELEASE', 30000), keys = () => c.eval(`caches.keys().then(k=>k.join())`), stars = () => c.json(`JSON.parse(localStorage.getItem('stm_favs_v2')||'{}')`), visit = async (hash = '') => { await c.b.goto('about:blank'); await sleep(400); await c.b.goto(URL0 + hash); };
c.after = () => { server.kill(); fs.rmSync(dir, { recursive: true, force: true }); };
await c.start();
await c.run({
  async 'there and back'() {
    await visit(); c.ok(await old(), 'today’s site opens'); await c.eval(`(()=>{const s=JSON.parse(localStorage.getItem('stm_favs_v2')||'{}');s.routes=['metro-44'];s.stops=s.stops||[];localStorage.setItem('stm_favs_v2',JSON.stringify(s));return 1})()`); await c.until(`caches.keys().then(k=>k.some(x=>x.startsWith('seattle-transit-shell')))`, 30000); await sleep(2500); c.b.errors.splice(0);
    put(now); await visit(); c.ok(await fresh(), 'the new one opens at the next visit, past what the old one had saved'); c.ok((await stars()).routes?.[0] === 'metro-44', 'the stars came along', await stars()); await c.until(`navigator.serviceWorker.getRegistration().then(r=>!!(r&&(r.waiting||r.active)))`, 15000); await sleep(9000); await visit('#route-metro-44'); c.ok((await fresh()) && (await c.until(`app.desk.page?.t==='line'`)), 'a link from before opens the same line'); await c.until(`document.querySelector('#card .star')`); await sleep(400); await c.eval(`document.querySelector('#card .star').click(),1`); await c.until(`caches.keys().then(k=>!k.some(x=>x.startsWith('seattle-transit')))`, 12000); c.ok(!/seattle-transit/.test(await keys()), 'what the old one had saved is gone', await keys()); await c.eval(`document.querySelector('#card .star').click(),1`);
    put(was); await visit(); c.ok(await old(), 'the way back: today’s site opens again'); c.ok((await stars()).routes?.includes('metro-44'), 'with the stars', await stars()); await sleep(6000); await visit(); c.ok(await old(), 'and at the visit after that'); c.b.errors.splice(0); put(now); await visit(); c.ok(await fresh(), 'and forward again');
  },
});
