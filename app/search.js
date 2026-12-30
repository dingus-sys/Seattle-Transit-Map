// Finding a line, a station or a stop by what people type: short or long forms ("univ", "university"), the page's own words
// ("Stop 75403", "Swift Blue"), what a thing is ("light rail", "ferry"), and a letter wrong or missing. No page, no wording.
import { line } from './say.js';
const GROUPS = 'st street saint|ave avenue av|blvd boulevard|rd road|dr drive|pl place|ln lane|ct court|hwy highway|pkwy parkway|n north|s south|e east|w west|ne northeast|nw northwest|se southeast|sw southwest|univ university|ctr center centre cntr|mt mount|ft fort|sta station|intl international|hosp hospital|med medical|coll college|vill village|jct junction|sq square|bldg building|1st first|2nd second|3rd third|4th fourth|5th fifth|dist district|terminal term'.split('|').map((g) => g.split(' '));
const FORMS = new Map(GROUPS.flatMap((g) => g.map((w) => [w, g]))), forms = (w) => FORMS.get(w) || [w];
const IS = { link1: 'link light rail train', link2: 'link light rail train', linkT: 'link light rail train tacoma', sounder: 'sounder commuter rail train', streetcar: 'streetcar trolley', monorail: 'monorail train', rapidride: 'rapid ride', wsf: 'ferry boat wsf', ferry: 'fast ferry boat', watertaxi: 'water taxi ferry boat' };
export const letters = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\bp and r\b/g, 'park and ride').replace(/\btc\b/g, 'transit center').replace(/\bu district\b/g, 'univ district').replace(/\bu ?w\b/g, 'univ of washington').replace(/\bsea tac\b/g, 'seatac').replace(/\blightrail\b/g, 'light rail').trim();

export class Search {
  /** things: [{t: 'line' | 'place' | 'stop', i, ...}]; each with the words it answers to. */
  constructor({ lines, places, stops, serves }) {
    this.things = [...lines.map((l, i) => ({ t: 'line', i, key: letters(l.label), full: letters(line(l)), also: letters(`${l.name} ${/^\d/.test(l.label) ? '' : l.id?.match(/\d+$/)?.[0] || ''} ${l.agency} ${l.kind.startsWith('swift') ? 'swift' : IS[l.kind] || ''}`) })), ...places.map((p, i) => ({ t: 'place', i, key: letters(p.name), full: letters(p.name), also: p.kind === 'boat' ? 'ferry terminal dock' : 'station' })), ...stops.map((s, i) => ({ t: 'stop', i, key: letters(s.name), full: letters(s.name), code: s.code ? letters(s.code) : '', also: `stop ${s.code ? letters(s.code) : ''}` })).filter((w) => serves.has(w.i))];
    this.index = new Map(); this.things.forEach((x, n) => { x.words = x.full.split(' '); for (const w of new Set([...x.words, ...x.key.split(' '), ...x.also.split(' ')].filter(Boolean).flatMap(forms))) { let list = this.index.get(w); if (!list) this.index.set(w, (list = [])); list.push(n); } }); this.known = [...this.index.keys()].sort();
  }
  /** Every known word that begins like this one. */
  begin(w) { let a = 0, b = this.known.length; while (a < b) { const m = (a + b) >> 1; if (this.known[m] < w) a = m + 1; else b = m; } const out = []; while (a < this.known.length && this.known[a].startsWith(w)) out.push(this.known[a++]); return out; }
  /** Every known word that is this one with a slip of the finger. */
  almost(w) { if (w.length < 4 || /\d/.test(w)) return []; const most = w.length < 7 ? 1 : 2; return this.known.filter((k) => k.length >= 4 && (k[0] === w[0] || k[0] === w[1]) && [k, k.slice(0, w.length), k.slice(0, w.length + 1)].some((x) => Math.abs(x.length - w.length) <= most && slips(w, x, most) <= most)); }
  having(lists) { let all = null; for (const ws of lists) { const on = new Set(); for (const w of ws) for (const n of this.index.get(w)) if (!all || all.has(n)) on.add(n); all = on; if (!all.size) break; } return all; }
  /** [{t, i, rank}]: 0 is exactly what was typed, 5 and up have a slip in them. One or two letters find only the stops that begin with them, not every "St". */
  find(text) {
    const typed = letters(text); if (!typed) return []; const bare = typed.replace(/^(route|rte|rt|bus|line|stop|the) (?=\S)/, '').replace(/ line$/, ''), out = [];
    for (const q of bare === typed ? [typed] : [bare, typed]) { const ws = q.split(' '), few = q.length < 3; for (const n of this.having(ws.map((w) => this.begin(w))) || []) { const x = this.things[n]; if (few && x.t === 'stop' && !x.words[0].startsWith(q)) continue; const r = this.rank(x, q, ws); if (r != null) out.push({ t: x.t, i: x.i, rank: r, size: x.key.length }); } if (out.length) break; }
    // a slip of the finger, or another place whose name is nearly the same; and if there is still nothing, without the small words
    const slip = (ws, only) => { for (const n of this.having(ws.map((w) => [...this.begin(w), ...this.almost(w)])) || []) { const x = this.things[n]; if (!only || (x.t !== 'stop' && !out.some((o) => o.t === x.t && o.i === x.i))) out.push({ t: x.t, i: x.i, rank: x.t === 'line' ? 5.3 : 5, size: x.key.length }); } }, ws = bare.split(' ');
    if (!out.length) slip(ws); else if (out.every((o) => o.t === 'stop') && ws.some((w) => w.length > 4)) slip(ws, true); if (!out.length && ws.some((w) => SMALL.has(w)) && !ws.every((w) => SMALL.has(w))) return this.find(ws.filter((w) => !SMALL.has(w)).join(' ')); return out;
  }
  rank(x, q, ws) {
    if (x.t === 'line') { if (x.key === q || x.full === q) return 0; if (at(x.words, ws) === 0) return 2; if (/^\d/.test(q)) return x.key.startsWith(q) ? 3 : at(x.also.split(' '), ws) >= 0 && ws.length > 1 ? 4 : null; return ` ${x.also}`.includes(` ${q}`) && IS_WORDS.has(ws[0]) ? 1.5 : q.length > 2 ? 4 : null; }
    if (x.t === 'stop' && x.code && q === x.code) return x.code.length > 3 ? 0 : 4; if (x.t === 'stop' && ws.some((w) => /^\d{4,}$/.test(w))) return null;
    const k = at(x.words, ws), end = ws[ws.length - 1]; if (k === 0 && ws.length === x.words.length && x.words.every((w, i) => forms(w).includes(ws[i]))) return 1;
    if (x.t === 'place' && ws.length > 1 && k < 0 && end.length > 2 && x.also.split(' ').some((w) => forms(w).some((f) => f.startsWith(end))) && at(x.words, ws.slice(0, -1)) === 0) return ws.length > x.words.length ? 1 : 1.5;                                   // "Lynnwood station"
    return k === 0 || (k === 1 && WAYS.has(x.words[0])) ? 2 : k > 0 ? 3 : 4;                                 // "45th" is NE 45th St as much as 45th Ave S
  }
}
const SMALL = new Set('to from the at of in on and for by'.split(' ')), WAYS = new Set('n s e w ne nw se sw'.split(' '));
const IS_WORDS = new Set([...Object.values(IS).join(' ').split(' '), 'swift']);
/** Where in a name these words begin, one after another, or -1. */
function at(words, ws) { for (let a = 0; a + ws.length <= words.length; a++) if (ws.every((w, k) => forms(words[a + k]).some((f) => f.startsWith(w)))) return a; return -1; }
/** How many letters are wrong, missing, extra or swapped; stops counting past `most`. */
export function slips(a, b, most) {
  let two = null, one = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const row = [i]; let low = i; for (let j = 1; j <= b.length; j++) { let v = Math.min(one[j] + 1, row[j - 1] + 1, one[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (two && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, two[j - 2] + 1); row.push(v); low = Math.min(low, v); } if (low > most) return low; two = one; one = row; } return one[b.length];
}
