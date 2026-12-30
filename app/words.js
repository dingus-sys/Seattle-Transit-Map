// Words that sit on the map, on the thing they are about: the next departures beside a stop, the minutes on the bus that is
// coming. When two would touch, the more important one stays. They follow the map and the vehicles without being made again.
import { patch } from './patch.js';
export class Words {
  /** spot(id): where a vehicle is on the screen. walls(): boxes nothing may lie under (the card, the search box). dots(): the stops on the screen, which no label may cover. */
  constructor(host, map, spot, walls, dots) { Object.assign(this, { host, map, spot, walls, dots, list: [] }); map.on('move', () => this.place(false)); map.on('moveend', () => this.place(true)); }
  /** [{key, look, html, pos | vehicle, side: 'l' | 'c' | '', out: degrees (away from its street: the label stands on that side of it), must (shown whatever it covers), keep (may cover a stop if there is no other place), go: {go, i, ...}}], most important first. */
  set(list) {
    const old = new Map(this.list.map((l) => [l.key, l])); this.list = list.map((l) => { const was = old.get(l.key), tag = l.go ? 'BUTTON' : 'DIV'; let el = was?.el; if (el && el.tagName !== tag) el = null; if (el) old.delete(l.key); else { el = document.createElement(tag); el.tabIndex = -1; el.classList.add('fresh'); this.host.append(el); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('fresh'))); }
      for (const c of ['lb', ...(l.look || '').split(' ').filter(Boolean)]) el.classList.add(c); if (was?.look !== l.look && was) for (const c of (was.look || '').split(' ')) if (c && !(l.look || '').split(' ').includes(c)) el.classList.remove(c); for (const [k, v] of Object.entries(l.go || {})) el.dataset[k] = v; const changed = patch(el, l.html); return { ...l, el, now: was?.now, w: changed || !was ? 0 : was.w, h: changed || !was ? 0 : was.h }; });
    for (const l of old.values()) { l.el.classList.add('off'); setTimeout(() => l.el.remove(), 180); } for (const l of this.list) if (!l.w) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; } this.place(true);
  }
  place(settle) { this.put(settle); if (settle) this.after?.(this.list.filter((l) => !l.el.classList.contains('off'))); }
  put(settle) {
    if (!this.list.length) return; const W = innerWidth, H = innerHeight, taken = settle ? this.walls() : null, dots = settle ? this.dots() : null;
    for (const l of this.list) {
      const p = l.vehicle ? this.spot(l.vehicle) : this.map.project(l.pos); if (!p) { l.el.classList.add('off'); continue; } const free = p.x > -20 && p.x < W + 20 && p.y > -20 && p.y < H + 20;
      const turn = (l.out * Math.PI) / 180, ox = Math.sin(turn), oy = -Math.cos(turn), far = (Math.abs(ox) * l.w + Math.abs(oy) * l.h) / 2 + 11, along = (Math.abs(oy) * l.w + Math.abs(ox) * l.h) / 2;
      const at = (s) => { if (s[0] === 'o') { const k = s === 'o' ? 0 : s === 'o+' ? along * 0.8 : -along * 0.8; return [p.x + ox * far - oy * k - l.w / 2, p.y + oy * far + ox * k - l.h / 2]; } const x = s === 'c' || s === 'b' ? p.x - l.w / 2 : s === 'l' ? p.x - l.w - 13 : p.x + 13, y = s === 'c' ? p.y - l.h - 15 : s === 'b' ? p.y + 15 : p.y - l.h / 2; return [free && l.must ? Math.max(8, Math.min(W - l.w - 8, x)) : x, y]; };
      if (!taken) { const [x, y] = at(l.now || (l.out != null ? 'o' : l.side || 'r')); l.el.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`; continue; }
      // the side it has, then the others: the first where it covers no other label and no other stop
      const bad = (s, soft) => { const [x, y] = at(s), b = [x - 3, y - 2, x + l.w + 3, y + l.h + 2], hits = (t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]; return taken.some((t) => (l.must ? t.wall : true) && hits(t)) || (!l.must && (b[0] < 2 || b[1] < 2 || b[2] > W - 2 || b[3] > H - 2 || (!soft && dots.some((d) => Math.hypot(d.x - p.x, d.y - p.y) > 5 && hits([d.x - 9, d.y - 9, d.x + 9, d.y + 9]))))); };
      const sides = l.out != null ? [...new Set([l.now?.[0] === 'o' ? l.now : 'o', 'o', 'o+', 'o-'])] : l.must && l.side ? [l.side] : [...new Set([l.now, l.side || 'r', 'r', 'l', 'b', 'c'].filter(Boolean))], s = free ? sides.find((q) => !bad(q)) || (l.keep && sides.find((q) => !bad(q, true))) : null, hide = !s; if (s) l.now = s; const [x, y] = at(l.now || sides[0]); l.el.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`; l.el.classList.toggle('off', hide); l.box = [x - 3, y - 2, x + l.w + 3, y + l.h + 2]; if (!hide) taken.push(l.box);
    }
  }
}
