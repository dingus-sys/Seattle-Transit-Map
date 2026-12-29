// Pictures of the lines at given places.  node tools/v2/look-lines.mjs <out folder> [zen|chrome] name,lon,lat,zoom[,hide+hide] ...
import fs from 'node:fs';
import { launch } from './browsers.mjs';
const [out, which, ...places] = process.argv.slice(2); fs.mkdirSync(out, { recursive: true });
const b = await launch(which, { width: 1200, height: 800 }), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const p of places) {
  const [name, lon, lat, z, hide = ''] = p.split(','); await b.goto(`http://localhost:8770/lab.html?at=${lon},${lat}&z=${z}&hide=${hide.replaceAll('+', ',')}`);
  let ok = false; for (let i = 0; i < 60 && !ok; i++) { await sleep(250); ok = await b.eval('!!(window.__ready && window.__map.areTilesLoaded())').catch(() => false); }
  await sleep(500); await b.shot(`${out}/${name}.png`); console.log(name, ok ? 'ok' : 'NOT READY', b.errors.splice(0).slice(0, 3).join(' | '));
}
await b.close();
