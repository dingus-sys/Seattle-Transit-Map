// Makes the folder people get: dist/. One file for the page's program, one for each worker, each named after what is in it, and everything listed for use without a network.
//   node tools/v2/release.mjs [folder] [--site=https://…/]        esbuild 0.28.2 is found through ESBUILD, or in node_modules
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { first, page } from './page.mjs';
const top = path.resolve(import.meta.dirname, '../..'), app = path.join(top, 'app'), site = path.join(top, 'site'), [folder = 'dist'] = process.argv.slice(2).filter((a) => !a.startsWith('--')), URL_ = process.argv.find((a) => a.startsWith('--site='))?.slice(7) || 'https://dingus-sys.github.io/Seattle-Transit-Map/';
const out = path.resolve(folder), esbuild = [process.env.ESBUILD, path.join(top, 'node_modules/.bin/esbuild'), path.join(process.env.HOME || '', 'Claude/stm-tools/node/node_modules/@esbuild/darwin-arm64/bin/esbuild')].find((f) => f && fs.existsSync(f)); if (!esbuild) throw new Error('esbuild 0.28.2 is needed: npm install --no-save esbuild@0.28.2');
if (fs.existsSync(out) && !fs.existsSync(path.join(out, 'release.json')) && fs.readdirSync(out).length) throw new Error(`${out} is not a folder this made`); fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 8), files = [], put = (name, body, keep = true) => { const f = path.join(out, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); if (keep) files.push(name); return name; }, named = (name, body) => { const e = path.extname(name); return put(`${name.slice(0, -e.length)}.${hash(body)}${e}`, body); }, once = (s, a, b) => { if (s.split(a).length !== 2) throw new Error(`expected once: ${a}`); return s.replace(a, () => b); };
const bundle = (file, ...more) => execFileSync(esbuild, [path.join(app, file), '--bundle', '--minify', '--charset=utf8', '--target=es2022', ...more], { maxBuffer: 1e8 }).toString();

// ---- the program
const worker = named('worker.js', bundle('worker.js', '--format=esm')), rail = named('lines-worker.js', bundle('map/lines-worker.js', '--format=esm')); let main = bundle('main.js', '--format=esm');
main = once(once(main, '"./worker.js"', `"./${worker}"`), '"./lines-worker.js"', `"./${rail}"`);
// The land's address is a dated one; the newest is asked for, and the one in the program is used when nobody answers.
const TILES = /https:\/\/tiles\.openfreemap\.org\/planet\/[\w]+\/\{z\}\/\{x\}\/\{y\}\.pbf/g, was = main.match(TILES); if (was?.length !== 1) throw new Error('expected one address of the land'); let tiles = was[0]; try { const t = (await (await fetch('https://tiles.openfreemap.org/planet', { signal: AbortSignal.timeout(15000) })).json()).tiles[0]; if (new RegExp(`^${TILES.source}$`).test(t)) tiles = t; } catch (e) { console.log(`the land's newest address couldn't be asked for (${e.message}); using the last one known`); } main = main.replace(TILES, () => tiles); main = named('main.js', main);
const lib = named('map.js', fs.readFileSync(path.join(app, 'vendor/maplibre-gl.js'))), font = named('InstrumentSans.woff2', fs.readFileSync(path.join(app, 'fonts/InstrumentSans.woff2')));
const css = named('style.css', once(execFileSync(esbuild, ['--minify', '--charset=utf8', '--loader=css'], { input: fs.readFileSync(path.join(app, 'vendor/maplibre.css'), 'utf8') + fs.readFileSync(path.join(app, 'app.css'), 'utf8') }).toString(), 'fonts/InstrumentSans.woff2', font));

// ---- the data, icons, and the region's own copy of the land
const manifest = JSON.parse(fs.readFileSync(path.join(app, 'data/manifest.json'), 'utf8')); for (const { path: f } of Object.values(manifest.files)) put('data/' + f, fs.readFileSync(path.join(app, 'data', f))); put('data/manifest.json', JSON.stringify(manifest), false);
for (const f of ['icon-180.png', 'icon-192.png', 'icon-512.png', 'logo-mark.svg']) put('icons/' + f, fs.readFileSync(path.join(app, 'icons', f))); put('manifest.json', fs.readFileSync(path.join(app, 'manifest.json'))); put('font-licence.txt', fs.readFileSync(path.join(app, 'fonts/OFL.txt')), false); if (fs.existsSync(path.join(app, 'share.jpg'))) put('share.jpg', fs.readFileSync(path.join(app, 'share.jpg')), false);
const index = JSON.parse(fs.readFileSync(path.join(site, 'tiles/manifest.json'), 'utf8')), glyphs = JSON.parse(fs.readFileSync(path.join(site, 'fonts/glyphs.json'), 'utf8')), at = `tiles/${index.version.slice(0, 8)}-${hash(JSON.stringify(index.archives))}/`, blocks = Object.keys(index.archives).filter((k) => k !== 'base');
for (const k of ['base', ...blocks]) put(`${at}${k}.bin`, Buffer.from(fs.readFileSync(path.join(site, `tiles/${k}.txt`), 'latin1'), 'base64'), false); for (const [k, v] of Object.entries(glyphs)) put(`${at}${k.replace('/', '-')}.pbf`, Buffer.from(v, 'base64'), false);
const land = { at, from: index.blocks.fromZoom, shift: index.blocks.shift, blocks };

// ---- the page, and the list of what to save for use without a network
const name = hash(files.join() + JSON.stringify(land) + fs.readFileSync(path.join(app, 'index.html')) + fs.readFileSync(path.join(app, 'sw.js'))), text = 'Every bus, train, streetcar and ferry from Bellingham to Olympia on one map, with times and live positions. Unofficial.';
const card = Object.entries({ 'og:type': 'website', 'og:site_name': 'Puget Sound Transit Map', 'og:title': 'Puget Sound Transit Map', 'og:description': text, 'og:url': URL_, 'og:image': URL_ + 'share.jpg', 'og:image:type': 'image/jpeg', 'og:image:width': '1200', 'og:image:height': '630', 'og:image:alt': 'The map of central Seattle with its bus, train and streetcar lines in color' }).map(([k, v]) => `<meta property="${k}" content="${v}">`).join('') + '<meta name="twitter:card" content="summary_large_image">';
const head = first({ name, land }) + `<link rel="modulepreload" href="${main}"><link rel="preload" href="${font}" as="font" type="font/woff2" crossorigin>`;
put('index.html', page(head, (h) => once(once(once(once(h, '<!--card-->', card), '<link rel="stylesheet" href="vendor/maplibre.css"><link rel="stylesheet" href="app.css">', `<link rel="stylesheet" href="${css}">`), 'src="vendor/maplibre-gl.js"', `src="${lib}"`), 'src="main.js"', `src="${main}"`)), false);
put('sw.js', fs.readFileSync(path.join(app, 'sw.js'), 'utf8').replace(/\/\*SET\*\/.*?\/\*END\*\//s, () => JSON.stringify({ name, files })), false); put('.nojekyll', '', false);
put('release.json', JSON.stringify({ name, sha: process.env.SITE_SHA || null, from: manifest.from, built: manifest.built, tiles }), false);
const size = (f) => fs.statSync(path.join(out, f)).size; console.log(`${out}: release ${name}, ${files.length} files saved for later (${(files.reduce((n, f) => n + size(f), 0) / 1e6).toFixed(1)} MB), page program ${(size(main) / 1000).toFixed(0)} kB, worker ${(size(worker) / 1000).toFixed(0)} kB, land ${tiles.split('/').at(-4)}`);
