// The published folder without a network, with a slow or broken map server, after a new release and after a bad one.
//   node tools/v2/release.mjs dist && node tools/v2/serve.mjs dist 8768 &      then: SITE=http://localhost:8768/ node tools/v2/check-offline.mjs [zen|chrome] [only]
import fs from 'node:fs';
import path from 'node:path';
import { Check, URL0, sleep } from './checks.mjs';
const [who = 'chrome', only = ''] = process.argv.slice(2), c = new Check(who), DIST = path.resolve(import.meta.dirname, '../../dist'), read = (f) => fs.readFileSync(path.join(DIST, f), 'utf8'), write = (f, s) => fs.writeFileSync(path.join(DIST, f), s), { name } = JSON.parse(read('release.json'));
const kept = async () => JSON.parse(await c.eval(`(async()=>JSON.stringify(Object.fromEntries(await Promise.all((await caches.keys()).map(async k=>[k,(await (await caches.open(k)).keys()).length])))))()`)), drawn = () => c.json(`{water:app.map.queryRenderedFeatures({layers:['water']}).length,roads:app.map.queryRenderedFeatures().filter(f=>/^road/.test(f.layer.id)).length,names:app.map.queryRenderedFeatures({layers:['street-name']}).length,lines:app.rail.next?.length||0}`), landIs = () => c.eval(`app.map.getSource('base').tiles[0].split(':')[0]`);
const cardFor = async (l) => { await c.eval(`app.desk.open({t:'line',i:app.lines.findIndex(l=>l.id==='${l}')}),1`); return c.until(`app.desk.facts?.t==='line'&&document.querySelectorAll('#card .beads li').length>10`); }, visit = async () => { await c.start(); await c.open(''); await c.until(`(async()=>{const k=await caches.keys();return k.some(x=>x.startsWith('stm-pack'))&&(await (await caches.open(k.find(x=>x.startsWith('stm-pack')))).keys()).length>=4})()`, 30000); await sleep(3000); };
await c.start();
await c.run({
  async 'after one visit, no network'() {
    await visit(); const k = await kept(); c.ok(k['stm-set-' + name] > 15 && k['stm-land'] > 3, 'the visit saved the page, the data, the region and the place you looked at', k); await c.b.offline(true); await c.open(''); const d = await drawn(); c.ok(d.water > 0 && d.roads > 100 && d.names > 0 && d.lines > 1000, 'it opens again: land, street names and lines', d);
    await cardFor('metro-44'); c.ok(/\d/.test(await c.eval(`document.querySelector('#card').innerText`)), 'a line opens with its times'); await c.eval(`app.desk.trip_({from:{name:'A',at:[-122.3846,47.6664]},to:{name:'B',at:[-122.3321,47.6062]}}),1`); c.ok(await c.until(`app.desk.facts?.ways?.length>0`, 9000), 'trips can be planned');
    await c.eval(`app.ask('search',{text:'capitol hill',near:[-122.32,47.61]}).then(h=>{window.found=h.length})`); c.ok(await c.until('window.found>0'), 'stops can be searched'); c.ok(await c.until(`/No network/.test(document.getElementById('note').innerText)`, 9000), 'and it says there is no network');
    await c.eval('app.desk.close(),app.map.jumpTo({center:[-122.44,47.245],zoom:14.5}),1'); await sleep(2500); const far = await drawn(); c.ok(far.roads > 50, 'a place never looked at has its wider map, stretched', far); await c.b.offline(false); c.ok(await c.until(`app.map.getSource('base').tiles[0].startsWith('https')`, 30000), 'when the network is back, so is the usual map'); c.ok(await c.until(`!/No network/.test(document.getElementById('note').innerText)`, 26000), 'and the note goes');
  },
  async 'the map’s server is down, the rest works'() {
    await c.start(); await c.b.refuse(who === 'zen' ? 'tiles.openfreemap.org' : 'https://tiles.openfreemap.org/**'); await c.b.goto(URL0 + '?at=-122.3366,47.6087&z=15'); await c.until('window.app?.ready', 20000); c.ok(await c.until(`app.map.getSource('base').tiles[0].startsWith('land')&&app.map.queryRenderedFeatures().filter(f=>/^road/.test(f.layer.id)).length>100`, 12000), 'the site’s own copy is drawn, close-up streets too', await drawn()); await sleep(500); c.ok((await drawn()).names > 0, 'with street names'); c.b.errors.splice(0);
  },
  async 'a new release, and a bad one'() {
    await visit(); const page = read('index.html'), sw = read('sw.js'), next = 'feedbeef';
    try {
      write('sw.js', sw.replaceAll(name, next)); await c.eval('navigator.serviceWorker.getRegistration().then(r=>r.update()).catch(()=>{}),1'); await sleep(2500); const half = await kept(); c.ok(half['stm-set-' + name] && !half['stm-set-' + next], 'a release that isn’t all there yet is not taken', half);
      write('index.html', page.replaceAll(name, next)); await c.eval('navigator.serviceWorker.getRegistration().then(r=>r.update()).catch(()=>{}),1'); c.ok(await c.until(`(async()=>(await caches.has('stm-set-${next}'))&&(await (await caches.open('stm-set-${next}')).keys()).length>15)()`, 15000), 'a whole one is saved beside the old one'); await c.b.goto('about:blank'); await sleep(1500); await c.open(''); await sleep(500); const after = await kept(); c.ok(after['stm-set-' + next] && !after['stm-set-' + name], 'and takes over once the old page is gone', after);
      c.ok((await c.eval('RELEASE.name')) === next, 'people get the new page at once');
    } finally { write('index.html', page); write('sw.js', sw); }
  },
}, only);
