// The picture people see when a link to the map is shared: the real map of central Seattle, 1200 by 630.     node tools/v2/share-picture.mjs   (needs the preview at :8765)
import path from 'node:path';
import { launch } from './browsers.mjs';
const b = await launch('chrome', { width: 1200, height: 630, dpr: 1 }); await b.goto('http://localhost:8765/?now=2026-12-29T17:10:00-08:00&at=-122.3325,47.6085&z=13.9'); await new Promise((r) => setTimeout(r, 6000));
await b.eval(`(()=>{const s=document.createElement('style');s.textContent='#ui{opacity:0!important}.maplibregl-ctrl-attrib{opacity:1!important}';document.head.append(s);return 1})()`); await new Promise((r) => setTimeout(r, 800)); await b.page.screenshot({ path: path.resolve(import.meta.dirname, '../../app/share.jpg'), type: 'jpeg', quality: 84 }); await b.close();
