// What the browser checks share: a page opened the way a person would find it, and a count of what holds.
import { launch } from './browsers.mjs';
export const NOW = '?now=2026-12-29T17:10:00-08:00', URL0 = process.env.SITE || 'http://localhost:8765/', sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export class Check {
  constructor(who) { this.who = who; this.good = 0; this.bad = 0; }
  ok(yes, what, more = '') { yes ? this.good++ : this.bad++; console.log(`${yes ? 'ok  ' : 'BAD '} ${what}${!yes && more ? ': ' + (typeof more === 'string' ? more : JSON.stringify(more)).slice(0, 700) : ''}`); return yes; }
  async start(size = { width: 1440, height: 900 }, init = '') { if (this.b) await this.b.close(); this.b = await launch(this.who, size); if (init) await this.b.init(init); }
  eval(js) { return this.b.eval(js); }
  async json(js) { return JSON.parse((await this.b.eval(`JSON.stringify(${js})`)) || 'null'); }
  async until(js, ms = 6000) { const end = Date.now() + ms; for (;;) { const v = await this.b.eval(js).catch(() => null); if (v || Date.now() > end) return v; await sleep(40); } }
  async open(tail = NOW) { await this.b.goto('about:blank'); await this.b.goto(URL0 + tail); if (!(await this.until('!!(window.app&&app.ready&&app.desk&&document.body.dataset.page&&app.map.loaded())', 20000))) throw new Error('the page never got ready: ' + tail); await sleep(300); }
  /** only: part of a name, or 1/2 and 2/2 for one half each, to run side by side. */
  async run(tests, only = '') {
    const part = /^(\d)\/(\d)$/.exec(only); let n = 0; try { for (const [name, test] of Object.entries(tests)) { if (part ? n++ % +part[2] !== +part[1] - 1 : only && !name.includes(only)) continue; console.log(`\n${name}`); try { await test(); } catch (e) { this.ok(false, name, String(e.message || e)); } if (this.b.errors.length) this.ok(false, 'the page reported errors', this.b.errors.splice(0)); } } finally { await this.b.close(); }
    console.log(`\n${this.who}: ${this.good} good, ${this.bad} bad`); if (this.after) this.after(); process.exit(this.bad ? 1 : 0);
  }
}
