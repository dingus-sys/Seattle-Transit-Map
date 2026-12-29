// The cards that aren't a line, a stop or a trip: a place and what leaves near it, where you are, an area with rides on request,
// and the lists (saved, night buses, snow). Opening a list shows its lines on the map and lets the others step back.
import { badge, colorOf, departure, departureShort, drawn, esc, mini, planned } from './parts.js';
import { drawing } from './say.js';
import { SIGHTS } from './sights.js';
import { PAGE, CT } from './snow.js';

const plain = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(), sized = (w) => (w.length > 7 || w === 'Ferry' ? '' : w);
export function more(Desk) {
  const D = Desk.prototype;
  /** One line in a list: its picture, where it goes and one thing about it. */
  D.row = function (i, about) { const l = this.app.lines[i]; return `<button class="dep" data-go="line" data-i="${i}" data-k="l${i}">${mini(drawing(l.kind), colorOf(i), sized(l.label), { h: 26 })}<span class="to" data-f="line ${i}"><b data-f="to">${esc(this.say.ends(l))}</b>${about ? `<small data-f="state">${esc(about)}</small>` : ''}</span></button>`; };
  D.shares = function () { return `<button class="act" data-go="share" data-k="sh">${this.say.SHARE}</button>`; };
  D.link = (url, text) => `<a class="act" href="${url}" target="_blank" rel="noopener">${esc(text)}</a>`;

  // ---- a place that isn't a stop, or where you are: what leaves near it, stop by stop, the nearest first
  D.spot = function (f, now) {
    const { say, page: p } = this, all = f.stops.flatMap((s) => s.departures), acts = p.me ? '' : `<p class="acts"><button class="act" data-go="tohere" data-t="spot" data-k="th">${say.GO_HERE}</button><button class="act" data-go="fromhere" data-t="spot" data-k="fh">${say.START_HERE}</button>${this.shares()}</p>`;
    return [`${this.tops()}${this.title(`<span data-f="name">${esc(p.name)}</span>`, p.name)}${p.what ? `<p class="sub"><span data-f="what">${esc(p.what)}</span></p>` : ''}${acts}`,
      `${planned(all) ? `<p class="all" data-f="remark">${say.ALL_PLANNED}</p>` : ''}${f.stops.map((s) => `<h2 class="over near" data-k="n${s.t}${s.i}"><button data-go="${s.t}" data-i="${s.i}">${esc(s.name)}</button><small>${say.walk({ min: s.walk })}</small></h2><div class="deps" data-k="d${s.t}${s.i}">${s.departures.map((g) => departure(g, now, planned(all))).join('')}</div>`).join('') || `<p class="none">${esc(say.nearNone(f))}</p>`}`];
  };
  /** Opens a place by name and position. */
  D.spot_ = function (s, how) { return this.open({ t: 'spot', id: s.at.map((x) => x.toFixed(5)).join(), name: s.name, what: s.what || s.note || '', at: s.at, ...(s.me ? { me: true } : {}) }, how); };
  /** The well-known places a text means, for the search box. */
  D.sights = (text) => { const q = plain(text).split(' ').filter(Boolean); return q.length && q.join('').length > 2 ? SIGHTS.filter((s) => { const w = plain(s.name).split(' '); return q.every((x) => w.some((y) => y.startsWith(x))); }).slice(0, 4).map((s) => ({ name: s.name, note: s.what, what: s.what, at: s.at })) : []; };
  /** Pages and areas a text means: [{go, i, name, note}]. */
  D.guides = function (text) {
    const q = plain(text), { say } = this; if (q.length < 3) return []; const pages = say.GUIDES.filter(([, , words]) => words.some((w) => w.startsWith(q) || q === w || q.startsWith(w + ' '))).map(([go, name]) => ({ go, name })), area = (this.app.areas?.areas || []).map((a, i) => ({ a, i })).filter(({ a }) => a.kind === 'flex' && (plain('metro flex ' + a.name).includes(q) || q.split(' ').every((x) => plain('metro flex on demand ' + a.name).split(' ').some((w) => w.startsWith(x))))).map(({ a, i }) => ({ go: 'area', i, name: say.area(a), note: say.ON_ASK }));
    return [...pages, ...this.trails(q), ...area].slice(0, 6);
  };

  /** Named trails: "burke" finds the Burke-Gilman. */
  D.trails = function (q) { const words = q.split(' ').filter(Boolean); return (this.app.bikes?.routes || []).map((r, i) => ({ r, i })).filter(({ r }) => r.kind === 'trail' || r.kind === 'unpaved').map(({ r, i }) => ({ r, i, name: this.say.bikeName(r.name) })).filter(({ name }) => { const w = plain(name).split(' '); return words.every((x) => w.some((y) => y.startsWith(x))) && words.some((x) => x !== 'trail'); }).sort((a, b) => b.r.miles - a.r.miles).slice(0, 4).map(({ r, i, name }) => ({ go: 'trailway', i, name, note: `${this.say.bike(r.kind)[0]}, ${this.say.miles(r.miles)}` })); };
  /** Opens a trail found in the search: bikes come on, and the map moves to it. */
  D.trailGo = function (i) {
    const { app } = this, r = app.bikes.routes[i], xs = [], ys = [], see = (x, y) => { xs.push(x / 1e6); ys.push(y / 1e6); }; if (!app.choices.bikes) { app.toggle('bikes'); this.$('bikes').setAttribute('aria-pressed', 'true'); }
    for (const p of app.bikes.pieces) if (p.route === i) for (const s of p.s) { const free = s[0] < -1e6, q = free ? s : app.network.streets[Math.abs(s[0]) - 1].p, all = [[q[0], q[1]]]; for (let k = 2; k + 1 < q.length; k += 2) all.push([all.at(-1)[0] + q[k], all.at(-1)[1] + q[k + 1]]); if (s[0] > 0 || free) { /* the way it is written */ } else all.reverse(); const n = all.length - 1; (free ? all : all.slice(Math.floor(s[1] * n), Math.ceil(s[2] * n) + 1)).forEach(([x, y]) => see(x, y)); }
    this.open({ t: 'bike', i, name: this.say.bikeName(r.name) }); if (xs.length) app.map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: this.pad(), maxZoom: 14.5, duration: this.reduced.matches ? 0 : 650 }, { ours: true });
  };

  // ---- rides on request
  D.area = function (f) {
    const { say } = this, a = this.app.areas.areas[f.i], hours = a.hours ? `<dl class="when-open">${say.OPEN.map((d, k) => `<div><dt>${d}</dt><dd>${esc(say.opening(a.hours[k]))}</dd></div>`).join('')}</dl>` : ''; return [`${this.tops()}<h1>${esc(say.area(a))}</h1>`, `<div class="text"><p>${say.AREA[a.kind]}</p>${hours}<p>${say.BOOK[a.kind]}</p><p>${this.link(say.BOOKING[a.kind][0], say.BOOKING[a.kind][1])}</p></div>`];
  };
  /** On the page of a line that leaves its street when asked. */
  D.asks = function (i) { return this.app.areas?.of(i) == null ? '' : `<div class="text asks"><p>${this.say.AREA.dart} ${this.say.BOOK.dart} <a href="${this.say.BOOKING.dart[0]}" target="_blank" rel="noopener">${this.say.BOOKING.dart[1]}</a></p></div>`; };

  // ---- lists
  D.saved = function (f, now) {
    const { say } = this, { trips, lines, stops } = f; if (!trips.length && !lines.length && !stops.length) return [`${this.tops()}<h1>${say.SAVED}</h1>`, `<p class="none">${say.NOTHING_SAVED}</p>`];
    return [`${this.tops()}<h1>${say.SAVED}</h1>`, `${trips.length ? `<h2 class="over">Trips</h2><div class="deps">${trips.map((t) => `<div class="kept" data-k="t${esc(t.id)}"><button data-go="savedtrip" data-id="${esc(t.id)}"><b>${esc(say.savedTrip(t))}</b>${t.summary ? `<small>${esc(t.summary)}</small>` : ''}</button><button class="drop" data-go="drop" data-id="${esc(t.id)}" aria-label="Forget ${esc(say.savedTrip(t))}">Remove</button></div>`).join('')}</div>` : ''}${stops.length ? `<h2 class="over">Stops</h2>${stops.map((s) => `<div class="keptstop" data-k="s${s.t}${s.i}"><button data-go="${s.t}" data-i="${s.i}"><b>${esc(s.name)}</b></button>${s.departures.slice(0, 3).map((g) => departureShort(g, now, planned(s.departures))).join('') || `<p class="soft">${esc(say.quiet(s, now))}</p>`}</div>`).join('')}` : ''}${lines.length ? `<h2 class="over">Lines</h2><div class="deps">${lines.map((x) => this.row(x.i, say.service(x, this.app.lines[x.i], now)[0].text)).join('')}</div>` : ''}`];
  };
  /** What the drawing means: every kind of line with what it is like at midday, then the marks. */
  D.key = function (f) {
    const { say, app } = this; return [`${this.tops()}<h1>${say.KEY}</h1>`, `<div class="deps kindlist">${say.KINDS.map(([name, ks], n) => `<div class="kindrow" data-k="kr${n}">${drawn(ks[0], mini(drawing(ks[0]), app.color(ks[0]), '', { h: 22 }))}<span><b>${name}</b><small>${esc(say.kindly(f.kinds[n]))}</small></span></div>`).join('')}</div><h2 class="over">${say.MARKS_HEAD}</h2><div class="deps kindlist">${say.MARKS.map(([k, text]) => `<div class="kindrow"><i class="sign s-${k}"></i><span>${text}</span></div>`).join('')}</div><p class="foot"><button class="act" data-go="bikes" data-k="bk">What the bike colors mean</button></p>`];
  };
  D.night = function (f) { const { say } = this, group = (name, list) => (list.length ? `<h2 class="over">${name}</h2><div class="deps">${list.map((x) => this.row(x.i, say.nightly(x))).join('')}</div>` : ''); return [`${this.tops()}<h1>${say.NIGHT}</h1>`, `${group(say.ALL_NIGHT, f.all)}${group(say.SOME_NIGHT, f.some)}`]; };
  D.snow = function (f) {
    const { say } = this, on = f.lines.length > 0, l = f.lines.map((i) => this.row(i, f.paths.includes(i) ? say.ON_SNOW : say.ON_SNOW_NO_PATH)).join(''), keep = f.keep.map((i) => badge(i)).map((b, k) => `<button data-go="line" data-i="${f.keep[k]}" data-k="k${f.keep[k]}">${b}</button>`).join('');
    return [`${this.tops()}<h1>${say.SNOW}</h1>`, `<p class="all">${esc(f.network ? say.SNOW_NETWORK : on ? say.SNOW_ON : say.SNOW_OFF)}</p>${on ? `<div class="deps">${l}</div>` : ''}${f.failed ? `<p class="none">${say.SNOW_FAILED}</p>` : ''}<h2 class="over">${say.SNOW_KEEP}</h2><p class="serves">${keep}</p><p class="foot">${this.link(PAGE, 'Metro’s snow routes')} ${this.link(CT, 'Community Transit in snow')}</p>`];
  };
  /** The lines on snow routes, drawn where they go now. */
  D.paths = function (list) {
    const { map } = this.app, data = { type: 'FeatureCollection', features: (list || []).flatMap(({ i, paths }) => paths.map((c) => ({ type: 'Feature', properties: { c: colorOf(i), name: `${this.app.lines[i].label} in snow` }, geometry: { type: 'LineString', coordinates: c } }))) }; const s = map.getSource('snow'); if (s) return s.setData(data); if (!data.features.length) return;
    map.addSource('snow', { type: 'geojson', data }); map.addLayer({ id: 'snow', type: 'line', source: 'snow', layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.6, 15, 4.5], 'line-dasharray': [1.6, 1.1] } }, 'water-name'); map.addLayer({ id: 'snow-name', type: 'symbol', source: 'snow', minzoom: 12.5, layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 11.5, 'text-offset': [0, 1] }, paint: { 'text-color': ['get', 'c'], 'text-halo-color': this.app.spots.paper.land, 'text-halo-width': 2 } }, 'water-name');
  };

  D.moreGet = async function (p) {
    const { app } = this; if (p.t === 'spot') return { t: 'spot', id: p.id, ...(await app.ask('near', { at: p.at })) }; if (p.t === 'key') return { t: 'key', kinds: await app.ask('key', { groups: this.say.KINDS.map((k) => k[1]) }) }; if (p.t === 'area') return app.areas ? { t: 'area', i: p.i } : null;
    if (p.t === 'saved') { const s = this.store.stars(), find = (what, ids) => Promise.all(ids.map((id) => app.ask('id', { id, what }))), [l, t] = await Promise.all([find('line', s.routes), this.savedStops()]), lines = l.filter((x) => x?.line != null).map((x) => x.line); return { t: 'saved', trips: s.trips.filter((x) => x?.orig && x?.dest), lines: lines.length ? await app.ask('street', { lines }) : [], stops: (await Promise.all(t.map((x) => app.ask(x.t, { i: x.i })))).filter(Boolean) }; }
    if (p.t === 'night') return { t: 'night', ...(await app.ask('night')) }; const f = await app.ask('snow', { look: true }); return { t: 'snow', ...f, paths: (f.paths || []).map((x) => x.i), drawn: f.paths || [] };
  };
  /** Starred stops as this map knows them, whatever their agency calls them now. */
  D.savedStops = async function () { const s = this.store.stars(), got = await Promise.all(s.stops.map((id) => this.app.ask('saved', { id, at: s.at[id] || null }))); return got.filter(Boolean).map((x) => (x.place != null ? { t: 'place', i: x.place } : { t: 'stop', i: x.stop })); };
  D.starsOnMap = async function () { this.app.spots?.starred(await this.savedStops()); };
  /** What stands out on the map for one of these pages; false: not one of them. */
  D.moreFocus = function (f, still) {
    const { app } = this, { map } = app, move = (box, maxZoom) => map.fitBounds(box, { padding: this.pad(), maxZoom, duration: this.reduced.matches ? 0 : 650 }, { ours: true });
    if (f.t === 'spot') { const p = this.page, set = new Set(f.stops.flatMap((s) => s.departures.map((g) => g.line))); this.light(set.size ? set : null, { marks: [...(p.me ? [] : [{ pos: p.at, big: true }]), ...f.stops.map((s) => ({ pos: s.pos }))] }); if (!still) this.reveal(p.at, f.stops.map((s) => s.pos)); }
    else if (f.t === 'area') { this.light(new Set()); app.areas.light(f.i, true); if (!still) move(app.areas.box(f.i), 14); }
    else if (f.t === 'saved') { const set = new Set(f.lines.map((x) => x.i)); this.light(set.size ? set : null, { marks: f.stops.map((s) => ({ pos: s.pos, big: true })) }); } else if (f.t === 'night') this.light(new Set([...f.all, ...f.some].map((x) => x.i))); else if (f.t === 'snow') { this.light(new Set(f.lines.length ? f.lines : f.keep)); this.paths(f.drawn); } else return false; return true;
  };
  /** What lies on the map where there is no line, stop or vehicle: a park or landmark by its name, or an area with rides on request. */
  D.ground = function (p, touch) {
    const { map, areas, choices } = this.app; if (choices.landmarks && map.getZoom() >= 13 && !map.isMoving()) { const r = touch ? 12 : 4, f = map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ['landmarks'] })[0], name = f?.properties['name:en'] || f?.properties.name; if (name && f.geometry.type === 'Point') return { key: 'g' + name, t: 'spot', name, at: f.geometry.coordinates }; }
    const c = map.unproject(p), i = areas?.pick([c.lng, c.lat]); return i == null ? null : { key: 'a' + i, t: 'area', i };
  };
  D.areaGo = function (i) { const a = this.app.areas.areas[i]; return this.open(a.kind === 'dart' ? { t: 'line', i: a.line } : { t: 'area', i }); };

  // ---- snow on the map
  D.snowing = function (s) { const was = this.snowNow; this.snowNow = s || null; if (!s || was || this.snowTold) return; this.snowTold = true; this.tellAll(this.say.snowNews(s, (i) => this.app.lines[i].label), 15000, ['snow', 'See them']); };
  const snowed = (d, i) => d.snowNow && (d.snowNow.all || d.snowNow.lines.includes(i));
  /** On the page of a line that is on its snow route: that route, dashed. */
  D.snowPath = async function (i) { this.snowOf = null; if (!snowed(this, i)) return; const f = await this.app.ask('snow'); if (this.facts?.t !== 'line' || this.facts.i !== i) return; const mine = f.paths.filter((x) => x.i === i); this.paths(mine); if (mine.length) { this.snowOf = i; this.draw(); } };
  D.snowSays = function (i) { return this.snowOf === i && snowed(this, i) ? `<p class="all">${this.say.ON_SNOW}.</p>` : ''; };

  // ---- sharing: the system's own sheet on a phone, the clipboard elsewhere
  D.called = function (f) { const { lines } = this.app, { say } = this; if (f.t === 'line' || f.t === 'table' || f.t === 'vehicle') { const i = f.i ?? f.line; return `${lines[i].label} ${say.ends(lines[i])}`; } return f.name || this.card.querySelector('h1')?.textContent.trim() || ''; };
  D.share = async function () {
    const url = location.origin + location.pathname + this.address().replace(/^[^#]*/, ''), title = this.called(this.facts); if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(url); this.tellAll(this.say.COPIED, 3000); } catch { this.tellAll(this.say.NOT_COPIED, 6000); }
  };

  D.moreGo = function (d) {
    if (d.go === 'goal') { const g = this.goals[+d.n]; this.spot_(g); } else if (d.go === 'trailway') this.trailGo(+d.i); else if (d.go === 'area') this.open({ t: 'area', i: +d.i }); else if (/^(saved|night|snow|key)$/.test(d.go)) this.open({ t: d.go }); else if (d.go === 'drop') { this.store.forget(d.id); this.again(); } else if (d.go === 'middle') { this.tellAll(''); const c = this.app.map.getCenter(); this.spot_({ name: this.say.MIDDLE_NAME, at: [c.lng, c.lat] }); }
    else if ((d.go === 'tohere' || d.go === 'fromhere') && d.t === 'spot') { const p = this.page; this.toward(d.go === 'tohere' ? 'to' : 'from', { name: p.name, at: p.at }); } else return false; return true;
  };

  // ---- where you are: shown and followed, then with the map turned the way you face, then off
  D.locate = async function () {
    const { map } = this.app; if (!this.following) {
      if (this.asking) return; this.asking = true; const p = this.page, me = await this.me(['middle', this.say.MIDDLE]); this.asking = false; if (!me || (this.page !== p && this.page?.t === 'trip')) return; this.following = navigator.geolocation.watchPosition((p) => this.stepped([p.coords.longitude, p.coords.latitude], p.coords.heading), () => {}, { maximumAge: 10000, enableHighAccuracy: true }); this.held('on'); map.easeTo({ center: me.at, zoom: Math.max(15.4, map.getZoom()), ...(this.phone() ? { offset: [0, -innerHeight * 0.21] } : {}), duration: this.reduced.matches ? 0 : 700 }, { ours: true }); return this.spot_({ name: this.say.NEAR, at: me.at, me: true });
    }
    const p = map.project(this.pin.getLngLat()), off = Math.hypot(p.x - innerWidth / 2, p.y - innerHeight / 2) > innerWidth * 0.3 || p.x < 0 || p.y < 0 || p.y > innerHeight; if (off) return map.easeTo({ center: this.pin.getLngLat(), duration: this.reduced.matches ? 0 : 500 }); if (!this.turning && matchMedia('(pointer: coarse)').matches && (await this.face())) return; this.unfollow();
  };
  D.held = function (how) { const b = this.$('here'); b.setAttribute('aria-pressed', String(!!how)); b.setAttribute('aria-label', this.say.WHERE[how || 'off']); b.dataset.how = how || ''; };
  D.unfollow = function () { navigator.geolocation.clearWatch(this.following); this.following = null; this.level(); this.pin?.remove(); this.held(''); };
  D.stepped = function (at, heading) { if (!this.following || !this.pin) return; this.pin.setLngLat(at); if (heading != null && !Number.isNaN(heading) && !this.turning) this.cone(heading); if (this.page?.me && Math.abs(at[0] - this.page.at[0]) + Math.abs(at[1] - this.page.at[1]) > 0.0008) { this.page.at = at; this.again(); } };
  D.cone = function (deg) { const e = this.pin.getElement(); e.dataset.faces = '1'; e.style.setProperty('--turn', `${deg - this.app.map.getBearing()}deg`); };
  D.face = async function () {
    const E = globalThis.DeviceOrientationEvent; if (!E) return false; try { if (E.requestPermission && (await E.requestPermission()) !== 'granted') return false; } catch { return false; } const { map } = this.app; let last = null, asked = 0;
    const hear = (e) => { const h = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null); if (h == null) return; const d = last == null ? 0 : ((h - last + 540) % 360) - 180; last = last == null ? h : last + d * 0.25; if (asked) return; asked = requestAnimationFrame(() => { asked = 0; if (!this.turning) return; map.setBearing(last, { ours: true }); this.cone(last); }); }; const what = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
    addEventListener(what, hear); this.turning = () => removeEventListener(what, hear); this.held('turn'); const heard = await new Promise((r) => { const t = setInterval(() => last != null && (clearInterval(t), r(true)), 60); setTimeout(() => { clearInterval(t); r(last != null); }, 1500); }); if (!heard) this.level(); return heard;
  };
  /** North is up again. */
  D.level = function () { this.turning?.(); this.turning = null; if (this.pin) delete this.pin.getElement().dataset.faces; if (this.following) this.held('on'); if (this.app.map.getBearing()) this.app.map.easeTo({ bearing: 0, duration: this.reduced.matches ? 0 : 300 }); };
}
