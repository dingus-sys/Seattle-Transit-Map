// How smooth and how quick the map is, measured the same way on the old and the new site, in the user's Zen
// (Firefox) and in Chrome, in real windows on the real graphics card.
//   node tools/v2/serve.mjs site 8765 &          (8765: the live-data proxy answers this address)
//   node tools/v2/speed.mjs old http://localhost:8765/ docs/rebuild/speed-old.json [zen,chrome] [move,respond,layers,load]
// Leave the Mac alone while it runs: a covered window is slowed by macOS, and a busy processor counts against the site.
import fs from 'node:fs';
import { launch } from './browsers.mjs';
import { SITES } from './sites.mjs';
const [which, url, out, who = 'zen,chrome', what = 'move,respond,layers,load'] = process.argv.slice(2);
const site = SITES[which], sleep = (ms) => new Promise((r) => setTimeout(r, ms)), DO = what.split(',');
const VIEWS = { downtown: [-122.3365, 47.6085, 15.5], 'u-district': [-122.3135, 47.66, 14.5], city: [-122.33, 47.62, 12], region: [-122.33, 47.5, 9.6] };
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
const round = (n) => Math.round(n * 10) / 10;

// Runs in the page: a hand dragging or wheeling, one input event a frame, and the gap between frames until it settles.
const MOVE = `window.__stmMove = (kind, ms) => new Promise((done) => {
  const el = document.querySelector('.maplibregl-canvas'), r = el.getBoundingClientRect(), cx = r.left + r.width * .62, cy = r.top + r.height * .5;
  const ev = (T, type, x, y, o) => el.dispatchEvent(new T(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window, ...o }));
  const gaps = [], after = []; let t0 = null, last, stop = 0;
  if (kind === 'drag') { ev(MouseEvent, 'mousedown', cx, cy, { button: 0, buttons: 1 }); }
  const step = (now) => {
    if (t0 === null) { t0 = last = now; requestAnimationFrame(step); return; }
    const t = now - t0; (stop ? after : gaps).push(now - last); last = now;
    if (!stop) {
      const p = t / ms;
      if (kind === 'drag') { const a = p * Math.PI * 2; ev(MouseEvent, 'mousemove', cx + Math.sin(a) * 260, cy + Math.sin(a * 2) * 160, { button: 0, buttons: 1 }); }
      else ev(WheelEvent, 'wheel', cx, cy, { deltaY: (p < .5 ? -1 : 1) * 7, deltaMode: 0 });
      if (p >= 1) { stop = now; if (kind === 'drag') ev(MouseEvent, 'mouseup', cx, cy, { button: 0 }); }
    } else if (now - stop > 1500) { done({ gaps, after }); return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});
window.__stmUntil = (act, probe, max = 3000) => new Promise((done) => {
  const t0 = performance.now(); act();
  const look = () => { const t = performance.now() - t0; if (probe()) requestAnimationFrame(() => done(performance.now() - t0)); else if (t > max) done(null); else requestAnimationFrame(look); };
  requestAnimationFrame(look);
});
window.__stmMouse = (type, x, y) => { const el = document.elementFromPoint(x, y) || document.querySelector('.maplibregl-canvas');
  for (const t of type === 'click' ? ['mousemove', 'mousedown', 'mouseup', 'click'] : ['mousemove']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window, button: 0, buttons: t === 'mousedown' ? 1 : 0, detail: 1 })); };`;

async function open(b) {
  await b.goto(url);
  for (let i = 0; i < 120; i++) { await sleep(250); if (await b.eval(site.ready).catch(() => false)) break; if (i === 119) throw new Error('the map never got ready'); }
  await b.eval(`(${`() => { ${MOVE} }`})()`);
  await sleep(1500);
}
const view = async (b, v) => { await b.front(); await b.eval(`void __map.jumpTo({ center: [${v[0]}, ${v[1]}], zoom: ${v[2]} })`); await sleep(500); await b.eval(site.idle); await sleep(1200); };

async function move(b) {
  const res = {};
  for (const [name, v] of Object.entries(VIEWS)) for (const kind of ['drag', 'wheel']) {
    const runs = [];
    for (let i = 0; i < 3; i++) { await view(b, v); runs.push(await b.eval(`__stmMove('${kind}', 2400)`)); }
    const g = runs.flatMap((r) => r.gaps), a = runs.flatMap((r) => r.after);
    res[`${name} ${kind}`] = { within_16_7: round(100 * g.filter((x) => x <= 17.2).length / g.length), p95: round(pct(g, .95)), worst: round(Math.max(...g)), fps: round(1000 * g.length / g.reduce((x, y) => x + y, 0)), worst_after_stop: round(Math.max(...a)), frames: g.length };
  }
  return res;
}
async function respond(b) {
  const res = {};
  await view(b, [-122.3365, 47.6085, 15.5]);
  const pts = await b.eval(site.targets);
  for (const kind of Object.keys(site.act)) {
    const list = kind === 'type' ? [0, 1, 2, 3, 4].map(() => ({ x: 0, y: 0 })) : pts[kind] || [], times = [];
    for (const p of list.slice(0, 10)) {
      await b.eval(site.reset); await sleep(500);
      times.push(await b.eval(`(${site.act[kind]})(${p.x}, ${p.y})`));
    }
    const ok = times.filter((t) => t !== null);
    res[kind] = { n: ok.length, missed: times.length - ok.length, median: ok.length ? round(med(ok)) : null, worst: ok.length ? round(Math.max(...ok)) : null };
  }
  await b.eval(site.reset);
  return res;
}
async function layers(b) {
  const res = {};
  for (const [name, v] of [['downtown', VIEWS.downtown], ['region', VIEWS.region]]) {
    await view(b, v);
    for (const l of site.layers) {
      const t = [];
      for (let i = 0; i < 4; i++) { t.push(await b.eval(`(${site.toggle})(${JSON.stringify(l)})`)); await sleep(700); }
      const ok = t.filter(Boolean);
      res[`${name} ${l}`] = ok.length ? { settled_median: round(med(ok.map((x) => x.settled))), settled_worst: round(Math.max(...ok.map((x) => x.settled))), worst_frame: round(Math.max(...ok.map((x) => x.gap))) } : null;
    }
  }
  return res;
}
async function load(name) {
  // each visit is a new profile: nothing saved from before
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const b = await launch(name);
    await b.init(`window.__stmReady = 0; (function look() { let ok = false; try { ok = ${site.useful}; } catch (e) {} if (ok) requestAnimationFrame(() => { window.__stmReady = performance.now(); }); else setTimeout(look, 16); })();`);
    await b.goto(process.env.SLOW_URL); await b.front();
    let t = 0;
    for (let k = 0; k < 240 && !t; k++) { await sleep(150); t = await b.eval('window.__stmReady || 0').catch(() => 0); }
    const r = await b.eval(`(() => { const e = performance.getEntriesByType('resource').filter((x) => x.name.startsWith(location.origin)); const p = performance.getEntriesByName('first-contentful-paint')[0];
      return { first_paint: p ? p.startTime : null, kb: Math.round(e.filter((x) => x.responseEnd < ${t || 1e9}).reduce((n, x) => n + x.encodedBodySize, 0) / 1024), requests: e.length }; })()`);
    runs.push({ useful: t, ...r }); await b.close();
  }
  return { useful_map_ms: { median: round(med(runs.map((r) => r.useful))), all: runs.map((r) => Math.round(r.useful)) }, first_paint_ms: round(med(runs.map((r) => r.first_paint || 0))), kb_before_useful: med(runs.map((r) => r.kb)) };
}

const all = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
for (const name of who.split(',')) {
  const r = (all[name] ||= {});
  if (DO.some((d) => d !== 'load')) {
    const b = await launch(name);
    r.version = b.version(); r.when = new Date().toISOString();
    await b.init(site.setup || '');
    await open(b);
    await view(b, VIEWS.downtown);
    for (let i = 0; i < 45 && (r.vehicles = await b.eval(site.vehicles)) < 200; i++) await sleep(1000); // live buses arrive agency by agency
    if (DO.includes('move')) r.move = await move(b);
    if (DO.includes('respond')) r.respond = await respond(b);
    if (DO.includes('layers')) r.layers = await layers(b);
    r.errors = b.errors.slice(0, 5);
    await b.close();
  }
  if (DO.includes('load') && process.env.SLOW_URL) r.load = await load(name);
  fs.writeFileSync(out, JSON.stringify(all, null, 1));
  console.log(name, JSON.stringify(r, null, 1));
}
