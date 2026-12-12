// Finds Playwright: a normal install (NODE_PATH or node_modules) first, then any npx cache on
// this machine (`npx playwright` keeps one under ~/.npm/_npx/<hash>/node_modules), so the tests
// don't depend on one computer's cache folder name.
const fs = require('fs');
const path = require('path');

function loadPlaywright() {
  try { return require('playwright'); } catch (e) { /* fall through */ }
  const root = path.join(process.env.HOME || '', '.npm/_npx');
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch (e) { /* no npx cache */ }
  for (const d of dirs) {
    const p = path.join(root, d, 'node_modules/playwright');
    if (fs.existsSync(p)) return require(p);
  }
  throw new Error('Playwright not found: npm install playwright, or set NODE_PATH (see CLAUDE.md)');
}

const VENDOR_MAPLIBRE = path.join(__dirname, '..', 'web', 'vendor', 'maplibre-gl.js');

function resolveMapLibrePath(explicit = process.env.MAPLIBRE_JS || '') {
  if (explicit && fs.existsSync(explicit)) return explicit;
  if (fs.existsSync(VENDOR_MAPLIBRE)) return VENDOR_MAPLIBRE;
  return '';
}

async function routeMapLibre(page, explicit = process.env.MAPLIBRE_JS || '') {
  const local = resolveMapLibrePath(explicit);
  await page.route(/^https:\/\//, (r) => (/maplibre-gl/.test(r.request().url()) ? r.continue() : r.abort()));
  if (local) {
    await page.route(/maplibre-gl\.js$/, (r) => r.fulfill({ path: local, contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }));
  }
}

module.exports = { loadPlaywright, resolveMapLibrePath, routeMapLibre };
