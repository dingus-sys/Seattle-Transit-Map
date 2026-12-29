// Opens a site the way a person does and says whether it works. Nothing here depends on one timetable, so a new one can't break it.
//   node tools/v2/check-live.mjs <address> [--sha=<commit it should be>] [--wait=<seconds to wait for that commit to be up>]        HEADLESS=soft without a graphics card
import { launch } from './browsers.mjs';
const [url, ...rest] = process.argv.slice(2), opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split('='))), sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let bad = 0; const ok = (yes, what, more = '') => { if (!yes) bad++; console.log(`${yes ? 'ok  ' : 'BAD '} ${what}${yes ? '' : ': ' + (typeof more === 'string' ? more : JSON.stringify(more)).slice(0, 500)}`); };
const end = Date.now() + (+opt.wait || 0) * 1000; let up = null; for (;;) { up = await fetch(`${url}release.json?${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null); if (!opt.sha || up?.sha === opt.sha || Date.now() > end) break; await sleep(10000); } if (opt.sha) ok(up?.sha === opt.sha, 'the site is the one just published', up);
const b = await launch(process.env.BROWSER || 'chrome', { width: 1280, height: 800 }), until = async (js, ms) => { const t = Date.now() + ms; for (;;) { const v = await b.eval(js).catch(() => null); if (v || Date.now() > t) return v; await sleep(150); } };
try {
  await b.goto(`${url}?${Date.now()}`); const mine = await until(`window.app?.ready||(window.__atlas&&window.__map?.loaded())`, 60000); ok(mine, 'the map opens', b.errors);
  if (mine && (await b.eval('!!window.app'))) {
    const n = JSON.parse(await b.eval(`JSON.stringify({lines:app.lines.length,stops:app.stops.length,drawn:app.rail.next?.length||0})`)); ok(n.lines > 300 && n.stops > 9000 && n.drawn > 5000, 'lines and stops are there', n); ok(await until(`app.map.queryRenderedFeatures().some(f=>/^road/.test(f.layer.id))`, 20000), 'with the streets under them');
    const cards = JSON.parse(await b.eval(`(async()=>{const by={},wrong=[];app.lines.forEach((l,i)=>(by[l.agency]||=[]).push(i));for(const [a,is] of Object.entries(by))for(const i of [is[0],is[is.length>>1]]){const f=await app.ask('line',{i});if(!f||!(f.stops?.length>1))wrong.push(app.lines[i].id)}return JSON.stringify({agencies:Object.keys(by).length,wrong})})()`)); ok(cards.agencies > 10 && !cards.wrong.length, 'a line of every agency opens with its stops', cards);
    const busy = JSON.parse(await b.eval(`(async()=>{const top=app.places.map((p,i)=>[p.stops?.length||0,i]).sort((a,b)=>b[0]-a[0]).slice(0,20),none=[];for(const [,i] of top){const f=await app.ask('place',{i});if(!f?.departures?.length&&!f?.next&&!f?.over)none.push(app.places[i].name)}return JSON.stringify({n:top.length,none})})()`)); ok(busy.n === 20 && busy.none.length < 8, 'busy stations have departures', busy);
    ok(await b.eval(`app.ask('search',{text:'pike',near:[-122.33,47.61]}).then(h=>h.length>0)`), 'search finds things');
    ok(await b.eval(`(async()=>{for(let k=1;k<8;k++){const d=new Date(Date.now()+k*864e5);if([0,6].includes(d.getDay()))continue;const at=new Date(d.toISOString().slice(0,10)+'T20:00:00Z').getTime(),r=await app.ask('trip',{from:{at:[-122.3135,47.6612]},to:{at:[-122.3366,47.6085]},at,by:false,asked:Date.now(),stops:[]});if(r?.ways?.length)return true}return false})()`), 'a trip downtown can be planned');
    await b.eval(`app.desk.open({t:'line',i:0}),1`); ok(await until(`document.querySelectorAll('#card .beads li').length>1`, 10000), 'a card opens');
  }
  ok(!b.errors.length, 'without errors', b.errors);
} finally { await b.close(); }
console.log(bad ? `${bad} wrong` : 'all good'); process.exit(bad ? 1 : 0);
