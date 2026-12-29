// The whole page against a bare map after a jump to another part of town: how long until the map is full, and the longest freeze meanwhile.
//   node tools/v2/speed-jump.mjs [zen,chrome] [docs/rebuild/speed-new.json]        (needs tools/v2/preview.sh 8765 running)
import fs from 'node:fs';
import { launch } from './browsers.mjs';
const w = (ms) => new Promise((r) => setTimeout(r, ms)), PLACES = [[-122.36, 47.57], [-122.30, 47.70], [-122.40, 47.66], [-122.20, 47.61], [-122.32, 47.61], [-122.44, 47.25]];
const jump = (m, x, y, full) => `(async()=>{const m=${m},t0=performance.now();let g=0,p=t0,on=true;const tick=()=>{const q=performance.now();g=Math.max(g,q-p);p=q;if(on)requestAnimationFrame(tick)};requestAnimationFrame(tick);m.jumpTo({center:[${x},${y}],zoom:14.5});await new Promise(r=>setTimeout(r,60));while(performance.now()-t0<25000&&!(m.areTilesLoaded()&&${full}))await new Promise(r=>setTimeout(r,10));on=false;return [Math.round(performance.now()-t0),Math.round(g)]})()`;
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
for (const who of (process.argv[2] || 'zen,chrome').split(',')) {
  const all = {}; for (const [page, m, full, ready] of [['lab.html?bare=1', '__map', 'true', '!!window.__ready'], ['?now=2026-12-29T17:10:00-08:00', 'app.map', '!app.rail.busy', '!!(window.app&&app.ready&&app.map.loaded())']]) {
    const b = await launch(who); await b.goto('http://localhost:8765/' + page); for (let i = 0; i < 100 && !(await b.eval(ready).catch(() => 0)); i++) await w(100); if (m === 'app.map') await b.eval(`app.choices.bikes||document.getElementById('bikes').click(),1`); await w(3000);
    const first = [], again = []; for (const list of [first, again]) for (const [x, y] of PLACES) { list.push(await b.eval(jump(m, x, y, full))); await w(700); } all[m] = { full: med(first.map((v) => v[0])), freeze: Math.max(...first.concat(again).map((v) => v[1])) }; const f = (l) => `full ${med(l.map((v) => v[0]))} ms (${l.map((v) => v[0]).join(' ')}), freeze ${Math.max(...l.map((v) => v[1]))} ms`;
    console.log(who.padEnd(7), m === '__map' ? 'bare map ' : 'our page ', 'new places:', f(first), '| seen before:', f(again), b.errors.slice(0, 2).join(' ')); await b.close(); await w(1500);
  }
  const file = process.argv[3]; if (file) { const d = JSON.parse(fs.readFileSync(file, 'utf8')); (d[who] ||= {}).jump = { bare: all.__map.full, full: all['app.map'].full, freeze: all['app.map'].freeze }; fs.writeFileSync(file, JSON.stringify(d, null, 1)); }
}
