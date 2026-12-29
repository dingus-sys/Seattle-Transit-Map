// One small driver for two real browsers: the user's own Zen (Firefox) and Chrome, each in a throwaway
// profile, in a real window, on the real graphics card. Headless browsers draw in software and hide slowness.
//   const b = await launch('zen' | 'chrome', { width, height }); await b.goto(url); await b.eval('1+1'); await b.close();
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// tabAll: on a Mac, Tab in Firefox and Zen skips buttons unless the system's Keyboard navigation setting is on
export async function launch(name, o = {}) { return name === 'zen' ? zen(o) : chrome(o); }

async function chrome({ width = 1440, height = 900, headless = !!process.env.HEADLESS, dpr, dark, mobile } = {}) {
  const { chromium } = require('../pw.js').loadPlaywright();
  const br = await chromium.launch({ channel: 'chrome', headless, args: [...(process.env.HEADLESS === 'soft' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : []), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--window-size=${width},${height + 90}`, '--window-position=0,30'] });
  const ctx = await br.newContext({ viewport: { width, height }, ...(dpr || !headless ? { deviceScaleFactor: dpr || 2 } : {}), colorScheme: dark ? 'dark' : 'light', ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { name: 'chrome', page, ctx, errors, front: () => page.bringToFront(), goto: (u) => page.goto(u, { waitUntil: 'commit' }), reload: () => page.reload({ waitUntil: 'commit' }), eval: (js) => page.evaluate(js),
    init: (js) => ctx.addInitScript(js), move: (x, y) => page.mouse.move(x, y), click: (x, y) => page.mouse.click(x, y), key: (k) => page.keyboard.press(k), type: (t) => page.keyboard.type(t),
    wheel: (x, y, dy) => page.mouse.move(x, y).then(() => page.mouse.wheel(0, dy)),
    shot: (file) => page.screenshot({ path: file }), version: () => br.version(), offline: (on) => ctx.setOffline(on), refuse: (what) => ctx.route(what, (r) => r.abort()), close: () => br.close() };
}

async function zen({ width = 1440, height = 900, dark, tabAll } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-speed-')), port = 9300 + Math.floor(Math.random() * 500);
  fs.writeFileSync(path.join(dir, 'user.js'), [
    ['browser.shell.checkDefaultBrowser', false], ['browser.aboutwelcome.enabled', false], ['zen.welcome-screen.seen', true], ['app.update.auto', false], ['app.update.disabledForTesting', true],
    ['datareporting.policy.dataSubmissionEnabled', false], ['toolkit.telemetry.reportingpolicy.firstRun', false], ['browser.startup.homepage_override.mstone', 'ignore'],
    ['ui.systemUsesDarkTheme', dark ? 1 : 0], ['layout.css.prefers-color-scheme.content-override', dark ? 0 : 1], ['remote.prefs.recommended', false], ['focusmanager.testmode', true], ...(tabAll ? [['accessibility.tabfocus', 7]] : []),
  ].map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  const proc = spawn('/Applications/Zen.app/Contents/MacOS/zen', ['--profile', dir, '--no-remote', '--new-instance', `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' });
  let ws;
  for (let i = 0; i < 80 && !ws; i++) {
    await sleep(250);
    ws = await new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}/session`); w.onopen = () => r(w); w.onerror = () => r(null); });
  }
  if (!ws) { proc.kill(); throw new Error('Zen did not open its test port'); }
  let id = 0; const waiting = new Map(), errors = [], refused = new Set();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.type === 'event') { if (d.method === 'network.beforeRequestSent') { if (d.params.intercepts?.some((i) => refused.has(i))) send('network.failRequest', { request: d.params.request.request }).catch(() => {}); return; } if (d.method === 'log.entryAdded' && d.params.level === 'error' && !/accounts\.firefox\.com/.test(d.params.text)) errors.push(d.params.text); /* Zen's own account page logs errors too */ return; }
    const w = waiting.get(d.id); if (!w) return; waiting.delete(d.id);
    d.type === 'error' ? w[1](new Error(`${d.error}: ${d.message}`)) : w[0](d.result);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { waiting.set(++id, [res, rej]); ws.send(JSON.stringify({ id, method, params })); });
  const ses = await send('session.new', { capabilities: {} });
  await send('session.subscribe', { events: ['log.entryAdded'] });
  const context = (await send('browsingContext.getTree')).contexts[0].context;
  await send('browsingContext.setViewport', { context, viewport: { width, height } }).catch(() => {});
  const plain = (r) => { if (r.type === 'exception') throw new Error(r.exceptionDetails.text); return r.result.type === 'string' ? JSON.parse(r.result.value) : undefined; };
  const pointer = (actions) => send('input.performActions', { context, actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions }] });
  const KEYS = { Escape: '\uE00C', Enter: '\uE007', Tab: '\uE004', ArrowDown: '\uE015', ArrowUp: '\uE013', ArrowLeft: '\uE012', ArrowRight: '\uE014', Backspace: '\uE003' };
  const keys = (list) => send('input.performActions', { context, actions: [{ type: 'key', id: 'k', actions: list.flatMap((k) => [{ type: 'keyDown', value: KEYS[k] || k }, { type: 'keyUp', value: KEYS[k] || k }]) }] });
  // macOS stops drawing a covered window, so come to the front before anything is timed
  const front = () => send('browsingContext.activate', { context }).catch(() => {});
  await front();
  return { name: 'zen', errors, front, goto: (url) => send('browsingContext.navigate', { context, url, wait: 'none' }), reload: () => send('browsingContext.reload', { context, wait: 'none' }),
    eval: async (js) => plain(await send('script.evaluate', { target: { context }, awaitPromise: true, expression: `(async () => JSON.stringify((await (${js})) ?? null))()` })),
    init: (js) => send('script.addPreloadScript', { functionDeclaration: `() => { ${js} }` }),
    move: (x, y) => pointer([{ type: 'pointerMove', x: Math.round(x), y: Math.round(y) }]),
    click: (x, y) => pointer([{ type: 'pointerMove', x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]),
    key: (k) => keys([k]), type: (t) => keys([...t]),
    wheel: (x, y, dy) => send('input.performActions', { context, actions: [{ type: 'wheel', id: 'w', actions: [{ type: 'scroll', x: Math.round(x), y: Math.round(y), deltaX: 0, deltaY: Math.round(dy) }] }] }),
    shot: async (file) => fs.writeFileSync(file, Buffer.from((await send('browsingContext.captureScreenshot', { context })).data, 'base64')),
    version: () => ses.capabilities.browserVersion,
    offline: (on) => send('emulation.setNetworkConditions', { networkConditions: on ? { type: 'offline' } : null, contexts: [context] }),
    refuse: async (what) => { const { intercept } = await send('network.addIntercept', { phases: ['beforeRequestSent'], urlPatterns: [{ type: 'pattern', protocol: 'https', hostname: what }] }); refused.add(intercept); await send('session.subscribe', { events: ['network.beforeRequestSent'] }); },
    close: async () => { await send('browser.close').catch(() => {}); ws.close(); await sleep(400); proc.kill(); await sleep(300); fs.rmSync(dir, { recursive: true, force: true }); } };
}
