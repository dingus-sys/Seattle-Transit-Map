// A trip: where from, where to and when; the ways to go; the chosen one step by step, drawn on the map with its times.
import { I, badge, colorOf, esc, live, mini, notices } from './parts.js';
import { drawing } from './say.js';
import { dayNumber, fromYmd } from './clock.js';
import { Places, worth } from './places.js';
import { apart } from './ways.js';
import { days, moment, start, wall } from './when.js';

const FAR = 5 * 60000, places = new Places(), other = (k) => (k === 'from' ? 'to' : 'from');
/** Every way to go as the card lists it, walking all the way among them: [{way, tags, runs}]. */
export function options(f, p, now) {
  const w = f.walk; if (!w) return f.ways; const long = w.arrive - w.leave, leave = p.at == null ? Math.floor(now / 60000) * 60000 : w.leave, run = { key: 'walk', way: 'walk', leave, arrive: p.at == null ? Math.ceil((now + long) / 60000) * 60000 : w.arrive, rides: 0, walk: w.m, left: null, broken: null, legs: [{ t: 'walk', m: w.m, min: Math.round(long / 60000), a: p.from.at, b: p.to.at, to: null }] }, foot = { way: 'walk', tags: [], runs: [run] };
  const k = f.ways.findIndex((o) => (p.until ? o.runs[0].leave < run.leave : o.runs[0].arrive > run.arrive)); return k < 0 ? [...f.ways, foot] : [...f.ways.slice(0, k), foot, ...f.ways.slice(k)];
}
const ends = ({ at, t, i }) => ({ at, t, i });
const good = (r) => !r.left && !r.broken;
/** The run a way's row stands for: the chosen one, else the first you can still catch. */
const shown = (w, key) => w.runs.find((r) => r.key === key) || w.runs.find(good) || w.runs[0];

/** Adds trips to the page's one card. */
export function trips(Desk) {
  const D = Desk.prototype;

  // ---- what is asked, and the answer
  D.pickOf = function (f, now = Date.now()) { const p = this.page; if (p?.t !== 'trip' || !p.from || !p.to) return null; const list = options(f, p, now); return list.flatMap((w) => w.runs).find((r) => r.key === p.pick) || null; };
  D.tripFacts = async function (p) {
    if (!p.from || !p.to) return { t: 'trip', id: 'trip', ways: [], walk: null, draft: true }; p.asked ??= Date.now(); const run = this.facts?.t === 'trip' && this.pickOf(this.facts), stops = run ? run.legs.filter((l) => l.t === 'ride' && l.leave - Date.now() < 5400000).map((l) => l.on.stop) : [];
    const f = (await this.app.ask('trip', { from: ends(p.from), to: ends(p.to), at: p.at ?? null, by: !!p.until, asked: p.asked, stops })) || { t: 'trip', id: 'trip', ways: [], walk: null, why: 'load' }; if (!p.pick) { const all = options(f, p, Date.now()), first = all.find((w) => w.runs.some(good)) || all[0]; if (first) p.pick = shown(first).key; } return f;                              // it stays the chosen one, whatever its bus does
  };
  /** Changes something about the trip that is open, or starts one. */
  D.trip_ = function (change) { const p = this.page?.t === 'trip' ? this.page : {}; this.edit = null; this.preview = null; return this.open({ t: 'trip', from: p.from, to: p.to, at: p.at, until: p.until, ...change }); };
  /** Fills one end with where you are. The answer can take seconds: it is dropped when that end has been filled, or the trip left, in the meantime, and it doesn't take away the end you are writing in. */
  D.mine = async function (k) {
    const p = this.page; this.tellAll(this.say.FINDING); const me = await this.me(true); if (!me || this.page !== p) return; const other = this.edit && this.edit !== k ? this.edit : null; if (!other) return this.trip_({ [k]: me });
    p[k] = me; const el = this.card.querySelector(`[data-end="${k}"]`); if (el) el.value = me.name; if (p.from && p.to) { const typed = this.card.querySelector(`[data-end="${other}"]`)?.value; if (typed === p[other]?.name) this.trip_({}); }
  };
  /** Goes to (or starts from) a stop, a station or an address. Where you are fills the other end if this browser already may tell. */
  D.toward = async function (k, place) { this.edit = null; this.preview = null; this.open({ t: 'trip', [k]: place }); if (k !== 'to' || !(await this.allowed())) return; const me = await this.me(); if (me && this.page?.t === 'trip' && !this.page.from && this.page.to === place) this.trip_({ from: me }); };
  D.end_ = function (t, i) { const x = t === 'stop' ? this.app.stops[i] : this.app.places[i]; return { name: x.name, at: x.at, t, i }; };
  /** A saved trip, with "your location" meaning where you are today. */
  D.useTrip = async function (s) { const end = async (e) => { const at = e.lat == null ? null : [e.lon, e.lat]; if (!e.isLocation) return { name: e.name, at }; return (await this.me()) || (at && { name: this.say.EARLIER, at }); }, p = this.page, from = await end(s.orig), to = await end(s.dest); if (this.page === p) this.trip_({ from, to, at: null, until: false }); };
  D.look = async function () { const p = this.page, again = async (e) => (e.here && (await this.me())) || e, from = await again(p.from), to = await again(p.to); if (this.page === p) this.trip_({ from, to }); };

  // ---- the card
  D.trip = function (f, now) {
    const { say, page: p } = this, ready = p.from && p.to, list = ready && !f.busy ? options(f, p, now) : [], run = this.pickOf(f, now), end = (k) => `<label class="end ${k}"><span class="vh">${say.ENDS[k]}</span><input data-end="${k}" data-k="e${k}" value="${esc(p[k]?.name || '')}" placeholder="${say.ASK[k]}" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" role="combobox" aria-autocomplete="list" aria-expanded="${this.edit === k}" aria-controls="picks"><b aria-hidden="true">${esc(p[k]?.name || '')}</b></label>`;
    const head = `${this.tops(ready ? this.tripStar(p) : '')}<h1 class="vh">${esc(say.trip(p))}</h1><div class="ends">${end('from')}${end('to')}<button class="swap" data-go="swap" data-k="sw" aria-label="${say.SWAP}">${I.swap}</button></div>${this.whens(p, now)}`;
    if (this.edit) return [head, `<div id="picks" role="listbox" aria-label="${say.PICKS}">${this.picks()}</div>`]; if (!ready) return [head, ''];
    if (f.busy) return [head, `<p class="none" role="status">${say.LOOKING}</p>`]; const said = `<p class="vh" role="status">${esc(say.found(list.length, list[0], p.at ?? now, now))}</p>`;
    const over = f.over?.length ? `<p class="all" data-f="over">${esc(say.over(f.over))}</p>` : '';
    if (!list.length) return [head, `${over}<p class="none" role="status">${esc(say.nothing(f.why, p))}</p>${f.why === 'load' || f.why === 'soon' ? `<p class="foot"><button class="act" data-go="look" data-k="lk">${say.LOOK}</button></p>` : ''}`];
    const old = p.at == null && now - f.asked > FAR, stale = run && !good(run);
    return [head, `${said}${this.veil(f)}${over}${f.why && f.walk ? `<p class="all">${esc(say.nothing(f.why, p))}</p>` : ''}<div class="opts" role="group" aria-label="${say.WAYS}">${list.map((w) => this.option(w, run, now, list.length)).join('')}</div>${run ? this.steps(run, p, now) : ''}${old || stale ? `<p class="foot"><button class="act" data-go="look" data-k="lk">${I.go}${say.LOOK}</button></p>` : ''}`];
  };
  D.option = function (w, run, now, many) {
    const { say } = this, r = shown(w, run?.key), on = r === run, { lines } = this.app, rides = r.legs.filter((l) => l.t === 'ride'), t = say.wait(r.arrive, 0), tag = many > 1 && w.tags.map((x) => say.TAGS[x]).filter(Boolean)[0], bad = say.trouble(r, lines), day = say.nextDay(r.arrive, this.page.at ?? now, now);
    const pictures = rides.length ? rides.map((l) => (lines[l.line].label.length > 7 ? badge(l.line) : mini(drawing(lines[l.line].kind), colorOf(l.line), lines[l.line].label, { h: 22 }))).join('') : I.walk, others = on && w.runs.length > 1 ? `<div class="runs" role="group" aria-label="${say.RUNS}">${w.runs.map((x) => `<button data-go="run" data-key="${esc(x.key)}" data-k="r${esc(x.key)}" aria-pressed="${x === r}"${x.broken || x.left ? ' class="gone"' : ''}>${say.clock(x.leave)}</button>`).join('')}</div>` : '';
    return `<div class="opt${on ? ' on' : ''}"><button data-go="run" data-key="${esc(r.key)}" data-k="o${esc(w.way)}" aria-pressed="${on}"><span class="vs">${pictures}<span class="vh">${esc(say.by(rides, lines))}</span></span><span class="t"><b>${t.big}</b> ${t.unit}${day ? `<small>${day}</small>` : ''}</span><small class="${bad ? 'bad' : ''}"><b>${esc(bad ? bad.short : say.leaves(r.leave, now, r.key === 'walk' && !this.page.until, this.page.at))}</b>${tag ? `<span>${tag}</span>` : ''}</small><small>${say.long(r.arrive - r.leave)}</small></button>${others}</div>`;
  };
  D.steps = function (r, p, now) {
    const { say } = this, { lines } = this.app, out = [], bad = say.trouble(r, lines), last = r.legs[r.legs.length - 1], trouble = (s) => (s.trouble ? `<small class="warn">${esc(s.trouble)}</small>` : ''), row = (c, at, html, more = '') => out.push(`<li class="${c}"${more}><time>${at == null ? '' : say.clock(at)}</time><i>${c === 'foot' ? I.walk : ''}</i><span>${html}</span></li>`);
    r.legs.forEach((l, k) => {
      const next = r.legs[k + 1]; if (l.t === 'walk') return row('foot', k ? null : r.leave, `<b>${say.walk(l)}</b>`); const c = ` style="--c:${colorOf(l.line)}"`, end = l === last || (next?.t === 'ride' && next.stay);
      const before = r.legs.slice(0, k).findLast((x) => x.t === 'ride'), idle = before && !l.stay ? l.leave - before.arrive - (r.legs[k - 1].t === 'walk' ? r.legs[k - 1].min * 60000 : 0) : 0; if (idle >= 20 * 60000) row('idle', null, `<b>${say.waits(idle)}</b>`);
      row(l.stay ? 'aboard stay' : 'aboard', l.stay ? null : l.leave, `${l.stay ? `<b>${say.STAY}</b>` : `<b>${esc(say.stop(l.on))}</b>${trouble(l.on)}`}<button class="with" data-go="vehicle" data-id="${esc(l.vehicle || l.trip)}" data-line="${l.line}" data-dir="${l.dir}" data-k="v${k}">${badge(l.line)}<span>${esc(say.sign(l))}</span></button><small>${say.stretch(l)}</small>${live(l.live, l.leave, now)}`, c);
      if (!end) row('off', l.arrive, `<b>${esc(say.off(l.off, next))}</b>${trouble(l.off)}`, c);
    });
    const end = last.t === 'ride' ? last.off : null; row('there', r.arrive, `<b>${esc(p.to.name)}</b>${end ? trouble(end) : ''}`); return `<div class="steps">${bad ? `<p class="${r.left && !r.broken ? 'soft' : 'bad'}"><b>${esc(bad.long)}</b></p>` : ''}<ol>${out.join('')}</ol></div>${notices(r.notices || [])}`;
  };
  D.tripStar = function (p) { const on = this.store.tripAt(p.from, p.to) >= 0; return `<button class="star" data-go="keep" data-k="star" aria-pressed="${on}" aria-label="${on ? 'Saved. Press to remove' : 'Save this trip'}">${I.star}</button>`; };
  D.whens = function (p, now) {
    const { say } = this, m = this.app.manifest, on = p.at == null ? 'now' : p.until ? 'by' : 'at', w = p.at != null && wall(p.at), list = w ? days(now, fromYmd(m.from) + m.days - 1) : []; if (w && !list.includes(w.day)) list.unshift(w.day);
    return `<div class="when"><div class="dirs" role="group" aria-label="When">${Object.entries(say.WHEN).map(([k, text]) => `<button data-go="when" data-when="${k}" data-k="w${k}" aria-pressed="${on === k}">${text}</button>`).join('')}</div>${w ? `<div class="clock"><select data-day data-k="day" aria-label="Day">${list.map((d) => `<option value="${d}"${d === w.day ? ' selected' : ''}>${esc(say.day(d, dayNumber(now)))}</option>`).join('')}</select><input type="time" step="300" required data-time data-k="time" aria-label="Time in Seattle" value="${w.time}"></div>` : ''}</div>`;
  };

  // ---- choosing an end: your location, a spot on the map, saved stops, and what you type
  D.picks = function () {
    const { say, choices: c } = this; if (!c) return ''; const button = (x, k, inner) => `<button type="button" role="option" aria-selected="false" data-go="pick" data-n="${k}" data-k="p${esc(x.key)}">${inner}</button>`, heads = new Map(); c.list.forEach((x, k) => { if (!heads.has(x.group || '')) heads.set(x.group || '', []); heads.get(x.group || '').push(x.t === 'stop' || x.t === 'place' ? this.hit(x, 'pick', k) : button(x, k, `<span class="mark">${x.icon ? I[x.icon] : '<i class="spot"></i>'}</span><span>${esc(x.name)}${x.note ? `<small>${esc(x.note)}</small>` : ''}</span>`)); });
    return [...heads].map(([head, rows]) => `${head ? `<p class="head">${esc(head)}</p>` : ''}${rows.join('')}${head === say.ELSEWHERE ? `<p class="credit">${say.CREDIT}</p>` : ''}`).join('') + (c.text && !c.list.length && c.more !== 'asking' ? `<p class="none">${esc(say.noPlace(c.text, c.more === null))}</p>` : c.more === null ? `<p class="none">${say.NO_ADDRESSES}</p>` : '');
  };
  /** What to offer for an end while you type; nothing typed: where you are, the map, what you saved. */
  D.suggest = function (text) { const mine = (this.suggesting = (this.suggesting || 0) + 1), late = () => mine !== this.suggesting || !this.edit; return (this.finding = this.suggest_(text.trim(), late)); };
  D.suggest_ = async function (text, late) {
    const { say, app } = this, c = app.map.getCenter(), draw = (x) => { this.choices = x; this.draw(); }; if (!text) {
      const k = this.edit, list = [{ key: 'here', icon: 'here', name: say.HERE, what: 'here' }, { key: 'map', icon: 'spot', name: say.ON_MAP, what: 'map' }], s = this.store.stars(), ids = (await Promise.all(s.stops.map((id) => app.ask('id', { what: 'stop', id })))).filter(Boolean).slice(0, 6), p = this.page; if (late()) return;
      if (!p.from && !p.to) s.trips.slice(0, 6).forEach((x) => list.push({ key: x.id, icon: 'go', name: say.savedTrip(x), what: 'saved', trip: x, group: 'Saved trips' })); ids.forEach((x) => { const [t, i] = x.stop != null ? ['stop', x.stop] : ['place', x.place]; list.push({ key: t + i, t, i, group: 'Saved', lines: [] }); }); return draw({ text, list, more: [], k });
    }
    const near = (await app.ask('search', { text, near: [c.lng, c.lat], stops: true })).slice(0, 5).map((x) => ({ ...x, key: x.t + x.i })); if (late()) return; if (!worth(text)) return draw({ text, list: near, more: [] }); draw({ text, list: near, more: 'asking' });
    await new Promise((r) => setTimeout(r, 220)); if (late()) return; const found = await places.find(text); if (found === undefined || late()) return; draw({ text, more: found, list: [...near, ...(found || []).slice(0, 5).map((x) => ({ ...x, key: x.at.join(), group: say.ELSEWHERE }))] });
  };
  D.choose = async function (n) {
    const x = this.choices.list[n], k = this.edit; if (!x || !k) return; if (x.what === 'saved') return this.useTrip(x.trip); if (x.what === 'map') return this.aim(k); if (x.what === 'here') { return this.mine(k); }
    this.trip_({ [k]: x.t ? this.end_(x.t, x.i) : { name: x.name, at: x.at } });
  };
  /** Starts or stops choosing an end. */
  D.editing = function (k) { if (this.edit === k) return; this.edit = k; this.choices = null; document.body.toggleAttribute('data-edit', !!k); if (k) this.suggest(''); else if (this.page && this.facts) this.draw(); };
  /** Addresses for the search box, under what the map itself knows. */
  D.elsewhere = async function (text, late) { if (!worth(text)) return []; await new Promise((r) => setTimeout(r, 220)); if (late()) return undefined; return places.find(text); };

  // ---- pressing a spot on the map
  D.aim = function (k) { this.edit = null; document.body.removeAttribute('data-edit'); this.aiming = k; document.body.dataset.aim = this.typing ? 'keys' : 'point'; this.draw(); this.tellAll(this.say.AIM[k], 0, ['unaim', 'Cancel']); this.app.map.getCanvas().focus({ preventScroll: true }); };
  D.unaim = function () { this.aiming = null; delete document.body.dataset.aim; this.tellAll(''); };
  D.aimed = async function (h, at) { const k = this.aiming; this.unaim(); if (this.page?.t !== 'trip') return; if (h?.t === 'stop' || h?.t === 'place') return this.trip_({ [k]: this.end_(h.t, h.i) }); if (!this.store.inside(at)) return this.tellAll(this.say.OUTSIDE, 5000); const by = await this.app.ask('beside', { at }); this.trip_({ [k]: { name: this.say.spot(by), at } }); };

  // ---- the map
  /** The part of a line between two places along it, as bands to light up; the first and last are cut where you get on and off. */
  D.part = function ({ line, path }, out) {
    const { app } = this, w = app.ways.get(line, path.way); w.path.forEach((x, n) => {
      const a = w.from[n], b = w.from[n + 1] ?? w.length; if (b <= path.from || a >= path.to || b <= a) return; const street = Math.abs(x) - 1, band = app.network.streets[street].row.findIndex((r) => r[2].includes(line)); if (band < 0) return;
      const id = street * 64 + band, f = [Math.max(0, (path.from - a) / (b - a)), Math.min(1, (path.to - a) / (b - a))], part = x > 0 ? f : [1 - f[1], 1 - f[0]]; if (part[0] > 0.001 || part[1] < 0.999) { if (!out.bands.has(id)) out.cuts.set(id, part); } else { out.bands.add(id); out.cuts.delete(id); }
    }); return out;
  };
  D.tripMap = function (f, still, run = this.pickOf(f)) {
    const { app, page: p } = this, ends = ['from', 'to'].filter((k) => p[k]).map((k) => ({ pos: p[k].at, big: true })); if (!run) { if (ends.length) { app.rail.choose({ sets: [], fade: 0.55 }); app.tags.choose(null); app.vehicles.focus(null); app.spots.dim(false, ends); if (!still) this.reveal(ends[0].pos); } else this.light(null); return; }
    const here = (l) => !app.hidden.has(app.lines[l.line].kind), sets = [], walks = [], marks = [], cars = new Set(), points = ends.map((e) => e.pos);
    for (const l of run.legs) { if (l.t === 'walk') { walks.push({ line: [l.a, l.b] }); continue; } const c = colorOf(l.line); if (!here(l)) { points.push(l.on.pos, l.off.pos); continue; } if (l.path.way == null) { walks.push({ line: l.path.stops, c }); points.push(...l.path.stops); } else { sets.push(this.part(l, { bands: new Set(), cuts: new Map(), color: c })); const w = app.ways.get(l.line, l.path.way); for (let k = 0; k <= 8; k++) points.push(app.ways.point(w, l.path.from + ((l.path.to - l.path.from) * k) / 8).pos); } marks.push({ pos: l.on.pos, c }, { pos: l.off.pos, c }); cars.add(l.vehicle || l.trip); }
    app.rail.choose({ sets, fade: app.theme === 'dark' ? 0.2 : 0.16 }); app.tags.choose(new Set()); app.vehicles.focus(new Set(), cars); app.spots.dim(true, [...marks, ...ends], walks); if (!still) this.around(points);
  };
  /** Shows all of some places, unless they are all in view already and not lost in it. */
  D.around = function (points) { const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]); this.app.map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: this.pad(), maxZoom: 16, duration: this.reduced.matches ? 0 : 650 }, { ours: true }); };
  D.tripLabels = function (f) {
    const { say, page: p } = this, run = this.preview || this.pickOf(f), at = (t) => { const w = say.wait(t, 0); return `<b>${w.big}</b> ${w.unit}`; }; if (!run) return ['from', 'to'].filter((k) => p[k]).map((k) => ({ key: 't' + k, look: 'name', side: 'l', must: true, pos: p[k].at, html: esc(p[k].name) }));
    const rides = run.legs.filter((l) => l.t === 'ride'); return [{ key: 'tto', look: 'eta first', side: 'c', must: true, pos: p.to.at, html: `${at(run.arrive)}<span>${esc(p.to.name)}</span>` }, { key: 'tfrom', look: 'eta first', side: 'c', must: true, pos: p.from.at, html: `${at(run.leave)}<span>${esc(p.from.name)}</span>` }, ...rides.filter((l) => !l.stay && l !== run.legs[0]).map((l, k) => ({ key: 'on' + k, look: 'eta with', side: '', keep: true, pos: l.on.pos, html: `${badge(l.line)}${at(l.leave)}` })), ...rides.filter((l, k) => !rides[k + 1]?.stay && apart(l.off.pos, p.to.at) > 250).map((l, k) => ({ key: 'off' + k, look: 'eta', side: 'l', pos: l.off.pos, html: at(l.arrive) }))];
  };

  // ---- after the card is drawn: what you typed stays yours, everything else shows what is set
  D.tripDrawn = function () { const p = this.page; for (const el of this.card.querySelectorAll('[data-end]')) { const k = el.dataset.end; if (this.edit !== k && el.value !== (p[k]?.name || '')) el.value = p[k]?.name || ''; } const day = this.card.querySelector('[data-day]'), time = this.card.querySelector('[data-time]'); if (day) { const w = wall(p.at); if (document.activeElement !== day) day.value = w.day; if (document.activeElement !== time) time.value = w.time; } };
  /** A page with an end missing asks for it at once. */
  D.missing = function () { const p = this.page, k = !p.from ? 'from' : !p.to ? 'to' : null; if (!k) return false; this.card.querySelector(`[data-end="${k}"]`)?.focus({ preventScroll: true }); this.editing(k); return true; };
  D.tripEvents = function () {
    const { card } = this, end = (e) => e.target.closest?.('[data-end]'), run = (e) => { const b = e.target.closest?.('.opts [data-key]'); return b && this.facts?.t === 'trip' ? options(this.facts, this.page, Date.now()).flatMap((w) => w.runs).find((r) => r.key === b.dataset.key) : null; };
    const see = (r) => { if (this.page?.t !== 'trip' || this.preview === r) return; const now = this.pickOf(this.facts); if (r && r.key === now?.key) r = null; if (!r && !this.preview) return; this.preview = r; this.tripMap(this.facts, true, r || now); this.labels(this.facts, Date.now()); };
    card.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') see(run(e)); }); card.addEventListener('pointerleave', () => see(null));
    document.addEventListener('focusin', (e) => { const el = end(e); if (el && card.contains(el)) { this.editing(el.dataset.end); el.select(); this.entered = el; } else if (this.edit && !e.target.closest?.('#picks')) this.editing(null); });
    document.addEventListener('pointerdown', (e) => { if (this.edit && !card.contains(e.target)) { document.activeElement?.blur?.(); this.editing(null); } }); card.addEventListener('click', (e) => { const el = end(e); if (!el) return; const just = this.entered === el || this.edit !== el.dataset.end; this.editing(el.dataset.end); if (just && el.selectionStart === el.selectionEnd) el.select(); this.entered = null; });       // Firefox drops the selection when the button comes up
    card.addEventListener('input', (e) => { const el = end(e); if (el) this.suggest(el.value); });
    let wait; const set = (e) => { if (!e.target.matches?.('[data-day], [data-time]')) return; const p = this.page, at = moment(+card.querySelector('[data-day]').value, card.querySelector('[data-time]').value); clearTimeout(wait); if (at == null || at === p.at) return; wait = setTimeout(() => this.page === p && this.trip_({ at }), e.type === 'change' && e.target.matches('select') ? 0 : 450); }; card.addEventListener('input', set); card.addEventListener('change', set);
  };
  /** The keys that mean something while you choose an end or a spot. Says whether it took the key. */
  D.tripKey = function (e) {
    if (this.aiming) { if (e.key === 'Escape') { e.preventDefault(); this.unaim(); return true; } if (e.key === 'Enter' && !e.target.closest?.('button')) { e.preventDefault(); const c = this.app.map.getCenter(); this.aimed(null, [c.lng, c.lat]); return true; } if (/^Arrow/.test(e.key)) document.body.dataset.aim = 'keys'; return false; }
    if (!this.edit) return false; const input = this.card.querySelector(`[data-end="${this.edit}"]`), list = () => [...this.card.querySelectorAll('#picks button')];
    if (e.key === 'Escape') { e.preventDefault(); this.editing(null); this.card.focus({ preventScroll: true }); return true; } if (e.key === 'Enter' && e.target === input) { e.preventDefault(); Promise.resolve(this.finding).then(() => list()[0]?.click()); return true; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const all = list(), k = all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1); (k < 0 ? input : all[Math.min(k, all.length - 1)])?.focus(); return true; } return false;
  };
  /** What the buttons of a trip do. Says whether it was one of them. */
  D.tripGo = function (d) {
    const p = this.page; if (d.go === 'pick') this.choose(+d.n); else if (d.go === 'swap') this.trip_({ from: p.to, to: p.from }); else if (d.go === 'when') this.trip_(d.when === 'now' ? { at: null, until: false } : { at: p.at ?? start(Date.now(), d.when === 'by'), until: d.when === 'by' }); else if (d.go === 'run') { p.pick = d.key; this.preview = null; this.draw(); this.tripMap(this.facts, false); this.again(); } else if (d.go === 'look') this.look(); else if (d.go === 'unaim') this.unaim();
    else if (d.go === 'keep') { const run = this.pickOf(this.facts), on = this.store.starTrip(p.from, p.to, run && { summary: this.say.by(run.legs.filter((l) => l.t === 'ride'), this.app.lines), minutes: Math.round((run.arrive - run.leave) / 60000), rides: run.rides }); if (on == null) this.tellAll(this.say.CANT_SAVE, 5000); this.draw(); }
    else if (d.go === 'tohere' || d.go === 'fromhere') this.toward(d.go === 'tohere' ? 'to' : 'from', this.end_(d.t, +d.i)); else if (d.go === 'goal') { const g = this.goals[+d.n]; this.toward('to', { name: g.name, at: g.at }); } else if (d.go === 'savedtrip') { const s = this.store.stars().trips.find((x) => x.id === d.id); if (s) this.useTrip(s); } else return false; return true;
  };
}
export { other };
