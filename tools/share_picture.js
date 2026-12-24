// Draws web/share.jpg, the 1200 x 630 picture shown when someone shares a link to the map:
// the real map of central Seattle with the title over Elliott Bay. Run it with the site served,
// look at the result, and commit it: SITE=http://127.0.0.1:8765 node tools/share_picture.js
const path = require("path");
const { loadPlaywright } = require("./pw.js");

const SITE = process.env.SITE || "http://127.0.0.1:8765";
const OUT = path.join(__dirname, "..", "web", "share.jpg");

(async () => {
  const browser = await loadPlaywright().chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, serviceWorkers: "block", colorScheme: "light" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  await page.route(/workers\.dev/, (r) => r.abort());
  await page.goto(SITE + "/index.html");
  await page.waitForFunction(() => document.getElementById("loading")?.hidden === true && window.__map && window.__atlas);
  await page.addStyleTag({ content: `
    body > *:not(#map):not(#share), .maplibregl-control-container { display: none !important }
    #share { position: fixed; inset: 0; z-index: 9; padding: 56px 60px; color: #14202e;
      font-family: -apple-system, "SF Pro Display", "Helvetica Neue", Arial, sans-serif;
      background: linear-gradient(90deg, rgba(174,214,241,.97) 0, rgba(174,214,241,.95) 37%, rgba(174,214,241,0) 57%) }
    #share b { display: block; font-size: 74px; line-height: 1.02; letter-spacing: -2px; font-weight: 750 }
    #share p { margin: 26px 0 0; width: 430px; font-size: 29px; line-height: 1.32; font-weight: 500 }
    #share small { position: absolute; left: 60px; bottom: 54px; font-size: 23px; font-weight: 600; color: #24486b }` });
  await page.evaluate(() => {
    window.__map.jumpTo({ center: [-122.352, 47.611], zoom: 12.6, padding: { left: 0, right: 0, top: 0, bottom: 0 } });
    const d = document.createElement("div");
    d.id = "share";
    d.innerHTML = "<b>Puget Sound<br>Transit Map</b><p>Buses, trains, streetcars and ferries from Bellingham to Olympia, on one map</p><small>Live vehicles &nbsp;·&nbsp; Departures &nbsp;·&nbsp; Trip planner</small>";
    document.body.append(d);
  });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 50 && !(await page.evaluate(() => window.__map.areTilesLoaded())); i++) await page.waitForTimeout(200);
  await page.waitForTimeout(2500);
  // vehicles would cover station names and tags
  await page.evaluate(() => window.__map.getStyle().layers.filter((l) => /^veh/.test(l.id)).forEach((l) => window.__map.setLayoutProperty(l.id, "visibility", "none")));
  await page.waitForTimeout(800);
  await page.screenshot({ path: OUT, type: "jpeg", quality: 88 });
  await browser.close();
  console.log("wrote", OUT);
})().catch((e) => { console.error(e); process.exit(1); });
