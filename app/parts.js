// The pieces every card, label and list is made of. Each fact has one piece, so it looks and reads the same wherever it stands.
// data-f marks a fact, so a test can check that opening something never shows less than pointing at it did.
import * as say from './say.js';
import { above, mini, side } from './drawings.js';
import { inkOn, signOn } from './colors.js';
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const ic = (d) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const I = { find: ic('<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>'), x: ic('<path d="M6 6l12 12M18 6 6 18"/>'), go: ic('<path d="M9 5.5 15.5 12 9 18.5"/>'), here: ic('<circle cx="12" cy="12" r="3.2" fill="currentColor"/><circle cx="12" cy="12" r="7.2"/><path d="M12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3"/>'), star: ic('<path d="m12 3.6 2.6 5.3 5.8.8-4.200 4.100 1 5.800L12 16.900l-5.200 2.700 1-5.800L3.600 9.700l5.800-.8z"/>'), walk: ic('<circle cx="13" cy="4.5" r="1.8" fill="currentColor" stroke="none"/><path d="m12.5 9-3 2.5-.8 3.5M12.5 9l.8 5.5 3 2.5.7 4M12.8 14.5 9.8 18l-2.5 3.5M13.2 10l2.6 2 2.6.3"/>'), swap: ic('<path d="M8.500 4.500v14L5 15M15.500 19.500v-14L19 9"/>'), spot: ic('<path d="M12 21c4.500-5 6.500-8.200 6.500-11a6.500 6.500 0 0 0-13 0c0 2.800 2 6 6.500 11z"/><circle cx="12" cy="10" r="2.200"/>'), bell: ic('<path d="M12 4 21 19.500H3z"/><path d="M12 10v4.500M12 17v.2"/>') };
let lines, color; export function dress(l, c) { lines = l; color = c; }
export const colorOf = (i) => color(lines[i].kind);
let dead = new Set(); /** Lines that don't run at all now: their number is struck out wherever it stands. */ export function strike(set) { dead = set; }
const sign = (i) => { const { fill, ink } = signOn(colorOf(i)); return `--c:${fill};--on:${ink}`; };
export const badge = (i, big) => `<em class="${big ? 'big' : ''}${big && lines[i].label.length > 5 ? ' wide' : ''}${dead.has(i) ? ' out' : ''}" data-f="line ${i}" style="${sign(i)}">${esc(say.badge(lines[i]))}</em>`;
/** A short stretch of a line under its vehicle, as the map draws it: thick for the ones that come often, dashed for rush hour, two edges of a beam for the monorail. */
export const drawn = (kind, picture) => `<i class="drawn">${picture}<svg viewBox="0 0 48 6" width="48" height="6" aria-hidden="true"><path d="M1 3h46" stroke="${color(kind)}" stroke-width="${/^(local|peak|shuttle|dart|ferry|wsf|watertaxi)$/.test(kind) ? 2.6 : 4.6}"${kind === 'peak' ? ' stroke-dasharray="7 3.5"' : ''}/>${kind === 'monorail' ? '<path d="M1 3h46" stroke="var(--paper)" stroke-width="1.7"/>' : ''}</svg></i>`;
/** A short stretch of bike line, as the map draws it. */
const DASHES = { offst: '6 4', climb: '9 5', greenway: '11 5', sharrow: '4 4', unknown: '6 5', unpaved: '8 5' };
export const stripe = (kind) => `<svg class="stripe" viewBox="0 0 40 10" width="40" height="10" aria-hidden="true"><path d="M2 5h36" fill="none" stroke="${color('bike-' + kind)}" stroke-width="4"${DASHES[kind] ? ` stroke-dasharray="${DASHES[kind]}"` : ' stroke-linecap="round"'}/></svg>`;
export const wait = (at, now) => { const w = say.wait(at, now); return `<b>${w.big}</b>${w.unit ? ` ${w.unit}` : ''}`; };
/** Where it goes, as its own sign says it there; then: the sign it changes to on the way. */
export const way = (to, via, then) => `<b data-f="to">${esc(to)}</b>${via ? `<span data-f="via">via ${esc(via)}</span>` : ''}${then ? `<span data-f="then">goes on to ${esc(then)}</span>` : ''}`;
const tone = (t) => ({ good: 'ok', late: 'warn', very: 'bad', early: 'bad', soft: 'soft' })[t] || '';
export const states = (list) => `<ul class="state">${list.map((s) => `<li class="${tone(s.tone)}" data-f="state">${esc(s.text)}</li>`).join('')}</ul>`;
const small = (r) => (r ? `<small class="${tone(r.tone)}" data-f="remark">${esc(r.text)}</small>` : '');
/** What isn't as usual about a line's next departure, then room for cars, then whether it is the last one. */
const notes = (g, now, all) => { const t = lead(g); if (g.shut) return small({ text: g.shut, tone: 'very' }); return [all && t.from === 'plan' ? null : say.remark(t), t.cancelled ? null : say.cars(t.cars), g.last ? { text: say.lastOne(g, now), tone: 'late' } : null].map(small).join(''); };
/** Lines a bus goes on as while you stay on board. */
export const onward = (list, kind) => (list?.length ? `<ul class="onward">${list.map((x) => `<li><b>${say.STAY}</b><span data-f="onward">${esc(say.onward(x.share, kind))} <button data-go="line" data-i="${x.line}" data-dir="${x.dir}" data-k="on${x.line}.${x.dir}">${badge(x.line)}</button> from ${esc(x.name)}</span></li>`).join('')}</ul>` : '');
/** How one ride of a trip is doing. */
export const live = (x, at, now) => small(say.running(x, at, now));
const lead = (g) => g.times.find((t) => !t.cancelled) || g.times[0], rest = (g) => g.times.filter((t) => t !== lead(g) && !t.cancelled);
const gone = (g) => g.times.filter((t) => t.cancelled && t !== lead(g)).slice(0, 1);

/** A name too long for the picture of its vehicle: it is written beside it. */
export const long = (l) => l.label.length > 7 && !/(ferry|taxi|monorail)$/i.test(l.label);
/** Lines as buttons. Boats that share a word ("Ferry") are told apart by where they go. */
export const chips = (list) => list.map((i) => { const l = lines[i], twin = list.some((k) => k !== i && lines[k].label === l.label); return `<button data-go="line" data-i="${i}" data-k="l${i}">${twin ? `<em style="${sign(i)}" data-f="line ${i}">${esc(say.ends(l))}</em>` : badge(i)}</button>`; }).join('');
/** When it leaves; the time in the timetable, struck out, when it won't. */
const leaves = (g, t, now) => (g.shut || t.cancelled ? `<s>${say.clock(t.at)}</s>` : wait(t.at, now));

/** One line leaving a stop: its drawing, where it goes, when, and anything that isn't as usual. */
export function departure(g, now, all) {
  const t = lead(g), l = lines[g.line], more = g.shut ? '' : say.later(rest(g), now);
  return `<button class="dep" data-go="vehicle" data-id="${esc(t.vehicle || t.trip || '')}" data-line="${g.line}" data-dir="${g.dir}" data-k="d${g.line}|${g.dir}|${esc(g.to)}${esc(g.via || '')}${esc(g.then || '')}${g.off || ''}">${mini(say.drawing(l.kind), color(l.kind), long(l) || l.label === 'Ferry' ? '' : l.label, { plan: t.from === 'plan', h: 26, ink: inkOn(color(l.kind)) })}<span class="to" data-f="line ${g.line}"><b data-f="to">${esc(say.OFF[g.off] || g.to)}</b>${g.via || g.bay || g.then || long(l) ? `<span class="how">${long(l) ? `<span data-f="line">${esc(l.label)}</span>` : ''}${g.via ? `<span data-f="via">via ${esc(g.via)}</span>` : ''}${g.then ? `<span data-f="then">goes on to ${esc(g.then)}</span>` : ''}${g.bay ? `<span>Bay ${esc(String(g.bay).replace(/^bay /i, ''))}</span>` : ''}</span>` : ''}${notes(g, now, all)}${gone(g).map((c) => `<small class="bad">${say.clock(c.at)} is cancelled</small>`).join('')}</span><span class="t" data-f="time">${leaves(g, t, now)}${g.off ? ` <small>arrives</small>` : more ? `<small>${more}</small>` : ''}</span></button>`;
}
/** Whether nothing leaving here is tracked: then it is said once, not on every row. */
export const planned = (list) => list.length > 0 && list.every((g) => lead(g).from === 'plan' && !lead(g).cancelled && !g.shut);
/** The same facts in one short row, for pointing. */
export const departureShort = (g, now, all) => { const t = lead(g); return `<p>${badge(g.line)}<span class="to">${way(say.OFF[g.off] || g.to, g.via, g.then)}${notes(g, now, all)}</span><span class="t" data-f="time">${leaves(g, t, now)}${g.off ? ' <small>arrives</small>' : ''}</span></p>`; };

/** The lines a notice is about: numbers, but boats by where they go, for they all have the same badge. */
const whom = (ids) => { const boats = ids.filter((i) => say.drawing(lines[i].kind) === 'boat' && !/\d/.test(lines[i].label)), rest = ids.filter((i) => !boats.includes(i)), names = boats.slice(0, 3).map((i) => say.ends(lines[i])); return `<span class="whom">${rest.slice(0, 7).map((i) => badge(i)).join('')}${rest.length > 7 ? `<small>+${rest.length - 7}</small>` : ''}${names.length ? `<small>${esc(names.join(', '))}${boats.length > 3 ? ` +${boats.length - 3}` : ''}</small>` : ''}</span>`; };
/** on: the lines it is about are named too, where the card isn't already about one. */
export const notice = (n, on) => { const more = n.text || n.url || n.title.length > 110, face = `${I.bell}<span><b data-f="notice">${esc(n.label)}</b>${on === true && n.lines.length ? whom(n.lines) : ''}<span>${esc(n.title)}</span></span>`; return more ? `<details class="notice l${n.level}" data-k="n${esc(n.id)}"><summary>${face}</summary>${n.text ? `<p>${esc(n.text).replace(/\n+/g, '<br>')}</p>` : ''}${n.until > 0 ? `<p>${esc(say.till(n.until))}</p>` : ''}${n.url ? `<a href="${esc(n.url)}" target="_blank" rel="noopener">Read it on the agency’s site</a>` : ''}</details>` : `<div class="notice l${n.level}" data-k="n${esc(n.id)}"><div class="face">${face}</div></div>`; };
export const notices = (list) => (list.length ? `<div class="notices">${list.slice(0, 4).map((n) => notice(n)).join('')}</div>` : '');

/** A vehicle seen from the side, with what there is to say about it. */
export const ride = (v, now, w, id) => { const k = lines[v.line].kind; return `<div class="ride">${side(say.drawing(k), color(k), { full: say.seats(v.full)?.level ?? null, w, id })}${states(say.state(v, now, say.vehicle(k)))}</div>`; };
/** A line drawn as a line: its stops in order, and its vehicles where they are. */
export function beads({ stops, line, cars = [], me = null, now }) {
  const kind = lines[line].kind, c = color(kind), pic = (id) => above(say.drawing(kind), c, id.startsWith('plan:')), car = (o, i) => `<button class="car" data-go="vehicle" data-id="${esc(o.id)}" data-k="v${esc(o.id)}" style="top:${Math.round(50 + (o.at - i) * 100)}%" aria-label="${esc(say.where(lines[line], stops[i].name, o.at - i > 0.03 ? stops[i + 1]?.name : null))}"><img src="${pic(o.id)}" alt=""></button>`;
  return `<ol class="beads${me ? ' run' : ''}" style="--c:${c}">${me ? `<li class="here" data-k="me"><img class="car" src="${pic(me.id)}" alt="" style="top:${Math.round(34 + me.gone * 34)}%"></li>` : ''}${stops.map((s, i) => `<li class="${me && !i ? 'next' : ''}" data-k="s${s.stop}.${stops.slice(0, i).filter((x) => x.stop === s.stop).length}"><button data-go="stop" data-i="${s.stop}" data-k="b${s.stop}"><span ${me && !i ? 'data-f="next"' : ''}>${esc(s.name)}${s.trouble ? `<small class="warn">${esc(s.trouble)}</small>` : ''}</span>${s.time ? `<span class="t" ${me && !i ? 'data-f="time"' : ''}>${wait(s.time.at, now)}</span>` : ''}</button>${cars.filter((o) => Math.floor(o.at) === i).map((o) => car(o, i)).join('')}</li>`).join('')}</ol>`;
}
export { lead, mini, side };
