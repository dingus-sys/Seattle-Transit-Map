// Serves a folder the way GitHub Pages does (gzip, 10-minute cache), optionally over a slowed line.
//   node tools/v2/serve.mjs <folder> <port> [--rtt=40 --mbps=20]
// The same slowed line works for every browser, which no browser's own throttling does.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [folder, port = '8765', ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split('=')));
const rtt = +(opt.rtt || 0), bytesPerMs = opt.mbps ? (+opt.mbps * 1e6) / 8 / 1000 : Infinity;
const root = path.resolve(folder);
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', woff2: 'font/woff2', pbf: 'application/x-protobuf', txt: 'text/plain' };
const zipped = new Map();
let free = 0; // when the shared line is next idle

function body(file, gzip) {
  const st = fs.statSync(file), key = `${file}|${st.mtimeMs}|${gzip}`;
  if (!zipped.has(key)) { const raw = fs.readFileSync(file); zipped.set(key, gzip ? zlib.gzipSync(raw, { level: 6 }) : raw); }
  return zipped.get(key);
}

http.createServer((req, res) => {
  let file = path.normalize(path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  const send = () => {
    if (!fs.existsSync(file)) { res.writeHead(404).end('not found'); return; }
    const ext = path.extname(file).slice(1);
    const gzip = /^(html|js|mjs|css|json|svg|pbf|txt)$/.test(ext) && /gzip/.test(req.headers['accept-encoding'] || '');
    const b = body(file, gzip), etag = `"${b.length.toString(16)}-${Math.round(fs.statSync(file).mtimeMs).toString(16)}"`;
    const head = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': opt.cache === 'no' ? 'no-store' : 'max-age=600', ETag: etag, 'Access-Control-Allow-Origin': '*' };
    if (gzip) head['Content-Encoding'] = 'gzip';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head).end(); return; }
    res.writeHead(200, { ...head, 'Content-Length': b.length });
    if (bytesPerMs === Infinity) { res.end(b); return; }
    let at = 0;
    const CHUNK = 16384;
    const next = () => {
      if (at >= b.length || res.destroyed) { res.end(); return; }
      const part = b.subarray(at, at += CHUNK), now = performance.now();
      free = Math.max(now, free) + part.length / bytesPerMs;
      setTimeout(() => { res.write(part); next(); }, Math.max(0, free - now));
    };
    next();
  };
  rtt ? setTimeout(send, rtt) : send();
}).listen(+port, 'localhost', () => console.log(`${root} on http://localhost:${port}${rtt ? `, ${rtt} ms, ${opt.mbps} Mbit/s` : ''}`));
