// Opens the card of every line, in both directions, its timetable, every station and dock, and every tenth stop, and reads what it says. Then follows whole lines with the pointer.
//   node tools/v2/check-every.mjs [zen|chrome] [part of a name]
import { Check, NOW, sleep } from './checks.mjs';
import { EARTH, ORIGIN } from '../../app/map/geometry.js';
const [who = 'chrome', only = ''] = process.argv.slice(2), c = new Check(who);
// opens many cards inside the page, one after another, and gives back what looks wrong
const read = async (pages) => JSON.parse(await c.eval(`(async()=>{const wrong=[],pages=${pages};let n=0;for(const p of pages){await app.desk.open(p);const end=performance.now()+4000;let card=document.getElementById('card'),t='';for(;;){t=card.innerText.trim();const f=app.desk.facts;if(!card.hidden&&t&&f&&(p.i==null||f.i===undefined||f.i===p.i||f.line===p.i)&&app.desk.page?.t===p.t&&app.desk.page?.i===p.i)break;if(performance.now()>end){wrong.push([p,'nothing opened']);break}await new Promise(r=>setTimeout(r,8))}
  n++;const h=card.querySelector('h1')?.innerText.trim(),say=(w)=>wrong.push([p,w]);if(!h)say('no name');const m=t.match(/undefined|NaN|\\[object|null|Invalid|\\bInfinity\\b|-\\d+ min/);if(m)say('says "'+t.slice(Math.max(0,m.index-30),m.index+40).replace(/\\n/g,' / ')+'"');for(const l of t.split('\\n').map(l=>l.replace(/\\s+/g,' ')))if(/\\b(\\w{3,}(?: [\\w.]+){0,3}) \\1\\b/i.test(l)&&!/Park Park & Ride/.test(l))say('a word twice: '+l);const box=card.getBoundingClientRect();if([...card.querySelectorAll('h1,h2,p,li,button')].some(e=>{const r=e.getBoundingClientRect();return r.width&&(r.right>box.right+1||r.left<box.left-1)&&!e.closest('.chips,table,.grid,.scroll')}))say('something sticks out of the card');if(p.t==='line'&&card.querySelectorAll('.beads li').length<2)say('no stops')}
  return JSON.stringify({n,wrong})})()`));
const all = async (what, list, step = 60) => { const total = await c.json(`${list}.length`), wrong = []; let n = 0; for (let k = 0; k < total; k += step) { const r = await read(`${list}.slice(${k},${k + step})`); n += r.n; wrong.push(...r.wrong); } c.ok(n === total && !wrong.length, `${n} ${what}: each says something, and nothing odd`, { wrong: wrong.length, first: wrong.slice(0, 12) }); };
await c.start();
await c.run({
  async 'every line, both ways'() { await c.open(); await all('line cards', `app.lines.flatMap((l,i)=>[{t:'line',i},{t:'line',i,dir:1}])`); },
  async 'every timetable'() { await c.open(); await all('timetables', `app.lines.map((l,i)=>({t:'table',i}))`, 40); },
  async 'every station and dock'() { await c.open(); await all('places', `app.places.map((l,i)=>({t:'place',i}))`); },
  async 'every tenth stop'() { await c.open(); await all('stops', `app.stops.map((l,i)=>({t:'stop',i})).filter((x,k)=>k%10===0)`, 80); },
  // the line under the pointer stays lit all the way along, from one end of the window to the other
  async 'following a line with the pointer'() {
    for (const [name, at, z] of [['44', '-122.355,47.6640', 14.2], ['E', '-122.3447,47.665', 13], ['1', '-122.318,47.68', 13], ['8', '-122.322,47.6185', 14.6]]) {
      await c.open(`${NOW}&at=${at}&z=${z}`); await sleep(900);
      const path = JSON.parse(await c.eval(`JSON.stringify((()=>{const v=app.vehicles,line=app.lines.findIndex(l=>l.label===${JSON.stringify(name)}&&/Metro|Sound/.test(l.agency)),w=v.ways.get(line,0),mpp=${EARTH}/(512*2**app.map.getZoom()),mid=(()=>{const c=app.map.getCenter();return [((c.lng+180)/360-${ORIGIN[0]})*${EARTH},c.lat]})(),y0=app.map.project([app.map.getCenter().lng,47.61]).y,out=[];for(let s=0;s<w.length;s+=6*mpp){const p=v.on({line},w,s);if(p)out.push([innerWidth/2+(p[0]-mid[0])/mpp,y0+p[1]/mpp])}return out.filter(([x,y])=>x>380&&x<innerWidth-60&&y>90&&y<innerHeight-120)})())`));
      if (!path.length) { console.log('     (no path to follow for ' + name + ')'); continue; } const seen = []; for (const [x, y] of path) { await c.b.move(Math.round(x), Math.round(y)); await sleep(16); seen.push(await c.eval(`app.desk.tipKey`)); } const lost = seen.filter((k) => !k).length; c.ok(seen.length > 60 && lost / seen.length < .02, `${name}: something is lit all the way along (${seen.length - lost} of ${seen.length} steps)`, seen.map((k, i) => k ? null : path[i].map(Math.round)).filter(Boolean).slice(0, 8));
    }
  },
});
