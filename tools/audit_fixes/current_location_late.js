// A late "Your current location" reply must only fill the trip end that asked for it, while it is still untouched.
const assert = require("assert");
const path = require("path");

function playwright() {
  try { return require("playwright"); } catch {}
  return require(path.join(process.env.CANDIDATE_ROOT, "tools/pw.js")).loadPlaywright();
}

(async () => {
  let browser, page;
  // the trip planner needs no map tiles, so this does not wait for the map to finish drawing
  const openPlanner = () => page.waitForFunction(() => {
    if (document.querySelector("#loading")?.hidden !== true) return false;
    const close = document.querySelector("#dirClose");
    if (close && close.hidden) document.querySelector("#planTripBtn").click();
    return !!close && !close.hidden;
  }, null, { timeout: 60000, polling: 200 });

  try {
    browser = await playwright().chromium.launch();
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });
    await context.route("https://photon.komoot.io/**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ features: [{ geometry: { coordinates: [-122.3377, 47.6113] }, properties: { name: "Chosen Cafe", city: "Seattle" } }] }),
    }));
    await context.route(/tiles\.openfreemap\.org|api\.pugetsound\.onebusaway\.org|workers\.dev/, (route) => route.abort());
    if (process.env.MAPLIBRE_JS) await context.route(/maplibre-gl\.js$/, (route) => route.fulfill({
      path: process.env.MAPLIBRE_JS, contentType: "application/javascript", headers: { "Access-Control-Allow-Origin": "*" },
    }));
    // the test decides when the GPS answers
    await context.addInitScript(() => {
      window.__geo = [];
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition: (ok, fail) => window.__geo.push({ ok, fail }),
          watchPosition: () => 1,
          clearWatch: () => {},
        },
      });
    });
    page = await context.newPage();
    await page.goto(process.env.SITE, { waitUntil: "load" });
    await openPlanner();
  } catch (e) {
    console.log("SETUP_FAILURE " + e.stack);
    if (browser) await browser.close();
    process.exit(2);
  }

  const fresh = async () => {
    await page.reload({ waitUntil: "load" });
    await openPlanner();
  };
  const askForLocation = async (field = "#dirOrig") => {
    await page.focus(field === "#dirOrig" ? "#dirDest" : "#dirOrig");
    await page.focus(field);
    await page.locator("#dirSuggestions .result", { hasText: "Your current location" }).click();
    await page.waitForFunction(() => window.__geo.length > 0);
  };
  const answer = () => page.evaluate(() => window.__geo.shift().ok({ coords: { latitude: 47.62, longitude: -122.32 } }));
  const refuse = () => page.evaluate(() => window.__geo.shift().fail({ code: 1 }));
  const value = (field) => page.inputValue(field);
  // the real delegated "Trip from Here" handler that cards and popups use
  const tripFromHere = () => page.evaluate(() => {
    const b = document.createElement("button");
    Object.assign(b.dataset, { dirOrigLat: "47.6113", dirOrigLon: "-122.3377", dirOrigName: "Card Start" });
    document.body.appendChild(b);
    b.click();
    b.remove();
  });
  const toast = () => page.evaluate(() => document.querySelector("#toast").textContent);

  try {
    // the rider picks an address while waiting
    await askForLocation();
    await page.fill("#dirOrig", "Chosen Cafe");
    await page.locator("#dirSuggestions .result", { hasText: "Chosen Cafe" }).click();
    assert.strictEqual(await value("#dirOrig"), "Chosen Cafe", "SETUP_FAILURE address not picked");
    await answer();
    assert.strictEqual(await value("#dirOrig"), "Chosen Cafe", "BUG_REPRODUCED late GPS reply replaced the chosen start");

    // text typed but no suggestion picked yet
    await fresh();
    await askForLocation();
    await page.fill("#dirOrig", "Pike");
    await answer();
    assert.strictEqual(await value("#dirOrig"), "Pike", "BUG_REPRODUCED late GPS reply replaced text the rider was typing");

    // a destination request after the rider typed a destination
    await fresh();
    await askForLocation("#dirDest");
    await page.fill("#dirDest", "Pike");
    await answer();
    assert.strictEqual(await value("#dirDest"), "Pike", "BUG_REPRODUCED late GPS reply replaced the typed destination");

    // "Trip from Here" starts a new trip whose destination is empty, like the one that asked
    await fresh();
    await askForLocation("#dirDest");
    await tripFromHere();
    assert.strictEqual(await value("#dirOrig"), "Card Start", "SETUP_FAILURE Trip from Here did not run");
    await answer();
    assert.strictEqual(await value("#dirDest"), "", "BUG_REPRODUCED an earlier trip's GPS reply filled the destination of a Trip from Here");

    // closed and reopened
    await fresh();
    await askForLocation();
    await page.click("#dirClose");
    await page.click("#planTripBtn");
    await answer();
    assert.strictEqual(await value("#dirOrig"), "", "BUG_REPRODUCED a closed trip's GPS reply filled the new trip");

    // a stale refusal stays quiet
    await fresh();
    await askForLocation();
    await page.fill("#dirOrig", "Pike");
    await refuse();
    assert.notStrictEqual(await toast(), "Location permission denied", "BUG_REPRODUCED a stale location error was shown");

    // a current refusal is still reported
    await fresh();
    await askForLocation();
    await refuse();
    assert.strictEqual(await toast(), "Location permission denied", "BUG_REPRODUCED a current location error was hidden");

    // untouched ends are still filled
    for (const field of ["#dirOrig", "#dirDest"]) {
      await fresh();
      await askForLocation(field);
      await answer();
      assert.strictEqual(await value(field), "Your location", "BUG_REPRODUCED a current GPS reply was ignored for " + field);
    }

    // a dropped reply's position is still remembered and used at once next time
    await fresh();
    await askForLocation();
    await page.click("#dirClose");
    await answer();
    await page.click("#planTripBtn");
    await page.focus("#dirDest");
    await page.focus("#dirOrig");
    await page.locator("#dirSuggestions .result", { hasText: "Your current location" }).click();
    assert.strictEqual(await value("#dirOrig"), "Your location", "BUG_REPRODUCED the dropped reply's position was not remembered");
    assert.strictEqual(await page.evaluate(() => window.__geo.length), 0, "BUG_REPRODUCED GPS was asked again");

    console.log("REGRESSION_PASS");
  } catch (e) {
    console.log(e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
