// A street block saved while an earlier save is still tidying up is kept. No browser.
// node tools/test_offline_keep.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(process.env.APP_JS || path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
const m = src.match(/\n    async function saveTiles\([\s\S]*?\n    }\n/);
if (!m) throw new Error('missing saveTiles');
const at = 'https://x/tiles/';
(async () => {
  const store = new Map([[at + 'd-old.txt?v=1', 1], [at + 'd-1.txt?v=0', 1]]);
  let list = [];
  const cache = {
    match: async (u) => store.get(new URL(u, 'https://x/').href),
    put: async (u, r) => { store.set(new URL(u, 'https://x/').href, r); },
    delete: async (req) => store.delete(req.url),
    // the rider looks closely at a new place just as the tidying starts: remembered, then saved
    keys: async () => { list = ['d-new']; store.set(at + 'd-new.txt?v=1', 1); return [...store.keys()].map((url) => ({ url })); },
  };
  const save = new Function('caches', 'fetch', 'navigator', 'detailList', `const TILE_CACHE = 't',
    MANIFEST = { version: '1', archives: { base: {}, 'd-new': {}, 'd-old': {}, 'd-1': {} } }, archiveURL = (n) => 'tiles/' + n + '.txt?v=1';
    ${m[0]} return saveTiles;`)({ open: async () => cache }, async () => new Response('tiles'), { serviceWorker: { controller: {} } }, () => list); // a worker controls the page, but its own copy failed
  await save(['base']);
  const has = (n) => store.has(at + n);
  const checks = [['the new place is kept', has('d-new.txt?v=1')], ['the base map is saved, though the worker did not keep it', has('base.txt?v=1')],
    ['a place no longer remembered goes', !has('d-old.txt?v=1')], ['another tile build goes', !has('d-1.txt?v=0')]];
  for (const [what, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}`);
  const good = checks.filter((c) => c[1]).length;
  console.log(`${good}/${checks.length} passed`);
  process.exit(good === checks.length ? 0 : 1);
})();
