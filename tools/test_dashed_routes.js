// Test suite verifying dashed bus route rendering, contrast, casing bed, and shader antialiasing.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ribbonsCode = fs.readFileSync("web/ribbons.js", "utf8");
const appJs = fs.readFileSync("web/app.js", "utf8");

const KCTMRibbons = new Function(ribbonsCode + ";return KCTMRibbons")();

console.log("=== DASHED BUS ROUTE CONTRAST & LEGIBILITY VERIFICATION ===");

// 1. Casing Bed: Dashed bus routes must compile a casing bed ('case' role)
const busFeature = {
  type: "Feature",
  properties: { zu: 2.4 / 2 ** 15, wm: 1.85, cm: 2.6, hm: 0, sh: 0, c: "#1b5bb0", g: "bus", cat: "peak", d: 1 },
  geometry: { type: "LineString", coordinates: [[-122.33, 47.61], [-122.329, 47.61]] }
};

const busMesh = KCTMRibbons.compile([busFeature]);
const busCase = busMesh.find((b) => b.role === "case");
const busDash = busMesh.find((b) => b.role === "dash");

assert(busCase, "Dashed bus routes MUST compile a 'case' role for high contrast background separation");
assert(busDash, "Dashed bus routes MUST compile a 'dash' role");
assert.equal(busDash.pattern, 1, "Dash role must use pattern 1");
console.log("PASS 1: Dashed bus routes compile a dedicated high-contrast casing bed");

const selectedBus = { ...busFeature, properties: { ...busFeature.properties, hm: 1 } };
const selectedMesh = KCTMRibbons.compile([selectedBus], { selected: true });
assert(selectedMesh.some((b) => b.role === "dash"), "The selected route must keep its dashed body");
assert(!selectedMesh.some((b) => b.role === "shine"), "A continuous highlight must not fill the selected route's dash gaps");
console.log("PASS: Selected rush-hour routes keep clear gaps");

// 2. Water routes (ferries) must NOT compile street casing over open water
const waterFeature = {
  type: "Feature",
  properties: { zu: 2.4 / 2 ** 15, wm: 1.9, cm: 2.6, hm: 0, sh: 0, c: "#0d768a", g: "water", cat: "ferry", d: 1 },
  geometry: { type: "LineString", coordinates: [[-122.33, 47.61], [-122.329, 47.61]] }
};

const waterMesh = KCTMRibbons.compile([waterFeature]);
const waterCase = waterMesh.find((b) => b.role === "case");
assert(!waterCase, "Water ferry routes must NOT compile street casing over water");
console.log("PASS 2: Marine water routes keep clean uncased dash pattern over open water");

// 3-5: the page's own tables, evaluated (not read as text): line widths, zoom scaling, land wash
const slice = (from, to) => appJs.slice(appJs.indexOf(from), appJs.indexOf(to, appJs.indexOf(from)));
const CAT = new Function(slice("  const CAT = {", "  const VKEY") + ";return CAT;")();
assert(CAT.peak && CAT.peak.w >= 1.8, `Peak bus lines must be at least 1.8 wide for bold dashes (${CAT.peak && CAT.peak.w})`);
assert(CAT.dart && CAT.dart.w >= 1.7, `DART lines must be at least 1.7 wide for legible dashes (${CAT.dart && CAT.dart.w})`);
console.log(`PASS 3: Dashed bus widths ${CAT.peak.w} / ${CAT.dart.w} keep a strong presence`);

const minorScale = new Function(slice("  function minorScale(z) {", "  // Bike lines in line units") + ";return minorScale;")();
for (let z = 8; z <= 18; z += 0.25) {
  const m = minorScale(z);
  assert(m.peak >= 0.72 && m.dart >= 0.7, `Dashed routes must keep at least 0.72x / 0.70x at z${z} (${m.peak}, ${m.dart})`);
  if (z >= 12) assert(m.peak <= m.local + 1e-9, `Peak lines never grow wider than all-day lines at z${z} (${m.peak} > ${m.local})`);
}
console.log("PASS 4: Minor zoom scaling keeps dashed routes visible at every regional zoom");

const SOFT = new Function(appJs.match(/const SOFT = \{[^}]*\};/)[0] + "return SOFT;")();
assert(!("peak" in SOFT) && !("dart" in SOFT), "Dashed routes must not be washed toward the land color (SOFT)");
console.log("PASS 5: Dashed routes keep full saturated contrast without land wash");

// 6. The dash ends are antialiased in the fragment shader the layer actually compiles: run the
// layer's onAdd against a stand-in WebGL context that records the shader sources it is given.
const sources = [];
const fakeGl = new Proxy({}, {
  get(_t, k) {
    if (k === "shaderSource") return (_s, src) => sources.push(src);
    if (k === "getShaderParameter" || k === "getProgramParameter") return () => true;
    if (k === "getExtension") return () => ({ createVertexArrayOES: () => ({}), bindVertexArrayOES() {} });
    if (typeof k === "string" && /^[A-Z_0-9]+$/.test(k)) return 1;
    return () => ({});
  },
});
try { KCTMRibbons.createLayer(() => ({})).onAdd({ on() {}, off() {}, triggerRepaint() {} }, fakeGl); } catch (e) { /* only the sources matter */ }
const frag = sources.find((src) => /gl_FragColor|fragColor/.test(src)) || "";
assert(frag, "The ribbon layer must compile a fragment shader");
assert(/float\s+endDist\s*=\s*min\(along,\s*dash\s*-\s*along\)/.test(frag) && /alpha\s*\*=\s*smoothstep\(0\.0,\s*pixDist,\s*endDist\)/.test(frag),
  "The compiled fragment shader must fade dash ends over one pixel");
console.log("PASS 6: The compiled WebGL fragment shader antialiases dash cap ends");

console.log("\nALL DASHED ROUTE CHECKS PASSED!");
