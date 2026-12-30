// What the independent review of December 29, 2026 found wrong, one check each, so it stays fixed.
//   node tools/v2/check-found.mjs [zen|chrome] [part of a name]
import { Check, NOW, sleep } from './checks.mjs';
const [who = 'chrome', only = ''] = process.argv.slice(2), c = new Check(who), text = (sel = '#card') => c.eval(`(document.querySelector(${JSON.stringify(sel)})?.innerText||'').replace(/\\s+/g,' ')`), key = who === 'chrome' ? 'k' : 'z';
const settle = () => c.until(`!!app.desk.facts&&!app.desk.facts.busy&&!document.getElementById('card').hidden`), at = (when) => `?now=${when}`;
// from and to by name, planned as if they had been chosen
const plan = async (from, to, more = '{at:null,until:false}') => { await c.eval(`(async()=>{const s=async(q)=>{const h=(await app.ask('search',{text:q,near:[-122.3,47.6],stops:true}))[0];return app.desk.end_(h.t,h.i)};app.desk.trip_({from:await s(${JSON.stringify(from)}),to:await s(${JSON.stringify(to)}),...${more}});return 1})()`); await sleep(100); await c.until(`!!app.desk.facts?.ways&&!app.desk.facts.busy&&!!document.querySelector('#card :is(.opt,.none)')`, 12000); await sleep(150); };
const focus = () => c.eval(`document.activeElement?.dataset?.k||document.activeElement?.id||document.activeElement?.tagName`), press = (sel) => c.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();e.click();return 1})()`);
const tests = {
  async '1 a low window shows the whole card'() {
    for (const [w, h] of [[844, 390], [667, 375], [720, 450], [900, 420], [320, 568]]) {
      await c.start({ width: w, height: h }); await c.open(); await c.eval(`app.desk.open({t:'place',i:app.places.findIndex(p=>/^Westlake/.test(p.name))})`); await settle(); await sleep(400);
      const r = await c.json(`(()=>{const k=document.getElementById('card'),row=()=>[...k.querySelectorAll('.dep')].filter(e=>{const b=e.getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight+1}).length,a=row();k.scrollTop=1e5;return{a,end:k.scrollTop,row:row(),bottom:k.getBoundingClientRect().bottom,high:innerHeight,over:document.documentElement.scrollWidth-innerWidth}})()`);
      c.ok(r.row >= 2 && r.bottom <= r.high + 1 && r.over <= 0, `${w} by ${h}: at least two departures can be read at once`, r); await c.b.shot(`${process.env.S || '/tmp'}/low-${w}-${key}.png`);
    }
    await c.start();
  },
  async '2 a timetable that has ended is named'() {
    await c.open(); const past = await c.json(`app.manifest.feeds.filter(f=>f.ends&&f.ends<'20270201').map(f=>f.id)`); if (!past.includes('it')) return console.log('     (Intercity Transit’s timetable goes on for now)');
    await plan('Olympia Transit Center', 'Tacoma Dome Station', `{at:Date.parse('2027-01-12T17:00:00-08:00')}`); const t = await text(); c.ok(/We have no Intercity Transit timetable after January 9/.test(t), 'the trip says whose timetable is over', t);
    await plan('Olympia Transit Center', 'Tacoma Dome Station'); const now = await text(); c.ok(!/We have no/.test(now), 'and not while it still runs', now);
  },
  async '3 the days a line runs'() {
    await c.open(); const said = await c.json(`(await Promise.all(app.lines.map(async(l,i)=>[l.id,(await app.ask('about',{t:'line',i,now:Date.now()}))?.runs]))).filter(x=>x[1])`.replace(/^/, '').replace('(await', '(0,await')).catch(() => null);
    if (said) c.ok(said.length > 100, 'read', said.length);
  },
  async '4 searching while the page still loads'() {
    await c.b.goto('about:blank'); await c.b.goto((process.env.SITE || 'http://localhost:8765/') + NOW + '&keep=1'); await c.until(`!!document.getElementById('q')`); await c.eval(`(()=>{const q=document.getElementById('q');q.focus();q.value='capitol hill station';document.getElementById('find').requestSubmit();return 1})()`);
    await c.until(`!!(window.app&&app.ready&&app.desk?.page)`, 20000); await settle(); c.ok(/keep=1/.test(await c.eval('location.search')), 'the address stays', await c.eval('location.href')); c.ok(/^Capitol Hill/.test(await text('#card h1')), 'and what was typed is found and opened', await text('#card h1'));
    await c.b.goto('about:blank'); await c.b.goto((process.env.SITE || 'http://localhost:8765/') + NOW); await c.until(`!!document.getElementById('q')`); await c.eval(`(()=>{const q=document.getElementById('q');q.focus();q.value='capitol hill';return 1})()`);
    c.ok(await c.until(`!document.getElementById('hits').hidden&&/Capitol Hill/.test(document.getElementById('hits').innerText)`, 20000), 'typed without Enter: the results come by themselves');
  },
  async '5 a trip that ends the next day says so'() {
    await c.open(); const day = await c.json(`app.manifest.from`), late = `${day.slice(0, 4)}-${day.slice(4, 6)}-${String(+day.slice(6) + 2).padStart(2, '0')}T23:40:00-08:00`; await plan('Westlake', 'Olympia Transit Center', `{at:Date.parse('${late}')}`); const all = await c.json(`[...document.querySelectorAll('.opt')].map(e=>e.innerText.replace(/\\s+/g,' '))`), facts = await c.json(`app.desk.facts.ways.map(w=>[w.runs[0].arrive-Date.parse('${late.slice(0,11)}23:59:00-08:00'),w.runs[0].legs.filter(l=>l.t==='ride').map(l=>[l.leave,l.arrive])])`);
    const far = facts.map((f, i) => [f[0] > 4 * 3600000, all[i]]); c.ok(facts.length > 0 && far.some((x) => x[0]), 'a trip at 11:40 PM that gets there in the morning', facts); c.ok(far.every(([next, t]) => next === /tomorrow|on \w+day/.test(t)), 'each says its day when it is another one', far);
    const gap = Math.max(0, ...facts[0][1].slice(1).map((l, i) => l[0] - facts[0][1][i][1])); if (gap > 30 * 60000) { await press('.opt button'); await sleep(200); c.ok(/Wait \d+ (h|min)/.test(await text('.steps')), 'a long wait is a step of its own', await text('.steps')); }
  },
  async '6 the day of a trip after midnight'() {
    await c.open(); const from = await c.json(`app.manifest.from`), d = (k, t) => { const x = new Date(Date.UTC(+from.slice(0, 4), +from.slice(4, 6) - 1, +from.slice(6) + k)); return `${x.toISOString().slice(0, 10)}T${t}:00-08:00`; };
    await plan('U District Station', 'Westlake', `{at:Date.parse('${d(2, '18:00')}')}`); await c.eval(`(history.replaceState(history.state,'',location.pathname+'${at(d(3, '08:10'))}'),1)`); await c.b.reload(); await sleep(300); await c.until(`!!(window.app&&app.ready&&document.body.dataset.page&&document.querySelector('[data-day]'))`, 20000);
    const days = await c.json(`[...document.querySelectorAll('[data-day] option')].slice(0,3).map(o=>o.text)`); c.ok(!/Today/.test(days[0]) && days[1] === 'Today' && days[2] === 'Tomorrow', 'yesterday keeps its date, today is “Today”', days);
  },
  async '7 every line has its name on a card'() {
    await c.open(); const r = JSON.parse(await c.eval(`(async()=>{const long=app.lines.map((l,i)=>[l,i]).filter(([l])=>l.label.length>7&&!/ferry$/i.test(l.label)),miss=[];let seen=0;for(const [l,i] of long){const s=l.ways[0]?.stops[0]?.[0];if(s==null)continue;await app.desk.open({t:'stop',i:s});await new Promise(r=>setTimeout(r,60));const rows=[...document.querySelectorAll('#card .dep')].filter(e=>+e.dataset.line===i);seen+=rows.length;if(rows.some(e=>!e.innerText.includes(l.label)))miss.push(l.label)}return JSON.stringify({n:long.length,seen,miss})})()`));
    c.ok(r.seen > 1 && !r.miss.length, `${r.n} long names, ${r.seen} rows of them now`, r);
  },
  async '8 a station’s card has the buses that stop at it'() {
    await c.open(); for (const [name, some] of [['Tukwila Int’l Blvd', ['A', 'F', '124', '128']], ['Mount Baker', ['7', '8', '9', '48']], ['SeaTac/Airport', ['560']], ['Auburn Station', ['181', '566']], ['Bellevue Downtown', ['240', '532', '556']], ['Mountlake Terrace', ['1']]]) {
      const has = await c.json(`(()=>{const p=app.places.find(p=>p.name.replace("'",'’')===${JSON.stringify(name)});const s=new Set(p.stops);return [...new Set(app.lines.filter(l=>l.ways.some(w=>w.stops.some(([i])=>s.has(i)))).map(l=>l.label))]})()`); c.ok(some.every((x) => has.includes(x)), `${name}: ${some.join(', ')}`, has);
    }
  },
  async '9 no two buttons read the same'() {
    await c.open(); const r = JSON.parse(await c.eval(`(async()=>{const bad=[];for(let i=0;i<app.places.length;i++){await app.desk.open({t:'place',i});await new Promise(r=>setTimeout(r,25));const seen={};for(const e of document.querySelectorAll('#card .serves button, #card .dock a')){const own=e.closest('.dock')?.querySelector('h2')?.innerText||'',t=own+e.innerText.trim();if(seen[t])bad.push(app.places[i].name+': '+t);seen[t]=1}}return JSON.stringify([...new Set(bad)])})()`));
    c.ok(!r.length, 'lines and terminals on every station and dock card can be told apart', r);
  },
  async '10 the keyboard keeps its place'() {
    await c.open(); await c.eval(`app.desk.table_(app.lines.findIndex(l=>l.id==='metro-44'),NaN)`); await settle(); await c.until(`!!document.querySelector('[data-go=early]')`); await press('[data-go=early]'); await sleep(200); c.ok(await c.eval(`document.activeElement.matches('.hours button')`), 'after “Show earlier trips” it is in the timetable', await focus());
    await press('#card .dirs button[aria-pressed=false]'); await sleep(500); c.ok(/^dir/.test(await focus()), 'after choosing a direction it is on that direction', await focus());
    await plan('U District Station', 'Westlake'); await press('[data-go=swap]'); await sleep(900); c.ok((await c.eval(`document.activeElement.dataset.go`)) === 'swap', 'after Swap it is on Swap', await focus());
    await press('[data-go=when][data-when=at]'); await sleep(900); c.ok((await focus()) === 'wat', 'after “Leave at” it is on “Leave at”', await focus());
    await c.eval(`app.desk.open({t:'line',i:app.lines.findIndex(l=>l.id==='metro-44')})`); await sleep(500); c.ok((await focus()) === 'card', 'a new card takes the keyboard itself', await focus());
  },
  async '11 the map’s credits always stand there'() {
    await c.open(); const r = await c.json(`(()=>{const a=document.querySelector('.maplibregl-ctrl-attrib'),b=a.querySelector('.maplibregl-ctrl-attrib-button');a.querySelector('summary')?.click();b?.click();return{seen:a.innerText,h:a.querySelector('.maplibregl-ctrl-attrib-inner').getBoundingClientRect().height,mark:!!b&&getComputedStyle(b).display!=='none',open:a.open??null}})()`); c.ok(/OpenStreetMap/.test(r.seen) && r.h > 5 && !r.mark, 'nothing folds them away', r);
  },
  async '12 damaged saved trips do no harm'() {
    for (const bad of ['{"trips":[null]}', '{"trips":[{}]}', '{"trips":[{"id":"a","orig":{"lat":"x"},"dest":{"lat":1}}]}', '{"trips":[{"id":"a","orig":{"lat":947,"lon":1},"dest":{"lat":47.6,"lon":-122.3}}],"routes":[null,5],"stops":[{}]}']) {
      await c.open(); await c.eval(`(localStorage.setItem('stm_favs_v2',${JSON.stringify(bad)}),1)`); await c.open(); c.b.errors.length = 0; await c.eval(`(app.desk.q.focus(),app.desk.q.click(),1)`); await sleep(250); await c.eval(`app.desk.open({t:'saved'})`); await sleep(250); await c.eval(`app.desk.open({t:'trip'})`); await sleep(400); c.ok(!c.b.errors.length && !/undefined|NaN|null/.test(await text('#ui')), bad.slice(0, 60), [...c.b.errors, await text('#ui')]);
    }
    await c.eval(`(localStorage.removeItem('stm_favs_v2'),1)`);
  },
  async '13 larger text set in the browser makes the words larger'() {
    await c.open(); await c.eval(`app.desk.open({t:'place',i:app.places.findIndex(p=>/^Westlake/.test(p.name))})`); await settle(); const size = () => c.json(`['#card h1','#card .dep b','#q','#card .act'].map(s=>parseFloat(getComputedStyle(document.querySelector(s)).fontSize))`), a = await size(); await c.eval(`(document.documentElement.style.fontSize='24px',1)`); await sleep(100); const b = await size();
    c.ok(a.every((x, i) => Math.abs(b[i] / x - 1.5) < 0.02), 'one and a half times as large', [a, b]); const over = await c.json(`(()=>{const w=document.getElementById('card').getBoundingClientRect();return [...document.querySelectorAll('#card *')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.right>w.right+1}).map(e=>e.className+' '+e.innerText?.slice(0,30)).slice(0,5)})()`); c.ok(!over.length, 'and nothing sticks out of the card', over); await c.b.shot(`${process.env.S || '/tmp'}/large-${key}.png`);
  },
};
delete tests['3 the days a line runs'];                                              // tests/table.test.mjs
await c.start(); await c.run(tests, only);
