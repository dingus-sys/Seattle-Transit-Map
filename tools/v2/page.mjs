// Writes the page people open: app/index.html plus what the browser needs to know at once, so nothing waits for something else to arrive first:
// the list of data files, the first map's data already on its way, and every piece of the program.
//   node tools/v2/page.mjs <folder>        (the folder holds the page's files, or links to them)
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '../../app');
/** What the page's head needs first: the list of data files, and the first map's data on its way. release: { name, land } of a published version. */
export function first(release = null) {
  const { files, from, days, built, feeds } = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8')), short = { from, days, built, feeds, files: Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f.path])) };
  return `<script>${release ? `window.RELEASE=${JSON.stringify(release)};` : ''}window.amiss=w=>{window.amissEarly??=w};window.DATA={manifest:${JSON.stringify(short)},files:{},get(n){return this.files[n]||(this.files[n]=fetch('data/'+this.manifest.files[n]).then(r=>{if(!r.ok)throw new Error(n+' '+r.status);return r.arrayBuffer()}).catch(e=>{setTimeout(()=>amiss(n==='stops'||n==='times'?'times':'load'));throw e}))}};DATA.get('network');DATA.get('bikes');DATA.get('lines')</script>\n`;
}
/** app/index.html with the head filled in. */
export function page(head, body = (h) => h) { const html = body(fs.readFileSync(path.join(root, 'index.html'), 'utf8')), mark = '<!--start-->\n'; if (html.split(mark).length !== 2) throw new Error('app/index.html needs one <!--start--> line'); return html.replace(mark, () => head + '\n'); }

if (process.argv[1] === import.meta.filename) {
  const out = process.argv[2] || 'out', seen = new Set(), follow = (file) => { if (seen.has(file)) return; seen.add(file); for (const [, to] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/^import .*?from '(\.[^']+)';/gm)) follow(path.join(path.dirname(file), to)); };
  follow('main.js'); const to = path.join(out, 'index.html'); fs.rmSync(to, { force: true }); fs.writeFileSync(to, page(first() + [...seen].map((f) => `<link rel="modulepreload" href="${f}">`).join(''))); console.log(`${to}: ${seen.size} pieces`);
}
