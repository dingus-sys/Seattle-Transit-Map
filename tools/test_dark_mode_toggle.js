// Test verifying theme switching and dark mode toggle behavior.
// Ensures that turning off dark mode when the computer is in dark mode
// updates the MapLibre basemap colors (land, water, roads, parks)
// as well as the UI text, cards, and transit lines without desynchronization.

const assert = require("assert");
const fs = require("fs");

const appCode = fs.readFileSync("web/app.js", "utf8");
const cssCode = fs.readFileSync("web/app.css", "utf8");

console.log("=== DARK MODE TOGGLE & BASEMAP THEME SYNC TEST ===");

// 1. Verify applyTheme does NOT bail out silently on !map.isStyleLoaded()
const applyThemeStart = appCode.indexOf("function applyTheme()");
assert(applyThemeStart !== -1, "applyTheme function must exist in web/app.js");
const applyThemeEnd = appCode.indexOf("\n  }\n", applyThemeStart);
const applyThemeBody = appCode.substring(applyThemeStart, applyThemeEnd !== -1 ? applyThemeEnd + 4 : applyThemeStart + 4000);

assert(!applyThemeBody.includes("if (!map || !map.isStyleLoaded()) return;"),
  "applyTheme must NOT silently abort when !map.isStyleLoaded() — causes desync where UI/lines change but basemap does not");

assert(applyThemeBody.includes("if (!map || !map.style)"),
  "applyTheme must check for map and map.style existence");

assert(!applyThemeBody.includes("styledata"),
  "applyTheme must NOT register styledata listeners, as setPaintProperty fires styledata and causes an infinite lockup loop");

assert(applyThemeBody.includes("map.triggerRepaint()"),
  "applyTheme must trigger an immediate repaint to ensure layers redraw cleanly");

console.log("PASS 1: applyTheme executes cleanly without styledata recursion loop");

// 2. Verify all base layers and custom layers are updated via setPaintProperty
assert(applyThemeBody.includes("baseLayers(P)"), "applyTheme must update baseLayers with active theme palette");
assert(applyThemeBody.includes("map.setPaintProperty("), "applyTheme must call map.setPaintProperty");
assert(applyThemeBody.includes("areaLayers(P, theme)"), "applyTheme must pass theme to areaLayers");
assert(applyThemeBody.includes("poiLayers(P, theme)"), "applyTheme must pass theme to poiLayers");
assert(applyThemeBody.includes("destLayers(P, theme)"), "applyTheme must pass theme to destLayers");
assert(applyThemeBody.includes("stopLayers(P, theme)"), "applyTheme must pass theme to stopLayers");
assert(applyThemeBody.includes("tripLayers(P, theme)"), "applyTheme must pass theme to tripLayers");

console.log("PASS 2: applyTheme updates all layer categories with theme palette");

// 3. The one appearance switch (Map key and layers, Display): Auto, Light or Dark, saved, and applied through the
// same data-theme attribute the page watches
const row = appCode.slice(appCode.indexOf("const SETTING_ROWS = ["), appCode.indexOf("const settingValue = "));
for (const v of ['["", "Auto"]', '["light", "Light"]', '["dark", "Dark"]']) assert(row.includes(v), `Display must offer ${v}`);
const bind = appCode.slice(appCode.indexOf("function bindDisplay("), appCode.indexOf("function bindDisplay(") + 1600);
const pick = appCode.slice(appCode.indexOf("function pickTheme("), appCode.indexOf("function pickTheme(") + 300);
assert(bind.includes("pickTheme(b.dataset.v)") && pick.includes('setAttribute("data-theme", v)') && pick.includes('removeAttribute("data-theme")'), "Light and Dark set data-theme, Auto removes it");
assert(pick.includes('store.set("theme", v)'), "the choice must be saved");
assert(!appCode.includes("themeBtn"), "the old round theme button is gone");

console.log("PASS 3: one saved appearance setting: Auto, Light or Dark");

// 4. Verify CSS background properties on #map and canvas
assert(cssCode.includes("#map { position: fixed; inset: 0; background: var(--map); }"),
  "#map container must have background: var(--map) to prevent dark/light flash during style updates");
assert(cssCode.includes("#map canvas { background: var(--map); }"),
  "#map canvas must have background: var(--map)");

console.log("PASS 4: #map and canvas CSS backgrounds match theme variable");

// 5. Verify startup theme sync before map/theme initialization (light OS + saved dark preference)
const initIdx = appCode.indexOf("const savedInitTheme = store.get(\"theme\", \"\");");
const letMapIdx = appCode.indexOf("let map, theme = themeName();");
assert(initIdx !== -1 && letMapIdx !== -1 && initIdx < letMapIdx,
  "Saved theme preference must restore data-theme before `let map, theme = themeName()` runs");

// 6. Verify no platform emoji introduced
const EMOJI_REGEX = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
assert(!EMOJI_REGEX.test(applyThemeBody), "No platform emoji in applyTheme");
assert(!EMOJI_REGEX.test(row + bind), "No platform emoji in the appearance setting");

console.log("PASS 5 & 6: Startup theme ordering & zero platform emoji verified");

console.log("\nALL DARK MODE TOGGLE & BASEMAP THEME SYNC CHECKS PASSED!");
