// Whether the measured speed keeps the promises: reads what speed.mjs (and speed-jump.mjs) wrote and fails when one is broken.
//   node tools/v2/check-speed.mjs docs/rebuild/speed-new.json docs/rebuild/speed-old.json
import fs from 'node:fs';
const [mine, theirs] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))); let bad = 0; const say = (ok, text) => { console.log(`${ok ? 'ok  ' : 'BAD '} ${text}`); if (!ok) bad++; };
for (const [who, r] of Object.entries(mine)) {
  const old = theirs?.[who]; for (const [k, m] of Object.entries(r.move || {})) say(m.within_16_7 >= 95 || (old?.move?.[k] && m.within_16_7 >= old.move[k].within_16_7), `${who} ${k}: ${m.within_16_7}% of frames on time${old?.move?.[k] ? ` (today ${old.move[k].within_16_7}%)` : ''}, slowest ${m.worst} ms`);
  for (const [k, m] of Object.entries(r.respond || {})) say(!m.missed && m.worst <= 100, `${who} ${k.replace('_', ' ')}: ${m.median} ms, slowest ${m.worst}, no answer ${m.missed} of ${m.n + m.missed}`);
  for (const [k, m] of Object.entries(r.layers || {})) say(m && m.settled_worst <= 300, `${who} switching ${k}: ${m?.settled_median} ms, slowest ${m?.settled_worst}`);
  if (r.load) { const a = r.load.useful_map_ms.median, b = old?.load?.useful_map_ms.median; say(!b || a <= b * .75, `${who} first useful map: ${a} ms${b ? `, today ${b} (${Math.round(100 - (100 * a) / b)}% sooner)` : ''}`); }
  if (r.jump) say(r.jump.full <= 2 * r.jump.bare && r.jump.freeze <= 50, `${who} after a jump: full in ${r.jump.full} ms, a bare map in ${r.jump.bare}; longest freeze ${r.jump.freeze} ms`);
}
console.log(bad ? `${bad} promise${bad > 1 ? 's' : ''} broken` : 'every promise kept'); process.exit(bad ? 1 : 0);
