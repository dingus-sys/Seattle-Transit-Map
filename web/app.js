/* Puget Sound Transit Map — interactive map of Puget Sound transit.
 * Data: site/data/*.json (built by pipeline/). Base map: OpenFreeMap (live) or the bundled
 * tile archives in site/tiles/ where outside tile servers are blocked.
 *
 * Drawing model (after Seattle's printed Transit Network map): streets are drawn as service
 * corridors, not as one line per route. Every route of the same service type on a street
 * shares one line — green for frequent buses, blue for all-day buses, red for RapidRide,
 * navy for Link — and the route numbers ride along as stacked tags. A corridor line splits
 * only where its routes split. Each corridor is one continuous path with rounded corners;
 * where corridors share a street they sit side by side, keep their lanes through junctions,
 * and ease across when they must change sides. */
(() => {
  "use strict";

  const MODE = window.ATLAS_MODE || "auto"; // "auto": try live tiles first; "bundled": local only
  // live vehicle feed settings; a missing key (or the unfilled build placeholder) means timetable estimates only
  const hasCode = (v) => typeof v === "string" && !!v.trim() && !/^__/.test(v);
  // With a proxy (worker/live-proxy.js) the page carries no keys: requests go to the proxy with
  // "proxy" where a key would be, and the proxy adds the real key.
  const liveConfig = ((c) => {
    if (!c || typeof c.proxy !== "string" || !/^https:\/\//.test(c.proxy)) return c;
    const p = c.proxy.replace(/\/+$/, "");
    const via = (u) => typeof u === "string" ? u.replace("https://api.pugetsound.onebusaway.org", `${p}/oba`).replace("https://www.wsdot.wa.gov", `${p}/wsdot`)
      .replace("https://strweb.skagittransit.org", `${p}/skagit`) : u;
    return { ...c, key: "proxy", base: via(c.base), status: via(c.status), alerts: via(c.alerts), deps: via(c.deps),
      feeds: (c.feeds || []).map((f) => f.proxy ? { ...f, url: via(f.url), alerts: via(f.alerts) } : f),
      wsf: c.wsf && { ...c.wsf, base: via(c.wsf.base), code: "proxy" }, wsdot: c.wsdot && { ...c.wsdot, alerts: via(c.wsdot.alerts), code: "proxy" } };
  })(window.ATLAS_LIVE && { ...window.ATLAS_LIVE, feeds: (window.ATLAS_LIVE.feeds || []).filter((f) => !f.proxy || window.ATLAS_LIVE.proxy) });
  const LIVE = liveConfig && (hasCode(liveConfig.key) || hasCode(liveConfig.wsf?.code) || hasCode(liveConfig.wsdot?.code))
    ? { ...liveConfig, key: hasCode(liveConfig.key) ? liveConfig.key : "" } : null;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem("kctm:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("kctm:" + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';
  const EMPTY_FC = { type: "FeatureCollection", features: [] };

  // ---------------------------------------------------------------- service types
  // w = line width in "units"; tier = zoom band it appears in; inner = the line's center
  // treatment (white center for rail, dots for RapidRide; buses are plain solid lines)
  const CAT = {
    link:      { group: "rail",  w: 3.0,  tier: 0, prio: 0,  inner: "solid" },
    link1:     { group: "rail",  w: 3.2,  tier: 0, prio: 0,  inner: "solid", base: "link" },
    link2:     { group: "rail",  w: 3.2,  tier: 0, prio: 0.1, inner: "solid", base: "link" },
    linkT:     { group: "rail",  w: 3.0,  tier: 0, prio: 0.2, inner: "solid", base: "link" },
    sounder:   { group: "rail",  w: 2.5,  tier: 0, prio: 1,  inner: "ties" },
    streetcar: { group: "rapid", w: 2.2,  tier: 0, prio: 2,  inner: "solid" },
    monorail:  { group: "rapid", w: 2.2,  tier: 0, prio: 3,  inner: "solid" },
    rapidride: { group: "rapid", w: 2.7,  tier: 0, prio: 4,  inner: "dots" },
    swift:     { group: "rapid", w: 2.5,  tier: 0, prio: 5,  inner: "dots" },
    // each Swift line has its own color, like the Link lines; on a street they share, they are
    // one line split lengthwise, as Link's are
    swiftOR:   { group: "rapid", w: 2.5,  tier: 0, prio: 5,  inner: "dots", base: "swift" },
    swiftBL:   { group: "rapid", w: 2.5,  tier: 0, prio: 5.1, inner: "dots", base: "swift" },
    swiftGN:   { group: "rapid", w: 2.5,  tier: 0, prio: 5.2, inner: "dots", base: "swift" },
    frequent:  { group: "bus",   w: 2.35, tier: 1, prio: 6,  inner: "glass" },
    local:     { group: "bus",   w: 1.9,  tier: 2, prio: 7,  inner: "glass" },
    peak:      { group: "bus",   w: 1.85, tier: 2, prio: 8,  dash: true },
    shuttle:   { group: "bus",   w: 1.7,  tier: 2, prio: 9,  inner: "glass" },
    dart:      { group: "bus",   w: 1.7,  tier: 2, prio: 10, dash: true },
    watertaxi: { group: "water", w: 1.9,  tier: 0, prio: 11, dash: true },
    ferry:     { group: "water", w: 1.9,  tier: 0, prio: 12, dash: true },
    // Washington State Ferries and Kitsap fast ferries share the WSF green palette
    wsf:       { group: "water", w: 1.9,  tier: 0, prio: 12, dash: true, base: "ferry" },
  };
  const VKEY = (cat) => (cat === "amtrak" ? "sounder" : cat); // Amtrak shares Sounder's tracks and line
  // a route's line on the map: its service type, except that each Link line and each Swift line
  // has its own color
  const SWIFT_CODE = { Orange: "OR", Blue: "BL", Green: "GN" };
  const swiftCode = (r) => SWIFT_CODE[String(r.label || r.short || "").replace(/^Swift\s+/i, "")] || "";
  const dkey = (r) => (r.cat === "link" ? (r.label === "1" ? "link1" : r.label === "T" ? "linkT" : "link2")
    : r.cat === "swift" && swiftCode(r) ? "swift" + swiftCode(r) : r.cat === "ferry" && r.agencyShort === "WSF" ? "wsf" : VKEY(r.cat));
  const isRailRoute = (r) => !!(r && (CAT[dkey(r)]?.group === "rail" || r.cat === "link" || r.cat === "sounder" || r.cat === "amtrak" || r.cat === "streetcar" || r.cat === "monorail"));
  const CAT_NAME = {
    link: "Link light rail", sounder: "Sounder train", amtrak: "Amtrak Cascades", streetcar: "Streetcar",
    monorail: "Monorail", rapidride: "RapidRide", swift: "Swift", frequent: "Frequent bus",
    local: "All-day bus", peak: "Rush hour & limited", shuttle: "Link shuttle bus",
    dart: "Dial-a-Ride (DART)", watertaxi: "Water Taxi", ferry: "Ferry",
  };
  const LINE = {
    light: {
      link: "#173d7a", link1: "#28813f", link2: "#007cad", linkT: "#f18b21", sounder: "#4b5563", streetcar: "#d95a00", monorail: "#8a8f98", rapidride: "#c8102e",
      swift: "#c8102e", swiftOR: "#d65d39", swiftBL: "#2c68f6", swiftGN: "#4ca830", frequent: "#1d4ed8", local: "#3668c2", peak: "#1b5bb0", shuttle: "#3668c2",
      dart: "#b83280", watertaxi: "#0d768a", ferry: "#007b5f", wsf: "#007b5f",
      soundtransit: "#173d7a",
    },
    dark: {
      link: "#86a8f2", link1: "#3fa35a", link2: "#1f9bd1", linkT: "#f18b21", sounder: "#a3acb9", streetcar: "#ff8c1a", monorail: "#b5bac2", rapidride: "#ff5468",
      swift: "#ff5468", swiftOR: "#f07650", swiftBL: "#5b8dff", swiftGN: "#50b234", frequent: "#3b82f6", local: "#93c5fd", peak: "#70a6f2", shuttle: "#93c5fd",
      dart: "#f472b6", watertaxi: "#2bb0c9", ferry: "#26a880", wsf: "#26a880",
      soundtransit: "#86a8f2",
    },
  };
  const FLEX = { light: "#8a3cc0", dark: "#c47ef0" }; // Metro Flex zones

  const LAYER_GROUPS = [
    { title: "Trains", items: [
      { key: "link", cats: ["link"], name: "Link light rail", desc: "1 Line, 2 Line and Tacoma's T Line", on: true },
      { key: "rail", cats: ["sounder", "amtrak"], name: "Sounder & Amtrak", desc: "From King Street Station", on: true },
      { key: "streetcar", cats: ["streetcar"], name: "Streetcar", desc: "South Lake Union and First Hill", on: true },
      { key: "monorail", cats: ["monorail"], name: "Monorail", desc: "Westlake Center to Seattle Center", on: true },
    ] },
    { title: "Buses", items: [
      { key: "rapid", cats: ["rapidride", "swift"], name: "RapidRide & Swift", desc: "Limited stops, every 10 min or better", on: true },
      { key: "frequent", cats: ["frequent"], name: "Frequent", desc: "Every 15 min or better, midday", on: true },
      { key: "local", cats: ["local"], name: "All day", desc: "Every 20 to 60 min", on: true },
      { key: "peak", cats: ["peak", "shuttle"], name: "Rush hour & limited", desc: "Commute, school and part-day trips", on: false },
    ] },
    { title: "On the water", items: [
      { key: "water", cats: ["watertaxi", "ferry"], name: "Water Taxi & ferries", desc: "King County, WSF and Kitsap", on: true },
    ] },
    { title: "Trails", items: [
      { key: "trails", cats: [], name: "Bike network & trails", desc: "Seattle's bike map, county trails and OpenStreetMap", on: true, area: "trails" },
    ] },
    { title: "On demand", items: [
      { key: "dart", cats: ["dart"], name: "Dial-a-Ride (DART)", desc: "Can leave its route to pick you up", on: true, area: "dart" },
      { key: "flex", cats: [], name: "Metro Flex zones", desc: "Book a ride inside the zone", on: true, area: "flex" },
      { key: "access", cats: [], name: "Access paratransit", desc: "About ¾ mile around all-day routes", on: false, area: "access" },
    ] },
    { title: "Map", items: [
      { key: "live", cats: [], name: "Vehicles", desc: "Buses, trains and ferries on the move", on: true, area: "live" },
      { key: "stops", cats: [], name: "Bus stops", desc: "Appear as you zoom in", on: true, area: "stops" },
      { key: "pois", cats: [], name: "Points of interest", desc: "Colleges, hospitals, stadiums & sights", on: true, area: "pois" },
    ] },
  ];
  const LAYERS = LAYER_GROUPS.flatMap((g) => g.items);
  // Display settings (bottom of the Layers page), remembered per viewer.
  //   busDetail  when bus lines appear as you zoom out: frequent buses from the 2nd zoom, all-day from the 3rd
  //   tags       how many route-number tags: gap between repeats, spacing along long streets, and the zoom
  //              where bus tags start
  //   thickness  line width multiplier
  const SETTINGS_DEFAULT = { busDetail: "normal", tags: "normal", thickness: "normal" };
  const BUS_TIERS = { less: [0, 10.0, 11.5], normal: [0, 0, 9.2], more: [0, 0, 0] };
  // gap: same tag repeating; every: spacing along long streets; any: between any two tags (px,
  // grows when zoomed out, see tagSpacing); busZ: zoom where bus tags start
  const TAG_DENSITY = { fewer: { gap: 840, every: 1800, any: 140, busZ: 11.5 }, normal: { gap: 560, every: 1200, any: 88, busZ: 9.7 },
    more: { gap: 360, every: 760, any: 52, busZ: 9.2 } };
  const tagSpacing = (td, z) => ({ ...td, any: td.any * (z < 11 ? 1.25 : 1) });
  const THICK = { thin: 0.8, normal: 1, bold: 1.25 };
  const settings = { ...SETTINGS_DEFAULT };
  {
    const saved = store.get("settings", {}) || {};
    if (BUS_TIERS[saved.busDetail]) settings.busDetail = saved.busDetail;
    if (TAG_DENSITY[saved.tags]) settings.tags = saved.tags;
    if (THICK[saved.thickness]) settings.thickness = saved.thickness;
  }
  const GAP = 0; // lines sharing a street touch, as one ribbon (the white outline goes around the bundle)

  // Line unit (px) by zoom, and the widest a set of side-by-side corridors may get (px).
  const UNIT = [[9, 0.8], [10, 0.92], [11, 1.08], [12, 1.3], [13, 1.6], [14, 2.0], [15, 2.4], [16, 2.8], [17, 3.2], [18, 3.6], [19, 4.0]];
  const CAP_PX = [[9, 8], [10, 9], [11, 12], [12, 15], [13, 19], [14, 25], [15, 32], [16, 42], [17, 54], [18, 70], [19, 90]];
  const interp = (tbl, z) => {
    if (z <= tbl[0][0]) return tbl[0][1];
    for (let i = 1; i < tbl.length; i++) {
      if (z <= tbl[i][0]) { const [z0, v0] = tbl[i - 1], [z1, v1] = tbl[i]; return v0 + (v1 - v0) * (z - z0) / (z1 - z0); }
    }
    return tbl[tbl.length - 1][1];
  };

  // Local flat coordinates in meters around Seattle, shared with the geometry engine (web/geom.js)
  const { LAT0, LON0, KX, KY, MPP0, toM, cumLen } = KCTMGeom;
  // line units (feature property) -> pixels (times k). Each feature carries zu, the pixels per
  // unit at zoom 0 of the layout it came from, so its width grows and shrinks exactly with its
  // lanes' spacing until the next layout (which follows the zoom closely) replaces it: lines
  // that touch keep touching while you zoom.
  const px = (prop, k = 1) => ["interpolate", ["exponential", 2], ["zoom"],
    0, ["*", ["get", prop], ["get", "zu"], k], 24, ["*", ["get", prop], ["get", "zu"], k * 2 ** 24]];

  // ---------------------------------------------------------------- base map palette
  const BASE = {
    light: {
      land: "#f2f2ef", water: "#a9d3f2", waterLine: "#8fc3ea", waterLabel: "#3c78b4", park: "#d6ebc6", wood: "#dcedcf",
      civic: "#ece7f1", industrial: "#ebe9e6", minor: "#ffffff", minorCase: "#e1e0dc", major: "#ffffff",
      majorCase: "#d5d3cf", motorway: "#f7f7f5", motorwayCase: "#c9c8c4", rail: "#cfcfcb", runway: "#e1e1dd",
      label: "#6e6e73", halo: "#f2f2ef", place: "#3a3a3c", mask: "#f2f2ef",
      stationFill: "#ffffff", stationStroke: "#3a3a3c", stopFill: "#ffffff", stopStroke: "#8e8e93",
      casing: "#f8f8f6", shadow: "rgba(20, 28, 48, 0.24)", shine: "#ffffff", dot: "#ffffff", stripe: 1,
    },
    dark: {
      land: "#1c1c1e", water: "#0f2a44", waterLine: "#16395a", waterLabel: "#7aa7d1", park: "#1c3122", wood: "#1d2f22",
      civic: "#24232a", industrial: "#222224", minor: "#2c2c2e", minorCase: "#232325", major: "#3a3a3c",
      majorCase: "#2a2a2c", motorway: "#48484a", motorwayCase: "#2e2e30", rail: "#3a3a3c", runway: "#2a2a2c",
      label: "#98989d", halo: "#1c1c1e", place: "#e5e5ea", mask: "#1c1c1e",
      stationFill: "#1c1c1e", stationStroke: "#e5e5ea", stopFill: "#1c1c1e", stopStroke: "#98989d",
      casing: "#1c1c1e", shadow: "rgba(0, 0, 0, 0.55)", shine: "#ffffff",
      // the dark map's line colours are light, so white marks on them wash out (Dec 26: the streetcar
      // and RapidRide): their dots are dark, and the streetcar and monorail have no centre stripe
      dot: "#1c1c1e", stripe: 0,
    },
  };

  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  // Apply saved theme before initial `theme` and map boot, otherwise CSS turns dark while JS/map stay light.
  const savedInitTheme = store.get("theme", "");
  if ((savedInitTheme === "dark" || savedInitTheme === "light") && !document.documentElement.getAttribute("data-theme")) {
    document.documentElement.setAttribute("data-theme", savedInitTheme);
  }
  const themeName = () => {
    const t = document.documentElement.getAttribute("data-theme");
    return t ? (t === "dark" ? "dark" : "light") : (mq.matches ? "dark" : "light");
  };

  // ---------------------------------------------------------------- state
  let ROUTES = [], RBY = {}, NET = null, STOPS = null, AREAS = null, BIKES = null, META = null, STOPNAMES = {};
  let LINES = [], LINEIDX = {};
  let stopIndex = {};
  let map, theme = themeName();
  document.documentElement.setAttribute("data-dark", theme === "dark" ? "1" : "0");
  const enabled = new Set();
  const savedLayers = store.get("layers4", null) || store.get("layers3", null) || store.get("layers2", null);
  LAYERS.forEach((l) => {
    if (savedLayers ? (savedLayers.includes(l.key) || (l.key === "trails" && !store.get("layers3", null) && !store.get("layers4", null)) || (l.key === "pois" && !store.get("layers4", null))) : l.on) enabled.add(l.key);
  });
  let selected = null;
  let placeMarker = null;

  const enabledCat = (cat) => LAYERS.some((l) => l.cats.includes(cat) && enabled.has(l.key));

  let specialFilter = null; // null | "nightowl" | "snow"
  // Night Owl: routes with a trip actually running between midnight and 5 AM, from the timetable (a trip
  // that started the evening before counts, and so does one that starts after midnight). Until the
  // timetable has loaded, the route table's late-night departures stand in.
  let NIGHT = null;  // route id -> trips in the midnight-5 AM window on the busiest day
  const NIGHT_END = 5 * 3600, NIGHT_MIN = 20 * 60, ALL_NIGHT_TRIPS = 6;
  function buildNightIndex() {
    NIGHT = new Map();
    if (!SCHED) return;
    const ids = (pi) => { const r = ROUTES[SCHED.patterns[pi].r]; return r && r.id; };
    const best = (id, n) => { if (n > (NIGHT.get(id) || 0)) NIGHT.set(id, n); };
    for (const key of ["weekday", "saturday", "sunday"]) {
      const early = new Map(), over = new Map();
      for (const [pi, s0, du] of SCHED.days[key] || []) {
        const id = ids(pi);
        if (!id) continue;
        // at least 20 minutes of the trip inside the window (a first bus leaving at 4:50 is the morning, not the night)
        if (Math.min(s0 + du, NIGHT_END) - Math.max(s0, 0) >= NIGHT_MIN) early.set(id, (early.get(id) || 0) + 1);
        if (Math.min(s0 + du, 86400 + NIGHT_END) - Math.max(s0, 86400) >= NIGHT_MIN) over.set(id, (over.get(id) || 0) + 1);
      }
      for (const [id, n] of early) best(id, n);
      for (const [id, n] of over) best(id, n);
    }
  }
  const nightTrips = (r) => (NIGHT ? NIGHT.get(r.id) || 0 : 0);
  const isNightOwl = (r) => !!r && (NIGHT
    ? NIGHT.has(r.id)
    : (r.sched?.weekday?.late_n >= 3 && r.cat !== "peak") || (r.sched?.weekday?.span_h >= 21.5));

  const SNOW_IDS = new Set([
    "sound-transit-1-line", "sound-transit-2-line", "sound-transit-t-line",
    "metro-a-line", "metro-b-line", "metro-c-line", "metro-d-line", "metro-e-line", "metro-f-line", "metro-g-line", "metro-h-line",
    "metro-1", "metro-2", "metro-3", "metro-4", "metro-7", "metro-8", "metro-10", "metro-11", "metro-12", "metro-14",
    "metro-21", "metro-24", "metro-27", "metro-28", "metro-31", "metro-32", "metro-33", "metro-36", "metro-40",
    "metro-44", "metro-48", "metro-49", "metro-60", "metro-62", "metro-65", "metro-67", "metro-70",
    "metro-101", "metro-106", "metro-124", "metro-131", "metro-132", "metro-150", "metro-160", "metro-165",
    "metro-181", "metro-182", "metro-187", "metro-255", "metro-271", "metro-345", "metro-348", "metro-372",
    "sound-transit-512", "sound-transit-522", "sound-transit-545", "sound-transit-550", "sound-transit-554",
    "ct-swift-blue", "ct-swift-green", "ct-swift-orange"
  ]);
  const isSnowRoute = (r) => !!(r && (SNOW_IDS.has(r.id) || r.cat === "link" || r.cat === "rapidride"));
  // ---- snow routing. When it snows Metro moves routes onto snow routes and says so in its alerts
  // ("Route 11 is operating on its snow route", "all service via designated snow routes"). Where each
  // one goes is King County's "Adverse Weather Reroutes" layer, which a browser may read. Routes the
  // alerts put on snow routing get that path drawn dashed over the map; until then the county is not asked.
  const SNOW_GEO = "https://services.arcgis.com/Ej0PsM5Aw677QF1W/arcgis/rest/services/TRANSIT_REROUTES_LINE_646/FeatureServer/0/query?where=1%3D1&outFields=RTE_NUM,STATUS,SHUTTLE_RTE&outSR=4326&geometryPrecision=5&f=geojson";
  const SNOW_PAGE = "https://kingcounty.gov/en/dept/metro/routes-and-service/snow-routes";
  // whose snow route maps to point to, by the feed a notice came from
  const SNOW_MAPS = { 1: { name: "Metro", url: SNOW_PAGE }, 29: { name: "Community Transit", url: "https://www.communitytransit.org/snow" } };
  // Community Transit draws each route's snow map as a picture (red: not served), so the route links to it
  const ctSnowMap = (r) => `https://www.communitytransit.org/docs/default-source/mappdfs/snowmaps/map${r.id.startsWith("ct-swift-") ? "Swift" : ""}${encodeURIComponent(r.label || r.short)}_snow.png`;
  // Metro's own page for a route has its printed map, snow route included; "" for a route without one
  const metroMapPage = (r) => {
    const m = /^metro-(\d{1,3}|[a-h]-line)$/.exec(r.id);
    return m ? `https://kingcounty.gov/en/dept/metro/routes-and-service/schedules-and-maps/${/^\d/.test(m[1]) ? m[1].padStart(3, "0") : m[1]}.html#route-map` : "";
  };
  const snow = { routes: new Set(), by: new Map(), all: false, esn: false, hidden: false, paths: null, loading: false, failed: 0, told: false, esnShown: false, key: "false|false|", drawKey: "", drawn: [] };
  const snowOn = () => snow.all || snow.esn || snow.routes.size > 0;
  // What a notice says about snow routing right now. Advice before winter, road conditions, a return
  // to normal and plans for a later day don't count.
  function snowSays(text) {
    const out = { route: false, esn: false };
    for (const s of String(text || "").split(/[.!?;\n]+/)) {
      const route = /\bsnow[\s-]+(re-?)?rout(e|es|ed|ing)?\b/i.exec(s);
      const esn = /\bemergency snow network\b|\bESN\b/i.exec(s);
      const hit = route || esn;
      if (!hit) continue;
      const before = s.slice(0, hit.index), after = s.slice(hit.index + hit[0].length);
      if (/\b(if|may|might|could|would|should|learn|check|review|prepare|sign up|plan ahead|know your|find your)\b/i.test(before)) continue;
      if (/^\s*(may|might|could)\b/i.test(after)) continue;
      // "there are no snow routes in effect", "is not on its snow route", "the ESN is not active"
      if (/\b(no|not( currently| yet)?( on| in| using| (operating|running|following)( on)?)?( an?| any| its| their| the)?)\s*$/i.test(before) || /^[^,]{0,20}\b(is|are) (not|no longer|inactive)\b/i.test(after)) continue;
      if (/no longer|\b(returned|returning|returns|resumed|resumes|resuming|back)\b.{0,30}\b(regular|normal)\b/i.test(s)) continue;
      if (/\bwill (operate|run|use|shift|switch|move|activate|begin|be)\b.*\b(tomorrow|on (mon|tues|wednes|thurs|fri|satur|sun)day|starting|beginning)\b|\b(tomorrow|on (mon|tues|wednes|thurs|fri|satur|sun)day)\b.*\bwill\b/i.test(s)) continue;
      if (route) out.route = true;
      if (esn && /\b(in effect|activated|active|operating|running|in place|implemented|is on)\b/i.test(s)) out.esn = true;
    }
    return out;
  }
  const routeMatchesFilter = (r) => (!specialFilter ? true
    : specialFilter === "favs" ? isFav("route", r.id)
    : specialFilter === "nightowl" ? isNightOwl(r)
    : specialFilter === "snow" ? isSnowRoute(r)
    : true);
  const isSoundTransit = (r) => !!(r && (r.agency === "Sound Transit" || r.agencyShort === "Sound Transit" || r.agencyShort === "ST" || (r.id && r.id.startsWith("sound-transit-"))));
  const isEveryday = (r) => {
    if (!r || !r.sched) return false;
    if (r.cat === "peak") return false;
    const w = r.sched.weekday, sa = r.sched.saturday, su = r.sched.sunday;
    return !!(w && sa && su && (sa.mid_n > 0 || sa.trips > 5) && (su.mid_n > 0 || su.trips > 5));
  };
  // The days a route runs, short for a pill and in full for the timetable; null when its timetable has no
  // day of service (school routes in a break), which says nothing about the days it does run.
  const runDays = (r) => {
    if (isEveryday(r)) return { pill: "7 days · Every day", full: "Runs every day (7 days/wk)" };
    const on = (d) => (r?.sched?.[d]?.trips || 0) > 0;
    const wk = on("weekday"), sa = on("saturday"), su = on("sunday");
    if (wk && sa && su) return { pill: "7 days · Part-time", full: "Runs every day · Few trips on some days" };
    if (wk && sa) return { pill: "Mon–Sat · Part-time", full: "Runs Mon–Sat · No Sunday" };
    if (wk && su) return { pill: "No Saturday · Part-time", full: "Runs Sun–Fri · No Saturday" };
    if (wk) return { pill: "Mon–Fri only · Part-time", full: "Part-time (Mon–Fri only · No weekends)" };
    if (sa && su) return { pill: "Weekends only", full: "Runs weekends only" };
    if (sa) return { pill: "Saturday only", full: "Runs Saturdays only" };
    if (su) return { pill: "Sunday only", full: "Runs Sundays only" };
    return null;
  };
  // is the notice in force this moment? (an advance notice is kept a little before its start so it can be
  // shown, but nothing is styled as suspended until it begins)
  const alertActive = (a, nowSec = Date.now() / 1000) => {
    const ps = a && a.periods && a.periods.length ? a.periods : null;
    if (ps) return ps.some(([s, e]) => (!s || s <= nowSec) && (!e || e >= nowSec));
    return !a || ((!a.start || a.start <= nowSec) && (!a.end || a.end >= nowSec));
  };
  // the whole route is out: a notice about the route as a whole that takes all of it away, in force now,
  // and no bus of it reporting a position (a cancelled trip, a moved stop or a detour never strikes it out)
  const liveOnRoute = (r) => { try { return live.current ? live.current.filter((v) => v.r && v.r.id === r.id && !v.est).length : 0; } catch (e) { return 0; } };
  const takesRouteOut = (a, r) => (a.scope ? a.scope.kind === "route" : a.level === 2) && (!a.wholeRoutes || a.wholeRoutes.has(r.id));
  const isRouteSuspended = (r, running) => {
    if (!r || !alerts || !alerts.byRoute) return false;
    const list = routeAlerts(r.id);
    if (!list.length) return false;
    const out = list.some((a) => alertActive(a) && takesRouteOut(a, r));
    return out && (running == null ? liveOnRoute(r) : running) === 0;
  };
  const stopIdsOf = (s) => (s ? [s.id, s.key, ...(s.stops || [])].filter(Boolean) : []);
  // "closed" (no bus stops there), "moved" (buses stop somewhere nearby) or "" for a stop, from the
  // notices in force that name it. Only a notice that takes stops away can close one: a trip that leaves
  // from it, its elevator or its car park leave it as it is (Dec 23: an elevator out of service at SR 520
  // & Evergreen Point hid every departure of six routes behind "Stop temporarily closed").
  // A detour, or "Route 62 will no longer serve stop #1530", takes away only the routes it names, so the
  // stop is closed only when those are all it has, in one notice or in several together.
  const stopNoticeState = (ids, routes) => {
    if (!alerts || !alerts.byStop) return "";
    let state = "";
    const gone = new Set();
    for (const id of ids) {
      for (const a of alerts.byStop.get(id) || []) {
        if (!alertActive(a)) continue;
        const k = a.scope ? a.scope.kind : null;
        if (k === "moved") { state = state || "moved"; continue; }
        if (k !== "stops" && k !== "detour") continue;
        const title = a.title || "";
        const itself = k === "stops" && !/\bRoutes?\s+\d/i.test(title.split(/\bstops?\b/i)[0]);
        if (itself) return "closed";
        for (const x of a.pairs?.get(id) || a.routes || []) gone.add(x);
        if (routes?.length && routes.every((x) => gone.has(x))) return "closed";
      }
    }
    return state;
  };
  const stopState = (stopId) => {
    if (!stopId) return "";
    const s = typeof stopId === "object" ? stopId : (typeof stopIndex !== "undefined" ? stopIndex[stopId] : null);
    const own = stopNoticeState(s ? [s.id, s.key].filter(Boolean) : [stopId], s?.routes);
    if (own === "closed" || !s?.stops?.length) return own;
    // A platform ID can resolve to its station record. Check only that platform in this case.
    if (s.stops.includes(stopId)) return stopNoticeState([stopId], s.routes) || own;
    const states = s.stops.map((id) => stopNoticeState([id], s.routes));
    if (states.every((state) => state === "closed")) return "closed";
    return own || (states.includes("moved") ? "moved" : "");
  };
  const stopIsSuspended = (stopId) => stopState(stopId) === "closed";
  const stopIsMoved = (stopId) => stopState(stopId) === "moved";
  const closedPlatformsOf = (s) => new Set((s?.stops || []).filter((id) => stopNoticeState([id], s.routes) === "closed"));
  const keyColor = (key, th = theme) => LINE[th][key] || LINE[th].local;
  const tagColor = (r, th = theme) => {
    if (!r) return LINE[th].local;
    if (r.cat === "link") return r.label === "1" ? LINE[th].link1 : r.label === "T" ? LINE[th].linkT : r.label === "2" ? LINE[th].link2 : LINE[th].link;
    if (r.cat === "sounder") return LINE[th].sounder;
    if (isSoundTransit(r)) return LINE[th].soundtransit || LINE[th].link;
    return LINE[th][dkey(r)] || LINE[th].local;
  };
  const lum = (hex) => { const n = parseInt(hex.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  // "1 stop", "2 stops": every count in a sentence goes through this
  const nWord = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const tagText = (r, th = theme) => (r && r.cat === "link" && r.label === "T" ? "#231f20" : r && r.cat === "streetcar" && th === "light" ? "#ffffff" : lum(tagColor(r, th)) > 0.206 ? "#1d1d1f" : "#ffffff");
  // The Seattle Streetcar's tag is a round badge with a streetcar drawn in it (Nicholas, Dec 12: its
  // "SLU" and "FH" made a circle too big); the line's name sits beside it, as for Link's 1 and 2.
  const isRound = (r) => !!r && (r.cat === "link" || r.cat === "streetcar");
  const isIconTag = (r) => !!r && r.cat === "streetcar";
  // the streetcar seen from the front (body with its window and two lamps cut out, and the rail under it)
  const CAR_PATH = "M8.2 2h7.6a3.7 3.7 0 0 1 3.7 3.7v9.1a3.7 3.7 0 0 1-3.7 3.7H8.2a3.7 3.7 0 0 1-3.7-3.7V5.7A3.7 3.7 0 0 1 8.2 2ZM8.7 5a1.2 1.2 0 0 0-1.2 1.2v3.9a1.2 1.2 0 0 0 1.2 1.2h6.6a1.2 1.2 0 0 0 1.2-1.2V6.2A1.2 1.2 0 0 0 15.3 5ZM8.9 13.4a1.45 1.45 0 1 0 0 2.9a1.45 1.45 0 1 0 0-2.9ZM15.1 13.4a1.45 1.45 0 1 0 0 2.9a1.45 1.45 0 1 0 0-2.9ZM6.6 19.8h10.8a1.1 1.1 0 0 1 0 2.2H6.6a1.1 1.1 0 0 1 0-2.2Z";
  const carSVG = () => `<svg class="bt-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${CAR_PATH}"/></svg>`;
  const shortLabel = (r) => {
    if (r.cat === "watertaxi") return /Vashon/.test(r.short) ? "Vashon Water Taxi" : "Water Taxi";
    if (r.cat === "ferry") {
      const ends = r.short.split(" – ").filter((e) => !/^(Seattle|Fauntleroy)$/.test(e)).map((e) => e.replace(" Island", ""));
      return ends.join("–") + (r.agencyShort === "WSF" ? "" : " fast ferry");
    }
    if (r.cat === "swift") return /^Swift\b/i.test(r.short) ? r.short : r.label ? `Swift ${r.label}` : "Swift";
    if (r.cat === "amtrak") return "Amtrak";
    if (r.cat === "sounder") return `Sounder ${r.label}`;
    if (r.cat === "shuttle") return "Shuttle";
    if (r.cat === "monorail") return "Monorail";
    if (r.label === "Easy Loop") return "Loop";
    return r.label;
  };
  // what a route's tag says: its short name, except that each Swift line reads OR, BL or GN
  // (its full name, "Swift Blue", sits beside the tag in cards and lists)
  const tagLabel = (r) => (r.cat === "swift" && swiftCode(r)) || shortLabel(r);
  // Every route tag is a solid badge: outlined "part-time" tags read as faded next to solid ones
  // (Nicholas, Nov 27). Whether a route runs every day is in its card and tooltip instead.
  const badgeHTML = (r, size = "") => {
    const everyday = true;
    const color = tagColor(r);
    const textColor = everyday ? tagText(r) : color;
    const partTimeCls = !everyday ? " part-time" : "";
    const roundCls = isRound(r) ? " round" : "";
    const sizeCls = size ? " " + size : "";
    const suspCls = isRouteSuspended(r) ? " suspended" : "";
    const codeCls = r.cat === "swift" && swiftCode(r) ? " code" : "";
    const style = everyday
      ? `background:${color};color:${textColor}`
      : `--badge-c:${color};border-color:${color};color:${color}`;
    return `<span class="badge${roundCls}${sizeCls}${partTimeCls}${suspCls}${codeCls}" style="${style}" aria-hidden="true">${isIconTag(r) ? carSVG() : `<span class="bt">${esc(tagLabel(r))}</span>`}</span>`;
  };
  // Departures in a period in the busier direction, the rule the published headways use (summarize_day in
  // process_gtfs.py). Trips are counted over each hop from one stop to the next, since a stop can serve
  // both ways; a pattern's middle hop stands for it, so a loop both ways run at the end doesn't count twice.
  function periodDepartures(trips, h0, h1) {
    const sub = trips.filter(([, s0]) => s0 >= h0 * 3600 && s0 < h1 * 3600), n = new Map(), hops = new Map();
    for (const [pi] of sub) {
      if (!hops.has(pi)) hops.set(pi, SCHED.patterns[pi].s.slice(1).map((b, i) => `${SCHED.patterns[pi].s[i]}>${b}`));
      for (const h of new Set(hops.get(pi))) n.set(h, (n.get(h) || 0) + 1);
    }
    let most = 0;
    for (const list of hops.values()) {
      const c = list.map((h) => n.get(h)).sort((a, b) => a - b);
      most = Math.max(most, c[c.length >> 1] || 0);
    }
    return most;
  }
  const depTimeSummary = (r, at = pacificNow()) => {
    if (!r) return null;
    const dtBase = (at.date instanceof Date ? at.date : new Date());
    const baseKey = at.special && SCHED?.variants
      ? (SCHED.variants[Number(String(at.day).slice(1))]?.base || (new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" }).format(dtBase) === "Sat" ? "saturday" : new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" }).format(dtBase) === "Sun" ? "sunday" : "weekday"))
      : at.day;
    // a date with its own timetable changes only some routes: the rest run their usual day and say so
    // (Dec 17: one service change made every route's pills read "Special schedule" on a Thursday)
    const ri = LINEIDX[r.id];
    const V = at.special ? SCHED?.variants?.[Number(String(at.day).slice(1))] : null;
    const realKey = !at.special ? baseKey : (() => { const w = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" }).format(dtBase); return w === "Sat" ? "saturday" : w === "Sun" ? "sunday" : "weekday"; })();
    const routeSpecial = !!at.special && (!V || V.base !== realKey || (ri != null && (V.drop.includes(ri) || V.add.some(([pi]) => SCHED.patterns[pi]?.r === ri))));
    const dayName = routeSpecial ? "Special schedule" : baseKey === "saturday" ? "Saturday" : baseKey === "sunday" ? "Sunday" : "Weekday";
    const ended = timetableOver(r, at.ymd);
    if (ended) return { active: false, ended, dayKey: realKey, dayName, trips: 0, mid_n: 0, exact: true };
    if (SCHED?.byPat && SCHED.days?.[at.day]) {
      const trips = (ri != null ? (SCHED.days[at.day] || []).filter(([pi]) => SCHED.patterns[pi]?.r === ri) : []);
      if (!trips.length) return { active: false, dayKey: realKey, dayName, trips: 0, mid: null, mid_n: 0, am: null, am_n: 0, pm: null, pm_n: 0, eve: null, eve_n: 0, first: "", last: "", span_h: 0, exact: true };
      const baseSched = !routeSpecial && r.sched?.[baseKey];
      if (baseSched && (at.prevSpan ?? 86400) === 86400 && (at.nextSpan ?? 86400) === 86400) return { ...baseSched, active: true, dayKey: realKey, dayName, exact: true };
      const starts = trips.map((t) => t[1]).sort((a, b) => a - b);
      const firstS = starts[0], lastS = starts[starts.length - 1];
      const first = CLOCK.format(new Date(dtBase.getTime() + (firstS - at.secs) * 1000));
      const last = CLOCK.format(new Date(dtBase.getTime() + (lastS - at.secs) * 1000));
      if (baseSched) return { ...baseSched, active: true, dayKey: realKey, dayName, exact: true, first, last };
      const winHeadway = (h0, h1) => {
        const c = periodDepartures(trips, h0, h1);
        return [c ? Math.round((h1 - h0) * 60 / c) : null, c];
      };
      const [am, am_n] = winHeadway(6, 9);
      const [mid, mid_n] = winHeadway(9, 15);
      const [pm, pm_n] = winHeadway(15, 18);
      const [eve, eve_n] = winHeadway(18, 22);
      return {
        active: true, dayKey: realKey, dayName, trips: starts.length,
        am, am_n, mid, mid_n, pm, pm_n, eve, eve_n, first, last,
        span_h: (lastS - firstS) / 3600, exact: true,
      };
    }
    const s = r.sched?.[baseKey];
    if (!s) return { active: false, dayKey: realKey, dayName, trips: 0, exact: false };
    return { ...s, active: true, dayKey: realKey, dayName, exact: !routeSpecial };
  };
  // The last date of a route's published timetable, once `ymd` (today unless said) is past it: there
  // is nothing to show until the agency publishes the next one. routes.json "ends" marks a route
  // whose feed has run out; schedule.json "ends" the agencies whose feed is going to.
  function timetableOver(r, ymd) {
    const last = r && (r.ends || SCHED?.ends?.[r.id.split("-")[0]]);
    return last && (ymd || pacificNow().ymd) > last ? last : null;
  }
  // every route calling at these stops is past its timetable: the last of those dates
  function stopTimetableOver(stopIds) {
    const rs = stopIds.flatMap((id) => stopIndex[id]?.routes || []).map((id) => RBY[id]).filter(Boolean);
    const last = rs.map((r) => timetableOver(r));
    return rs.length && last.every(Boolean) ? last.sort()[last.length - 1] : null;
  }
  function noTimetableText(last) {
    const day = new Date(Date.UTC(+last.slice(0, 4), +last.slice(4, 6) - 1, +last.slice(6)));
    return `No timetable published after ${day.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })}`;
  }
  const freqText = (r, at = pacificNow()) => {
    const s = depTimeSummary(r, at);
    if (s?.ended) return "No timetable";
    if (!s || !s.active) return s ? `No ${s.dayName.toLowerCase()} service` : "Schedule";
    if (s.mid_n >= 3 && s.mid) return `${s.mid} min`;
    if (s.eve_n >= 3 && s.eve) return `${s.eve} min`;
    if (s.am_n || s.pm_n) return "Rush hour";
    return nWord(s.trips, "trip");
  };
  const routeTitle = (r) => {
    if (r.cat === "rapidride") return `RapidRide ${r.label} Line`;
    if (r.cat === "link") return `${r.label} Line`;
    if (r.cat === "sounder") return `Sounder ${r.label} Line`;
    if (r.cat === "ferry" || r.cat === "watertaxi") return r.short.replace(/^Water Taxi: /, "");
    if (/^\d/.test(r.short)) return `Route ${r.short}`;
    return r.short;
  };
  const tagOrder = (a, b) => (CAT[dkey(a)].prio - CAT[dkey(b)].prio) || (a._rank - b._rank);

  // ---------------------------------------------------------------- bundled tile archives
  let MANIFEST = null;
  const archives = new Map();
  function b64ToBytes(s) {
    s = s.trim();
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
    const bin = atob(s), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const ARCHIVE_KEEP = 14; // decoded archives kept at once: the newest few, not every one visited
  const TILE_CACHE = "seattle-transit-tiles-v1";
  // An archive's address carries the tile build it belongs to, so a visitor's saved copy of an
  // older build is never read against a newer manifest (and the service worker, which keeps
  // tiles cache-first, picks up a rebuilt base map instead of serving the old one for good).
  const archiveURL = (name) => `tiles/${name}.txt` + (MANIFEST && MANIFEST.version ? `?v=${encodeURIComponent(MANIFEST.version)}` : "");
  class TileGap extends Error { constructor(name) { super(`tile-gap: ${name} unavailable`); this.name = "TileGap"; } }
  function loadArchive(name) {
    let hit = archives.get(name);
    if (hit) { archives.delete(name); archives.set(name, hit); return hit; } // most recent last
    const url = archiveURL(name), want = MANIFEST && MANIFEST.archives[name] ? MANIFEST.archives[name].bytes : 0;
    hit = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      // before a service worker controls the page (the first visit), keep the copy ourselves
      const keep = "caches" in window && !(navigator.serviceWorker && navigator.serviceWorker.controller) ? r.clone() : null;
      const txt = await r.text();
      // a cut-off download or a damaged saved copy: drop it rather than read garbage
      if (want && txt.length !== want) {
        if ("caches" in window) caches.open(TILE_CACHE).then((c) => c.delete(url)).catch(() => {});
        throw new Error(`${url}: ${txt.length} of ${want} bytes`);
      }
      if (keep) caches.open(TILE_CACHE).then((c) => c.put(url, keep)).catch(() => {});
      return txt;
    }).then((txt) => {
      const buf = b64ToBytes(txt).buffer;
      const n = new DataView(buf).getUint32(0, true);
      const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
      return { index, buf, base: 4 + n };
    });
    // a failed download is forgotten, so the next request tries again
    hit.catch(() => { if (archives.get(name) === hit) archives.delete(name); });
    archives.set(name, hit);
    while (archives.size > ARCHIVE_KEEP) archives.delete(archives.keys().next().value);
    return hit;
  }
  async function gunzip(bytes) {
    const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(ds).arrayBuffer();
  }
  function registerProtocols() {
    maplibregl.addProtocol("atlas", async (params) => {
      const m = params.url.match(/atlas:\/\/(\d+)\/(\d+)\/(\d+)/);
      if (!m || !MANIFEST) return { data: new ArrayBuffer(0) };
      const [z, x, y] = m.slice(1).map(Number);
      const B = MANIFEST.blocks;
      const name = !B || z < B.fromZoom ? "base" : `d-${(x << (14 - z)) >> B.shift}-${(y << (14 - z)) >> B.shift}`;
      // Where a detail block can't be had (offline and never saved, or outside the detail area),
      // the tile fails on purpose: MapLibre then asks for its parent, down to the base map's
      // zoom 12, and draws that enlarged, instead of a blank square.
      if (!MANIFEST.archives[name]) { if (name === "base") return { data: new ArrayBuffer(0) }; throw new TileGap(name); }
      let a;
      try { a = await loadArchive(name); } catch (e) { if (name === "base") throw e; throw new TileGap(name); }
      const ent = a.index[`${z}/${x}/${y}`];
      if (!ent) return { data: new ArrayBuffer(0) };
      return { data: await gunzip(new Uint8Array(a.buf, a.base + ent[0], ent[1])) };
    });
    const FONTS = { "Noto Sans Regular": "regular", "Noto Sans Bold": "bold", "Noto Sans Italic": "italic" };
    let glyphs = null;
    maplibregl.addProtocol("atlasfont", async (params) => {
      const m = params.url.match(/atlasfont:\/\/([^/]+)\/(\d+-\d+)/);
      const stack = m ? decodeURIComponent(m[1]).split(",")[0].trim() : "";
      const slug = FONTS[stack] || "regular";
      try {
        if (!glyphs) {
          const attempt = glyphs = fetch("fonts/glyphs.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
          attempt.catch(() => { if (glyphs === attempt) glyphs = null; }); // try again next time
        }
        const b64 = (await glyphs)[`${slug}/${m[2]}`];
        if (!b64) return { data: new ArrayBuffer(0) };
        const bytes = b64ToBytes(b64);
        return { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      } catch { return { data: new ArrayBuffer(0) }; }
    });
  }
  async function liveTiles() {
    if (MODE === "bundled") return null;
    // offline: the saved base map at once (not after a 3.5 s wait for OpenFreeMap; and a TileJSON a
    // cache or proxy still answers must not pick live tiles that cannot load)
    if (navigator.onLine === false) return null;
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 3500); // the whole answer, not just its start
    try {
      const r = await fetch("https://tiles.openfreemap.org/planet", { signal: ctl.signal });
      if (!r.ok) return null;
      const tj = await r.json();
      return tj.tiles && tj.tiles.length ? tj : null;
    } catch { return null; } finally { clearTimeout(t); }
  }

  // ---------------------------------------------------------------- base style
  const F_REG = ["Noto Sans Regular"], F_BOLD = ["Noto Sans Bold"], F_IT = ["Noto Sans Italic"];
  function baseLayers(P) {
    const road = (id, classes, minzoom, widths, color, extra) => ({
      id, type: "line", source: "base", "source-layer": "transportation", minzoom,
      filter: ["all", ["in", ["get", "class"], ["literal", classes]], ["!=", ["get", "brunnel"], "tunnel"], ...(extra ? [extra] : [])],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": color, "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], ...widths] },
    });
    const svc = ["any", ["!=", ["get", "class"], "service"], [">=", ["zoom"], 15]];
    return [
      { id: "land", type: "background", paint: { "background-color": P.land } },
      { id: "wood", type: "fill", source: "base", "source-layer": "landcover", filter: ["in", ["get", "class"], ["literal", ["wood", "grass"]]],
        paint: { "fill-color": P.wood, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 13, 0.85] } },
      { id: "civic", type: "fill", source: "base", "source-layer": "landuse", minzoom: 11,
        filter: ["in", ["get", "class"], ["literal", ["university", "college", "hospital", "school", "stadium", "zoo"]]],
        paint: { "fill-color": P.civic } },
      { id: "industrial", type: "fill", source: "base", "source-layer": "landuse", minzoom: 11,
        filter: ["in", ["get", "class"], ["literal", ["industrial", "railway", "military"]]], paint: { "fill-color": P.industrial } },
      { id: "park", type: "fill", source: "base", "source-layer": "park", paint: { "fill-color": P.park } },
      { id: "cemetery", type: "fill", source: "base", "source-layer": "landuse", filter: ["==", ["get", "class"], "cemetery"], paint: { "fill-color": P.park } },
      { id: "water", type: "fill", source: "base", "source-layer": "water", filter: ["!=", ["get", "brunnel"], "tunnel"], paint: { "fill-color": P.water } },
      // Tile data contains a few unnamed hydrographic traces across open lake
      // water. They look like broken ship routes, so only draw named waterways.
      { id: "waterway", type: "line", source: "base", "source-layer": "waterway", minzoom: 11, filter: ["has", "name"],
        paint: { "line-color": P.waterLine, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 0.5, 16, 2.5] } },
      { id: "runway", type: "line", source: "base", "source-layer": "aeroway", filter: ["==", ["get", "class"], "runway"],
        paint: { "line-color": P.runway, "line-width": ["interpolate", ["exponential", 1.8], ["zoom"], 10, 2, 16, 40] } },
      road("road-minor-case", ["minor", "service"], 13.5, [13.5, 1.6, 16, 7, 18, 20], P.minorCase, svc),
      road("road-major-case", ["primary", "secondary", "tertiary", "trunk"], 10, [10, 1.2, 13, 2.6, 16, 11, 18, 28], P.majorCase),
      road("road-motorway-case", ["motorway"], 8, [8, 1, 12, 2.4, 16, 12, 18, 30], P.motorwayCase),
      road("road-minor", ["minor", "service"], 13.5, [13.5, 0.8, 16, 5.2, 18, 17], P.minor, svc),
      road("road-major", ["primary", "secondary", "tertiary", "trunk"], 10, [10, 0.6, 13, 1.6, 16, 8.5, 18, 24], P.major),
      road("road-motorway", ["motorway"], 8, [8, 0.6, 12, 1.4, 16, 9, 18, 25], P.motorway),
      { id: "railway", type: "line", source: "base", "source-layer": "transportation", minzoom: 12,
        filter: ["all", ["==", ["get", "class"], "rail"], ["!=", ["get", "brunnel"], "tunnel"]],
        paint: { "line-color": P.rail, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 16, 1.6], "line-dasharray": [3, 2] } },
      { id: "water-name", type: "symbol", source: "base", "source-layer": "water_name",
        layout: { "text-field": ["get", "name"], "text-font": F_IT, "text-size": ["interpolate", ["linear"], ["zoom"], 9, 11, 14, 14],
          "text-letter-spacing": 0.06, "text-max-width": 7 },
        paint: { "text-color": P.waterLabel, "text-halo-color": P.water, "text-halo-width": 1 } },
      { id: "street-name", type: "symbol", source: "base", "source-layer": "transportation_name", minzoom: 13,
        filter: ["all",
          ["!=", ["get", "class"], "ferry"],
          ["any",
            ["in", ["get", "class"], ["literal", ["primary", "secondary", "trunk", "motorway", "tertiary"]]],
            ["all", [">=", ["zoom"], 15], ["in", ["get", "class"], ["literal", ["minor", "service"]]]]
          ]
        ],
        layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": F_REG,
          "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 12.5], "symbol-spacing": 420, "text-padding": 6 },
        paint: { "text-color": P.label, "text-halo-color": P.halo, "text-halo-width": 1.4 } },
      { id: "place-hood", type: "symbol", source: "base", "source-layer": "place", minzoom: 11.5,
        filter: ["in", ["get", "class"], ["literal", ["suburb", "neighbourhood", "quarter"]]],
        layout: { "text-field": ["get", "name"], "text-font": F_BOLD, "text-transform": "uppercase", "text-letter-spacing": 0.1,
          "text-size": ["interpolate", ["linear"], ["zoom"], 11.5, 9.5, 16, 12], "text-max-width": 8, "text-padding": 8 },
        paint: { "text-color": P.label, "text-opacity": 0.7, "text-halo-color": P.halo, "text-halo-width": 1.4 } },
    ];
  }

  // ---------------------------------------------------------------- transit layers
  // Each service group draws, bottom to top: a soft drop shadow, a casing that separates
  // neighboring lines, the colored body, and the center treatment (glass highlight,
  // white rail center, RapidRide dots or railroad ties).
  // Visual hierarchy: rush-hour lines are a touch softer in the overview, so the frequent
  // network, RapidRide and trains read first in busy places like downtown. Focused routes use
  // their full service color below; a commuter route must never remain washed out on hover/tap.
  const LINE_OP = 1;
  const SOFT = {}; // every service type at its full color (was local: 0.95, a slight wash toward the land)
  const mixHex = (a, b, t) => { // a toward b by (1 - t)
    const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16)), pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
    return "#" + pa.map((v, i) => Math.round(v * t + pb[i] * (1 - t)).toString(16).padStart(2, "0")).join("");
  };
  const netColors = (th) => Object.fromEntries(Object.entries(LINE[th]).map(([k, c]) =>
    [k, SOFT[k] && /^#[0-9a-f]{6}$/i.test(c) ? mixHex(c, BASE[th].land, SOFT[k]) : c]));
  const HOVER_SLOTS = ["hover", "hover2"];
  const ROUTE_DASH = [2.5, 3]; // in line widths, matching the ribbon shader
  function transitLayers(P) {
    const L = [];
    const solid = ["==", ["get", "d"], 0], dashed = ["==", ["get", "d"], 1];
    const inner = (id, src, filter, paint, layout = {}) => L.push({ id, type: "line", source: src, filter,
      layout: { "line-join": "round", ...layout }, paint });
    // Street lines (buses, RapidRide, streetcars) are one stack and trains another on top of it,
    // each with its own casing, so a train line running over a street line (Link under 3rd
    // Avenue) stays a clean line of its own.
    for (const stack of [["water", "bus", "rapid"], ["rail"]]) {
      for (const g of stack) {
        if (g === "water") continue;
        L.push({ id: `shadow-${g}`, type: "line", source: "net", filter: ["all", ["==", ["get", "g"], g], [">", ["get", "sh"], 0]], minzoom: 11,
          layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "s"] },
          paint: { "line-color": P.shadow, "line-width": px("sh"), "line-blur": 3, "line-translate": [0, 1.6] } });
      }
      for (const g of stack) {
        if (g === "water") continue;
        L.push({ id: `case-${g}`, type: "line", source: "net", filter: ["==", ["get", "g"], g],
          layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "s"] },
          paint: { "line-color": P.casing, "line-width": px("cm") } });
      }
      for (const g of stack) {
        const f = ["==", ["get", "g"], g];
        L.push({ id: `line-${g}`, type: "line", source: "net", filter: ["all", f, solid],
          layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "s"] },
          paint: { "line-color": ["get", "c"], "line-width": px("wm"), "line-opacity": LINE_OP } });
        L.push({ id: `dash-${g}`, type: "line", source: "net", filter: ["all", f, dashed],
          layout: { "line-join": "round" },
          paint: { "line-color": ["get", "c"], "line-width": px("wm"), "line-dasharray": ROUTE_DASH, "line-opacity": LINE_OP } });
        // Bus lines ("glass") have no center stripe: a white highlight down every line made the
        // whole network look see-through at rest. Lines are drawn at full strength; only a
        // hover or a selection fades the rest of the map.
        inner(`glass-${g}`, "net", ["all", f, ["==", ["get", "h"], 1]],
          { "line-color": P.shine, "line-opacity": 0, "line-width": px("hm") }, { "line-cap": "round" });
        inner(`center-${g}`, "net", ["all", f, ["==", ["get", "h"], 2]],
          { "line-color": P.shine, "line-opacity": g === "rail" ? 0.92 : 0.92 * P.stripe, "line-width": px("hm") }, { "line-cap": "round" });
        inner(`dots-${g}`, "net", ["all", f, ["==", ["get", "h"], 3]],
          { "line-color": P.dot, "line-opacity": 0.95, "line-width": px("hm"), "line-dasharray": [0.2, 2.4] }, { "line-cap": "round" });
        inner(`ties-${g}`, "net", ["all", f, ["==", ["get", "h"], 4]],
          { "line-color": P.casing, "line-width": px("hm"), "line-dasharray": [1.2, 1.6] });
      }
    }
    // hovered line: drawn again, bolder, on top; nothing else changes. Two of them, so one route
    // can fade out while the next one swells in.
    for (const sl of HOVER_SLOTS) {
      L.push({ id: `${sl}-glow`, type: "line", source: sl, layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["get", "c"], "line-width": px("gm", 2.0), "line-opacity": 0, "line-blur": 6 } });
      L.push({ id: `${sl}-case`, type: "line", source: sl, layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": P.casing, "line-width": px("cm", 1.6), "line-opacity": 0 } });
      L.push({ id: `${sl}-line`, type: "line", source: sl, filter: solid, layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["get", "c"], "line-width": px("wm", 1.65), "line-opacity": 0 } });
      inner(`${sl}-dash`, sl, dashed,
        { "line-color": ["get", "c"], "line-width": px("wm", 1.65), "line-dasharray": ROUTE_DASH, "line-opacity": 0 });
    }
    // selected route, drawn again on top
    L.push({ id: "sel-glow", type: "line", source: "sel", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "c"], "line-opacity": 0.28, "line-blur": 4, "line-width": px("gm") } });
    L.push({ id: "sel-case", type: "line", source: "sel", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.casing, "line-width": px("cm") } });
    L.push({ id: "sel-line", type: "line", source: "sel", filter: solid, layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "c"], "line-width": px("wm") } });
    inner("sel-dash", "sel", dashed,
      { "line-color": ["get", "c"], "line-width": px("wm"), "line-dasharray": ROUTE_DASH });
    inner("sel-shine", "sel", ["all", solid, [">", ["get", "hm"], 0]], { "line-color": P.shine, "line-opacity": 0.45, "line-width": px("hm"), "line-blur": 0.6 }, { "line-cap": "round" });
    // one-way arrows: on every one-way stretch when zoomed in, and along the selected route
    const arrowLayer = (id, src, minzoom, spacing, size) => L.push({ id, type: "symbol", source: src, minzoom, filter: ["!=", ["get", "ar"], 0],
      layout: { "symbol-placement": "line", "symbol-spacing": spacing, "icon-image": ["concat", "arr:", ["get", "c"]],
        "icon-rotate": ["case", ["<", ["get", "ar"], 0], 180, 0], "icon-rotation-alignment": "map", "icon-keep-upright": false,
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        "icon-size": size || ["interpolate", ["linear"], ["zoom"], 11, 0.6, 14, 0.8, 17, 1.05] } });
    // One-way stretches (a route that runs on different streets in each direction) always show
    // which way they go once you're zoomed in; the line in focus shows them from further out.
    arrowLayer("arrows", "net", 13.2, ["interpolate", ["linear"], ["zoom"], 13.2, 150, 15, 190, 17, 240],
      ["interpolate", ["linear"], ["zoom"], 13.2, 0.55, 15, 0.72, 17, 0.95]);
    for (const sl of HOVER_SLOTS) arrowLayer(`${sl}-arrows`, sl, 11, ["interpolate", ["linear"], ["zoom"], 11, 90, 15, 120, 17, 170]);
    arrowLayer("sel-arrows", "sel", 10.5, ["interpolate", ["linear"], ["zoom"], 11, 90, 15, 120, 17, 170]);
    // snow paths (where a route goes while Metro has it on snow routing): icy dashes on a dark edge
    const snowW = (a, b, c) => ["interpolate", ["linear"], ["zoom"], 10, a, 13, b, 16, c];
    L.push({ id: "snow-case", type: "line", source: "snow", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": theme === "dark" ? "#eafcff" : "#06394a", "line-width": snowW(4.5, 7, 11) } });
    L.push({ id: "snow-line", type: "line", source: "snow", layout: { "line-join": "round" },
      paint: { "line-color": theme === "dark" ? "#0a6f86" : "#86eaff", "line-width": snowW(2.4, 4, 6.5), "line-dasharray": [1.5, 1.1] } });
    L.push({ id: "snow-label", type: "symbol", source: "snow", minzoom: 12.5,
      layout: { "symbol-placement": "line", "symbol-spacing": 260, "text-field": ["get", "label"], "text-font": F_BOLD, "text-size": 11.5, "text-offset": [0, -1.15] },
      paint: { "text-color": theme === "dark" ? "#c9f6ff" : "#06394a", "text-halo-color": theme === "dark" ? "#06222c" : "#ffffff", "text-halo-width": 2 } });
    // network lines fade smoothly when another line is in focus
    for (const l of L) if (l.source === "net" && l.type === "line") l.paint["line-opacity-transition"] = { duration: 260 };
    return L;
  }
  // The kinds of bike line: SDOT's eight, as its bike map names them, plus multi-use trails and
  // the counties' gravel trails (k as pipeline/clean_bikes.py writes it). Each has its color (light,
  // dark), dashes (in line widths; none is solid), width (in line units, scaled by bikeWidths), the
  // zoom it shows from, and its family: how far it keeps bikes from cars (the key's shares).
  // Colors keep clear of the buses' blues, RapidRide's red and the streetcar's orange.
  const BIKE_FAMS = [
    { f: "sep", name: "Separated from traffic", desc: "A path or lane with something solid between bikes and cars" },
    { f: "paint", name: "Painted lanes", desc: "Space of its own, marked with paint only" },
    { f: "shared", name: "Shared with traffic", desc: "Bikes share the street or lane with cars" },
    { f: "other", name: "Other", desc: "" },
  ];
  const BIKE_KINDS = [
    { k: "trail", fam: "sep", name: "Multi-use trail", c: ["#047857", "#2dd4bf"], w: 1.55,
      desc: "A paved path of its own, away from traffic, shared by people walking, rolling and biking." },
    { k: "pbl", fam: "sep", name: "Protected bike lane", c: ["#4d7c0f", "#a3e635"], w: 1.55,
      desc: "A bike lane kept apart from moving traffic by something solid: posts, curbs, planters, concrete barriers or a row of parked cars." },
    { k: "offst", fam: "sep", name: "Off-street bike path", c: ["#047857", "#2dd4bf"], dash: [1.3, 0.9], w: 1.45,
      desc: "A bike path off the roadway that isn't one of the named trails: at sidewalk level beside the street, on a bridge, or a short connector (SDOT: Off-Street Bicycle Facility)." },
    { k: "buffered", fam: "paint", name: "Buffered bike lane", c: ["#a21caf", "#e879f9"], w: 1.45, min: 9.8,
      desc: "A painted bike lane with a striped buffer between it and traffic or parked cars. Paint only, nothing solid." },
    { k: "lane", fam: "paint", name: "Painted bike lane", c: ["#db2777", "#f472b6"], w: 1.4, min: 9.8,
      desc: "A lane for bikes marked with a painted line and bike symbols, right beside traffic." },
    { k: "climb", fam: "paint", name: "Climbing lane", c: ["#db2777", "#f472b6"], dash: [2.6, 1.3], w: 1.35, min: 9.8,
      desc: "A painted bike lane on the uphill side only, where bikes climb slowly; downhill, bikes ride in the traffic lane." },
    { k: "greenway", fam: "shared", name: "Neighborhood greenway", c: ["#16a34a", "#86efac"], dash: [3, 1.2], w: 1.4, min: 9,
      desc: "A calm residential street made for walking and biking: 20 mph, speed humps, stop signs that favor the route and help crossing busy streets. Bikes share it with a few cars." },
    { k: "sharrow", fam: "shared", name: "Sharrows", pl: "sharrows", c: ["#ca8a04", "#fde047"], dash: [1, 1.1], w: 1.25, min: 11,
      desc: "Shared-lane markings (a bike under two chevrons) painted in the traffic lane: bikes and cars share the lane, with no space of their own." },
    { k: "unknown", fam: "other", name: "Unidentified", pl: "lines with no type recorded", c: ["#64748b", "#94a3b8"], dash: [1.6, 1.4], w: 1.25, min: 11,
      desc: "On SDOT's map with no facility type recorded." },
    { k: "unpaved", fam: "sep", name: "Gravel trail", c: ["#9a3412", "#fb923c"], dash: [2.2, 1.2], w: 1.45,
      desc: "An unpaved regional trail (outside Seattle, from the county's trail data)." },
  ];
  const BIKE_BY = Object.fromEntries(BIKE_KINDS.map((d) => [d.k, d]));
  // "Show only sharrows", not "sharrowss": a kind's plural, written out where adding an s is wrong
  const bikePlural = (d) => d.pl || d.name.toLowerCase() + "s";
  const bikeCol = (k, th = theme) => (BIKE_BY[k] || BIKE_BY.trail).c[th === "dark" ? 1 : 0];
  // the map layer each kind is drawn on, and what each key filter shows (a kind or a family)
  const bikeLayerOf = (k) => "trail-" + k;
  const BIKE_FILTERS = Object.fromEntries([
    ...BIKE_KINDS.map((d) => [d.k, [d.k]]),
    ...BIKE_FAMS.map((F) => ["fam:" + F.f, BIKE_KINDS.filter((d) => d.fam === F.f).map((d) => d.k)]),
  ]);
  // one color per kind of bike line, for the lines that light up (hover and selection)
  const BIKE_COLOR = (th) => ["match", ["get", "k"], ...BIKE_KINDS.flatMap((d) => [d.k, d.c[th === "dark" ? 1 : 0]]), bikeCol("trail", th)];
  function areaLayers(P, th = theme) {
    const acc = th === "dark" ? "#bf9cf5" : "#7b5cc4";
    // (bike lanes are rose, not blue: the bus network already owns every shade of blue, so a blue
    // bike lane vanished into the bus lines sharing its street; sharrows gold, not olive, which sat
    // too close to the gravel trails' brown)
    const trailHalo = th === "dark" ? "#090d16" : "#ffffff";
    const trailText = th === "dark" ? "#5eead4" : "#065f46";
    const trailCase = th === "dark" ? "#041d16" : "#ffffff";
    const L = [
      { id: "mask", type: "fill", source: "mask", paint: { "fill-color": P.mask, "fill-opacity": 0.55 } },
      { id: "access-fill", type: "fill", source: "access", paint: { "fill-color": acc, "fill-opacity": 0.08 } },
      { id: "access-line", type: "line", source: "access", paint: { "line-color": acc, "line-width": 1.4, "line-dasharray": [3, 2], "line-opacity": 0.8 } },
      { id: "dart-fill", type: "fill", source: "dart", paint: { "fill-color": LINE[th].dart, "fill-opacity": 0.1 } },
      { id: "dart-line", type: "line", source: "dart", paint: { "line-color": LINE[th].dart, "line-width": 1.2, "line-dasharray": ROUTE_DASH } },
      { id: "flex-fill", type: "fill", source: "flex", paint: { "fill-color": FLEX[th], "fill-opacity": th === "dark" ? 0.12 : 0.09 } },
      { id: "flex-line", type: "line", source: "flex", paint: { "line-color": FLEX[th], "line-opacity": 0.85,
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1, 13, 2, 16, 2.6] } },
      // Glowing highlight layers for hovered / selected DART service area
      { id: "dart-hl-fill", type: "fill", source: "darthl", paint: { "fill-color": LINE[th].dart, "fill-opacity": th === "dark" ? 0.35 : 0.28 } },
      { id: "dart-hl-casing", type: "line", source: "darthl", paint: { "line-color": "#ffffff", "line-width": 5.0, "line-opacity": 0.95 } },
      { id: "dart-hl-line", type: "line", source: "darthl", paint: { "line-color": LINE[th].dart, "line-width": 3.0, "line-dasharray": ROUTE_DASH, "line-opacity": 1.0 } },
      // The bike network (data/bikes.json, placed by the geometry engine): each line carries its
      // kind (k), route (b) and width in line units (wm, casing cm), sized like the transit lines
      // (px), so a bike lane beside a bus band stays flush with it at every zoom.
      // 1. A white casing under every bike line, as the transit lines have, so a bike line beside a
      //    band reads as its own line
      { id: "trail-case", type: "line", source: "trails", minzoom: 9,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": trailCase, "line-opacity": th === "dark" ? 0.9 : 0.95, "line-width": px("cm") } },
      // 2. One layer per kind (BIKE_KINDS), drawn from the least separated up, so where two kinds
      //    meet the better one is on top
      ...BIKE_KINDS.slice().reverse().map((d) => ({ id: bikeLayerOf(d.k), type: "line", source: "trails", ...(d.min ? { minzoom: d.min } : {}),
        filter: ["==", ["get", "k"], d.k],
        layout: d.dash ? { "line-join": "round" } : { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": d.c[th === "dark" ? 1 : 0], "line-width": px("wm"), "line-opacity": 1, ...(d.dash ? { "line-dasharray": d.dash } : {}) } })),
      // 3. A hovered or chosen bike route, whole: a soft glow, a white casing and a solid line in its
      //    color, wider than the rest (dashes made a lit greenway as hard to follow as an unlit one)
      { id: "bike-hl-glow", type: "line", source: "trails", filter: ["in", ["get", "b"], ["literal", []]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": BIKE_COLOR(th), "line-opacity": th === "dark" ? 0.32 : 0.26, "line-blur": 3, "line-width": px("cm", 3.2) } },
      { id: "bike-hl-case", type: "line", source: "trails", filter: ["in", ["get", "b"], ["literal", []]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": trailCase, "line-width": px("cm", 1.75) } },
      { id: "bike-hl", type: "line", source: "trails", filter: ["in", ["get", "b"], ["literal", []]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": BIKE_COLOR(th), "line-width": px("wm", 1.75) } },
      // 4. Labels along the bike routes
      { id: "trail-labels", type: "symbol", source: "trails", minzoom: 12,
        layout: {
          "symbol-placement": "line", "symbol-spacing": 420,
          "text-field": ["get", "nl"], "text-font": F_REG,
          "text-size": ["interpolate", ["linear"], ["zoom"], 12, 9.5, 14, 10.5, 16, 12],
          "text-padding": 8, "text-optional": true, "text-offset": [0, 0.9],
        },
        paint: {
          "text-color": trailText, "text-halo-color": trailHalo, "text-halo-width": 1.8, "text-opacity": 0.95,
        } },
    ];
    // smooth, not a pop: the bike legend bolds/dims these on hover
    for (const l of L) {
      if (l.source !== "trails" || l.id.startsWith("bike-hl")) continue;
      if (l.type === "line") l.paint["line-width-transition"] = l.paint["line-opacity-transition"] = { duration: 220 };
      else if (l.type === "symbol") l.paint["text-opacity-transition"] = { duration: 220 };
    }
    return L;
  }
  const VEH_SIZE = ["interpolate", ["linear"], ["zoom"], 9, 0.34, 11, 0.44, 12.5, 0.58, 14, 0.78, 15.5, 0.95, 18, 1.08];
  // The route-number label sits to the right of the badge. Its anchor offset is in ems of its
  // own (fixed) text size, so it has to grow with VEH_SIZE's stops too, or the badge outgrows
  // the gap at high zoom and the number crowds into it.
  const VEH_LABEL_OFFX = ["interpolate", ["linear"], ["zoom"], 9, ["literal", [0.69, 0]], 11, ["literal", [0.77, 0]], 12.5, ["literal", [0.9, 0]],
    14, ["literal", [1.07, 0]], 15.5, ["literal", [1.22, 0]], 18, ["literal", [1.33, 0]]];
  // what a vehicle is, for its badge
  const vehKind = (r) => (["link", "sounder", "amtrak"].includes(r.cat) ? "rail" : ["streetcar", "monorail"].includes(r.cat) ? "tram"
    : ["ferry", "watertaxi"].includes(r.cat) ? "boat" : "bus");
  // ---------------------------------------------------------------- places and highway signs
  // So you can find your way: parks, schools and colleges, museums, the zoo, hospitals, stadiums
  // and sights, each with a small symbol, more of them as you zoom in (the most notable first);
  // and the highway numbers, now and then along each freeway, for anyone who isn't from here.
  const POI_KIND = {
    zoo: "zoo", aquarium: "zoo", museum: "museum", art_gallery: "museum", stadium: "stadium", sports_centre: "stadium",
    college: "school", university: "school", school: "school", kindergarten: "school", library: "library",
    hospital: "hospital", park: "park", garden: "park", nature_reserve: "park", attraction: "sight", viewpoint: "sight",
    theatre: "sight", castle: "sight", monument: "sight", town_hall: "civic", courthouse: "civic", ferry_terminal: "ferry",
  };
  const POI_COLOR = { park: "#3f8f43", school: "#a5672a", museum: "#8a4fb5", zoo: "#2f8f6b", hospital: "#d0213b", stadium: "#3c6fb5",
    library: "#7a5a2f", sight: "#c2571a", civic: "#5b6475", ferry: "#007b5f", ferry_terminal: "#007b5f", pr: "#0284c7", transit_center: "#7c3aed", station: "#059669", restaurant: "#c2410c", coffee: "#b45309", market: "#db2777", hotel: "#3b82f6" };
  const POI_COLOR_D = { park: "#7fcf7f", school: "#e0a462", museum: "#c89af0", zoo: "#68d3a6", hospital: "#ff6b7f", stadium: "#7fa9ef",
    library: "#d0ac74", sight: "#f39a5c", civic: "#aab3c4", ferry: "#26a880", ferry_terminal: "#26a880", pr: "#38bdf8", transit_center: "#a78bfa", station: "#34d399", restaurant: "#ea580c", coffee: "#d97706", market: "#f472b6", hotel: "#60a5fa" };
  function poiLayers(P, th = theme) {
    const dark = th === "dark", col = dark ? POI_COLOR_D : POI_COLOR;
    const kind = ["match", ["get", "subclass"], ...Object.entries(POI_KIND).flat(), ["match", ["get", "class"], ...Object.entries(POI_KIND).flat(), ""]];
    const color = ["match", kind, ...Object.entries(col).flat(), P.label];
    // How soon each kind of place shows as you zoom in: landmarks first, then parks and colleges, then
    // schools, libraries and civic buildings. (A POI's own "rank" is only its order within a tile, so
    // it can't say which are important; every tier is its own layer so a zoom needs no expression.)
    const TIERS = [[13, ["zoo", "museum", "stadium", "hospital", "ferry"]], [14, ["park"]], [15, ["school", "library", "civic", "sight"]]];
    const layer = (z, kinds, i) => ({ id: "poi" + z, type: "symbol", source: "base", "source-layer": "poi", minzoom: z,
      filter: ["all", ["has", "name"], ["in", kind, ["literal", kinds]]],
      layout: { "icon-image": ["concat", "poi:", kind, ":", dark ? "d" : "l"], "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.85, 17, 1],
        "text-field": ["get", "name"], "text-font": F_REG, "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10.5, 17, 12],
        "text-anchor": "left", "text-offset": [0.95, 0], "text-max-width": 8, "text-padding": 4, "icon-padding": 3, "text-optional": true },
      paint: { "text-color": color, "text-halo-color": P.halo, "text-halo-width": 1.5, "text-opacity": 0.92 } });
    return [
      ...TIERS.map(([z, kinds], i) => layer(z, kinds, i)).reverse(), // the most notable are placed first
      // highway numbers: Interstate, US and state routes, sparsely
      { id: "shields", type: "symbol", source: "base", "source-layer": "transportation_name", minzoom: 9,
        filter: ["all", ["in", ["get", "network"], ["literal", ["us-interstate", "us-highway", "us-state"]]], ["has", "ref"],
          ["<=", ["length", ["to-string", ["get", "ref"]]], 4]],
        layout: { "symbol-placement": "line", "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 9, 260, 13, 520, 16, 800],
          "icon-image": ["concat", "shield:", ["get", "network"], ":", ["to-string", ["get", "ref"]]], "icon-rotation-alignment": "viewport",
          "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.72, 13, 0.85, 16, 0.95], "icon-padding": 30, "symbol-avoid-edges": true } },
    ];
  }
  // Place glyphs deliberately have no enclosing disc: the transit map already
  // uses circles for stops and live vehicles, while a standalone symbol reads
  // as a landmark at a glance.
  function drawPoiIcon(id) {
    const [, kind, th] = id.split(":");
    const color = (th === "d" ? POI_COLOR_D : POI_COLOR)[kind] || "#777";
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1)), S = Math.round(20 * dpr), c = S / 2, R = 8.6 * dpr;
    const cv = document.createElement("canvas"); cv.width = cv.height = S;
    const x = cv.getContext("2d", { willReadFrequently: true });
    x.save(); x.translate(c, c); x.scale(R * 0.72, R * 0.72); x.fillStyle = color; x.strokeStyle = color; x.lineCap = "round"; x.lineJoin = "round";
    x.shadowColor = th === "d" ? "rgba(0,0,0,.9)" : "rgba(255,255,255,.96)"; x.shadowBlur = 1.8 * dpr;
    const P = (pts) => { x.beginPath(); x.moveTo(pts[0][0], pts[0][1]); for (const q of pts.slice(1)) x.lineTo(q[0], q[1]); x.closePath(); x.fill(); };
    const dot = (a, b, r) => { x.beginPath(); x.arc(a, b, r, 0, Math.PI * 2); x.fill(); };
    if (kind === "park") { P([[0, -0.95], [0.75, 0.25], [-0.75, 0.25]]); x.fillRect(-0.13, 0.2, 0.26, 0.7); }
    else if (kind === "school") { P([[0, -0.75], [1, -0.25], [0, 0.25], [-1, -0.25]]); x.fillRect(-0.55, -0.05, 1.1, 0.55); x.fillRect(0.82, -0.25, 0.14, 0.75); }
    else if (kind === "museum") { P([[0, -0.95], [0.95, -0.4], [-0.95, -0.4]]); for (const a of [-0.65, -0.2, 0.25]) x.fillRect(a, -0.3, 0.38, 0.9); x.fillRect(-0.95, 0.65, 1.9, 0.25); }
    else if (kind === "zoo") { dot(0, 0.35, 0.45); dot(-0.62, -0.2, 0.22); dot(-0.22, -0.62, 0.22); dot(0.22, -0.62, 0.22); dot(0.62, -0.2, 0.22); }
    else if (kind === "hospital") { x.fillRect(-0.22, -0.8, 0.44, 1.6); x.fillRect(-0.8, -0.22, 1.6, 0.44); }
    else if (kind === "stadium") { x.lineWidth = 0.28; x.beginPath(); x.ellipse(0, 0, 0.85, 0.55, 0, 0, Math.PI * 2); x.stroke(); dot(0, 0, 0.22); }
    else if (kind === "library") { x.fillRect(-0.85, -0.65, 0.75, 1.3); x.fillRect(0.1, -0.65, 0.75, 1.3); }
    else if (kind === "ferry" || kind === "ferry_terminal") {
      x.lineWidth = 0.22;
      x.beginPath(); x.moveTo(-0.95, -0.6); x.lineTo(-0.95, 0.7); x.moveTo(0.95, -0.6); x.lineTo(0.95, 0.7); x.stroke();
      P([[-0.75, 0.1], [0.75, 0.1], [0.55, 0.55], [-0.55, 0.55]]);
      x.fillRect(-0.45, -0.35, 0.9, 0.45);
      x.fillRect(-0.25, -0.7, 0.5, 0.35);
      dot(0, -0.1, 0.12);
      x.beginPath(); x.moveTo(-0.85, 0.8); x.quadraticCurveTo(-0.4, 0.65, 0, 0.8); x.quadraticCurveTo(0.4, 0.95, 0.85, 0.8); x.stroke();
    }
    else if (kind === "pr") {
      x.lineWidth = 0.2;
      x.beginPath(); x.moveTo(-0.9, -0.2); x.lineTo(0.9, -0.2); x.moveTo(-0.75, -0.2); x.lineTo(-0.75, 0.8); x.moveTo(0.75, -0.2); x.lineTo(0.75, 0.8); x.stroke();
      x.fillRect(-0.35, -0.85, 0.7, 0.65);
      P([[-0.55, 0.45], [0.55, 0.45], [0.4, 0.15], [-0.4, 0.15]]);
      dot(-0.35, 0.65, 0.15); dot(0.35, 0.65, 0.15);
    }
    else if (kind === "transit_center") {
      x.lineWidth = 0.22;
      x.beginPath(); x.arc(0, -0.05, 0.7, Math.PI, 0); x.stroke();
      dot(0, -0.75, 0.15);
      x.beginPath(); x.moveTo(-0.8, 0.45); x.lineTo(0.3, 0.45); x.arc(0.3, 0.65, 0.2, -Math.PI / 2, Math.PI / 2); x.lineTo(-0.2, 0.85); x.stroke();
    }
    else if (kind === "station") {
      P([[-0.6, -0.6], [0.6, -0.6], [0.55, 0.45], [-0.55, 0.45]]);
      x.clearRect(-0.4, -0.4, 0.8, 0.35);
      dot(-0.3, 0.2, 0.12); dot(0.3, 0.2, 0.12);
      x.lineWidth = 0.2;
      x.beginPath(); x.moveTo(-0.8, 0.75); x.lineTo(0.8, 0.75); x.stroke();
    }
    else if (kind === "civic") { P([[0, -0.9], [0.9, -0.35], [-0.9, -0.35]]); x.fillRect(-0.7, -0.25, 1.4, 0.9); }
    else if (kind === "restaurant") {
      for (const a of [-0.65, -0.48, -0.31]) x.fillRect(a, -0.85, 0.12, 0.45);
      x.fillRect(-0.65, -0.5, 0.46, 0.3);
      x.fillRect(-0.48, -0.2, 0.12, 0.95);
      x.beginPath(); x.moveTo(0.5, -0.85); x.quadraticCurveTo(0.2, -0.5, 0.5, -0.15); x.lineTo(0.5, -0.85); x.closePath(); x.fill();
      x.fillRect(0.38, -0.15, 0.12, 0.9);
    }
    else if (kind === "coffee") {
      x.beginPath(); x.moveTo(-0.55, -0.5); x.lineTo(0.35, -0.5); x.lineTo(0.3, 0.35); x.quadraticCurveTo(0.28, 0.55, 0.05, 0.55); x.lineTo(-0.25, 0.55); x.quadraticCurveTo(-0.5, 0.55, -0.52, 0.35); x.closePath(); x.fill();
      x.lineWidth = 0.14; x.beginPath(); x.arc(0.42, -0.1, 0.22, -Math.PI / 2, Math.PI / 2); x.stroke();
      x.fillRect(-0.65, 0.7, 1.3, 0.14);
    }
    else { // a sight: a star
      x.beginPath(); for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.42 : 1, a = -Math.PI / 2 + i * Math.PI / 5; x.lineTo(r * Math.cos(a), r * Math.sin(a)); } x.closePath(); x.fill();
    }
    x.restore();
    if (!map.hasImage(id)) map.addImage(id, { width: S, height: S, data: x.getImageData(0, 0, S, S).data }, { pixelRatio: dpr });
  }
  // a highway number: Interstate (blue and red shield), US route (white shield), state route (white oval)
  function drawShield(id) {
    const [, net, ref] = id.split(":");
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const font = (px) => `700 ${px * dpr}px -apple-system, "SF Pro Text", "Helvetica Neue", Arial, sans-serif`;
    const probe = document.createElement("canvas").getContext("2d");
    probe.font = font(11);
    const tw = probe.measureText(ref).width / dpr;
    const w = Math.max(net === "us-state" ? 26 : 22, tw + (net === "us-state" ? 12 : 9)), h = net === "us-state" ? 17 : 21;
    const W = Math.ceil((w + 4) * dpr), H = Math.ceil((h + 4) * dpr);
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    const x = cv.getContext("2d", { willReadFrequently: true });
    x.scale(dpr, dpr); x.translate(2, 2);
    const shield = () => { x.beginPath(); x.moveTo(0, 2); x.quadraticCurveTo(w / 2, -1.5, w, 2); x.lineTo(w, h * 0.5); x.quadraticCurveTo(w, h * 0.85, w / 2, h); x.quadraticCurveTo(0, h * 0.85, 0, h * 0.5); x.closePath(); };
    x.shadowColor = "rgba(0,0,0,.25)"; x.shadowBlur = 2; x.shadowOffsetY = 0.5;
    if (net === "us-interstate") {
      shield(); x.fillStyle = "#fff"; x.fill(); x.shadowColor = "transparent";
      x.save(); x.translate(w / 2, h / 2); x.scale((w - 2.4) / w, (h - 2.4) / h); x.translate(-w / 2, -h / 2); shield(); x.clip();
      x.fillStyle = "#1d4ea3"; x.fillRect(0, 0, w, h); x.fillStyle = "#c8252c"; x.fillRect(0, 0, w, h * 0.26); x.restore();
      x.fillStyle = "#fff";
    } else if (net === "us-highway") {
      shield(); x.fillStyle = "#fff"; x.fill(); x.shadowColor = "transparent"; x.lineWidth = 1.3; x.strokeStyle = "#222"; x.stroke();
      x.fillStyle = "#111";
    } else {
      x.beginPath(); x.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); x.fillStyle = "#fff"; x.fill(); x.shadowColor = "transparent";
      x.lineWidth = 1.2; x.strokeStyle = "#2b6b3a"; x.stroke(); x.fillStyle = "#1f4f2b";
    }
    x.font = font(11).replace(/\d+(\.\d+)?px/, `${11}px`); x.textAlign = "center"; x.textBaseline = "middle";
    x.fillText(ref, w / 2, h / 2 + (net === "us-state" ? 0.5 : 1.5));
    if (!map.hasImage(id)) map.addImage(id, { width: W, height: H, data: x.getImageData(0, 0, W, H).data }, { pixelRatio: dpr });
  }

  // The interface uses one small SVG glyph family. System emoji vary by
  // platform (and read as Apple emoji on macOS), so they are never used for
  // destinations, trip planning, or map controls.
  function poiIconSVG(kind, size = 18) {
    const shapes = {
      school: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 9 12 4.2 21.5 9 12 13.8 2.5 9z"/><path d="M6 11.2V16.5c2 1.8 6.5 1.8 12 0V11.2M21.5 9.5v6.5"/></g>',
      hospital: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 3.5h5v5h5v5h-5v5h-5v-5h-5v-5h5v-5z"/></g>',
      stadium: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="10.5" rx="9" ry="6"/><path d="M3 10.5v3c0 3.3 4 6 9 6s9-2.7 9-6v-3"/><ellipse cx="12" cy="10.5" rx="4.2" ry="2.2"/><path d="M12 4.5v3.8M12 12.7v3.8M5.5 7.7l2.8 1.8M15.7 11.5l2.8 1.8M18.5 7.7l-2.8 1.8M8.3 11.5l-2.8 1.8"/></g>',
      sight: '<g fill="currentColor" stroke="none"><path d="m12 2.5 2.8 5.6 6.2.9-4.5 4.4 1.1 6.1L12 16.6l-5.6 2.9 1.1-6.1-4.5-4.4 6.2-.9L12 2.5z"/></g>',
      park: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 7.5 9h2.8L6 15h4.5v6h3v-6H18l-4.3-6h2.8L12 3z"/></g>',
      zoo: '<g fill="currentColor" stroke="none"><path d="M12 13.5c-2.4 0-4 1.5-4 3.2 0 1.6 1.4 2.8 4 2.8s4-1.2 4-2.8c0-1.7-1.6-3.2-4-3.2z"/><circle cx="6.8" cy="10.8" r="1.6"/><circle cx="10.2" cy="7.2" r="1.6"/><circle cx="13.8" cy="7.2" r="1.6"/><circle cx="17.2" cy="10.8" r="1.6"/></g>',
      museum: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.5 12 3.5l10 5H2z"/><path d="M2 8.5h20v1.5H2zM2 19h20v2H2z"/><path d="M5 10v9m4.7-9v9m4.6-9v9m4.7-9v9"/></g>',
      library: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5z"/><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M8 6h8M8 10h6"/></g>',
      ferry: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.5v12M2.5 11h3M21.5 7.5v12M18.5 11h3M2.5 8h3M18.5 8h3"/><path d="M4.5 14h15l-2.2 4.2H6.7L4.5 14z"/><path d="M7 10h10v4H7z"/><path d="M10 6.5h4v3.5h-4zM12 4v2.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><path d="M2 21c2.8-1 5.6-1 8.4 0s5.6 1 8.4 0 2.6-.6 3.2-.6"/></g>',
      ferry_terminal: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.5v12M2.5 11h3M21.5 7.5v12M18.5 11h3M2.5 8h3M18.5 8h3"/><path d="M4.5 14h15l-2.2 4.2H6.7L4.5 14z"/><path d="M7 10h10v4H7z"/><path d="M10 6.5h4v3.5h-4zM12 4v2.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><path d="M2 21c2.8-1 5.6-1 8.4 0s5.6 1 8.4 0 2.6-.6 3.2-.6"/></g>',
      pr: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8.5h19"/><path d="M4.5 8.5v11M19.5 8.5v11"/><rect x="9" y="2.5" width="6" height="6" rx="1.8" fill="currentColor" fill-opacity="0.18"/><path d="M11 6.8V4.2h1.8a1.3 1.3 0 0 1 0 2.6H11"/><path d="M6.8 16.5h10.4a1.8 1.8 0 0 0 1.8-1.8v-1.5a2 2 0 0 0-1.2-1.8l-1.5-1.1a2 2 0 0 0-1.1-.3H8.8a2 2 0 0 0-1.1.3L6.2 11.4A2 2 0 0 0 5 13.2v1.5a1.8 1.8 0 0 0 1.8 1.8z"/><path d="M7.8 12.2l1-1.4h6.4l1 1.4"/><circle cx="7.8" cy="14.8" r="0.9" fill="currentColor"/><circle cx="16.2" cy="14.8" r="0.9" fill="currentColor"/><path d="M6.8 16.5v2M17.2 16.5v2"/></g>',
      park_and_ride: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8.5h19"/><path d="M4.5 8.5v11M19.5 8.5v11"/><rect x="9" y="2.5" width="6" height="6" rx="1.8" fill="currentColor" fill-opacity="0.18"/><path d="M11 6.8V4.2h1.8a1.3 1.3 0 0 1 0 2.6H11"/><path d="M6.8 16.5h10.4a1.8 1.8 0 0 0 1.8-1.8v-1.5a2 2 0 0 0-1.2-1.8l-1.5-1.1a2 2 0 0 0-1.1-.3H8.8a2 2 0 0 0-1.1.3L6.2 11.4A2 2 0 0 0 5 13.2v1.5a1.8 1.8 0 0 0 1.8 1.8z"/><path d="M7.8 12.2l1-1.4h6.4l1 1.4"/><circle cx="7.8" cy="14.8" r="0.9" fill="currentColor"/><circle cx="16.2" cy="14.8" r="0.9" fill="currentColor"/><path d="M6.8 16.5v2M17.2 16.5v2"/></g>',
      transit_center: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 11c0-4.1 3.4-7.5 7.5-7.5s7.5 3.4 7.5 7.5"/><path d="M7.8 11c0-2.3 1.9-4.2 4.2-4.2s4.2 1.9 4.2 4.2"/><circle cx="12" cy="4.5" r="1.1" fill="currentColor"/><path d="M12 11v3.5"/><path d="M4 16h11a3 3 0 0 1 3 3m-2.5-2.5l2.5 2.5 2.5-2.5"/><path d="M20 18.5H9a3 3 0 0 1-3-3m2.5 2.5L6 15.5l-2.5 2.5"/></g>',
      transfer_station: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 11c0-4.1 3.4-7.5 7.5-7.5s7.5 3.4 7.5 7.5"/><path d="M7.8 11c0-2.3 1.9-4.2 4.2-4.2s4.2 1.9 4.2 4.2"/><circle cx="12" cy="4.5" r="1.1" fill="currentColor"/><path d="M12 11v3.5"/><path d="M4 16h11a3 3 0 0 1 3 3m-2.5-2.5l2.5 2.5 2.5-2.5"/><path d="M20 18.5H9a3 3 0 0 1-3-3m2.5 2.5L6 15.5l-2.5 2.5"/></g>',
      station: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="13.5" rx="3.5"/><path d="M7.5 7.5h9v3.8h-9z"/><path d="M9.5 4L12 1.8l2.5 2.2"/><circle cx="8" cy="14.5" r="1" fill="currentColor"/><circle cx="16" cy="14.5" r="1" fill="currentColor"/><path d="M11 14.5h2"/><path d="M3.5 21h17"/><path d="M7 17.5l-2 3.5M17 17.5l2 3.5"/></g>',
      rail_station: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="13.5" rx="3.5"/><path d="M7.5 7.5h9v3.8h-9z"/><path d="M9.5 4L12 1.8l2.5 2.2"/><circle cx="8" cy="14.5" r="1" fill="currentColor"/><circle cx="16" cy="14.5" r="1" fill="currentColor"/><path d="M11 14.5h2"/><path d="M3.5 21h17"/><path d="M7 17.5l-2 3.5M17 17.5l2 3.5"/></g>',
      civic: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v3m-3.5 5a3.5 3.5 0 0 1 7 0v2h-7v-2z"/><path d="M3 12h18v9H3v-9z"/><path d="M7 16v5m10-5v5m-5-5v5"/><path d="M12 2l3 1.5-3 1.5"/></g>',
      airplane: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16 13 13 9.5 5 7.5 6 9 13l-5 2v2l6-.5 2.5 3.5 2-1.5-1.5-2.5 7 1z"/></g>',
      marina: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 17h17l-2.5 4H6L3.5 17z"/><path d="M12 4v13M12 4l7 9.5h-7V4zM10.5 6.5 5.5 14h5V6.5z"/></g>',
      beach: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10a4 4 0 0 0-4 4h8a4 4 0 0 0-4-4z"/><path d="M12 4v2.5M6.5 7.5l1.8 1.8M17.5 7.5l-1.8 1.8M3.5 14h2M18.5 14h2"/><path d="M2 18c2.5-1.3 5.5-1.3 8 0s5.5 1.3 8 0 3-.8 4-.8M2 21.5c2.5-1.3 5.5-1.3 8 0s5.5 1.3 8 0 3-.8 4-.8"/></g>',
      dog: '<g fill="currentColor" stroke="none"><path d="M12 13.5c-2.4 0-4 1.5-4 3.2 0 1.6 1.4 2.8 4 2.8s4-1.2 4-2.8c0-1.7-1.6-3.2-4-3.2z"/><circle cx="6.8" cy="10.8" r="1.6"/><circle cx="10.2" cy="7.2" r="1.6"/><circle cx="13.8" cy="7.2" r="1.6"/><circle cx="17.2" cy="10.8" r="1.6"/></g>',
      golf: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20c4-1 14-1 18 0"/><ellipse cx="16" cy="18.8" rx="2.2" ry="0.8"/><path d="M16 18.8V4l-6.5 3.5L16 11"/><circle cx="7.5" cy="17.5" r="1.3" fill="currentColor" stroke="none"/></g>',
      water: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><path d="M3 8c2.4-2 5.6-2 8 0s5.6 2 8 0M3 13c2.4-2 5.6-2 8 0s5.6 2 8 0M3 18c2.4-2 5.6-2 8 0s5.6 2 8 0"/></g>',
      camp: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19.5h18L12 4.5 3 19.5z"/><path d="M12 4.5v15M12 12l5.5 7.5M1.5 19.5h21"/></g>',
      theater: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9a4.5 4.5 0 0 1 8-2v6.5a5.5 5.5 0 0 1-8-4.5z"/><path d="M5.5 8h.01M8.5 8h.01M5.5 11c.8.8 1.8.8 2.6 0"/><path d="M13 10.5a5.5 5.5 0 0 1 8 4.5v-6.5a4.5 4.5 0 0 0-8 2z"/><path d="M15.5 11h.01M18.5 11h.01M18.5 14.5c-.8-.8-1.8-.8-2.6 0"/></g>',
      music: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5.5l10-2V16M9 5.5l10-2"/><ellipse cx="6.5" cy="18" rx="2.8" ry="2" fill="currentColor" stroke="none"/><ellipse cx="16.5" cy="16" rx="2.8" ry="2" fill="currentColor" stroke="none"/></g>',
      tower: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6.5" rx="6" ry="1.6"/><path d="M12 1v4M8.5 8c1 1 2.3 1.5 3.5 1.5s2.5-.5 3.5-1.5"/><path d="M12 9.5V22M8 22c1-4.5 2.2-8.5 3.5-12.5M16 22c-1-4.5-2.2-8.5-3.5-12.5M6 22h12"/></g>',
      bridge: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><line x1="2" y1="16" x2="22" y2="16"/><path d="M7 6v14M17 6v14"/><path d="M2 9.5c2.5 2.5 3.8 6.5 5 6.5s3.2-4 5-4 3.8 4 5 4 2.5-4 5-6.5"/><path d="M10 13.5v2.5M14 13.5v2.5M5.5 6h3M15.5 6h3"/></g>',
      viewpoint: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m3 19 6-8.5 4 4.5 4-5.5 4 9.5H3z"/><path d="M6.5 14l2.5-1 3 3"/><circle cx="17.5" cy="7" r="2.5"/></g>',
      market: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.5h17l-1.8 5H5.3L3.5 6.5z"/><path d="M5.3 11.5a1.8 1.8 0 0 0 3.4 0 1.8 1.8 0 0 0 3.4 0 1.8 1.8 0 0 0 3.4 0 1.8 1.8 0 0 0 3.2 0"/><path d="M5.5 12v8.5h13V12M10 20.5v-4.5h4v4.5"/></g>',
      hotel: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19.5V7m0 8h18v4.5m0-7v7M3 13.5h18v-2a3 3 0 0 0-3-3H9a3 3 0 0 0-3 3v2z"/><circle cx="7.5" cy="10.5" r="1.5"/></g>',
      coffee: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 9h11.5v5.5a4 4 0 0 1-4 4H8.5a4 4 0 0 1-4-4V9z"/><path d="M16 10h1.8a2.2 2.2 0 0 1 0 4.4H16M3 20.5h16.5"/><path d="M7.5 3.5c-.4.9.4 1.7 0 2.5m3.5-2.5c-.4.9.4 1.7 0 2.5m3.5-2.5c-.4.9.4 1.7 0 2.5"/></g>',
      restaurant: '<g fill="currentColor" stroke="none"><path d="M5.5 2.5a.75.75 0 0 0-.75.75v5.5c0 1.6 1.2 2.9 2.75 3.2v7.3a1.25 1.25 0 0 0 2.5 0v-7.3c1.55-.3 2.75-1.6 2.75-3.2V3.25a.75.75 0 0 0-1.5 0V8a.25.25 0 0 1-.25.25h-.75a.25.25 0 0 1-.25-.25V3.25a.75.75 0 0 0-1.5 0V8a.25.25 0 0 1-.25.25h-.75a.25.25 0 0 1-.25-.25V3.25a.75.75 0 0 0-.75-.75Zm11.5 0a.75.75 0 0 0-.75.75v8.5a.75.75 0 0 0 .75.75h.25v6.75a1.25 1.25 0 0 0 2.5 0V3.75a1.25 1.25 0 0 0-1.25-1.25h-1.5Z"/></g>',
      post: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m3.5 7.5 8.5 6 8.5-6"/></g>',
      worship: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4m-2-2h4"/><path d="M12 6 7 10.5V21h10V10.5L12 6z"/><path d="M10 21v-4a2 2 0 0 1 4 0v4"/><circle cx="12" cy="12" r="1.5"/></g>',
      pharmacy: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 3.5h5v5h5v5h-5v5h-5v-5h-5v-5h5v-5z"/></g>',
      bank: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 12 4l9 4.5H3z"/><path d="M2 20h20v1.5H2z"/><path d="M5 8.5v11.5m4.7-11.5v11.5m4.6-11.5v11.5m4.7-11.5v11.5"/></g>',
      train: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="13.5" rx="3.5"/><path d="M7.5 7.5h9v3.8h-9z"/><path d="M9.5 4L12 1.8l2.5 2.2"/><circle cx="8" cy="14.5" r="1" fill="currentColor"/><circle cx="16" cy="14.5" r="1" fill="currentColor"/><path d="M11 14.5h2"/><path d="M3.5 21h17"/><path d="M7 17.5l-2 3.5M17 17.5l2 3.5"/></g>',
      streetcar: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4.5" width="14" height="13" rx="2.5"/><path d="M7 8h10v3.5H7z"/><circle cx="12" cy="14.5" r="1.2" fill="currentColor" stroke="none"/><path d="M12 4.5V2m-3 0h6M4 20.5h16M7 17.5l-1.5 3M17 17.5l1.5 3"/></g>',
      bus: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="3.5" width="15" height="14.5" rx="3"/><path d="M4.5 9.5h15M8.5 6.5h7"/><circle cx="8" cy="14.2" r="1" fill="currentColor" stroke="none"/><circle cx="16" cy="14.2" r="1" fill="currentColor" stroke="none"/><path d="M6.5 18v2.5M17.5 18v2.5"/></g>',
      parking: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3.5" width="16" height="17" rx="3.5"/><path d="M9.5 16V8h3.8a2.8 2.8 0 0 1 0 5.6H9.5"/></g>',
      bike: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="16" r="3.5"/><circle cx="18.5" cy="16" r="3.5"/><path d="M5.5 16h6l4.2-6.5h-5.5L8 16M11.5 16l-2-6.5h-2M18.5 16l-3-6.5m0 0l-1-2h3"/><circle cx="11.5" cy="16" r="1" fill="currentColor" stroke="none"/></g>',
      home: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 10.5 8.5-7.5 8.5 7.5V20a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 20v-9.5z"/><path d="M9.5 21.5v-5.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v5.5"/></g>',
      walk: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="13" cy="4.2" r="2" fill="currentColor" stroke="none"/><path d="M11.8 7.5 9.5 12l3.2 2 1.2 5.8M9 11.2 6.5 13.5 5 12.2M12.5 8.8l3 1.5 2-1"/></g>',
      directions: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 11 17-7.5-7.5 17-2-7.5-7.5-2z"/></g>',
      external: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4.5h5.5V10m0-5.5-8.5 8.5M18.5 14v5.5H4.5V5.5H10"/></g>',
      calendar: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="16" rx="2.5"/><line x1="8" y1="2.5" x2="8" y2="6"/><line x1="16" y1="2.5" x2="16" y2="6"/><line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/><circle cx="8" cy="13.5" r="0.8" fill="currentColor" stroke="none"/><circle cx="12" cy="13.5" r="0.8" fill="currentColor" stroke="none"/><circle cx="16" cy="13.5" r="0.8" fill="currentColor" stroke="none"/><circle cx="8" cy="16.8" r="0.8" fill="currentColor" stroke="none"/><circle cx="12" cy="16.8" r="0.8" fill="currentColor" stroke="none"/><circle cx="16" cy="16.8" r="0.8" fill="currentColor" stroke="none"/></g>',
      clock: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v4.8l3.2 2"/></g>',
      night: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 15.2A8 8 0 0 1 8.8 4.5 8.5 8.5 0 1 0 19.5 15.2z"/><path d="M16 4v3M14.5 5.5h3"/></g>',
      transfer: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3 3 7l4 4M3 7h12a4 4 0 0 1 4 4v1M17 21l4-4-4-4m4 4H9a4 4 0 0 1-4-4v-1"/></g>',
      book: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5z"/><path d="M8 7h8M8 11h8M8 15h5"/></g>',
      legend: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.5l5.5-2.5 7 2.5L21 3v15.5l-5.5 2.5-7-2.5L3 21V5.5z"/><path d="M8.5 3v15.5M15.5 5.5V21"/></g>',
      guide: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.5l5.5-2.5 7 2.5L21 3v15.5l-5.5 2.5-7-2.5L3 21V5.5z"/><path d="M8.5 3v15.5M15.5 5.5V21"/></g>',
      shield: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5 19.5 5.5v5.5c0 5-3.2 9-7.5 10.5C7.7 20 4.5 16 4.5 11V5.5L12 2.5z"/><path d="M12 7.5v7.5M8.5 11.2h7"/></g>',
      map: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6z"/><path d="M9 3v15m6-12v15"/></g>',
      star: '<g fill="currentColor" stroke="none"><path d="m12 2.5 2.8 5.6 6.2.9-4.5 4.4 1.1 6.1L12 16.6l-5.6 2.9 1.1-6.1-4.5-4.4 6.2-.9L12 2.5z"/></g>',
      signal: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><path d="M4.5 10.5a10.6 10.6 0 0 1 15 0M7.5 13.5a6.4 6.4 0 0 1 9 0M10.5 16.5a2.1 2.1 0 0 1 3 0"/><circle cx="12" cy="19.5" r="1.1" fill="currentColor" stroke="none"/></g>',
      close: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 5.5l13 13M18.5 5.5l-13 13"/></g>',
      live: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M8.2 8.2a5.5 5.5 0 0 0 0 7.6M15.8 8.2a5.5 5.5 0 0 1 0 7.6M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/></g>',
      snow: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5v19M3.5 7.5l17 9M20.5 7.5l-17 9M8.5 4.5l3.5 2 3.5-2M8.5 19.5l3.5-2 3.5 2"/></g>',
      alert: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m10.3 3.6 8.5 14.8c.8 1.4-.2 3.1-1.8 3.1H3.5c-1.6 0-2.6-1.7-1.8-3.1L10.3 3.6a2 2 0 0 1 3.4 0z"/><path d="M12 9v4"/><circle cx="12" cy="16.5" r="1" fill="currentColor" stroke="none"/></g>',
      car: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 15h17v-2.2a2 2 0 0 0-.7-1.5l-3.2-2.5a3 3 0 0 0-1.9-.6H9.3a3 3 0 0 0-1.9.6L4.2 11.3a2 2 0 0 0-.7 1.5V15z"/><path d="M8 8.5h8l2.5 3.5H5.5L8 8.5z"/><circle cx="7.2" cy="16.5" r="2.2"/><circle cx="16.8" cy="16.5" r="2.2"/></g>',
      place: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5a6.5 6.5 0 0 0-6.5 6.5c0 4.8 6.5 12.5 6.5 12.5s6.5-7.7 6.5-12.5a6.5 6.5 0 0 0-6.5-6.5z"/><circle cx="12" cy="9" r="2.3"/></g>'
    };
    const iconKind = Object.hasOwn(shapes, kind) ? kind : "place";
    return `<svg class="poi-glyph" data-icon="${iconKind}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${shapes[iconKind]}</svg>`;
  }

  function poiKindFromBadge(badge) {
    if (badge?.iconKind) return badge.iconKind;
    const text = `${badge?.label || ""}`.toLowerCase();
    if (/park\s*(&|and)\s*ride|p&r|station garage|transit garage/.test(text)) return "pr";
    if (/ferry|water taxi|dock|slip/.test(text)) return "ferry_terminal";
    if (/transit center|transfer/.test(text)) return "transit_center";
    if (/light rail|sounder|amtrak|station/.test(text)) return "station";
    if (/restaurant|dining|food|eatery|bakery|bar|pub/.test(text)) return "restaurant";
    if (/coffee|café|cafe/.test(text)) return "coffee";
    if (/market|shopping|store|grocery/.test(text)) return "market";
    if (/hotel|lodging|motel/.test(text)) return "hotel";
    if (/marina/.test(text)) return "marina";
    if (/hospital|medical|pharmacy/.test(text)) return "hospital";
    if (/university|school/.test(text)) return "school";
    if (/stadium|arena/.test(text)) return "stadium";
    if (/park|garden|camp|golf|zoo|aquarium/.test(text)) return /zoo|aquarium/.test(text) ? "zoo" : "park";
    if (/museum|theater|arts|civic|government|library/.test(text)) return /library/.test(text) ? "library" : (/civic|government/.test(text) ? "civic" : "museum");
    if (/landmark|tower|viewpoint|bridge/.test(text)) return "sight";
    return "place";
  }

  const poiKindTitle = (kind) => ({
    school: "College / University", hospital: "Hospital / Medical center", stadium: "Stadium / Arena", sight: "Major point of interest",
    park: "Park / Recreation", zoo: "Zoo / Aquarium", museum: "Museum / Culture", library: "Public library", ferry: "Ferry terminal", ferry_terminal: "Ferry terminal", civic: "Civic landmark",
    restaurant: "Restaurant / Dining", coffee: "Coffee / Cafe", market: "Market / Shopping", hotel: "Hotel / Lodging",
    pr: "Park & Ride", park_and_ride: "Park & Ride", transit_center: "Transit center / Transfer station", transfer_station: "Transfer station",
    station: "Rail station", rail_station: "Rail station"
  })[kind] || "Point of interest";

  const poiColor = (kind) => (theme === "dark" ? POI_COLOR_D : POI_COLOR)[kind] || "#3b82f6";

  const KEY_DESTINATIONS = [
    { id: "dest-space-needle", name: "Space Needle & Seattle Center", short: "Space Needle", kind: "sight", desc: "Seattle icon, Seattle Center Monorail terminal, Chihuly Garden and Glass, and Pacific Science Center.", coords: [-122.3493, 47.6205], transit: "Seattle Center Monorail, RapidRide D Line, Routes 1, 2, 3, 4, 13, 24, 33" },
    { id: "dest-pike-place", name: "Pike Place Market", short: "Pike Place Market", kind: "sight", desc: "Historic public market overlooking Elliott Bay, opened in 1907.", coords: [-122.3421, 47.6097], transit: "Westlake Link Station (1 Line, 2 Line), Routes 1, 2, 3, 4, 7, 14, 24, 33, 40, 70, RapidRide C, D, E, H" },
    { id: "dest-aquarium", name: "Seattle Aquarium & Waterfront", short: "Seattle Aquarium", kind: "zoo", desc: "Puget Sound marine exhibits on Pier 59 and the Ocean Pavilion.", coords: [-122.3425, 47.6074], transit: "Colman Dock Ferries, Pier 50 Water Taxi, Routes 1, 2, 3, 4, 24, 33, RapidRide C" },
    { id: "dest-climate-pledge", name: "Climate Pledge Arena", short: "Climate Pledge Arena", kind: "stadium", desc: "Home of Seattle Kraken (NHL) and Seattle Storm (WNBA).", coords: [-122.3539, 47.6221], transit: "Seattle Center Monorail, Routes 1, 2, 3, 4, 13, 24, 33, RapidRide D Line" },
    { id: "dest-tmobile-park", name: "T-Mobile Park", short: "T-Mobile Park", kind: "stadium", desc: "Home of Seattle Mariners (MLB), retractable roof ballpark in SoDo.", coords: [-122.3325, 47.5914], transit: "Stadium & SODO Link Stations (1 Line, 2 Line), Sounder Trains, Routes 21, 101, 131, 132, 150" },
    { id: "dest-lumen-field", name: "Lumen Field & Event Center", short: "Lumen Field", kind: "stadium", desc: "Home of Seattle Seahawks (NFL) and Seattle Sounders FC (MLS).", coords: [-122.3316, 47.5952], transit: "Stadium & Pioneer Square Link Stations, King Street Station (Sounder/Amtrak), Routes 21, 101, 124, 150" },
    { id: "dest-uw", name: "University of Washington", short: "Univ of Washington", kind: "school", desc: "Flagship public university in the U District, campus for 50,000 students.", coords: [-122.3035, 47.6553], transit: "Univ of Washington & U District Link Stations (1 Line), Routes 44, 45, 65, 75, 255" },
    { id: "dest-seattle-u", name: "Seattle University", short: "Seattle University", kind: "school", desc: "Jesuit Catholic university campus on First Hill.", coords: [-122.3175, 47.6104], transit: "First Hill Streetcar, RapidRide G Line, Routes 2, 3, 4, 12, 193" },
    { id: "dest-spu", name: "Seattle Pacific University", short: "Seattle Pacific Univ", kind: "school", desc: "Private Christian university campus in northern Queen Anne.", coords: [-122.3618, 47.6495], transit: "Routes 13, 31, 32" },
    { id: "dest-scc", name: "Seattle Central College", short: "Seattle Central College", kind: "school", desc: "Community college campus on Capitol Hill directly next to light rail.", coords: [-122.3195, 47.6163], transit: "Capitol Hill Link Station (1 Line), First Hill Streetcar, Routes 8, 10, 49" },
    { id: "dest-bellevue-college", name: "Bellevue College", short: "Bellevue College", kind: "school", desc: "Largest open-access higher education institution in Washington State.", coords: [-122.1485, 47.5855], transit: "Routes 226, 245, East Link connections" },
    { id: "dest-harborview", name: "Harborview Medical Center", short: "Harborview Hospital", kind: "hospital", desc: "Only Level 1 adult and pediatric trauma center in WA, AK, MT, and ID.", coords: [-122.3245, 47.6042], transit: "First Hill Streetcar, Routes 3, 4, 193" },
    { id: "dest-swedish-first-hill", name: "Swedish Medical Center - First Hill", short: "Swedish First Hill", kind: "hospital", desc: "Largest hospital campus in Seattle with cardiac and cancer centers.", coords: [-122.3235, 47.6085], transit: "First Hill Streetcar, RapidRide G Line, Routes 2, 3, 4, 12" },
    { id: "dest-virginia-mason", name: "Virginia Mason Medical Center", short: "Virginia Mason", kind: "hospital", desc: "Major multi-specialty medical center on First Hill.", coords: [-122.3298, 47.6095], transit: "RapidRide G Line, Routes 2, 3, 4, 12" },
    { id: "dest-childrens", name: "Seattle Children's Hospital", short: "Children's Hospital", kind: "hospital", desc: "Premier pediatric referral hospital for the Pacific Northwest.", coords: [-122.2825, 47.6625], transit: "Routes 65, 75" },
    { id: "dest-uw-medical", name: "UW Medical Center - Montlake", short: "UW Medical Center", kind: "hospital", desc: "World-renowned academic medical center adjacent to Husky Stadium.", coords: [-122.3090, 47.6495], transit: "Univ of Washington Link Station (1 Line), Routes 44, 45, 65, 75, 255" },
    { id: "dest-colman-dock", name: "Colman Dock (Pier 52 WSF)", short: "Colman Dock (WSF)", kind: "ferry_terminal", desc: "Washington State Ferries terminal for Bainbridge Island and Bremerton.", coords: [-122.3385, 47.6015], transit: "WSF Bainbridge & Bremerton Ferries, Pioneer Square Link Station, Routes 1, 2, 3, 4, 24, 33" },
    { id: "dest-pier-50", name: "Pier 50 Passenger Ferry Terminal", short: "Pier 50 Ferry Terminal", kind: "ferry_terminal", desc: "Passenger-only fast ferries to West Seattle, Vashon, Bremerton, and Kingston.", coords: [-122.3375, 47.6005], transit: "King County Water Taxi, Kitsap Fast Ferries, Pioneer Square Link Station" },
    { id: "dest-woodland-zoo", name: "Woodland Park Zoo", short: "Woodland Park Zoo", kind: "zoo", desc: "Award-winning 92-acre zoological garden in Phinney Ridge.", coords: [-122.3540, 47.6685], transit: "RapidRide E Line, Route 5" },
    { id: "dest-museum-flight", name: "Museum of Flight", short: "Museum of Flight", kind: "museum", desc: "Largest independent non-profit air and space museum in the world at Boeing Field.", coords: [-122.2980, 47.5185], transit: "Route 124" },
    { id: "dest-mopop", name: "Museum of Pop Culture (MoPOP)", short: "MoPOP", kind: "museum", desc: "Iconic Frank Gehry building dedicated to music, sci-fi, and pop culture.", coords: [-122.3482, 47.6215], transit: "Seattle Center Monorail, Routes 1, 2, 3, 4, 13, 24, 33, RapidRide D" },
    { id: "dest-spl-central", name: "Seattle Central Library", short: "Central Library", kind: "library", desc: "Architecturally celebrated Rem Koolhaas 11-story glass downtown library.", coords: [-122.3330, 47.6067], transit: "Symphony Link Station, Routes 2, 3, 4, 7, 12, 14, 24, 33, 40, RapidRide C, D, E, G, H" },
    { id: "dest-convention-center", name: "Seattle Convention Center", short: "Convention Center", kind: "civic", desc: "Arch and Summit convention buildings in Downtown Seattle.", coords: [-122.3320, 47.6115], transit: "Westlake Link Station, First Hill Streetcar, Routes 7, 10, 11, 49, RapidRide G Line" },
    { id: "dest-discovery-park", name: "Discovery Park", short: "Discovery Park", kind: "park", desc: "Seattle's largest city park (534 acres) on Magnolia overlooking Puget Sound.", coords: [-122.4180, 47.6580], transit: "Route 24, Route 33" },
    { id: "dest-green-lake", name: "Green Lake Park", short: "Green Lake Park", kind: "park", desc: "Beloved freshwater lake with 2.8-mile recreation loop trail.", coords: [-122.3290, 47.6795], transit: "Roosevelt Link Station, Routes 20, 45, 62, RapidRide E Line" },
    { id: "dest-gas-works", name: "Gas Works Park", short: "Gas Works Park", kind: "park", desc: "Iconic former gasification plant park on the north shore of Lake Union.", coords: [-122.3345, 47.6455], transit: "Route 31, Route 32, Route 62" },
    { id: "dest-volunteer-park", name: "Volunteer Park", short: "Volunteer Park", kind: "park", desc: "Capitol Hill Olmsted-designed park with Seattle Asian Art Museum and Conservatory.", coords: [-122.3150, 47.6300], transit: "Route 10, Route 49" },
    { id: "dest-seward-park", name: "Seward Park", short: "Seward Park", kind: "park", desc: "300-acre peninsula on Lake Washington with old-growth forest and beach.", coords: [-122.2530, 47.5500], transit: "Route 50" },
    { id: "dest-alki-beach", name: "Alki Beach Park", short: "Alki Beach", kind: "park", desc: "Famous 2.5-mile beach strip along Puget Sound with skyline views.", coords: [-122.4080, 47.5815], transit: "Route 50, King County Water Taxi (West Seattle Route)" },
    { id: "dest-arboretum", name: "Washington Park Arboretum", short: "Arboretum", kind: "park", desc: "230-acre botanical collection on Lake Washington with Japanese Garden.", coords: [-122.2950, 47.6360], transit: "Route 11, Route 43, Route 48" },
    { id: "dest-tacoma-dome", name: "Tacoma Dome & Station", short: "Tacoma Dome", kind: "stadium", desc: "Major indoor arena and southern Sound Transit / Amtrak rail hub.", coords: [-122.4270, 47.2420], transit: "Sounder S Line, T Line Light Rail, Amtrak Cascades, Pierce Transit" }
  ];
  function destinationsGeoJSON() {
    const dark = theme === "dark";
    const colors = dark ? POI_COLOR_D : POI_COLOR;
    return {
      type: "FeatureCollection",
      features: KEY_DESTINATIONS.map((d) => ({
        type: "Feature",
        properties: {
          id: d.id,
          name: d.name,
          short: d.short,
          kind: d.kind,
          rank: PROMINENT_DESTINATION_IDS.has(d.id) ? 2 : 1,
          color: colors[d.kind] || (dark ? "#fff" : "#1d1d1f"),
          transit: d.transit,
        },
        geometry: { type: "Point", coordinates: d.coords },
      })),
    };
  }

  // These are wayfinding anchors rather than an exhaustive directory. They stay
  // visible from a regional view; the remaining custom destinations appear as
  // the rider zooms closer so Downtown does not turn into a field of labels.
  const PROMINENT_DESTINATION_IDS = new Set([
    "dest-space-needle", "dest-pike-place", "dest-climate-pledge", "dest-tmobile-park", "dest-lumen-field",
    "dest-uw", "dest-childrens", "dest-colman-dock", "dest-pier-50", "dest-woodland-zoo",
    "dest-museum-flight", "dest-green-lake", "dest-alki-beach", "dest-tacoma-dome"
  ]);
  // The transparent circle is an intentionally generous, direct-tap target for
  // every custom POI, including a label or glyph that MapLibre has collided out.
  const DESTINATION_LAYER_IDS = ["destinations-hit", "destinations-major-icon", "destinations-major-label", "destinations-icon", "destinations-label"];

  function destLayers(P, th = theme) {
    const dark = th === "dark";
    const major = [">=", ["get", "rank"], 2];
    const detail = ["<", ["get", "rank"], 2];
    return [
      {
        id: "destinations-hit",
        type: "circle",
        source: "destinations",
        minzoom: 9.6,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 9.6, 22, 14, 26],
          // Near-transparent rather than fully transparent so MapLibre keeps
          // the feature in its rendered-feature hit-test index.
          "circle-opacity": 0.01,
          "circle-stroke-opacity": 0,
        },
      },
      // A small, curated set of regional anchors: unlike ordinary tile POIs,
      // these icons never disappear in a collision and are visible before the
      // detailed custom destinations below.
      {
        id: "destinations-major-icon",
        type: "symbol",
        source: "destinations",
        minzoom: 9.6,
        filter: major,
        layout: {
          "icon-image": ["concat", "poi:", ["get", "kind"], ":", dark ? "d" : "l"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 9.6, 0.92, 13, 1.08],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-padding": 10,
          "symbol-sort-key": ["get", "rank"],
        },
      },
      {
        id: "destinations-major-label",
        type: "symbol",
        source: "destinations",
        minzoom: 10.5,
        filter: major,
        layout: {
          "text-field": ["get", "short"],
          "text-font": F_BOLD,
          "text-size": ["interpolate", ["linear"], ["zoom"], 10.5, 9.5, 15, 12],
          "text-anchor": "left",
          "text-offset": [1.05, 0],
          "text-max-width": 8,
          "text-padding": 5,
          "text-optional": true,
          "symbol-sort-key": ["get", "rank"],
        },
        paint: {
          "text-color": ["get", "color"],
          "text-halo-color": P.halo,
          "text-halo-width": 1.8,
        },
      },
      {
        id: "destinations-icon",
        type: "symbol",
        source: "destinations",
        minzoom: 11.2,
        filter: detail,
        layout: {
          "icon-image": ["concat", "poi:", ["get", "kind"], ":", dark ? "d" : "l"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 11.2, 0.82, 14, 1.05],
          "icon-allow-overlap": false,
          "icon-ignore-placement": false,
          "icon-padding": 8,
        },
      },
      {
        id: "destinations-label",
        type: "symbol",
        source: "destinations",
        minzoom: 11.8,
        filter: detail,
        layout: {
          "text-field": ["get", "short"],
          "text-font": F_BOLD,
          "text-size": ["interpolate", ["linear"], ["zoom"], 11.8, 10, 15, 12],
          "text-anchor": "left",
          "text-offset": [0.95, 0],
          "text-max-width": 8,
          "text-optional": true,
          "text-padding": 4,
        },
        paint: {
          "text-color": ["get", "color"],
          "text-halo-color": P.halo,
          "text-halo-width": 1.6,
        },
      },
    ];
  }

  const BASE_POI_LAYER_IDS = ["poi13", "poi14", "poi15"];

  function nearbyPoiRoutes(coords, radius = 450) {
    let destRoutes = [];
    try {
      const nearbyStopsList = findNearbyStops(coords[1], coords[0], radius, 900);
      const nearbyRouteIds = new Set();
      for (const item of nearbyStopsList) {
        for (const rid of (item.stop.routes || [])) nearbyRouteIds.add(rid);
      }
      destRoutes = [...nearbyRouteIds].map((id) => RBY[id]).filter((r) => r && LINEIDX[r.id] != null).sort(tagOrder);
    } catch (_) {}
    return destRoutes;
  }

  function focusPoiRoutes(coords, radius = 450) {
    const destRoutes = nearbyPoiRoutes(coords, radius);
    // A destination behaves like a compact route focus: its nearby transit
    // stays bright, while every unrelated line fades into the background.
    if (destRoutes.length) {
      setNetDim(0.18);
      focusRoutes(destRoutes, true, { glow: true, widthScale: 1.45 });
    } else {
      setNetDim(0.38);
      focusOff();
    }
    return destRoutes;
  }

  function destinationPopupHTML(d, destRoutes) {
    return `<div class="pop poi-map-pop">
      <div class="poi-map-head">
        <span class="poi-map-icon" style="background:${poiColor(d.kind)}">${poiIconSVG(d.kind, 19)}</span>
        <div><h3>${esc(d.name)}</h3><p>${esc(poiKindTitle(d.kind))}</p></div>
      </div>
      <p class="poi-map-desc">${esc(d.desc)}</p>
      <div class="poi-map-actions">
        <button type="button" class="poi-map-action primary dir-inapp-btn dest" data-dir-dest-lat="${d.coords[1]}" data-dir-dest-lon="${d.coords[0]}" data-dir-dest-name="${esc(d.name)}">${poiIconSVG("directions", 15)}<span>Navigate</span></button>
        <button type="button" class="poi-map-action" data-dest-details="${esc(d.id)}">${poiIconSVG("book", 15)}<span>Details</span></button>
      </div>
      ${d.transit ? `<p class="poi-map-transit">${poiIconSVG("bus", 14)}<span>${esc(d.transit)}</span></p>` : ""}
      ${destRoutes.length ? `<div class="poi-map-routes">${destRoutes.slice(0, 9).map((r) => `<button type="button" class="press" data-route="${esc(r.id)}" title="Follow ${esc(routeTitle(r))}">${badgeHTML(r)}</button>`).join("")}</div>` : ""}
    </div>`;
  }

  function showDestinationPopup(d) {
    if (!d) return;
    selected = { type: "dest", id: d.id };
    const destRoutes = focusPoiRoutes(d.coords);
    openPopup(d.coords, destinationPopupHTML(d, destRoutes), "330px");
  }

  function showMapPoiPopup(place) {
    if (!place || !Number.isFinite(place.lat) || !Number.isFinite(place.lon)) return;
    const badge = place.badge || getPlaceBadge(place);
    const coords = [place.lon, place.lat];
    selected = { type: "poi", id: place.id || `${place.name}:${place.lat.toFixed(5)}:${place.lon.toFixed(5)}` };
    const routes = focusPoiRoutes(coords);
    const iconKind = badge.iconKind || poiKindFromBadge(badge);
    const html = `<div class="pop poi-map-pop">
      <div class="poi-map-head">
        <span class="poi-map-icon" style="background:${badge.bg}">${poiIconSVG(iconKind, 19)}</span>
        <div><h3>${esc(place.name || "Point of interest")}</h3><p>${esc(badge.label)}</p></div>
      </div>
      ${place.desc ? `<p class="poi-map-desc">${esc(place.desc)}</p>` : ""}
      <div class="poi-map-actions">
        <button type="button" class="poi-map-action primary dir-inapp-btn dest" data-dir-dest-lat="${place.lat}" data-dir-dest-lon="${place.lon}" data-dir-dest-name="${esc(place.name || "Destination")}">${poiIconSVG("directions", 15)}<span>Navigate</span></button>
        <button type="button" class="poi-map-action" data-place-details>${poiIconSVG("book", 15)}<span>Details</span></button>
      </div>
      ${routes.length ? `<div class="poi-map-routes">${routes.slice(0, 9).map((r) => `<button type="button" class="press" data-route="${esc(r.id)}" title="Follow ${esc(routeTitle(r))}">${badgeHTML(r)}</button>`).join("")}</div>` : ""}
    </div>`;
    openPopup(coords, html, "320px");
    popup?.getElement().querySelector("[data-place-details]")?.addEventListener("click", () => showPlaceCard(place));
  }

  function showDestination(d) {
    if (!d) return;
    closePopup();
    selected = { type: "dest", id: d.id };
    panelView = "dest";
    openSheet("half");
    map.easeTo({ center: d.coords, zoom: Math.max(map.getZoom(), 14.5), duration: 700 });
    const destRoutes = focusPoiRoutes(d.coords);
    let html = `
      <div class="destination-view">
        <div class="hero">
          <span class="poi-icon-badge ${esc(d.kind)}">${poiIconSVG(d.kind, 20)}</span>
          <div>
            <h2>${esc(d.name)}</h2>
            <p>${esc(poiKindTitle(d.kind))}</p>
          </div>
        </div>
        <p class="desc">${esc(d.desc)}</p>
        <div class="card-actions">
          <button type="button" class="action-btn dir-inapp-btn dest press" data-dir-dest-lat="${d.coords[1]}" data-dir-dest-lon="${d.coords[0]}" data-dir-dest-name="${esc(d.name)}">
            ${poiIconSVG("directions", 16)}
            <span>Plan trip here</span>
          </button>
          <button type="button" class="action-btn dir-inapp-btn orig press" data-dir-orig-lat="${d.coords[1]}" data-dir-orig-lon="${d.coords[0]}" data-dir-orig-name="${esc(d.name)}">
            ${poiIconSVG("clock", 16)}
            <span>Trip from here</span>
          </button>
        </div>
        <h3 class="section">Transit connections</h3>
        <div class="dest-transit-card">
          <span class="dest-tr-icon">${poiIconSVG("bus", 18)}</span>
          <div class="dest-tr-text">
            <strong>Serving routes & stations</strong>
            <p>${esc(d.transit)}</p>
          </div>
        </div>
        ${destRoutes.length ? `
          <div class="dest-routes-list">
            <h4 class="dest-routes-title">Nearby routes · Tap to follow on map</h4>
            <div class="sc-badges">
              ${destRoutes.map((r) => `<button type="button" class="dest-route-badge-btn press" data-dest-route="${esc(r.id)}" title="${esc(routeTitle(r))}">${badgeHTML(r)}</button>`).join("")}
            </div>
          </div>
        ` : ""}
      </div>`;
    setView(html);
    setPanelShell("dest", d.name, () => {
      selected = null;
      panelView = "home";
      setNetDim(1);
      focusOff();
      showRouteStops(null);
      showHome();
    });
    body().querySelectorAll("[data-dest-route]").forEach((b) => {
      b.addEventListener("click", () => {
        selectRoute(b.dataset.destRoute, { fit: true });
      });
    });
  }
  function liveLayers(P) {
    return [
      // A vehicle heading a known way is one smooth shape, a badge drawn out into a point, turning
      // with it (veh-dir), with its upright symbol on top (veh-icon: "vglyph"). One that isn't
      // known yet is the round badge alone ("veh"), the symbol in it.
      { id: "veh-dir", type: "symbol", source: "vehicles", filter: [">=", ["get", "b"], 0],
        layout: { "icon-image": ["concat", "vdir:", ["get", "c"]], "icon-rotate": ["get", "b"], "icon-rotation-alignment": "map",
          "icon-allow-overlap": true, "icon-ignore-placement": true, "icon-size": VEH_SIZE, "symbol-sort-key": ["get", "s"] },
        // "o": fades back while another route is hovered or focused (set per vehicle in renderVehicles)
        paint: { "icon-opacity": ["*", ["coalesce", ["get", "o"], 1], ["case", ["==", ["get", "est"], 1], 0.82, 1]] } },
      { id: "veh-icon", type: "symbol", source: "vehicles",
        layout: { "icon-image": ["concat", ["case", [">=", ["get", "b"], 0], "vglyph:", "veh:"], ["get", "c"], ":", ["get", "m"]], "icon-rotation-alignment": "viewport",
          "icon-allow-overlap": true, "icon-ignore-placement": true, "icon-size": VEH_SIZE, "symbol-sort-key": ["get", "s"] },
        paint: { "icon-opacity": ["*", ["coalesce", ["get", "o"], 1], ["case", ["==", ["get", "est"], 1], 0.82, 1]] } },
      { id: "veh-label", type: "symbol", source: "vehicles", minzoom: 14.5,
        layout: { "text-field": ["get", "lab"], "text-font": F_BOLD, "text-size": 11.5, "text-anchor": "left", "text-offset": VEH_LABEL_OFFX,
          "text-optional": true, "text-padding": 1 },
        paint: { "text-color": ["get", "tc"], "text-halo-color": P.halo, "text-halo-width": 2, "text-opacity": ["coalesce", ["get", "o"], 1] } },
    ];
  }
  function stopLayers(P, th = theme) {
    const susp = th === "dark" ? "#ff6b7f" : "#d0213b";
    const k = THICK[settings.thickness]; // stops grow and shrink with the lines
    const zr = (stops) => ["interpolate", ["linear"], ["zoom"], ...stops.flatMap(([z, v]) => [z, typeof v === "number" ? v * k : ["*", v, k]])];
    // MapLibre allows exactly one camera (zoom) expression per paint value. Keep
    // the suspension check inside that interpolation rather than putting two
    // zoom expressions in a case branch.
    const suspendedZr = (suspended, regular) => ["interpolate", ["linear"], ["zoom"], ...regular.flatMap(([z, v], i) => [z,
      ["case", ["==", ["get", "suspended"], 1], suspended[i][1] * k, v * k]])];
    return [
      { id: "stops", type: "circle", source: "stops", minzoom: 14.6,
        paint: {
          "circle-radius": suspendedZr([[14.6, 2.8], [16, 4.4], [18, 6.8]], [[14.6, 2], [16, 3.4], [18, 5.5]]),
          "circle-color": ["case", ["==", ["get", "suspended"], 1], susp, P.stopFill],
          "circle-stroke-color": ["case", ["==", ["get", "suspended"], 1], "#ffffff", P.stopStroke],
          "circle-stroke-width": suspendedZr([[14.6, 1.4], [17, 2.2]], [[14.6, 1], [17, 1.6]]),
        } },
      { id: "stop-name", type: "symbol", source: "stops", minzoom: 17.2,
        layout: { "text-field": ["get", "name"], "text-font": F_REG, "text-size": 11, "text-variable-anchor": ["left", "right"],
          "text-radial-offset": 0.8, "text-max-width": 9, "text-optional": true, "text-padding": 6 },
        paint: { "text-color": ["case", ["==", ["get", "suspended"], 1], susp, P.label], "text-halo-color": P.halo, "text-halo-width": 1.4 } },
      { id: "stations", type: "circle", source: "stations",
        filter: ["any", ["==", ["get", "major"], 1], [">=", ["zoom"], 14], ["all", ["==", ["get", "late"], 0], [">=", ["zoom"], 12.5]]],
        paint: {
          // sized to the Link line: a little wider than the line it sits on (about 1.4x), so it
          // reads as a station without turning into a blob
          "circle-radius": zr([[9, ["*", ["get", "size"], 1.8]], [12, ["*", ["get", "size"], 2.9]], [14, ["*", ["get", "size"], 3.7]],
            [16, ["*", ["get", "size"], 4.9]], [18, ["*", ["get", "size"], 6.4]]]),
          "circle-color": ["case", ["==", ["get", "suspended"], 1], susp, P.stationFill],
          "circle-stroke-color": ["case", ["==", ["get", "suspended"], 1], "#ffffff", ["get", "stroke"]],
          "circle-stroke-width": zr([[9, 1.1], [12, 1.5], [14, 1.9], [17, 2.4]]),
        } },
      { id: "station-name", type: "symbol", source: "stations",
        filter: ["any", ["all", ["==", ["get", "major"], 1], [">=", ["zoom"], 11]], [">=", ["zoom"], 14.3]],
        layout: { "text-field": ["get", "name"], "text-font": F_BOLD,
          "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10.5, 15, 13],
          "text-variable-anchor": ["right", "left", "top", "bottom"], "text-radial-offset": 0.9, "text-justify": "auto",
          "text-max-width": 8, "text-padding": 2 },
        paint: { "text-color": ["case", ["==", ["get", "suspended"], 1], susp, P.place], "text-halo-color": P.halo, "text-halo-width": 2 } },
      { id: "flex", type: "symbol", source: "flexlabels", minzoom: 10,
        layout: { "text-field": ["concat", "Metro Flex\n", ["get", "name"]], "text-font": F_BOLD,
          "text-size": ["interpolate", ["linear"], ["zoom"], 10, 10.5, 14, 12.5], "text-max-width": 10, "text-padding": 4 },
        paint: { "text-color": (th || theme) === "dark" ? "#e3b4ff" : "#6a2593", "text-halo-color": P.halo, "text-halo-width": 1.8 } },
      ...stopGroup("hov", "hoverstops", P), ...stopGroup("sel", "selstops", P), ...stopGroup("hl", "stophl", P, 2.5),
      { id: "badges", type: "symbol", source: "netlabels", minzoom: 9,
        layout: { "icon-image": ["concat", "b:", ["get", "k"]], "icon-padding": 4, "symbol-sort-key": ["get", "p"] } },
      // While a route is hovered the other tags fade back; the hovered route's own tags are
      // redrawn here at full strength, exactly over themselves. Two slots cross-fade, like
      // the hover lines, so moving from one route to the next never pops.
      ...[0, 1].map((i) => ({ id: `hov-badges-${i}`, type: "symbol", source: `hovlabels${i}`, minzoom: 9,
        layout: { "icon-image": ["concat", "b:", ["get", "k"]], "icon-allow-overlap": true, "icon-ignore-placement": true },
        paint: { "icon-opacity": 0, "icon-opacity-transition": { duration: 180, delay: 0 } } })),
      { id: "sel-badges", type: "symbol", source: "sellabels",
        layout: { "icon-image": ["concat", "b:", ["get", "k"]], "icon-padding": 2 } },
      { id: "sel-ends", type: "symbol", source: "selstops", minzoom: 10.5, filter: [">", ["get", "end"], 0],
        layout: { "text-field": ["format", ["case", ["==", ["get", "end"], 2], "Last stop", "Starts here"], { "font-scale": 0.82 },
            "\n", {}, ["get", "name"], {}],
          "text-font": F_BOLD, "text-size": ["interpolate", ["linear"], ["zoom"], 11, 11, 15, 12.5], "text-max-width": 11,
          "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 1.1, "text-justify": "auto", "text-padding": 2 },
        paint: { "text-color": P.label, "text-halo-color": P.halo, "text-halo-width": 2 } },
    ];
  }

  // City and town names are the last thing drawn, above stops, stations and vehicles: a bus or
  // station marker may pass behind a name (the halo keeps it readable) but never cuts through it.
  function topLabelLayers(P) {
    return [
      { id: "place-city", type: "symbol", source: "base", "source-layer": "place", maxzoom: 13,
        filter: ["in", ["get", "class"], ["literal", ["city", "town"]]],
        layout: { "text-field": ["get", "name"], "text-font": F_BOLD, "text-size": ["interpolate", ["linear"], ["zoom"], 8, 12, 12, 16], "text-max-width": 8 },
        paint: { "text-color": P.place, "text-halo-color": P.halo, "text-halo-width": 2.4 } },
    ];
  }

  function tripLayers(P, th = theme) {
    const walkCase = th === "dark" ? "#0f172a" : "#ffffff";
    const walkColor = th === "dark" ? "#38bdf8" : "#0284c7";
    const lineCase = th === "dark" ? "#0b1120" : "#ffffff";
    return [
      { id: "trip-line-glow", type: "line", source: "tripline",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": 14,
          "line-blur": 6,
          "line-opacity": 0.58,
        } },
      { id: "trip-line-case", type: "line", source: "tripline",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": lineCase,
          "line-width": 7.2,
          "line-opacity": 0.98,
        } },
      { id: "trip-line-core", type: "line", source: "tripline",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": 4.8,
          "line-opacity": 1.0,
        } },
      { id: "trip-line-rail", type: "line", source: "tripline",
        filter: ["==", ["get", "isRail"], 1],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": 1.8,
          "line-opacity": 0.95,
        } },
      { id: "trip-walk-case", type: "line", source: "tripwalk",
        paint: { "line-color": walkCase, "line-width": 5.5, "line-opacity": 0.95 } },
      { id: "trip-walk-line", type: "line", source: "tripwalk",
        paint: {
          "line-color": walkColor,
          "line-width": 3.4,
          "line-dasharray": [1.5, 1.8],
          "line-opacity": 0.98,
        } },
      { id: "trip-pts-case", type: "circle", source: "trippts",
        paint: {
          "circle-radius": ["case", ["in", ["get", "role"], ["literal", ["orig", "dest"]]], 10.5, 8],
          "circle-color": "#ffffff",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "rgba(0,0,0,0.3)",
        } },
      { id: "trip-pts-circle", type: "circle", source: "trippts",
        paint: {
          "circle-radius": ["case", ["in", ["get", "role"], ["literal", ["orig", "dest"]]], 9, 6.5],
          "circle-color": ["get", "color"],
        } },
      { id: "trip-pts-label", type: "symbol", source: "trippts",
        layout: {
          "text-field": ["get", "label"],
          "text-font": F_BOLD,
          "text-size": 11.5,
          "text-variable-anchor": ["top", "bottom", "left", "right"],
          "text-radial-offset": 1.1,
          "text-max-width": 10,
          "text-padding": 3,
        },
        paint: {
          "text-color": P.label,
          "text-halo-color": P.halo,
          "text-halo-width": 2,
        } },
    ];
  }

  // ---------------------------------------------------------------- network
  // EDGES: street segments with their routes and service types, for hit tests and hover. The
  // drawing itself is done by the geometry engine (web/geom.js) in a background worker.
  let EDGES = [];
  function prepNetwork() {
    EDGES = KCTMGeom.prepEdges(NET.edges, LINES.map((r) => ({ cat: dkey(r), group: CAT[dkey(r)].group })));
    const bb = LINES.map(() => [180, 90, -180, -90]);
    for (const e of NET.edges) {
      let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
      for (const [x, y] of e.c) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
      for (const i of e.l) {
        const b = bb[i];
        b[0] = Math.min(b[0], x0); b[1] = Math.min(b[1], y0); b[2] = Math.max(b[2], x1); b[3] = Math.max(b[3], y1);
      }
    }
    LINES.forEach((r, i) => { r.bbox = bb[i]; });
  }

  // ---------------------------------------------------------------- line geometry (background worker)
  // Laying out a view (lanes, bundle shifts, rounded paths, tags) takes 100-250 ms on a phone,
  // so it runs in a worker started from the geometry script (geom.js); the page only hands the
  // finished lines to the map. Where workers aren't allowed the same engine runs here instead.
  let lastParams = null, ribbons = null;
  const drawStats = { requested: 0, applied: 0, deferred: 0 };
  let worker = null, engine = null, inFlight = null, queued = null, buildSeq = 0, appliedSeq = 0, lastBuildMs = 0, watchdog = 0;
  const idleWaiters = [];
  function engineInit(bikes = true) {
    return { edges: NET.edges, lines: LINES.map((r) => ({ cat: dkey(r), rank: r._rank })), cat: CAT, gap: GAP,
      // each piece's map label is its own street's name: a network of one kind is one route across
      // many streets (Nov 28: every downtown protected lane was labelled "2nd Ave")
      bikes: BIKES && bikes ? { pieces: BIKES.pieces, routes: BIKES.routes, labels: BIKES.pieces.map((pc) => { const pp = BIKES.props[pc.p] || {}; return pp.street || pp.name || ""; }) } : null };
  }
  function runHere() {
    if (worker) { worker.terminate(); worker = null; }
    clearTimeout(watchdog);
    inFlight = queued = null;
    routeFlight = queuedRoute = null;
    if (!engine) engine = KCTMGeom.createEngine(engineInit());
  }
  function newWorker() {
    // the website loads geom.js as a file, which the worker reuses from the browser's cache;
    // the one-file preview has it inline, so the worker starts from that text instead
    // (the website's geom.js has ribbons.js inside it; the preview keeps both inline)
    const el = document.getElementById("geom-src"), ribbonEl = document.getElementById("ribbons-src");
    return new Worker(el.src || URL.createObjectURL(new Blob([ribbonEl ? ribbonEl.textContent : "", "\n", el.textContent], { type: "text/javascript" })));
  }
  const workerInit = (bikes = true) => ({ type: "init", init: engineInit(bikes), ribbonsURL: document.getElementById("ribbons-src")?.src || null });
  function startEngine() {
    if (/[?&]noworker\b/.test(location.search)) { runHere(); return; } // for testing the fallback
    try {
      worker = newWorker();
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "route") {
          const done = routeFlight; routeFlight = null;
          if (done && done.id === m.id && m.buildId === appliedSeq) rememberRoute(done.idxs, m.feats);
          if (!queuedRoute && done?.id === m.id && !map.isMoving() && m.buildId === appliedSeq) done.cb(m.feats, m.mesh);
          if (queuedRoute) { const next = queuedRoute; queuedRoute = null; if (!map.isMoving()) sendRoute(next); }
          return;
        }
        if (m.type === "selfar" && m.id === appliedSeq) ribbons?.update("selfar", m.mesh);
        if (m.type !== "built") return;
        clearTimeout(watchdog);
        if (inFlight) m.view = inFlight.p.view;
        inFlight = null;
        if (map.isMoving() && lastFeats.length) { needsRebuild = true; drawStats.deferred++; }
        else if (!queued) applyBuild(m);
        if (queued) { const q = queued; queued = null; if (map.isMoving()) needsRebuild = true; else send(q); }
        settleBuilds();
      };
      worker.onerror = () => { runHere(); rebuild(); };
      worker.postMessage(workerInit());
    } catch (err) {
      runHere();
    }
  }
  function send(msg) {
    drawStats.requested++;
    inFlight = msg;
    worker.postMessage({ type: "build", ...msg });
    clearTimeout(watchdog);
    // no answer at all (a blocked worker): draw on the page instead
    watchdog = setTimeout(() => { if (inFlight === msg) { runHere(); rebuild(); } }, 15000);
  }
  // one route's path in the current view's lanes (for hover previews), from the engine
  let routeSeq = 0, routeFlight = null, queuedRoute = null;
  function sendRoute(request) {
    routeFlight = request;
    worker.postMessage({ type: "route", id: request.id, idxs: request.idxs });
  }
  // Hover paths already drawn for the layout on screen, so pointing at a route again (or moving
  // back and forth between two) shows it at once instead of waiting on the worker.
  const routeCache = new Map();
  const routeCacheKey = (idxs) => appliedSeq + "|" + idxs.join(",");
  function rememberRoute(idxs, feats) {
    const k = routeCacheKey(idxs);
    routeCache.delete(k);
    routeCache.set(k, feats);
    if (routeCache.size > 40) routeCache.delete(routeCache.keys().next().value);
  }
  function requestRoutePaths(idxs, center, cb) {
    if (!worker) { cb(engine ? engine.routePaths(idxs, center) : []); return; }
    const hit = routeCache.get(routeCacheKey(idxs));
    if (hit) { cb(hit, null); return; }
    const request = { id: ++routeSeq, idxs, cb };
    if (routeFlight) queuedRoute = request;
    else sendRoute(request);
  }
  function applyBuild(m) {
    if (m.id < appliedSeq || !map || !map.getSource("net")) return;
    appliedSeq = m.id;
    shownView = m.view;
    routeCache.clear();
    drawStats.applied++;
    lastFeats = m.feats;
    lastSelFeats = m.selFeats;
    if (ribbons && appliedSelIdx !== m.selIdx) ribbons.update("selfar", []); // (its own comes after the layout)
    appliedSelIdx = m.selIdx;
    if (pendingFit && m.selIdx === pendingFitIdx) requestAnimationFrame(pendingFit);
    vehIx = vehIxSel = hitIx = null; snapMemo.clear();
    lastBuildMs = m.ms || 0;
    if (ribbons) {
      const zNow = map.getZoom();
      ribbons.update("net", m.mesh || KCTMRibbons.compile(m.feats, { zoom: zNow }));
      ribbons.update("sel", m.selMesh || KCTMRibbons.compile(m.selFeats, { selected: true, zoom: zNow }));
    }
    // the mesh draws the lines; the map's own source only carries the one-way arrows (it used to
    // carry every line of the view, retiled after every layout for a layer that was hidden)
    map.getSource("net").setData({ type: "FeatureCollection", features: ribbons ? m.feats.filter((f) => f.properties.ar) : m.feats });
    lastBikes = m.bikes || [];
    if (map.getSource("trails")) map.getSource("trails").setData({ type: "FeatureCollection", features: lastBikes });
    if (hoverKey) {
      if (hoverRoutes.length) focusRoutes(hoverRoutes, true);
      else if (lastCorridorFeat) focusCorridor(lastCorridorFeat, true);
    }
    map.getSource("sel").setData({ type: "FeatureCollection", features: m.selFeats });
    const still = !map.isZooming();
    if (still || m.zs !== labelStep || m.zs == null) {
      labelStep = m.zs;
      if (buildZoom.has(m.id)) labelZ = buildZoom.get(m.id);
      map.getSource("netlabels").setData({ type: "FeatureCollection", features: m.labels });
      map.getSource("sellabels").setData({ type: "FeatureCollection", features: m.selLabels });
      refreshStations();
      if (still && !map.isMoving()) tagsBack();
      if (hovDim.ids) map.once("idle", hoverTags); // the lit route's own tags moved with the new layout
    }
    for (const id of buildZoom.keys()) if (id <= m.id) buildZoom.delete(id);
    refreshStops();
    // the selected route's stops sit on its drawn line (which moves with the lanes as you zoom)
    if (selected && selected.type === "route" && m.selIdx === LINEIDX[selected.id]) {
      const r = RBY[selected.id];
      setStops("sel", stopFeatures([r], true), m.selFeats, "route", selStopsFor !== r.id);
      selStopsFor = r.id;
    }
    settleBuilds();
  }
  function settleBuilds() { if (!inFlight && !queued && !needsRebuild) idleWaiters.splice(0).forEach((f) => f()); }

  const zStep = (z) => Math.max(9, Math.min(19, Math.round(z * 4) / 4));
  // Zoomed out, all-day and rush-hour buses are slimmer than frequent ones, so the busy
  // coverage map underneath stays readable and the frequent network stands out. Peak service
  // retains enough width to stay findable before it is focused.
  function minorScale(z) {
    const f = z <= 10.0 ? 0.82 : z >= 12.5 ? 1 : 0.82 + 0.18 * (z - 10.0) / 2.5;
    return { local: f, peak: Math.max(0.72, f * 0.90), shuttle: f * 0.88, dart: Math.max(0.70, f * 0.88) };
  }
  // Bike lines in line units: a little narrower than an all-day bus line (1.9), the kinds that
  // matter most a little wider, slimming with the buses when zoomed out.
  function bikeWidths(z) {
    const f = minorScale(z).local;
    return Object.fromEntries(BIKE_KINDS.map((d) => [d.k, d.w * f]));
  }
  function tierFor(z) { const t = BUS_TIERS[settings.busDetail]; return z >= t[2] ? 2 : z >= t[1] ? 1 : 0; }
  let lastZ = -1, labelStep = null, needsRebuild = false, builtView = null, lastFeats = [], lastSelFeats = [], lastBikes = [];
  // Route tags are laid out for one zoom: spaced for it, and thinned so they never collide.
  // Zooming away from it they no longer fit (zooming out packs the whole set together and
  // MapLibre's collision flips tags on and off every frame; zooming in leaves gaps), so once
  // the zoom has moved TAG_OUT/TAG_IN from the layout they fade out, and the new layout's tags
  // fade in where the zoom comes to rest, once they are in the source.
  const TAG_OUT = 0.4, TAG_IN = 0.7;
  const buildZoom = new Map(); // build id -> the zoom it was laid out for
  let labelZ = null, tagFade = 1, tagHov = 1, tagWait = 0;
  function paintBadges(dur) {
    if (!map || !map.getLayer("badges")) return;
    const net = netDim === 1 ? tagHov : Math.max(0.12, netDim * 0.6);
    try {
      for (const [id, v] of [["badges", net * tagFade], ["sel-badges", tagFade]]) {
        map.setPaintProperty(id, "icon-opacity-transition", { duration: calm() ? 0 : dur, delay: 0 });
        map.setPaintProperty(id, "icon-opacity", v);
      }
    } catch (e) { /* style mid-rebuild */ }
  }
  function setTagFade(v, dur) {
    if (v === tagFade) return;
    tagFade = v;
    if (v === 0) tagWait++; // a fade-in still waiting on the source is cancelled
    paintBadges(dur);
  }
  // Fade the tags back in once the labels just handed to the source are drawn (setData is
  // read in a worker and the tiles reload), so the stale set never flashes back first.
  function tagsBack() {
    if (tagFade === 1) return;
    const my = ++tagWait;
    let content = false;
    const done = () => { map.off("sourcedata", seen); clearTimeout(t); if (my === tagWait && !map.isMoving()) requestAnimationFrame(() => { if (my === tagWait) setTagFade(1, 260); }); };
    const seen = (e) => {
      if (e.sourceId !== "netlabels") return;
      if (e.sourceDataType === "content") content = true;
      else if (content && e.tile && map.isSourceLoaded("netlabels")) done();
    };
    const t = setTimeout(done, 500); // never stay hidden
    map.on("sourcedata", seen);
  }
  // The area last drawn (meters): the view plus a wide margin, so panning stays smooth.
  function viewBox(margin) {
    const b = map.getBounds();
    const [x0, y0] = toM(b.getWest(), b.getSouth()), [x1, y1] = toM(b.getEast(), b.getNorth());
    const mx = (x1 - x0) * margin, my = (y1 - y0) * margin;
    return [x0 - mx, y0 - my, x1 + mx, y1 + my];
  }
  function onMoveEnd() {
    if (!builtView) { rebuild(); return; }
    const v = viewBox(0.05);
    if (needsRebuild || Math.abs(map.getZoom() - lastZ) > 0.005 || v[0] < builtView[0] || v[1] < builtView[1] || v[2] > builtView[2] || v[3] > builtView[3]) rebuild();
    else if (tagFade < 1) setTagFade(1, 260);
    requestAnimationFrame(() => renderLive()); // its own frame, so the settle after a gesture isn't one long task
  }

  // How much wider the lines on screen (laid out for another zoom) must be drawn to have this zoom's width.
  function ribbonWide(zu = lastFeats.length ? lastFeats[0].properties.zu : 0) {
    const z = map.getZoom();
    return zu > 0 ? (interp(UNIT, z) * THICK[settings.thickness]) / 2 ** z / zu : 1;
  }
  // which kinds of service are drawn, by the layers switched on, the filter and how far in the map is
  function keysOn(tier, routeFilter) {
    const anyCatOn = LAYERS.some((l) => enabled.has(l.key) && KEY_NAME[l.key]);
    const keyOn = {};
    for (const k of Object.keys(CAT)) {
      const catBase = CAT[k].base || k;
      const standardOn = (k === "sounder" ? enabledCat("sounder") || enabledCat("amtrak") : enabledCat(catBase)) && CAT[k].tier <= tier;
      if (specialFilter) {
        const catMatches = (routeFilter || []).some((i) => LINES[i] && (dkey(LINES[i]) === k || LINES[i].cat === k || LINES[i].cat === catBase));
        keyOn[k] = catMatches;
      } else {
        keyOn[k] = standardOn;
      }
    }
    return keyOn;
  }
  // The lines on screen are laid out for the view and a margin around it, so zooming out ran off their
  // edge: the rest of the map had no lines until it stopped, and then they all popped in (Dec 27).
  // The whole network, laid out once for zoom 12 while the map rests, is drawn in that empty part.
  const UNDER_Z = 12, UNDER_MAX_Z = 14; // closer in, its lanes would lie too far off the streets
  let underKey = null, underZu = 0, underTimer = 0, underWorker = null;
  let shownView = null; // the area the lines on screen are laid out for
  function stopUnder() { if (underWorker) { underWorker.terminate(); underWorker = null; } }
  // the part of the map the lines on screen are laid out for, once the view reaches past it
  function shownHole() {
    if (!shownView) return null;
    const v = viewBox(0);
    const [x0, y0, x1, y1] = shownView;
    if (v[0] >= x0 && v[1] >= y0 && v[2] <= x1 && v[3] <= y1) return null;
    const [w, n] = KCTMRibbons.project(toLonLat([x0, y1])), [e, s] = KCTMRibbons.project(toLonLat([x1, y0]));
    return [w, n, e, s];
  }
  // p: the layout just asked for; the overview has its services, colours and filter
  function planUnder(p) {
    if (!worker || !ribbons || navigator.deviceMemory <= 2) return;
    const R = META.region, u = interp(UNIT, UNDER_Z) * THICK[settings.thickness];
    const [x0, y0] = toM(R.west, R.south), [x1, y1] = toM(R.east, R.north);
    const q = { ...p, light: true, z: UNDER_Z, zs: 11, zNow: UNDER_Z, u, capU: interp(CAP_PX, UNDER_Z) / u, keyOn: keysOn(tierFor(UNDER_Z), p.routeFilter), selIdx: -1,
      view: [x0, y0, x1, y1], tags: tagSpacing(TAG_DENSITY[settings.tags], UNDER_Z), wscale: minorScale(UNDER_Z), bikes: null };
    const key = JSON.stringify(q);
    clearTimeout(underTimer);
    if (key === underKey) return;
    if (underZu) { underZu = 0; ribbons.update("under", []); } // never the old colours or services
    underKey = null;
    stopUnder();
    // In a worker of its own, closed when it's done: this takes a phone a second or two, and the
    // worker that lays out the view must stay free to answer the next move or hover.
    const ask = () => {
      if (!worker) return;
      if (map.isMoving() || inFlight || queued || document.hidden) { underTimer = setTimeout(ask, 500); return; }
      underKey = key;
      try {
        const w = underWorker = newWorker();
        w.onmessage = ({ data: m }) => {
          if (m.type === "ready" || w !== underWorker) return;
          stopUnder();
          if (m.type !== "under" || !m.mesh || !ribbons) return;
          underZu = m.zu; drawStats.underMs = m.ms;
          ribbons.update("under", m.mesh);
        };
        w.onerror = stopUnder;
        w.postMessage(workerInit(false));
        w.postMessage({ type: "under", p: q });
      } catch { stopUnder(); }
    };
    underTimer = setTimeout(ask, 1200);
  }
  // Ask for the lines of the current view. Only one request is in the worker at a time; while
  // it works, newer requests replace each other, so a fast zoom only lays out where it stops.
  function rebuild() {
    if (!map || !map.getSource("net") || (!worker && !engine)) return;
    syncSnow();
    if (map.isMoving() && lastFeats.length) { needsRebuild = true; queued = null; return; }
    needsRebuild = false;
    const zNow = map.getZoom();
    const zs = zStep(zNow);
    // lanes are laid out for (nearly) the zoom on screen, so they follow a pinch closely
    const z = lastZ = Math.max(9, Math.min(19, Math.round(zNow * 50) / 50));
    const u = interp(UNIT, z) * THICK[settings.thickness];
    const tier = tierFor(zNow);
    let routeFilter = null;
    if (specialFilter === "favs") {
      const favSet = new Set(getFavs().routes || []);
      routeFilter = LINES.map((r, i) => (favSet.has(r.id) ? i : -1)).filter((i) => i >= 0);
    } else if (specialFilter === "nightowl") {
      routeFilter = LINES.map((r, i) => (isNightOwl(r) ? i : -1)).filter((i) => i >= 0);
    } else if (specialFilter === "snow") {
      routeFilter = LINES.map((r, i) => (isSnowRoute(r) ? i : -1)).filter((i) => i >= 0);
    }
    const keyOn = keysOn(tier, routeFilter);
    const p = { z, zs, zNow, u, capU: interp(CAP_PX, z) / u, keyOn, routeFilter,
      selIdx: selected && selected.type === "route" ? LINEIDX[selected.id] : -1,
      view: (builtView = viewBox(0.45)), tags: tagSpacing(TAG_DENSITY[settings.tags], zNow), theme: theme[0], colors: netColors(theme), focusColors: LINE[theme],
      wscale: minorScale(zNow), bikes: enabled.has("trails") && BIKES ? bikeWidths(zNow) : null };
    lastParams = p;
    const msg = { id: ++buildSeq, p };
    buildZoom.set(msg.id, zNow);
    if (!worker) {
      const t = performance.now();
      const out = engine.build(p); drawStats.requested++;
      applyBuild({ id: msg.id, view: p.view, ms: performance.now() - t, ...out });
    } else if (inFlight) queued = msg;
    else send(msg);
    planUnder(p);
  }
  // The existing GPU mesh follows the camera during a gesture. Retile and lay out only
  // the final view, so the gesture never competes with a stream of obsolete geometry.
  function onZoom() {
    needsRebuild = true;
    if (labelZ == null || tagFade === 0) return;
    const dz = map.getZoom() - labelZ;
    if (dz < -TAG_OUT || dz > TAG_IN) setTagFade(0, 140);
  }

  // ---------------------------------------------------------------- route tags (canvas)
  // Plain, flat labels in the manner of the printed map: one small solid pill per service
  // type, route numbers side by side with hairline dividers, a thin halo to lift it off the
  // lines. On vertical corridors, the same compact pills stack with the road.
  const natCollator = typeof Intl !== "undefined" ? new Intl.Collator("en", { numeric: true, sensitivity: "base" }) : null;
  const badgeOrder = (a, b) => {
    const pa = CAT[dkey(a)]?.prio ?? 99, pb = CAT[dkey(b)]?.prio ?? 99;
    if (pa !== pb) return pa - pb;
    const la = shortLabel(a), lb = shortLabel(b);
    const cmp = natCollator ? natCollator.compare(la, lb) : (la < lb ? -1 : la > lb ? 1 : 0);
    return cmp || (a._rank - b._rank);
  };
  function drawBadge(id) {
    const [, th, list, orientation = "h"] = id.split(":");
    const dark = th === "d";
    const seenIdx = new Set(), sorted = [];
    for (const i of list.split(".").map(Number)) {
      const r = LINES[i];
      if (!r || seenIdx.has(i)) continue;
      seenIdx.add(i);
      sorted.push(r);
    }
    if (!sorted.length) return; // an id from an older data load: nothing to draw
    sorted.sort(badgeOrder);
    const all = sorted.map((r) => LINEIDX[r.id]);
    const MAX = 6;
    let rs = sorted, extra = 0;
    if (rs.length > MAX) { extra = rs.length - (MAX - 1); rs = rs.slice(0, MAX - 1); }
    const groups = [];
    for (const r of rs) {
      const c = tagColor(r, dark ? "dark" : "light");
      const everyday = true; // solid like every other tag (see badgeHTML)
      const icon = isIconTag(r), circ = isRound(r);
      // Link's 1, 2 and T Lines are each their own circle; one streetcar circle stands for its lines
      let g = groups.find((x) => x.c === c && x.everyday === everyday && !!x.icon === icon && !!x.circ === circ && (!circ || icon));
      if (!g) groups.push((g = { c, fg: everyday ? tagText(r, dark ? "dark" : "light") : c, everyday, icon, circ, items: [], refs: [] }));
      if (icon && g.items.length) continue; // one streetcar circle stands for the lines that share it
      g.items.push(icon ? "" : tagLabel(r));
      g.refs.push({ r: LINEIDX[r.id] });
    }
    if (extra) {
      // round tags (Link, streetcar) draw no text, so "+N" then gets a plain grey tag of its own
      let g = groups[groups.length - 1];
      if (g.circ || g.icon) groups.push((g = { c: dark ? "#48484a" : "#636366", fg: "#ffffff", everyday: true, icon: false, circ: false, items: [], refs: [] }));
      g.items.push(`+${extra}`);
      g.refs.push({ more: all, overflow: all.slice(MAX - 1), extra });
    }
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const h = 15 * dpr, pad = 4.5 * dpr, sep = 7 * dpr, gap = 2 * dpr, halo = 1.5 * dpr, rad = 3.5 * dpr;
    const cv = document.createElement("canvas");
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    const font = `650 ${10.5 * dpr}px ${FONT}`;
    ctx.font = font;
    // Centre the letters by their ink, not the font's line box: with textBaseline "middle" capitals
    // and figures sat 1-2 px high (BL and GN, Nicholas, Dec 12). The cap height of "H" puts every
    // tag's baseline in the same place; each label is also centred across its own ink.
    const capH = ctx.measureText("H").actualBoundingBoxAscent || 7.5 * dpr;
    const inkX = (t, w) => {
      const m = ctx.measureText(t);
      const l = m.actualBoundingBoxLeft, r = m.actualBoundingBoxRight;
      return Number.isFinite(l) && Number.isFinite(r) && r > -l ? (w - (l + r)) / 2 + l : 0;
    };
    for (const g of groups) {
      g.ws = g.items.map((t) => (g.icon ? h - pad * 2 : ctx.measureText(t).width));
      g.w = g.circ ? h : Math.max(h, g.ws.reduce((a, b) => a + b, 0) + sep * (g.items.length - 1) + pad * 2);
    }
    // the streetcar drawn white inside its circle, d across, centred at (cx, cy)
    const car = new Path2D(CAR_PATH);
    const drawCar = (cx, cy, d, fg) => {
      ctx.save(); ctx.translate(cx - d / 2, cy - d / 2); ctx.scale(d / 24, d / 24);
      ctx.fillStyle = fg; ctx.fill(car, "evenodd"); ctx.restore();
    };
    // Route tags remain upright for legibility.  On a north/south road their
    // pills stack in the direction of the road instead of becoming one long
    // horizontal obstruction; four or more use a compact 2-column grid.
    if (orientation === "v") {
      const cells = [];
      for (const g of groups) {
        g.items.forEach((label, index) => cells.push({ label, ref: g.refs[index], color: g.c, fg: g.fg, everyday: g.everyday, icon: g.icon, circ: g.circ, width: g.ws[index] }));
      }
      const cols = cells.length <= 3 ? 1 : 2;
      const cellGap = 2 * dpr;
      const cellW = Math.max(h, ...cells.map((cell) => cell.width + pad * 2));
      const rows = Math.ceil(cells.length / cols);
      const W = cols * cellW + (cols - 1) * cellGap + halo * 2;
      const H = rows * h + (rows - 1) * cellGap + halo * 2;
      cv.width = Math.ceil(W); cv.height = Math.ceil(H);
      ctx.font = font;
      ctx.textBaseline = "alphabetic";
      const layout = { w: cv.width / dpr, h: cv.height / dpr, axis: "y", items: [] };
      cells.forEach((cell, index) => {
        const col = index % cols, row = Math.floor(index / cols);
        const x = halo + col * (cellW + cellGap), y = halo + row * (h + cellGap);
        if (!cell.circ) { ctx.fillStyle = dark ? "#1c1c1e" : "#ffffff"; roundRect(ctx, x - halo, y - halo, cellW + halo * 2, h + halo * 2, rad + halo); ctx.fill(); }
        if (cell.circ) {
          ctx.beginPath(); ctx.arc(x + cellW / 2, y + h / 2, h / 2 + halo, 0, Math.PI * 2); ctx.fillStyle = dark ? "#1c1c1e" : "#ffffff"; ctx.fill();
          ctx.beginPath(); ctx.arc(x + cellW / 2, y + h / 2, h / 2, 0, Math.PI * 2); ctx.fillStyle = cell.color; ctx.fill();
          if (cell.icon) {
            drawCar(x + cellW / 2, y + h / 2, h * 0.78, cell.fg);
            layout.items.push({ ...cell.ref, x0: x / dpr, x1: (x + cellW) / dpr, y0: y / dpr, y1: (y + h) / dpr });
            return;
          }
        } else if (cell.everyday) {
          ctx.fillStyle = cell.color;
          roundRect(ctx, x, y, cellW, h, rad); ctx.fill();
        } else {
          ctx.fillStyle = dark ? "rgba(255,255,255,0.08)" : "#ffffff";
          roundRect(ctx, x, y, cellW, h, rad); ctx.fill();
          ctx.strokeStyle = cell.color;
          ctx.lineWidth = 1.25 * dpr;
          roundRect(ctx, x + 0.6 * dpr, y + 0.6 * dpr, cellW - 1.2 * dpr, h - 1.2 * dpr, rad - 0.5 * dpr); ctx.stroke();
        }
        const tx = x + (cellW - cell.width) / 2;
        ctx.fillStyle = cell.fg;
        ctx.fillText(cell.label, tx + inkX(cell.label, cell.width), y + (h + capH) / 2);
        const rRef = cell.ref && cell.ref.r != null ? LINES[cell.ref.r] : null;
        if (rRef && isRouteSuspended(rRef)) {
          ctx.strokeStyle = "#d0213b";
          ctx.lineWidth = 1.8 * dpr;
          ctx.beginPath();
          ctx.moveTo(tx - 2 * dpr, y + h - 2 * dpr);
          ctx.lineTo(tx + cell.width + 2 * dpr, y + 2 * dpr);
          ctx.stroke();
        }
        layout.items.push({ ...cell.ref, x0: x / dpr, x1: (x + cellW) / dpr, y0: y / dpr, y1: (y + h) / dpr });
      });
      BADGE_LAYOUT.set(id, layout);
      const data = ctx.getImageData(0, 0, cv.width, cv.height);
      if (!map.hasImage(id)) map.addImage(id, { width: cv.width, height: cv.height, data: data.data }, { pixelRatio: dpr });
      return;
    }
    const W = groups.reduce((a, g) => a + g.w, 0) + gap * (groups.length - 1) + halo * 2;
    const H = h + halo * 2;
    cv.width = Math.ceil(W); cv.height = Math.ceil(H);
    ctx.font = font;
    ctx.textBaseline = "alphabetic";
    let x = halo;
    const layout = { w: cv.width / dpr, h: cv.height / dpr, items: [] };
    for (const g of groups) {
      // hit areas for each number (CSS px from the tag's left edge)
      let bx = x + (g.w - (g.ws.reduce((a, b) => a + b, 0) + sep * (g.items.length - 1))) / 2, from = x;
      g.items.forEach((t, k) => {
        const to = k === g.items.length - 1 ? x + g.w + gap / 2 : bx + g.ws[k] + sep / 2;
        layout.items.push({ ...g.refs[k], x0: (k === 0 && x === halo ? 0 : from) / dpr, x1: to / dpr });
        from = to;
        bx += g.ws[k] + sep;
      });
      if (g.circ) {
        ctx.beginPath(); ctx.arc(x + g.w / 2, halo + h / 2, h / 2 + halo, 0, Math.PI * 2); ctx.fillStyle = dark ? "#1c1c1e" : "#ffffff"; ctx.fill();
        ctx.beginPath(); ctx.arc(x + g.w / 2, halo + h / 2, h / 2, 0, Math.PI * 2); ctx.fillStyle = g.c; ctx.fill();
        if (g.icon) {
          drawCar(x + g.w / 2, halo + h / 2, h * 0.78, g.fg);
          x += g.w + gap;
          continue;
        }
      } else if (g.everyday) {
        ctx.fillStyle = dark ? "#1c1c1e" : "#ffffff";
        roundRect(ctx, x - halo, 0, g.w + halo * 2, H, rad + halo); ctx.fill();
        ctx.fillStyle = g.c;
        roundRect(ctx, x, halo, g.w, h, rad); ctx.fill();
      } else {
        ctx.fillStyle = dark ? "#1c1c1e" : "#ffffff";
        roundRect(ctx, x - halo, 0, g.w + halo * 2, H, rad + halo); ctx.fill();
        ctx.fillStyle = dark ? "rgba(255,255,255,0.08)" : "#ffffff";
        roundRect(ctx, x, halo, g.w, h, rad); ctx.fill();
        ctx.strokeStyle = g.c;
        ctx.lineWidth = 1.25 * dpr;
        roundRect(ctx, x + 0.6 * dpr, halo + 0.6 * dpr, g.w - 1.2 * dpr, h - 1.2 * dpr, rad - 0.5 * dpr); ctx.stroke();
      }
      let tx = x + (g.w - (g.ws.reduce((a, b) => a + b, 0) + sep * (g.items.length - 1))) / 2;
      g.items.forEach((t, k) => {
        ctx.fillStyle = g.fg;
        ctx.fillText(t, tx + inkX(t, g.ws[k]), halo + (h + capH) / 2);
        const ref = g.refs[k];
        const rRef = ref && ref.r != null ? LINES[ref.r] : null;
        if (rRef && isRouteSuspended(rRef)) {
          ctx.strokeStyle = "#d0213b";
          ctx.lineWidth = 1.8 * dpr;
          ctx.beginPath();
          ctx.moveTo(tx - 2 * dpr, halo + h - 2 * dpr);
          ctx.lineTo(tx + g.ws[k] + 2 * dpr, halo + 2 * dpr);
          ctx.stroke();
        }
        tx += g.ws[k];
        if (k < g.items.length - 1) {
          ctx.fillStyle = g.everyday ? (g.fg === "#ffffff" ? "rgba(255,255,255,0.42)" : "rgba(0,0,0,0.28)") : (dark ? "rgba(255,255,255,0.2)" : "rgba(0,0,0,0.2)");
          ctx.fillRect(tx + sep / 2 - 0.5 * dpr, halo + h * 0.24, 1 * dpr, h * 0.52);
          tx += sep;
        }
      });
      x += g.w + gap;
    }
    layout.items[layout.items.length - 1].x1 = layout.w;
    BADGE_LAYOUT.set(id, layout);
    const data = ctx.getImageData(0, 0, cv.width, cv.height);
    if (!map.hasImage(id)) map.addImage(id, { width: cv.width, height: cv.height, data: data.data }, { pixelRatio: dpr });
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function flexHTML(p) {
    const row = (d, t) => `<tr><th>${d}</th><td>${t ? esc(t) : "No service"}</td></tr>`;
    return `<div class="pop"><h3>Metro Flex · ${esc(p.name)}</h3><p>On-demand rides anywhere inside this zone, booked in the Metro Flex app or by phone, for the price of a bus fare.</p>`
      + `<table class="hours">${row("Weekdays", p.weekdays)}${row("Saturday", p.saturday)}${row("Sunday", p.sunday)}</table></div>`;
  }


  // ---------------------------------------------------------------- data → GeoJSON
  function stationsGeoJSON() {
    const majorCats = new Set(["link", "sounder", "amtrak", "monorail"]);
    const anyCatOn = LAYERS.some((l) => enabled.has(l.key) && KEY_NAME[l.key]);
    return { type: "FeatureCollection", features: STOPS.stations.filter((s) => s.routes && s.routes.some((id) => {
      const r = RBY[id];
      if (!r) return false;
      if (specialFilter && !routeMatchesFilter(r)) return false;
      return !anyCatOn || enabledCat(r.cat);
    })).map((s) => {
      const rs = s.routes.map((id) => RBY[id]).filter((r) => r && (!specialFilter || routeMatchesFilter(r)) && (!anyCatOn || enabledCat(r.cat)));
      const cats = new Set(rs.map((r) => r.cat));
      // the T Line in Tacoma is short and its stations close together: zoomed out they'd be a
      // cluster of dots and names on a tiny line, so its stations only show once you're close
      const tOnly = cats.has("link") && rs.filter((r) => r.cat === "link").every((r) => r.label === "T")
        && ![...cats].some((c) => c !== "link" && (majorCats.has(c) || c === "ferry" || c === "watertaxi"));
      const major = !tOnly && ([...cats].some((c) => majorCats.has(c)) || cats.has("ferry") || cats.has("watertaxi"));
      let stroke = BASE[theme].stationStroke;
      if (!major && cats.has("streetcar")) stroke = LINE[theme].streetcar;
      if (!cats.has("link") && (cats.has("ferry") || cats.has("watertaxi"))) stroke = cats.has("ferry") ? LINE[theme].wsf : LINE[theme].watertaxi;
      if (!cats.has("link") && (cats.has("sounder") || cats.has("amtrak"))) stroke = LINE[theme].sounder;
      // Link stations take their line's color; stations of more than one Link line stay neutral
      const linkLines = new Set(rs.filter((r) => r.cat === "link").map(dkey));
      if (linkLines.size === 1) stroke = LINE[theme][[...linkLines][0]];
      const size = tOnly ? 0.8 : cats.has("link") ? (rs.filter((r) => r.cat === "link").length > 1 ? 1.15 : 1) : major ? 0.95 : 0.7;
      const snap = rs.length && rs.every((r) => r.cat === "streetcar") ? "streetcar" : "";
      return { type: "Feature", properties: { id: s.id, name: s.name, major: major ? 1 : 0, late: tOnly ? 1 : 0, size, stroke, snap, suspended: stopIsSuspended(s.id) ? 1 : 0 },
        geometry: { type: "Point", coordinates: [s.lon, s.lat] } };
    }) };
  }
  // `near`: only the stops in and well around the view (1.5 views each way, more than one gesture
  // covers): up close that is a few hundred dots to lay out after every move instead of all 12,500.
  function stopsGeoJSON(near = false) {
    const anyCatOn = LAYERS.some((l) => enabled.has(l.key) && KEY_NAME[l.key]);
    const b = near ? map.getBounds() : null, px = b && (b.getEast() - b.getWest()) * 1.5, py = b && (b.getNorth() - b.getSouth()) * 1.5;
    const W = b && b.getWest() - px, E = b && b.getEast() + px, S = b && b.getSouth() - py, N = b && b.getNorth() + py;
    const list = STOPS.stops.filter((s) => {
      if (s.ext) return false;
      if (b && (s.lon < W || s.lon > E || s.lat < S || s.lat > N)) return false;
      if (!s.routes) return true;
      if (!specialFilter && !anyCatOn) return false;
      return s.routes.some((id) => {
        const r = RBY[id];
        if (!r) return false;
        if (specialFilter && !routeMatchesFilter(r)) return false;
        return !anyCatOn || enabledCat(r.cat);
      });
    });
    const snap = stopSnapper();
    return { type: "FeatureCollection", features: list.map((s) => ({ type: "Feature", properties: { id: s.id, name: s.name, suspended: stopIsSuspended(s.id) ? 1 : 0 },
      geometry: { type: "Point", coordinates: (snap && snap(s)) || [s.lon, s.lat] } })) };
  }
  // Up close, a stop sits on the line drawn for its routes rather than at its curb position, which
  // is beside the line (or a street over, where a one-way pair is drawn as one). A bus stop keeps
  // its side of the street, at the line's edge. Only stops in and around the view are worked out.
  const SNAP_STOPS_Z = 14.6; // the stop dots' own minimum zoom
  let stopRawTimer = 0, stopSnapIx = null, stopSnapFeats = null, stopSnapKey = "", stopSnapped = new Map();
  function stopSnapper() {
    stopSnapped = new Map();
    if (!map || map.getZoom() < SNAP_STOPS_Z || !lastFeats.length) return null;
    if (stopSnapFeats !== lastFeats) { stopSnapFeats = lastFeats; stopSnapIx = segIndex(lastFeats); }
    const b = map.getBounds(), padX = (b.getEast() - b.getWest()) / 2, padY = (b.getNorth() - b.getSouth()) / 2;
    const reach = Math.max(30, 13 * MPP0 / 2 ** map.getZoom());
    return (s) => {
      if (s.lon < b.getWest() - padX || s.lon > b.getEast() + padX || s.lat < b.getSouth() - padY || s.lat > b.getNorth() + padY) return null;
      const rs = (s.routes || []).map((id) => RBY[id]).filter(Boolean);
      const own = new Set(rs.map((r) => LINEIDX[r.id]));
      const p = toM(s.lon, s.lat);
      const hit = nearestOn(stopSnapIx, p, reach, (pr) => (pr.r >= 0 ? own.has(pr.r) : !!EDGES[pr.e] && EDGES[pr.e].l.some((i) => own.has(i))));
      if (!hit) return null;
      let q = hit.q;
      const ux = p[0] - q[0], uy = p[1] - q[1], L = Math.hypot(ux, uy);
      if (rs.some(curbStops) && L >= 3) {
        const edge = ((hit.props.wm || 0) * (hit.props.zu || 0) * MPP0) / 2;
        q = [q[0] + (ux / L) * edge, q[1] + (uy / L) * edge];
      }
      const at = toLonLat(q);
      stopSnapped.set(s.id, at);
      return at;
    };
  }
  // Over half the map's sources are empty at any time (the hovered route, the chosen one, a trip,
  // snow routes...), and MapLibre still asked its workers for every tile of each, at every zoom level
  // passed: 450 of the 870 tiles of one zoom out. An empty source now says it has no tiles. It
  // changes its mind only when new data has reached the workers, so nothing blinks out early.
  function skipWhenEmpty(src) {
    if (!src || src.type !== "geojson") return;
    const holds = (d) => !d || typeof d !== "object" || !Array.isArray(d.features) || d.features.length > 0;
    let full = holds(src._data);
    src.hasTile = () => full;
    src.on("data", (e) => { if (e.sourceDataType === "content") full = holds(src._data); });
  }
  // The glass panels stop blurring the map behind them while it moves (html.map-moving in app.css).
  // It starts at the second frame of a move, so a single jump doesn't touch them, and ends once
  // nothing has moved for a moment, so a wheel turned notch by notch is one move.
  function glassWhileMoving() {
    const REST = 180, root = document.documentElement;
    let last = -1e9, on = false;
    const check = () => {
      const left = map.isMoving() ? REST : REST - (performance.now() - last);
      if (left > 0) { setTimeout(check, left); return; }
      on = false;
      root.classList.remove("map-moving");
    };
    map.on("move", () => {
      const now = performance.now(), again = now - last < 500; // a slow phone's frames can be 200 ms apart
      last = now;
      if (on || !again) return;
      on = true;
      root.classList.add("map-moving");
      setTimeout(check, REST);
    });
  }
  // after a new layout or a move: put the stop dots back on the lines
  function refreshStops() {
    const src = map && map.getSource("stops");
    if (!src || !STOPS) return;
    clearTimeout(stopRawTimer);
    // a new layout is on its way and calls this again when it is drawn: placing the dots on the
    // old one first only stalled the end of the move (50 ms on a fast Mac, 190 ms on a phone)
    if (inFlight || queued || needsRebuild) return;
    const z = map.getZoom(), c = map.getCenter();
    const key = z < SNAP_STOPS_Z ? "raw" : `${z.toFixed(2)}|${c.lng.toFixed(4)}|${c.lat.toFixed(4)}`;
    if (key === stopSnapKey && stopSnapFeats === lastFeats) return;
    if (key === "raw") {
      if (stopSnapKey === "") return;
      // zoomed out the dots are hidden: every stop goes back for the next zoom in, once the map rests
      const later = () => {
        if (map.isMoving()) { stopRawTimer = setTimeout(later, 600); return; }
        if (map.getZoom() >= SNAP_STOPS_Z) return;
        stopSnapKey = "";
        src.setData(stopsGeoJSON());
      };
      stopRawTimer = setTimeout(later, 600);
      return;
    }
    stopSnapKey = key;
    src.setData(stopsGeoJSON(true));
  }
  function maskGeoJSON() {
    const R = META.region;
    return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [
      [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
      [[R.west, R.south], [R.west, R.north], [R.east, R.north], [R.east, R.south], [R.west, R.south]],
    ] } };
  }

  // ---------------------------------------------------------------- theme
  function applyTheme() {
    theme = themeName();
    document.documentElement.setAttribute("data-dark", theme === "dark" ? "1" : "0");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#15171c" : "#f2f2ef");
    if (!map || !map.style) return;
    const P = BASE[theme];
    // undo a hover fade first: the loop below only resets the paint values the layers define,
    // and the fade also sets others (stop and tag opacity)
    if (hovDim.to !== 1) {
      for (const [id, prop] of DIM_OWN) dimPaint(id, prop, 1, 0);
    }
    dimBase.clear(); cancelAnimationFrame(hovDim.raf); Object.assign(hovDim, { v: 1, from: 1, to: 1, raf: 0, key: "" });
    netDim = 1; tagHov = 1; // the loop below resets every layer to its normal look
    for (const set of [baseLayers(P), transitLayers(P), areaLayers(P, theme), poiLayers(P, theme), destLayers(P, theme), stopLayers(P, theme), tripLayers(P, theme), liveLayers(P), topLabelLayers(P)]) {
      for (const L of set) {
        try {
          if (!map.getLayer(L.id)) continue;
          for (const [k, v] of Object.entries(L.paint || {})) {
            try { map.setPaintProperty(L.id, k, v); } catch {}
          }
        } catch {}
      }
    }
    paintBadges(0);
    for (const L of poiLayers(P, theme)) {
      try {
        if (map.getLayer(L.id) && L.layout && L.layout["icon-image"]) map.setLayoutProperty(L.id, "icon-image", L.layout["icon-image"]);
      } catch {}
    }
    for (const L of destLayers(P, theme)) {
      try {
        if (map.getLayer(L.id) && L.layout && L.layout["icon-image"]) map.setLayoutProperty(L.id, "icon-image", L.layout["icon-image"]);
      } catch {}
    }
    try { if (map.getSource("destinations")) map.getSource("destinations").setData(destinationsGeoJSON()); } catch {}
    try { refreshStations(); } catch {}
    try { rebuild(); } catch {}
    try { applySelectionStyle(); } catch {}
    try { if (hovDim.ids) syncHoverDim(); } catch {} // still on a line: fade the rest again
    try { renderFilterBar(); } catch {}
    try {
      // every panel page draws some colours from the theme in script (the legend's line samples,
      // route badges), so redraw whichever is open; the trip planner keeps what was typed
      // (a route or stop can stay selected under another page, such as Layers: that page is redrawn. A
      // place's card is left alone)
      if (selected && panelView === selected.type) {
        if (panelView === "route" && RBY[selected.id]) showRoute(RBY[selected.id]);
        else if (panelView === "stop" && stopIndex[selected.id]) showStop(stopIndex[selected.id]);
      } else if (panelView === "home" ? !selected : /^(layers|alerts|through-routes|legend|about|corridor|nearby)$/.test(panelView)) showHome(true);
    } catch {}
    map.triggerRepaint();
  }

  // ---------------------------------------------------------------- live vehicles
  // OneBusAway publishes each agency's vehicle positions as GTFS-realtime (a few KB to
  // ~30 KB of protobuf). We poll every 15 s while the page is visible, match each vehicle
  // to its route, and glide markers to their new positions.
  const POLL_MS = 20000;
  const live = { vehicles: new Map(), timer: 0, last: 0, error: false, polling: false, anim: 0, count: 0, pauseUntil: 0,
    status: new Map(), statusTurn: 0 };
  const plainId = (x) => String(x || "").replace(/^\d+_/, "");
  // OneBusAway names a "vehicle" for a trip even with no bus on it, and not every name is a bus
  // number (Dec 22, 4th & University: "Live · 8:46 PM · #block_15105_schedBasedVehicle"):
  //   block_15105_schedBasedVehicle  a prediction engine's stand-in for block 15105, timed from the timetable
  //   8327520, H:123:0:Weekday:...   the trip's block number, until a bus is assigned to it
  //   942.539186                     a Link train: really tracked, under a key no rider sees
  // Only a number painted on a bus is ever shown.
  const busNumber = (id) => (/^\d{1,5}$/.test(id || "") ? String(id) : "");
  const schedVehicle = (id) => /schedBasedVehicle$/i.test(id || "");
  // no bus behind this id: the engine's stand-in, or an id that is no bus number and has no position
  const standInVehicle = (id, tracked) => !!id && (schedVehicle(id) || (!busNumber(id) && !tracked));
  const liveState = () => live; // for the test scripts
  // How busy a vehicle is. GTFS-realtime calls this occupancy_status (0-8); OneBusAway's REST
  // feed gives the same thing as the enum's name. NO_DATA_AVAILABLE (7) and NOT_BOARDABLE (8)
  // tell a rider nothing, so they read as no answer at all.
  const OCC_CODE = { EMPTY: 0, MANY_SEATS_AVAILABLE: 1, FEW_SEATS_AVAILABLE: 2, STANDING_ROOM_ONLY: 3,
    CRUSHED_STANDING_ROOM_ONLY: 4, FULL: 5, NOT_ACCEPTING_PASSENGERS: 6, NO_DATA_AVAILABLE: 7, NOT_BOARDABLE: 8 };
  const OCC_TEXT = ["Empty", "Plenty of seats", "A few seats left", "Standing room only", "Packed", "Full", "Not picking up"];
  const OCC_CLS = ["ok", "ok", "some", "busy", "busy", "full", "full"];
  // the same as three small figures (Nicholas, issue 37): one lit when it's empty, two while there
  // are seats, three once riders stand or it's full; the words are a hover or a tap away
  const OCC_PEOPLE = [1, 2, 2, 3, 3, 3, 3];
  function occMeter(code) {
    if (code == null) return "";
    const person = (i) => `<g transform="translate(${i * 6} 0)" opacity="${i < OCC_PEOPLE[code] ? 1 : 0.28}"><circle cx="2.5" cy="2" r="1.8"/>`
      + `<path d="M0 10V7.6C0 6.1 1.1 5 2.5 5S5 6.1 5 7.6V10z"/></g>`;
    return `<svg class="sc-meter" width="17" height="10" viewBox="0 0 17 10" fill="currentColor" aria-hidden="true">${[0, 1, 2].map(person).join("")}</svg>`;
  }
  // the enum name, a number, or nothing -> 0-6, or null when there's no useful answer
  function occCode(x) {
    if (x == null || x === "") return null;
    const n = typeof x === "number" ? x : OCC_CODE[String(x).toUpperCase()];
    return n >= 0 && n <= 6 ? n : null;
  }
  let RTMAP = new Map();
  // Stops that live data knows by another number than the agency's own feed ("et-30342" is "97_1187"),
  // both ways round; stops.json "live" lists them
  const LIVESTOP = { live: new Map(), own: new Map() };
  function varint(r) { let x = 0, m = 1, b, n = 0; do { if (r.p >= r.b.length || n++ >= 10) throw new Error("truncated"); b = r.b[r.p++]; x += (b & 0x7f) * m; m *= 128; } while (b & 0x80); return x; }
  function skipField(r, wt) { if (wt === 0) varint(r); else if (wt === 1) r.p += 8; else if (wt === 2) { const n = varint(r); r.p += n; } else if (wt === 5) r.p += 4; else throw new Error("bad wire type"); }
  function parseVehicles(u8) {
    const r = { b: u8, p: 0 }, dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), td = new TextDecoder(), out = [];
    const str = () => { const n = varint(r), t = td.decode(u8.subarray(r.p, r.p + n)); r.p += n; return t; };
    const msg = (end, fn) => { while (r.p < end) { const tag = varint(r), f = Math.floor(tag / 8), wt = tag & 7; if (!fn(f, wt)) skipField(r, wt); } };
    const sub = (fn) => { const n = varint(r), end = r.p + n; msg(end, fn); r.p = end; return true; };
    msg(u8.length, (f, wt) => {
      if (f !== 2 || wt !== 2) return false;            // FeedMessage.entity
      const v = {};
      sub((f2, wt2) => {
        if (f2 !== 4 || wt2 !== 2) return false;        // FeedEntity.vehicle
        return sub((f3, wt3) => {
          if (f3 === 1 && wt3 === 2) return sub((f4, wt4) => {   // trip
            if (wt4 === 2 && f4 === 1) { v.trip = str(); return true; }
            if (wt4 === 2 && f4 === 5) { v.route = str(); return true; }
            return false;
          });
          if (f3 === 2 && wt3 === 2) return sub((f4, wt4) => {   // position
            if (wt4 === 5 && f4 <= 3) { if (r.p + 4 > u8.length) return false; const x = dv.getFloat32(r.p, true); r.p += 4; if (f4 === 1) v.lat = x; else if (f4 === 2) v.lon = x; else v.bearing = x; return true; }
            return false;
          });
          if (f3 === 5 && wt3 === 0) { v.ts = varint(r); return true; } // timestamp
          if (f3 === 7 && wt3 === 2) { v.stop = str(); return true; }     // stop_id: the stop it is at or heading to
          if (f3 === 9 && wt3 === 0) { v.occ = varint(r); return true; }     // occupancy_status
          if (f3 === 10 && wt3 === 0) { v.occPct = varint(r); return true; } // occupancy_percentage
          if (f3 === 8 && wt3 === 2) return sub((f4, wt4) => {   // vehicle descriptor
            if (wt4 === 2 && f4 === 1) { v.id = str(); return true; }
            if (wt4 === 2 && f4 === 2) { v.label = str(); return true; }
            return false;
          });
          return false;
        });
      });
      if (v.lat && v.lon) out.push(v);
      return true;
    });
    return out;
  }
  // OneBusAway's REST vehicles (with trip references) in the same shape as parseVehicles gives;
  // their on-time status comes along too
  function restVehicles(a, d) {
    const data = d && d.data, out = [];
    if (!data) return out;
    const trips = new Map(((data.references && data.references.trips) || []).map((t) => [t.id, t]));
    for (const x of Array.isArray(data.list) ? data.list : []) {
      if (!x || typeof x !== "object") continue;
      const t = trips.get(x.tripId), ts = x.tripStatus || {}, loc = x.location || ts.position;
      if (!t || !loc) continue;
      const lat = Number(loc.lat), lon = Number(loc.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      const o = ts.orientation; // degrees counterclockwise from east
      out.push({ route: plainId(t.routeId), trip: plainId(x.tripId), lat, lon, id: plainId(x.vehicleId), head: tidyHeadsign(t.tripHeadsign),
        bearing: o != null && isFinite(o) ? ((90 - o) % 360 + 360) % 360 || 0.01 : undefined, ts: x.lastUpdateTime ? Math.round(x.lastUpdateTime / 1000) : 0,
        occ: occCode(x.occupancyStatus != null ? x.occupancyStatus : ts.occupancyStatus) });
      live.status.set(a + "_" + plainId(x.vehicleId), { dev: ts.scheduleDeviation, predicted: !!ts.predicted, upd: x.lastUpdateTime, got: Date.now(),
        occ: occCode(ts.occupancyStatus), occN: ts.occupancyCount, occCap: ts.occupancyCapacity });
    }
    return out;
  }
  // Washington State Ferries' fleet, by WSF vessel id
  const WSF_VESSELS = { 1: "Cathlamet", 2: "Chelan", 15: "Issaquah", 17: "Kaleetan", 18: "Kitsap", 19: "Kittitas", 25: "Puyallup",
    28: "Sealth", 30: "Spokane", 32: "Tacoma", 33: "Tillikum", 36: "Walla Walla", 37: "Wenatchee", 38: "Yakima", 52: "Kennewick",
    65: "Chetzemoka", 66: "Salish", 68: "Tokitae", 69: "Samish", 74: "Chimacum", 75: "Suquamish" };
  // WSF's own API (needs an access code): where each boat is in its crossing, and bulletins.
  // It answers JSONP, which works from any page.
  const wsfOn = () => !!(LIVE && LIVE.wsf && LIVE.wsf.code && !/^__/.test(LIVE.wsf.code));
  let jsonpSeq = 0;
  function jsonp(url, ms = 12000) {
    return new Promise((ok, fail) => {
      const cb = `__kctm_jp${++jsonpSeq}`, el = document.createElement("script");
      // a reply that comes after we've given up still finds a (do-nothing) callback
      let settled = false;
      const done = (f, v) => {
        if (settled) return;
        settled = true; clearTimeout(t); window[cb] = () => {}; el.remove();
        setTimeout(() => { delete window[cb]; }, 60000);
        f(v);
      };
      const t = setTimeout(() => done(fail, new Error("timeout")), ms);
      window[cb] = (data) => done(ok, data);
      el.onerror = () => done(fail, new Error("load"));
      el.src = `${url}${url.includes("?") ? "&" : "?"}callback=${cb}`;
      document.head.appendChild(el);
    });
  }
  const wsfDate = (x) => { const m = /Date\((\d+)/.exec(String(x || "")); return m ? +m[1] : 0; };
  const wsfRouteId = (w) => `95_${w.DepartingTerminalID}${w.ArrivingTerminalID}`;
  const wsf = { vessels: new Map(), got: 0, attempt: 0, terminals: null, terminalGot: 0, terminalAttempt: 0, terminalLoading: null };
  const wsfState = () => wsf; // for the test scripts
  async function pollWsf() {
    if (!wsfOn() || Date.now() - wsf.attempt < 15000) return;
    wsf.attempt = Date.now();
    try {
      const list = await jsonp(`${LIVE.wsf.base}/vessels/rest/vessellocations?apiaccesscode=${encodeURIComponent(LIVE.wsf.code)}`);
      if (!Array.isArray(list)) throw new Error("vessel data unavailable");
      wsf.vessels = new Map(list.map((v) => [String(v.VesselID), v]));
      wsf.got = Date.now();
    } catch (e) { /* the boats still show from OneBusAway */ }
  }
  function syncWsfVessels(now) {
    if (Date.now() - wsf.got > 90000) return 0;
    let count = 0;
    for (const w of wsf.vessels.values()) {
      const r = RTMAP.get(wsfRouteId(w));
      const ts = wsfDate(w.TimeStamp) / 1000;
      if (!r || w.InService === false || !Number.isFinite(w.Latitude) || !Number.isFinite(w.Longitude) || !ts || Date.now() / 1000 - ts > 300) continue;
      const id = `95_${w.VesselID}`, to = [w.Longitude, w.Latitude], prev = live.vehicles.get(id);
      let from = to;
      if (prev) {
        const rawFrom = vehPos(prev, now);
        const d = geoDist(rawFrom, to);
        const isStale = (prev.t0 && (now - prev.t0 > 45000)) || prev.snap;
        const isSame = prev.to && Math.hypot(to[0] - prev.to[0], to[1] - prev.to[1]) < 0.00001;
        from = (d > 1100 || isStale || isSame) ? to : rawFrom;
      }
      live.vehicles.set(id, { ...prev, id, agency: "95", vid: String(w.VesselID), r, ts,
        from, to, t0: now, b: Number.isFinite(w.Heading) ? w.Heading : -1,
        name: w.VesselName || WSF_VESSELS[w.VesselID] || "Ferry", head: w.ArrivingTerminalName || "", snap: false });
      count++;
    }
    if (count) { live.fresh = live.fresh || {}; live.fresh["95"] = wsf.got; }
    return count;
  }
  function freshWsfVessel(v) {
    const w = v && v.agency === "95" ? wsf.vessels.get(String(v.vid)) : null;
    const ts = wsfDate(w?.TimeStamp), now = Date.now();
    return ts && w.InService !== false && now - wsf.got <= 90000 && now - ts <= 300000 ? w : null;
  }
  // "Left Kingston 2:05 PM · arrives Edmonds about 2:35 PM", "At the dock in Bainbridge Island · leaves 3:10 PM"
  function ferryLine(v) {
    const w = freshWsfVessel(v);
    if (!w) return v && v.head ? esc(v.head) : "";
    const t = (x) => (wsfDate(x) ? CLOCK.format(new Date(wsfDate(x))) : "");
    if (w.AtDock) return esc(`At the dock in ${w.DepartingTerminalName}${t(w.ScheduledDeparture) ? ` · leaves ${t(w.ScheduledDeparture)}` : ""}`);
    return esc(`${w.DepartingTerminalName ? `Left ${w.DepartingTerminalName}${t(w.LeftDock) ? " " + t(w.LeftDock) : ""}` : ""}${w.ArrivingTerminalName ? ` · arrives ${w.ArrivingTerminalName}${t(w.Eta) ? " about " + t(w.Eta) : ""}` : ""}`);
  }
  // a boat's name and where it is in its crossing
  function vesselLine(id, tag = "span") {
    const v = live.vehicles.get(id);
    if (!v || !(v.name || v.head)) return "";
    const where = ferryLine(v);
    return `<${tag} class="vs-sub">${v.name ? `<b>${esc(v.name)}</b>` : ""}${v.name && where ? " · " : ""}${where}</${tag}>`;
  }

  // Fetch terminal conditions only while someone is viewing a WSF route or terminal.
  // Space counts are for vehicles; a full car deck says nothing about walk-on space.
  async function loadFerryTerminals() {
    if (!wsfOn() || document.hidden || wsf.terminalLoading || Date.now() - wsf.terminalAttempt < 30000) return wsf.terminalLoading;
    const base = `${LIVE.wsf.base}/terminals/rest/`, code = encodeURIComponent(LIVE.wsf.code);
    let failed = false;
    wsf.terminalLoading = Promise.allSettled([
      jsonp(`${base}terminalwaittimes?apiaccesscode=${code}`),
      jsonp(`${base}terminalsailingspace?apiaccesscode=${code}`),
    ]).then(([notes, spaces]) => {
      const value = (r) => r.status === "fulfilled" && Array.isArray(r.value) ? r.value : [];
      failed = notes.status === "rejected" && spaces.status === "rejected";
      if (!failed) wsf.terminalAttempt = Date.now();
      wsf.terminals = { notes: value(notes), spaces: value(spaces) };
      wsf.terminalGot = Date.now();
      fillFerryInfo();
    }).finally(() => {
      if (failed) wsf.terminalAttempt = 0;
      wsf.terminalLoading = null;
    });
    fillFerryInfo(); // after terminalLoading is set, so it can say "Checking…"
    return wsf.terminalLoading;
  }
  function ferryTerminalIds(s) {
    return [...new Set([s.id, ...(s.stops || []), ...(s.alias || [])].filter((id) => /^wsf-\d+$/.test(id)).map((id) => +id.slice(4)))];
  }
  function fillFerryInfo() {
    const box = $("#ferryInfo");
    if (!box) return;
    const ids = box.dataset.terminals.split(",").map(Number), data = wsf.terminals;
    const openTips = new Set([...box.querySelectorAll(".ferry-notes[open]")].map((el) => +el.dataset.terminal));
    const terminalName = (id) => data?.notes.find((t) => t.TerminalID === id)?.TerminalName || data?.spaces.find((t) => t.TerminalID === id)?.TerminalName || stopIndex[`wsf-${id}`]?.name || WSF_TERMINALS_INFO[id]?.name || "Ferry terminal";
    const routeWord = (s) => String(s || "").toLowerCase().replace(/\bpt\b/g, "point").replace(/\bisland\b/g, "").replace(/[^a-z0-9]/g, "");
    const now = Date.now(), fresh = data && now - wsf.terminalGot < 60000;
    const rows = [];
    for (const id of ids) {
      const notes = fresh && data.notes.find((t) => t.TerminalID === id);
      const spaces = fresh && data.spaces.find((t) => t.TerminalID === id);
      const name = terminalName(id), destinations = ids.filter((other) => other !== id).map(terminalName).map(routeWord);
      const waits = (notes?.WaitTimes || []).filter((w) => w.WaitTimeNotes && (!w.RouteName || ids.length === 1 || destinations.some((dest) => routeWord(w.RouteName).includes(dest))));
      const sailings = (spaces?.DepartingSpaces || []).filter((d) => wsfDate(d.Departure) >= now - 60000 && wsfDate(d.Departure) <= now + 3 * 3600000)
        .sort((a, b) => wsfDate(a.Departure) - wsfDate(b.Departure));
      const departures = sailings.flatMap((d) => (d.SpaceForArrivalTerminals || []).filter((a) => ids.length === 1 || ids.includes(a.TerminalID)).map((a) => {
        const count = a.DisplayDriveUpSpace && Number.isFinite(a.DriveUpSpaceCount) && a.DriveUpSpaceCount >= 0 ? a.DriveUpSpaceCount : null;
        const status = d.IsCancelled ? "Canceled" : count === 0 ? "Car deck full" : count != null ? `${nWord(count, "drive-up vehicle space")}` : "Vehicle space not reported";
        return `<li><b>${esc(CLOCK.format(new Date(wsfDate(d.Departure))))} to ${esc(a.TerminalName)}</b><span>${esc(status)}</span></li>`;
      })).slice(0, 2);
      if (!waits.length && !departures.length) continue;
      rows.push(`<div class="ferry-terminal"><h4>${esc(name)}</h4>${departures.length ? `<ul class="ferry-sailings">${departures.join("")}</ul>` : ""}${waits.length ? `<details class="ferry-notes" data-terminal="${id}"${openTips.has(id) ? " open" : ""}><summary>WSF arrival tips</summary>${waits.map((w) => `${ids.length === 1 && w.RouteName ? `<p><b>${esc(w.RouteName)}</b></p>` : ""}<p>${esc(stripHTML(w.WaitTimeNotes))}</p>${wsfDate(w.WaitTimeLastUpdated) ? `<p class="foot">WSF note updated ${esc(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(wsfDate(w.WaitTimeLastUpdated))))}</p>` : ""}`).join("")}</details>` : ""}</div>`);
    }
    const nextHtml = `<h3 class="section">Ferry terminal conditions</h3><div class="group ferry-conditions">${rows.length ? rows.join("") : `<p class="hint">${wsf.terminalLoading && !wsf.terminalGot ? "Checking WSF terminal conditions…" : "WSF terminal conditions are currently unavailable."}</p>`}</div><p class="foot">${rows.length ? "From WSF, checked " + CLOCK.format(new Date(wsf.terminalGot)) + ". " : ""}Vehicle space changes as loading continues. Walk-on availability is separate.</p>`;
    if (box.innerHTML !== nextHtml) {
      const focusedSummary = box.contains(document.activeElement) ? document.activeElement.closest(".ferry-notes")?.dataset?.terminal : null;
      box.innerHTML = nextHtml;
      if (focusedSummary) box.querySelector(`.ferry-notes[data-terminal="${focusedSummary}"] > summary`)?.focus();
    }
  }
  const WSF_TERMINALS_INFO = {
    1: { name: "Anacortes", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=1" },
    3: { name: "Bainbridge Island", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=3" },
    4: { name: "Bremerton", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=4" },
    5: { name: "Clinton", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=5" },
    7: { name: "Seattle (Colman Dock Pier 52)", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=7" },
    8: { name: "Edmonds", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=8" },
    9: { name: "Fauntleroy (West Seattle)", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=9" },
    11: { name: "Coupeville", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=11" },
    12: { name: "Kingston", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=12" },
    14: { name: "Mukilteo", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=14" },
    16: { name: "Point Defiance (Tacoma)", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=16" },
    20: { name: "Southworth (Port Orchard)", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=20" },
    21: { name: "Tahlequah (Vashon)", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=21" },
    22: { name: "Vashon Island", url: "https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=22" },
  };
  function showFerryInfo(ids) {
    if (!ids.length) return "";
    const termLinks = ids.map((id) => {
      const info = WSF_TERMINALS_INFO[id];
      const url = info?.url || (id ? `https://wsdot.com/ferries/vesselwatch/TerminalDetail.aspx?terminalid=${id}` : "");
      const name = info?.name || stopIndex[`wsf-${id}`]?.name || "Terminal";
      if (!url) return "";
      return `<a class="link-out press" href="${url}" target="_blank" rel="noopener" style="margin-top:4px">${poiIconSVG("ferry", 15)} ${esc(name)} guide & loading webcams${poiIconSVG("external", 12)}</a>`;
    }).filter(Boolean).join("");
    const driveUpLink = `<a class="link-out press" href="https://wsdot.com/ferries/vesselwatch/terminals.aspx" target="_blank" rel="noopener" style="margin-top:4px">${poiIconSVG("car", 15)} Real-time drive-up space & terminal cameras${poiIconSVG("external", 12)}</a>`;
    const liveBox = wsfOn() ? `<div id="ferryInfo" role="status" aria-live="polite" aria-label="Ferry terminal conditions" data-terminals="${ids.join(",")}"></div>` : "";
    return `${liveBox}<div class="ferry-terminal-links" style="margin:6px 0 10px">${termLinks}${driveUpLink}</div>`;
  }
  // ---------------------------------------------------------------- service alerts
  // Detours, closed or moved stops, canceled trips and other notices, from each agency's
  // GTFS-realtime alerts (through OneBusAway; Intercity Transit's own feed) and, with an access
  // code, Washington State Ferries' bulletins. Checked every few minutes.
  const ALERT_MS = 4 * 60000;
  const alerts = { list: [], road: [], sources: new Map(), byRoute: new Map(), byStop: new Map(), got: 0, polling: false, failed: 0 };
  const STOP_PREFIX = { 1: "kcm", 23: "kcm", 40: "st", 29: "ct", 3: "pt", 97: "et", 20: "kt", 95: "wsf", 19: "it" };
  function parseAlerts(u8) {
    const r = { b: u8, p: 0 }, td = new TextDecoder(), out = [];
    const vi = () => varint(r);
    const str = () => { const n = vi(), t = td.decode(u8.subarray(r.p, r.p + n)); r.p += n; return t; };
    const msg = (end, fn) => { while (r.p < end) { const tag = vi(), f = Math.floor(tag / 8), wt = tag & 7; if (!fn(f, wt)) skipField(r, wt); } };
    const sub = (fn) => { const n = vi(), end = r.p + n; msg(end, fn); r.p = end; return true; };
    // a translated text: the English one when there's a choice
    const tstr = () => {
      let first = "", en = "";
      sub((f, wt) => {
        if (f !== 1 || wt !== 2) return false;
        let text = "", lang = "";
        sub((g, w) => { if (g === 1 && w === 2) { text = str(); return true; } if (g === 2 && w === 2) { lang = str(); return true; } return false; });
        if (!first) first = text;
        if (!en && (!lang || /^en/i.test(lang))) en = text;
        return true;
      });
      return en || first;
    };
    msg(u8.length, (f, wt) => {
      if (f !== 2 || wt !== 2) return false; // FeedMessage.entity
      const a = { id: "", periods: [], ents: [], effect: 0, url: "", header: "", desc: "" };
      let isAlert = false;
      sub((f2, wt2) => {
        if (f2 === 1 && wt2 === 2) { a.id = str(); return true; }
        if (f2 !== 5 || wt2 !== 2) return false; // FeedEntity.alert
        isAlert = true;
        return sub((f3, wt3) => {
          if (f3 === 1 && wt3 === 2) { const q = { s: 0, e: 0 }; sub((g, w) => { if (w === 0 && (g === 1 || g === 2)) { const v = vi(); if (g === 1) q.s = v; else q.e = v; return true; } return false; }); a.periods.push(q); return true; }
          if (f3 === 5 && wt3 === 2) {
            const e = {};
            sub((g, w) => {
              if (g === 1 && w === 2) { e.agency = str(); return true; }
              if (g === 2 && w === 2) { e.route = str(); return true; }
              if (g === 4 && w === 2) {
                e.trip = true;
                return sub((h, x) => {
                  if (h === 1 && x === 2) { e.tripId = str(); return true; }
                  if (h === 2 && x === 2) { e.tripTime = str(); return true; }
                  if (h === 3 && x === 2) { e.tripDate = str(); return true; }
                  if (h === 5 && x === 2) { const route = str(); e.route ||= route; return true; }
                  if (h === 6 && x === 0) { const dir = vi() + 1; e.dir ||= dir; return true; }
                  return false;
                });
              }
              if (g === 5 && w === 2) { e.stop = str(); return true; }
              if (g === 6 && w === 0) { e.dir = vi() + 1; return true; } // one direction only
              return false;
            });
            a.ents.push(e);
            return true;
          }
          if (f3 === 7 && wt3 === 0) { a.effect = vi(); return true; }
          if (f3 === 8 && wt3 === 2) { a.url = tstr().trim(); return true; }
          if (f3 === 10 && wt3 === 2) { a.header = tstr(); return true; }
          if (f3 === 11 && wt3 === 2) { a.desc = tstr(); return true; }
          return false;
        });
      });
      if (isAlert) out.push(a);
      return true;
    });
    return out;
  }
  // how much it matters: a trip or service that isn't running (2), a change to how it runs (1), or a notice (0).
  // What the notice was found to be decides; only one that fits no kind is judged by its effect and words.
  function alertLevel(text, effect, scope) {
    const k = scope && scope.kind;
    if (k === "route" || k === "segment") return 2;
    if (k === "trip") return /cancel/i.test(scope.label) ? 2 : 1;
    if (k === "delay") return effect === 3 || /\b(significant|major|severe|long) delays?\b/i.test(text) ? 2 : 1;
    if (k === "facility") return scope.out ? 1 : 0; // a full or closed car park changes no trip
    if (k) return 1;
    if ([1, 2, 3].includes(effect) || /\b(cancel+ed|cancel+ations?|suspended|no service|not (be )?(running|operating|serving)|out of service|significant delays?|major delays?|disrupt|tie[- ]?up|tied up)/i.test(text)) return 2;
    if ([4, 6, 9].includes(effect) || /\b(detour|re-?rout|relocat|closed|closure|moved|temporar|skip|bypass|delay|reduced|shuttle|unavailable)/i.test(text)) return 1;
    return 0;
  }
  // The stops a notice takes away, by number. Metro's notices go on to list the stops to use instead
  // ("Get on/off at: Stop #..."), and those are open (Dec 23: one closed stop with ten to use instead
  // read "11 stops closed"). A heading that names its stop says it all; otherwise the "Affected stops"
  // list, joined with the stops the feed names.
  function lostStops(title, desc, ents) {
    const ids = (t) => [...String(t || "").matchAll(/\bstops?\s*#?\s*(\d{3,})/gi)].map((m) => m[1]);
    const inTitle = new Set(ids(title));
    if (inTitle.size) return inTitle.size;
    const lost = String(desc || "").replace(/\b(?:get|board|exit)\b[^\n:]{0,60}\bat\s*:[\s\S]*?(?=\n\s*(?:affected|closed|skipped)\b[^\n:]*:|$)/gi, "\n");
    const named = new Set(ids(lost));
    const fed = new Set((ents || []).filter((e) => e.stop).map((e) => String(e.stop).replace(/^\d+_/, "")));
    return Math.max(named.size, fed.size);
  }
  // Station equipment and parking: the trains and buses still stop there
  const FACILITY = [
    [/\belevators?\b/i, "Elevator out", "Elevator notice"], [/\bescalators?\b/i, "Escalator out", "Escalator notice"],
    [/\b(parking|park(?:ed)? cars?|garages?)\b/i, "Parking", "Parking"], [/\b(bike|bicycle) (cages?|lockers?|parking|racks?)\b/i, "Bike parking", "Bike parking"],
    [/\b(restrooms?|ticket (vending )?machines?|pedestrian bridge)\b/i, "Station notice", "Station notice"],
  ];
  // What a notice actually takes away, from what it names (GTFS-realtime informed_entity: a trip, a
  // stop, a route), its effect and its words. Dec 12: one cancelled 3:43 PM trip of the 67, named by
  // route only, struck the 67 out everywhere as "Route Temporarily Suspended" while four buses ran.
  //   kind: trip (trips cancelled) | detour | segment (part of the line) | moved (a stop moved) |
  //         stops (stops closed or skipped) | route (the whole route) | delay | snow | null (a notice) |
  //         schedule (a holiday, reduced or adjusted timetable: the timetable says which trips run) |
  //         facility (an elevator, a car park: the service itself is unchanged; `out` for step-free ways)
  //   label: what the card says ("1 trip cancelled", "Stop moved", "3 stops skipped", ...)
  //   trips: [{ t: seconds after midnight, from: stop name }] when the words give the trip's time
  // The heading is read before the details: Dec 23, a line about car parks or a "modified schedule"
  // heading was filed under a word further down ("closed", "no service on Christmas Day").
  const EFFECT = { NO_SERVICE: 1, REDUCED: 2, DELAYS: 3, DETOUR: 4, MODIFIED: 6, STOP_MOVED: 9 };
  // The routes a notice names as a whole: with no trip, stop or direction, or with both directions.
  function wholeRouteKeys(ents) {
    const dirs = new Map(), whole = new Set(), key = (e) => `${e.agency || ""}_${e.route}`;
    for (const e of ents) {
      if (!e.route || e.trip || e.stop) continue;
      if (!e.dir) { whole.add(key(e)); continue; }
      const d = dirs.get(key(e)) || new Set();
      dirs.set(key(e), d.add(e.dir));
      if (d.size > 1) whole.add(key(e));
    }
    return whole;
  }
  function alertScope(ents, effect, title, desc) {
    ents = ents || [];
    const head = String(title || ""), text = `${head}\n${desc || ""}`;
    const CANCEL = /\b(cancel+ed|cancel+ations?|not (be )?(operating|running|run|operate|in service)|will not (run|operate)|won't (run|operate)|suspended|no service|missed|dropped)\b/i;
    const cancel = effect === EFFECT.NO_SERVICE || CANCEL.test(text);
    const tripIds = new Set(ents.filter((e) => e.trip).map((e) => e.tripId || "?"));
    const times = [];
    const timeRe = /\b(\d{1,2}):(\d{2})\s*([ap])\.?\s?m\b\.?(?:\s+(?:from|departing|leaving)\s+([^()\n.;,]+?(?:\s*&\s*[^()\n.;,]+?)?)(?=\s*\(|\s+(?:is|are|will|has|to|toward|cancel+ed)\b|[.;,\n]|$))?/gi;
    let m;
    while ((m = timeRe.exec(text))) {
      const h = (+m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0);
      times.push({ t: h * 3600 + +m[2] * 60, from: (m[4] || "").trim() });
    }
    const none = (kind, label, more) => ({ kind, label, trips: [], n: 0, ...more });
    const plural = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
    const aboutService = /\bstop\s*#|\bbus stops?\b|\bfollowing stops?\b|\b(trips?|sailings?|departures?)\b|\bre-?rout|\bdetour/i.test(head);
    if (!aboutService && !tripIds.size) {
      const f = FACILITY.find(([re]) => re.test(head));
      if (f) {
        const access = /elevator|escalator/i.test(f[1]);
        const out = access && /\b(out of (service|order)|unavailable|inaccessible|not (be )?(available|accessible|working|in service|operating)|closed|closure|down|outage|maintenance)\b/i.test(text);
        return none("facility", out ? f[1] : f[2], { out });
      }
    }
    // a holiday or adjusted timetable: which trips run is the timetable's to say, not a suspension
    const HOLIDAY = /\b(christmas|new year'?s?|thanksgiving|holidays?|memorial day|labor day|independence day|july (4|fourth)|juneteenth|mlk|martin luther king|presidents'? day|veterans day)\b/i;
    const TIMETABLE = /\b(modified|reduced|holiday|special|adjusted|revised|weekend|sunday|saturday|winter|spring|summer|fall|autumn)\s+(\w+\s+){0,2}(schedules?|service|timetables?)\b|\b(service|schedule)\b[^.\n]{0,60}\b(is|will be) (reduced|modified|adjusted)\b/i;
    if (!tripIds.size && !/\bre-?rout|\bdetour|\bstop\s*#|\b(cancel+ed|cancel+ations?)\b/i.test(head)
      && (TIMETABLE.test(head) || (HOLIDAY.test(head) && /\b(service|schedules?|closed|operat\w*|run(s|ning)?|end(s|ing)?)\b/i.test(head)))) {
      const label = HOLIDAY.test(head) ? "Holiday schedule" : /\breduced\b/i.test(head) || effect === EFFECT.REDUCED ? "Reduced service" : "Schedule change";
      return none("schedule", label);
    }
    const tripWords = (/\btrips?\b|\b(run|departure|sailing)s?\b/i.test(text) && (times.length > 0 || /\b(scheduled|departing|leaving|the following)\b/i.test(text)))
      || /\b(trip|sailing|run|departure)\b[^.\n]{0,60}\b(cancel+ed|not (be )?(operating|running))\b|\bcancel+ed (trip|sailing|run|departure)\b/i.test(text);
    const nStops = lostStops(title, desc, ents);
    const routeOnly = ents.some((e) => e.route && !e.trip && !e.stop);
    // one trip or a few, by its trip id or by its scheduled time
    // (Community Transit's headings are cut at about 225 characters, sometimes before the word that says what happened)
    const listed = times.length > 0 && /\btrips? (departing|leaving|scheduled) at\b/i.test(head);
    if (tripIds.size || listed || (tripWords && cancel && !/\b(all|every)\s+trips\b/i.test(text))) {
      const n = tripIds.size || Math.max(1, new Set(times.map((x) => x.t)).size);
      return { kind: "trip", label: cancel ? plural(n, "trip cancelled", "trips cancelled") : plural(n, "trip changed", "trips changed"), trips: times, n };
    }
    if (snowSays(text).route) return none("snow", "Snow route");
    const DELAY = /\bdelay(s|ed)?\b/i;
    if (DELAY.test(head) && !/\bre-?rout|\bdetour|\bclosed\b|\bcancel/i.test(head)) return none("delay", "Delays");
    // a ferry has no streets to be sent around: a bulletin's "detour" is the road outside the terminal
    const REROUTE = /\b(detour(ed|s)?|re-?rout(ed|ing|e))\b/i;
    if (effect === EFFECT.DETOUR || REROUTE.test(head) || (REROUTE.test(text) && !ents.some((e) => e.route === "wsf"))) return none("detour", "Detour", { n: nStops });
    // "shuttle" the replacement, not a route called one ("Valley Shuttle")
    const SHUTTLE = /\bbus bridge\b|\bshuttle (bus(es)?|vans?|trains?)\b|\b(free|replacement|by|via|use|using|take|board) (a |the )?shuttles?\b|\bshuttles (are|will|run|operat|replac)/i;
    if (SHUTTLE.test(text) || /\bsingle[- ]track(ing)?\b/i.test(text) || (cancel && /\b(no|not running|suspended|closed)\b[^.]*\bbetween\b[^.]+\band\b/i.test(text))) {
      return none("segment", SHUTTLE.test(text) ? "Shuttle for part of the line" : "Part of the line", { n: nStops });
    }
    if (effect === EFFECT.STOP_MOVED || (nStops || /\bstops?\b/i.test(text)) && /\b(relocat(ed|ing|ion)|moved|temporary stop|temporarily (moved|located)|use (the )?(temporary )?stop)\b/i.test(text)) {
      return none("moved", nStops > 1 ? `${nStops} stops moved` : "Stop moved", { n: Math.max(1, nStops) });
    }
    // "Stop #45175 revised", with other stops to use: nothing stops at it
    const useOthers = /\bstop\s*#/i.test(head) && /\bget on\b[^\n:]{0,40}\bat\s*:/i.test(desc || "") && !/\bnew stop\b/i.test(head);
    if (nStops && (useOthers || /\b(closed|closure|skip(ped|s)?|bypass(ed)?|not (be )?serv(ed|ing)|(will not|no longer) serve|no service at|out of service)\b/i.test(text))) {
      const skip = /\b(skip(ped|s)?|bypass(ed)?|not (be )?serv(ed|ing)|(will not|no longer) serve)\b/i.test(head) || (!useOthers && !/\b(closed|closure)\b/i.test(text));
      return none("stops", nStops === 1 ? (skip ? "Stop skipped" : "Stop closed") : `${nStops} stops ${skip ? "skipped" : "closed"}`, { n: nStops });
    }
    // the whole route: the heading (or the feed's own effect) says so, not a line in the details
    if ((effect === EFFECT.NO_SERVICE || CANCEL.test(head)) && (routeOnly || !ents.length)) {
      if (ents.length && !wholeRouteKeys(ents).size) return none("segment", "One direction suspended");
      const w = /\bfrom\s+(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)\s+(?:to|until)\s+(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)/i.exec(head);
      return none("route", w ? `No service ${w[1]} – ${w[2]}` : "Route suspended");
    }
    if (effect === EFFECT.DELAYS || DELAY.test(text)) return none("delay", "Delays");
    return none(null, "");
  }
  // the same notice sent twice: the stops each route skips are those of both
  const joinPairs = (to, from) => { if (to.pairs) from.pairs?.forEach((rs, id) => to.pairs.set(id, new Set([...(to.pairs.get(id) || []), ...rs]))); };
  // Agency feed alerts -> { id, agency, title, desc, url, level, scope, start, end, routes, stops }
  function readAlerts(feedAgency, raw, now) {
    const out = [];
    for (const a of raw) {
      const live = !a.periods.length || a.periods.some((q) => (!q.s || q.s <= now + 3600) && (!q.e || q.e >= now));
      if (!live) continue;
      const whole = wholeRouteKeys(a.ents);
      const routes = new Set(), stops = new Set(), wholeRoutes = new Set(), pairs = new Map(); // pairs: stop → the routes named with it
      const selectors = new Map();
      let agencyWide = !a.ents.length;
      for (const e of a.ents) {
        const ag = e.agency && e.agency !== "0" ? e.agency : feedAgency;
        selectors.set(JSON.stringify([ag, e.route, e.dir, e.tripId, e.tripDate, e.tripTime]), e);
        if (e.agency && !e.route && !e.stop && !e.trip) agencyWide = true;
        // a notice naming a route AND a stop, a trip or a direction is about that part of it, not the whole route
        if (e.route) { const r = RTMAP.get(`${ag}_${e.route}`); if (r) { routes.add(r.id); if (whole.has(`${e.agency || ""}_${e.route}`)) wholeRoutes.add(r.id); } }
        if (e.stop) {
          const id = LIVESTOP.own.get(`${ag}_${e.stop}`) || `${STOP_PREFIX[ag] || ag}-${e.stop}`;
          const r = e.route && RTMAP.get(`${ag}_${e.route}`);
          stops.add(id);
          if (r) pairs.set(id, (pairs.get(id) || new Set()).add(r.id));
        }
      }
      // some feeds put the whole notice in the title: its first line is the title
      let title = (a.header || "").trim(), desc = (a.desc || "").trim();
      const nl = title.indexOf("\n");
      if (nl > 0) { desc = (title.slice(nl + 1).trim() + (desc ? "\n\n" + desc : "")).trim(); title = title.slice(0, nl).trim(); }
      if (!title) continue;
      const start = Math.min(...a.periods.map((q) => q.s || Infinity), Infinity), end = Math.max(...a.periods.map((q) => q.e || 0), 0);
      const scope = alertScope(a.ents, a.effect, title, desc);
      out.push({ id: `${feedAgency}:${a.id || title}`, agency: feedAgency, title, desc, url: /^https?:/i.test(a.url) ? a.url : "",
        level: alertLevel(title + " " + desc, a.effect, scope), scope, start: isFinite(start) ? start : 0, end, routes, stops, wholeRoutes, pairs,
        periods: a.periods.map((q) => [q.s || 0, q.e || 0]), agencyWide: agencyWide && !routes.size && !stops.size,
        tripSelector: !agencyWide && selectors.size === 1 && a.effect !== EFFECT.DETOUR ? selectors.values().next().value : null });
    }
    return out;
  }
  // WSF bulletins name their routes by terminal ("Faunt/Va/SW", "Sea/Bi", "Ed/King")
  const WSF_ROUTE_WORDS = [
    [/\bfaunt|\bva(shon)?\b|\bsw\b|southworth/i, ["wsf-fauntleroy-southworth", "wsf-fauntleroy-vashon-island", "wsf-southworth-vashon-island"]],
    [/sea(ttle)?\s*\/\s*bi|bainbridge/i, ["wsf-seattle-bainbridge-island"]],
    [/sea(ttle)?\s*\/\s*br|bremerton/i, ["wsf-seattle-bremerton"]],
    [/\bed(m|monds)?\s*\/\s*king|kingston/i, ["wsf-edmonds-kingston"]],
    [/muk(ilteo)?\s*\/\s*clin|clinton/i, ["wsf-clinton-mukilteo"]],
    [/\bpd\s*\/\s*tah|point defiance|tahlequah/i, ["wsf-point-defiance-tahlequah"]],
  ];
  // the San Juan Islands and Port Townsend–Coupeville, by the words a bulletin heading uses
  function wsfIslandRoutes(head) {
    const out = [];
    if (/port\s*townsend|coupeville|keystone|\bpt\s*\/\s*cou|\bcou\s*\/\s*pt/i.test(head)) out.push("wsf-coupeville-port-townsend");
    // "Friday" alone is the day ("Friday sailings"): the harbor is "Friday Harbor", "Friday Hbr" or "Lopez/Friday"
    const named = [["friday", /\bfriday\s+h(arbor|br)|\/\s*friday\b|\bfriday\s*\//i], ["lopez", /\blopez/i], ["orcas", /\borcas/i], ["shaw", /\bshaw/i]]
      .filter(([, re]) => re.test(head)).map(([n]) => n);
    const sj = ROUTES.filter((r) => /^wsf-(anacortes|friday-harbor|lopez-island|orcas-island|shaw-island)/.test(r.id)).map((r) => r.id);
    if (named.length) out.push(...sj.filter((id) => named.some((n) => id.includes(n))));
    else if (/san\s*juans?|\bana(cortes)?\b|\bsj\b|inter-?island/i.test(head) && !/sidney/i.test(head)) out.push(...sj);
    return out;
  }
  // Feed text (WSF bulletins, WSDOT alerts) can carry HTML. DOMParser builds an inert document:
  // unlike innerHTML on a live element, it never runs handlers or loads images from that markup.
  const stripHTML = (h) => {
    const doc = new DOMParser().parseFromString(String(h || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n"), "text/html");
    return (doc.body.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
  };
  // WSF gives a bulletin only its publishing time. When it says "No service on Dec. 24", that day is when it holds
  // ([start, end] in seconds), so the route isn't struck out two days early.
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  function bulletinDays(title, published) {
    const re = /\b(Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})\b(?:\s*(?:-|–|to|through|and|&)\s*(\d{1,2})\b(?!:|\s*[ap]\.?m))?/gi;
    const days = [...title.matchAll(re)].flatMap((m) => [m[2], m[3]].filter(Boolean).map((d) => [MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), +d]));
    if (!days.length) return null;
    const from = pacificAt(new Date(published)).ymd, y = +from.slice(0, 4), m0 = +from.slice(4, 6) - 1;
    const at = ([m, d], more) => {
      const day = new Date(Date.UTC(y + (m < m0 - 6 ? 1 : m > m0 + 6 ? -1 : 0), m, d + more)).toISOString().slice(0, 10);
      return wallToInstant(`${day}T00:00`).getTime() / 1000;
    };
    const start = at(days[0], 0), end = at(days[days.length - 1], 1) - 1;
    // "until Friday, Dec. 25": it is over when that day begins; "through Dec. 25" takes that day too
    const till = /\b(until|through|thru)\s+(?:\w+day,?\s+)?[a-z]+\.?\s+\d/i.exec(title);
    if (till && days.length === 1) {
      const t = /^\d*,?\s+(?:at\s+)?(\d{1,2})(?::(\d\d))?\s*([ap])\.?m/i.exec(title.slice(till.index + till[0].length)); // "... at 5:00 PM"
      const secs = t ? ((+t[1] % 12) + (/p/i.test(t[3]) ? 12 : 0)) * 3600 + (+t[2] || 0) * 60 : /until/i.test(till[1]) ? 0 : 86400;
      return [published / 1000, start + secs - 1];
    }
    if (/\b(starting|beginning|effective|from|since|as of)\b/i.test(title) && days.length === 1) return [start, 0];
    return end >= start ? [start, end] : null;
  }
  function wsfAlerts(list, now) {
    const out = [];
    for (const b of list || []) {
      const title = (b.AlertFullTitle || b.RouteAlertText || "").trim();
      if (!title) continue;
      const head = title.split(/ - |: /)[0];
      let ids = [];
      if (b.AllRoutesFlag) ids = ROUTES.filter((r) => r.id.startsWith("wsf-")).map((r) => r.id);
      else {
        for (const [re, rs] of WSF_ROUTE_WORDS) if (re.test(head)) ids.push(...rs);
        ids.push(...wsfIslandRoutes(head));
      }
      ids = [...new Set(ids)].filter((id) => RBY[id] && LINEIDX[id] != null);
      // a bulletin that names no route this map has is still the ferry system's news: keep it with the agency
      const desc = stripHTML(b.BulletinText || b.HomepageAlertText || "");
      const scope = alertScope([{ route: "wsf" }], 0, title, desc);
      const days = scope.kind === "route" ? bulletinDays(title, wsfDate(b.PublishDate)) : null;
      out.push({ id: `95:${b.BulletinID}`, agency: "95", title, desc, url: "https://wsdot.wa.gov/travel/washington-state-ferries",
        level: alertLevel(title + " " + desc, 0, scope), scope, start: days ? days[0] : Math.round(wsfDate(b.PublishDate) / 1000), end: days ? days[1] : 0, routes: new Set(ids), stops: new Set(),
        agencyWide: !ids.length });
    }
    return out;
  }
  function roadNotices(list, now) {
    if (!Array.isArray(list)) return [];
    const R = META.region;
    return list.filter((a) => {
      const start = wsfDate(a.StartTime) / 1000, end = wsfDate(a.EndTime) / 1000;
      const inRegion = (p) => p && Number.isFinite(p.Latitude) && Number.isFinite(p.Longitude)
        && p.Longitude >= R.west && p.Longitude <= R.east && p.Latitude >= R.south && p.Latitude <= R.north;
      return a.HeadlineDescription && !/^closed$/i.test(a.EventStatus || "") && (!end || end >= now) && (!start || start <= now + 3600)
        && (inRegion(a.StartRoadwayLocation) || inRegion(a.EndRoadwayLocation));
    }).map((a) => ({ id: `wsdot:${a.AlertID}`, agency: "wsdot", title: stripHTML(a.HeadlineDescription),
      desc: stripHTML(a.ExtendedDescription || ""), url: "https://wsdot.com/Travel/Real-time/Map/",
      level: /^(highest|high)$/i.test(a.Priority) ? 2 : /^medium$/i.test(a.Priority) ? 1 : 0,
      start: wsfDate(a.StartTime) / 1000, end: wsfDate(a.EndTime) / 1000, routes: new Set(), stops: new Set(),
    })).sort((a, b) => b.level - a.level || b.start - a.start);
  }
  function retryDelayMs(resp, fallbackMs = 60000) {
    const raw = resp?.headers?.get?.("Retry-After");
    if (!raw) return fallbackMs;
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec > 0) return Math.min(300000, Math.max(15000, sec * 1000));
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.min(300000, Math.max(15000, at - Date.now()));
    return fallbackMs;
  }
  function feedOrigin(url) { try { return new URL(url, location.href).origin; } catch { return url; } }
  function originPaused(origin) { return live.hostPause && Date.now() < (live.hostPause.get(origin) || 0); }
  function pauseOrigin(origin, ms) { live.hostPause = live.hostPause || new Map(); live.hostPause.set(origin, Date.now() + ms); }

  async function pollAlerts() {
    if (!LIVE || alerts.polling || document.hidden || Date.now() - alerts.got < ALERT_MS - 5000) return;
    alerts.polling = true;
    const now = Date.now() / 1000, found = [];
    alerts.failed = 0;
    const remember = (key, list) => alerts.sources.set(key, { at: Date.now(), list });
    try {
      const obaSources = (LIVE.key && LIVE.alerts ? LIVE.agencies : []).map((a) => [a, `${LIVE.alerts}/${a}.pb?key=${encodeURIComponent(LIVE.key)}`]);
      const extByOrigin = new Map();
      for (const f of (LIVE.feeds || []).filter((x) => x.alerts)) {
        const org = feedOrigin(f.alerts);
        if (!extByOrigin.has(org)) extByOrigin.set(org, []);
        extByOrigin.get(org).push([f.agency, f.alerts]);
      }
      const runOba = async () => {
        for (const [a, url] of obaSources) {
          if (Date.now() < live.pauseUntil) { alerts.failed++; continue; }
          try {
            const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
            if (r.status === 429) { live.pauseUntil = Date.now() + retryDelayMs(r); alerts.failed++; continue; }
            if (!r.ok) throw new Error("alerts unavailable");
            remember(a, readAlerts(a, parseAlerts(new Uint8Array(await r.arrayBuffer())), now));
          } catch (e) { alerts.failed++; }
          await new Promise((ok) => setTimeout(ok, 200));
        }
      };
      const extTasks = [...extByOrigin.entries()].map(async ([org, list]) => {
        for (const [a, url] of list) {
          if (originPaused(org)) { alerts.failed++; continue; }
          try {
            const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
            if (r.status === 429) { pauseOrigin(org, retryDelayMs(r)); alerts.failed++; continue; }
            if (!r.ok) throw new Error("alerts unavailable");
            remember(a, readAlerts(a, parseAlerts(new Uint8Array(await r.arrayBuffer())), now));
          } catch (e) { alerts.failed++; }
        }
      });
      if (wsfOn()) extTasks.push((async () => {
        try {
          const list = await jsonp(`${LIVE.wsf.base}/schedule/rest/alerts?apiaccesscode=${encodeURIComponent(LIVE.wsf.code)}`);
          if (!Array.isArray(list)) throw new Error("bulletins unavailable");
          remember("wsf", wsfAlerts(list, now));
        } catch (e) { alerts.failed++; }
      })());
      if (hasCode(LIVE.wsdot?.code)) extTasks.push((async () => {
        try {
          const list = await jsonp(`${LIVE.wsdot.alerts}?AccessCode=${encodeURIComponent(LIVE.wsdot.code)}`);
          if (!Array.isArray(list)) throw new Error("road notices unavailable");
          remember("roads", roadNotices(list, now));
        } catch (e) { alerts.failed++; }
      })());
      await Promise.allSettled([runOba(), ...extTasks]);
    } finally {
      alerts.polling = false;
    }
    alerts.road = [];
    for (const [key, source] of alerts.sources) {
      if (Date.now() - source.at > 15 * 60000) { alerts.sources.delete(key); continue; }
      const current = source.list.filter((a) => !a.end || a.end >= now);
      if (key === "roads") alerts.road = current; else found.push(...current);
    }
    // the same notice can come through two agencies' feeds: keep it once, with every route it names
    const byText = new Map();
    for (const a of found) {
      if (!a.agencyWide && !a.routes.size && ![...a.stops].some((sid) => stopIndex[sid])) continue; // nothing on this map
      // identical notices (the same text, dates and agency family) merge; a different description,
      // time window or agency stays its own notice
      const k = [a.title, a.desc, a.start, a.end].join("\u0001").toLowerCase().replace(/\s+/g, " ")
        + (tripCancellation(a) && a.tripSelector ? JSON.stringify(a.tripSelector) : ""); // the same words about two trips are two notices
      const prev = byText.get(k);
      if (prev) { if (a.wholeRoutes) { if (!prev.wholeRoutes) prev.wholeRoutes = new Set(); a.wholeRoutes.forEach((x) => prev.wholeRoutes.add(x)); } joinPairs(prev, a); a.routes.forEach((x) => prev.routes.add(x)); a.stops.forEach((x) => prev.stops.add(x)); prev.level = Math.max(prev.level, a.level); }
      else byText.set(k, a);
    }
    // one agency saying the same thing twice of the same routes (Community Transit sends "Route 901: Snow
    // route in effect" once for a direction and once for its stops): one notice, with both details
    const byHead = new Map();
    for (const [k, a] of [...byText]) {
      if (tripCancellation(a) || /\b(trip|sailing)s?\b/i.test(a.title)) continue;
      const h = [a.agency, a.title.toLowerCase(), [...a.routes].sort(), a.scope?.kind, a.end].join("|"), first = byHead.get(h);
      if (!first) { byHead.set(h, a); continue; }
      if (a.desc && !first.desc.includes(a.desc)) first.desc = [first.desc, a.desc].filter(Boolean).join("\n\n");
      a.stops.forEach((x) => first.stops.add(x));
      a.wholeRoutes?.forEach((x) => first.wholeRoutes?.add(x));
      joinPairs(first, a);
      first.level = Math.max(first.level, a.level);
      first.start = first.start && a.start ? Math.min(first.start, a.start) : 0;
      // no periods means always in force
      first.periods = first.periods?.length && a.periods?.length ? [...first.periods, ...a.periods] : [];
      byText.delete(k);
    }
    const notices = [...byText.values()].sort((x, y) => (y.level - x.level) || (y.start - x.start));
    indexAlerts(notices, now);
    alerts.got = Date.now();
    alerts.polling = false;
    onAlerts();
  }
  function indexAlerts(notices, now) {
    alerts.list = distinctAlertTrips(notices, now);
    alerts.byRoute = new Map(); alerts.byStop = new Map();
    for (const a of notices) {
      for (const id of a.routes) { if (!alerts.byRoute.has(id)) alerts.byRoute.set(id, []); alerts.byRoute.get(id).push(a); }
      for (const id of a.stops) { if (!alerts.byStop.has(id)) alerts.byStop.set(id, []); alerts.byStop.get(id).push(a); }
    }
    updateSnow();
  }
  // Keep the original notices in the route index so each can still cancel a departure in its own window.
  function distinctAlertTrips(list, now = Date.now() / 1000) {
    const seen = [], out = [];
    const day = (t) => t && pacificAt(new Date(t * 1000)).ymd;
    const dates = /\b(?:today|tomorrow|tonight|yesterday|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d+|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b/g;
    const direction = /\b(?:north|south|east|west)bound\b|\((?:nb|sb|eb|wb)\)|\b(?:to|toward)\s+(.+?)(?=\s+(?:scheduled|departing|leaving|is|cancel+ed)\b|[.,\n]|$)/g;
    for (const a of list) {
      const s = a.tripSelector, trips = a.scope?.trips;
      const text = (a.title + "\n" + a.desc).toLowerCase();
      if (!s?.route || a.routes.size !== 1 || !tripCancellation(a) || a.scope.n !== 1 || !alertActive(a, now)
        || /\b(?:trips|sailings|departures|all routes|other trip)\b/.test(text) || /\b(?:detour|re-?rout)/i.test(a.title)
        || new Set(trips.map(({ t, from }) => JSON.stringify([t, from.toLowerCase()]))).size > 1
        || (!s.tripId && (trips.length !== 1 || !trips[0].from))) { out.push(a); continue; }
      const head = a.title.toLowerCase().replace(/\s+(?:due to|because of|because)\b.*$/, "").replace(/[.!]+$/, "").replace(/\s+/g, " ");
      const days = (a.periods?.length ? a.periods : [[a.start, a.end]]).map(([start, end]) => [day(start), day(end)]).sort();
      const key = JSON.stringify([a.agency, s.agency && s.agency !== "0" ? s.agency : a.agency, [...a.routes], [...a.stops].sort(), days,
        [...new Set(text.match(dates))].sort()]);
      const dirs = [...new Set(head.match(direction))].sort().join("|");
      const twin = ({ key: k, head: h, dirs: d, notice: b }) => {
        const t = b.tripSelector;
        if (k !== key || (s.dir && t.dir && s.dir !== t.dir) || (s.tripDate && t.tripDate && s.tripDate !== t.tripDate)
          || (s.tripTime && t.tripTime && s.tripTime !== t.tripTime) || (dirs && d && dirs !== d)) return false;
        return s.tripId && t.tripId ? s.tripId === t.tripId
          : (head === h || (dirs && dirs === d)) && trips.length === 1 && b.scope.trips.length === 1 && trips[0].t === b.scope.trips[0].t
            && trips[0].from && trips[0].from.toLowerCase() === b.scope.trips[0].from.toLowerCase();
      };
      const entry = { key, head, dirs, notice: a };
      const match = seen.find((group) => group.entries.every(twin));
      if (!match) { seen.push({ entries: [entry], at: out.length }); out.push(a); }
      else {
        match.entries.push(entry);
        const best = out[match.at];
        if (a.title.length + a.desc.length > best.title.length + best.desc.length) out[match.at] = a;
      }
    }
    return out;
  }
  const routeAlerts = (id) => alerts.byRoute.get(id) || [];
  // which routes the current notices put on snow routing
  function updateSnow() {
    const routes = new Set(), by = new Map();
    let all = false, esn = false;
    for (const a of alerts.list) {
      if (!alertActive(a)) continue;
      const says = snowSays(`${a.title}\n${a.desc}`);
      if (says.esn) esn = true;
      if (!says.route) continue;
      if (a.routes.size) a.routes.forEach((id) => { routes.add(id); by.set(id, a.agency); });
      else if (a.agency === "1") all = true; // Metro, naming no route: every route it has a snow path for
    }
    const key = [all, esn, [...routes].sort()].join("|");
    if (key === snow.key) return;
    const was = snowOn();
    Object.assign(snow, { routes, by, all, esn, key });
    if (!snowOn()) snow.hidden = false;
    if (snowOn() && !was && !snow.told) {
      snow.told = true;
      showToast(snow.esn ? "Metro's Emergency Snow Network is in effect" : snowTold(), 4200);
    }
    // the emergency network: show it, once, unless the rider is busy elsewhere (the home card has a
    // button for it); they can turn that view off again
    if (snow.esn && !snow.esnShown) {
      snow.esnShown = true;
      if (!specialFilter && !selected && panelView === "home") { setSpecialFilter("snow"); return; }
    }
    syncSnow();
    refreshSnowPanel();
  }
  // names the routes while they are few: two buses in Lynnwood on snow routes are no news to most riders
  function snowTold() {
    const rs = snow.all ? [] : [...snow.routes].map((id) => RBY[id]).filter(Boolean).sort(tagOrder).map((r) => r.short || r.label || r.name);
    if (!rs.length || rs.length > 4) return "Snow routes are running";
    return `On snow routes: ${rs.length > 1 ? `${rs.slice(0, -1).join(", ")} and ${rs[rs.length - 1]}` : rs[0]}`;
  }
  function refreshSnowPanel() {
    const box = $("#routeSnow");
    if (box && selected?.type === "route" && RBY[selected.id]) box.innerHTML = snowRouteHTML(RBY[selected.id]);
    else if (!selected && panelView === "home") showHome(true);
  }
  // The county's layer -> route id -> its snow path. Left out: other routes' shuttles listed under a
  // route, and an old version of a piece (not "Active") that starts and ends where a current one does.
  function snowPathsFrom(geo) {
    const RIDE = { 671: "a", 672: "b", 673: "c", 674: "d", 675: "e", 676: "f" };
    const by = new Map();
    for (const f of (geo && geo.features) || []) {
      const p = f.properties || {}, g = f.geometry, n = p.RTE_NUM;
      if (!g || p.SHUTTLE_RTE === "Yes") continue;
      const id = [`metro-${n}`, `sound-transit-${n}`, RIDE[n] && `metro-${RIDE[n]}-line`].find((x) => x && RBY[x]);
      if (!id) continue;
      for (const c of g.type === "MultiLineString" ? g.coordinates : [g.coordinates]) {
        if (c.length < 2) continue;
        if (!by.has(id)) by.set(id, []);
        by.get(id).push({ c, now: p.STATUS === "Active" });
      }
    }
    const near = (a, b) => geoDist(a, b) < 200;
    const sameEnds = (a, b) => { const z = a.length - 1, y = b.length - 1; return (near(a[0], b[0]) && near(a[z], b[y])) || (near(a[0], b[y]) && near(a[z], b[0])); };
    const out = new Map();
    for (const [id, segs] of by) {
      const current = segs.filter((x) => x.now), seen = new Set(), keep = [];
      const label = RBY[id].label || RBY[id].short || "";
      for (const x of segs) {
        if (!x.now && current.some((q) => sameEnds(x.c, q.c))) continue;
        const k = x.c.join(";");
        if (seen.has(k) || seen.has([...x.c].reverse().join(";"))) continue;
        seen.add(k);
        keep.push({ type: "Feature", properties: { id, label: `${label} snow route` }, geometry: { type: "LineString", coordinates: x.c } });
      }
      if (keep.length) out.set(id, keep);
    }
    return out;
  }
  async function loadSnowPaths() {
    if (snow.paths || snow.loading || Date.now() - snow.failed < 60000) return;
    snow.loading = true;
    try {
      const r = await fetch(SNOW_GEO, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error("snow paths unavailable");
      const paths = snowPathsFrom(await r.json());
      if (!paths.size) throw new Error("snow paths unavailable");
      snow.paths = paths;
      snow.failed = 0;
    } catch (e) { snow.failed = Date.now(); }
    snow.loading = false;
    syncSnow();
    refreshSnowPanel();
  }
  // the routes whose snow path is on the map now: the ones on snow routing (all of the filter's in the
  // Snow Routes view), and only the open route's when a route is open
  function snowDrawIds() {
    if (!snow.paths) return [];
    const byHand = specialFilter === "snow";
    if (!byHand && (!snowOn() || snow.hidden)) return [];
    const sel = selected && selected.type === "route" ? selected.id : null;
    return [...snow.paths.keys()].filter((id) => (byHand || snow.all || snow.routes.has(id)) && (!sel || id === sel)
      && routeMatchesFilter(RBY[id]) && (specialFilter || enabledCat(CAT[RBY[id].cat]?.base || RBY[id].cat))).sort();
  }
  function syncSnow() {
    const src = map && map.getSource("snow");
    if (!src) return;
    if (specialFilter === "snow" || (snowOn() && !snow.hidden)) loadSnowPaths();
    const ids = snowDrawIds(), key = ids.join();
    if (key === snow.drawKey) return;
    snow.drawKey = key;
    snow.drawn = ids;
    src.setData({ type: "FeatureCollection", features: ids.flatMap((id) => snow.paths.get(id)) });
  }
  const snowMapsLink = (code) => { const m = SNOW_MAPS[code]; return m ? `<a href="${m.url}" target="_blank" rel="noopener">${esc(m.name)}'s snow route maps</a>` : "the agency's snow route maps"; };
  function snowCardHTML({ hide = true } = {}) {
    if (!snowOn()) return "";
    const rs = [...snow.routes].map((id) => RBY[id]).filter(Boolean).sort(tagOrder);
    // routes with no path to draw (before the county's layer is in, only the ones it can't have)
    const bare = rs.filter((r) => (snow.paths ? !snow.paths.has(r.id) : snow.by.get(r.id) !== "1"));
    const drawable = snow.all || (!!snow.paths && bare.length < rs.length);
    const what = snow.esn ? "Metro is running only its snow network. Other routes are stopped until it lifts."
      : snow.all ? "Metro has buses on their snow routes. Dashed lines show the county's snow paths."
      : `These routes are on their snow routes.${drawable ? " Dashed lines show the county's snow paths." : ""}`;
    const bareNote = [...new Set(bare.map((r) => snow.by.get(r.id)))].map((code) =>
      `<p>There's no snow path to draw for ${drawable && code === "1" ? "some Metro routes" : esc(SNOW_MAPS[code]?.name || "some routes")}${code === "29" ? " here. Tap a route for its snow map, or see all their" : ": see"} ${code === "29" ? `<a href="${SNOW_MAPS[29].url}" target="_blank" rel="noopener">snow route maps</a>` : snowMapsLink(code)}.</p>`).join("");
    const metro = snow.all || rs.some((r) => snow.by.get(r.id) === "1");
    return `<div class="snow-card" role="status">
      <h3><span class="snow-icon">${poiIconSVG("snow", 16)}</span>${snow.esn ? "Emergency Snow Network in effect" : "Snow routes are running"}</h3>
      <p>${what}</p>
      ${metro && snow.failed && !snow.paths ? `<p>Couldn't load the snow paths. See ${snowMapsLink("1")}.</p>` : ""}
      ${rs.length && !snow.all ? `<div class="snow-badges">${rs.map((r) => `<button type="button" class="press" data-snow-route="${esc(r.id)}" aria-label="${esc(routeTitle(r))}">${badgeHTML(r)}</button>`).join("")}</div>` : ""}
      ${bareNote}
      ${snow.esn && specialFilter !== "snow" ? `<button type="button" class="fchip" id="snowShowNet">Show the snow network</button>` : ""}
      ${hide && drawable ? `<button type="button" class="fchip" id="snowHide" aria-pressed="${!snow.hidden}">${snow.hidden ? "Show on map" : "Hide on map"}</button>` : ""}
    </div>`;
  }
  function bindSnowCard(opts) {
    // the panel is drawn again under the pointer: a label or key row that went away lets go of its highlight
    if (snowHover || trailHoverCat) setTimeout(() => {
      const on = (q) => !!body().querySelector(`${q}:hover, ${q}:focus-visible`);
      if (snowHover && !on(`[data-snow-route="${CSS.escape(snowHover)}"]`)) snowPreviewEnd();
      if (trailHoverCat && !on("[data-bike-cat]")) setBikeLegendHover(null);
    }, 300);
    $("#snowShowNet")?.addEventListener("click", () => setSpecialFilter("snow"), opts);
    $("#snowHide")?.addEventListener("click", () => { snow.hidden = !snow.hidden; syncSnow(); showHome(true); }, opts);
    for (const b of body().querySelectorAll("[data-snow-route]")) {
      const r = RBY[b.dataset.snowRoute];
      b.addEventListener("click", () => { clearTimeout(snowTimer); snowCam = null; snowLight(null); selectRoute(b.dataset.snowRoute); }, opts);
      if (!r || matchMedia("(hover: none)").matches) continue; // a finger only taps
      for (const ev of ["mouseenter", "focus"]) b.addEventListener(ev, () => snowPreview(r), opts);
      for (const ev of ["mouseleave", "blur"]) b.addEventListener(ev, snowPreviewEnd, opts);
    }
  }
  // Pointing at a route in the snow card lights it like any other line and fades the rest. These are
  // often far off the view (Lynnwood, while the map shows Seattle), so the map moves to show the whole
  // route, and goes back when the pointer leaves, unless the rider has moved the map meanwhile.
  let snowHover = null, snowCam = null, snowTimer = 0, snowMoves = false;
  function snowLight(id) {
    snowHover = id;
    for (const l of ["snow-case", "snow-line", "snow-label"]) if (map.getLayer(l)) map.setFilter(l, id ? ["==", ["get", "id"], id] : null);
  }
  function snowPreview(r) {
    if (!map || panelView !== "home") return;
    clearTimeout(snowTimer);
    if (!snowMoves) { snowMoves = true; map.on("movestart", (e) => { if (e.originalEvent) snowCam = null; }); }
    snowLight(r.id);
    focusRoute(r);
    snowTimer = setTimeout(() => {
      if (snowHover !== r.id || !r.bbox) return;
      const pad = fitPadding(), box = map.getContainer(), a = map.project([r.bbox[0], r.bbox[3]]), b = map.project([r.bbox[2], r.bbox[1]]);
      if (a.x >= pad.left && a.y >= 0 && b.x <= box.clientWidth && b.y <= box.clientHeight) return; // all of it is in view
      snowCam ||= { center: map.getCenter(), zoom: map.getZoom() };
      map.fitBounds([[r.bbox[0], r.bbox[1]], [r.bbox[2], r.bbox[3]]], { padding: padLeft(pad), maxZoom: Math.min(13, map.getZoom()), duration: 800 });
    }, 220); // passing over a label on the way elsewhere moves nothing
  }
  function snowPreviewEnd() {
    if (!snowHover) return;
    clearTimeout(snowTimer);
    snowLight(null);
    focusOff();
    snowTimer = setTimeout(() => {
      if (snowCam && panelView === "home" && !selected) map.easeTo({ ...snowCam, duration: 700 });
      snowCam = null;
    }, 350); // on to the next label: the map stays out until the pointer leaves them all
  }
  const onSnowRouting = (r) => snow.routes.has(r.id) || (snow.all && !!snow.paths?.has(r.id));
  function snowRouteHTML(r) {
    if (!onSnowRouting(r)) return "";
    const link = (url, text) => `<a href="${url}" target="_blank" rel="noopener">${esc(text)}</a>`;
    const page = metroMapPage(r);
    const own = page ? link(page, `Metro's route ${r.label || r.short} map`) : snowMapsLink(snow.by.get(r.id) || "1");
    // the county's path can miss a leg the printed map has, so the agency's map is always one tap away
    const what = snow.paths?.has(r.id) ? `Dashed lines show King County's snow path. Where it leaves the usual line, stops there may be skipped. Check ${own}: the county's path can miss parts.`
      : snow.by.get(r.id) === "29" ? `${link(ctSnowMap(r), "Community Transit's snow map of this route")} shows the parts it won't serve, in red.`
      : `There's no snow path to draw for it here: see ${own}.`;
    return `<div class="snow-banner"><span class="snow-icon">${poiIconSVG("snow", 16)}</span><span><strong>On its snow route:</strong> ${what}</span></div>`;
  }
  // the notice that cancels route r's trip leaving at clock time sec (seconds after midnight, Seattle)
  // from a stop named stopName: the time must match, and the stop too when the notice names one
  const normStop = (n) => String(n || "").toLowerCase().replace(/\(.*?\)/g, "").replace(/\b(ave|av|avenue)\b/g, "av").replace(/\b(st|street)\b/g, "st").replace(/[^a-z0-9&]+/g, " ").trim();
  const tripCancellation = (a) => a.scope?.kind === "trip" && /cancel/i.test(a.scope.label);
  const cancellationTimeMatches = (t, sec) => Math.abs(((t - sec) % 86400 + 86400 + 43200) % 86400 - 43200) <= 59;
  function cancellationStopMatches(from, stopName) {
    if (!from || !stopName) return true;
    const f = normStop(from), n = normStop(stopName);
    return n.startsWith(f) || f.startsWith(n);
  }
  function cancelledAt(r, stopName, sec, atMs) {
    if (!r || sec == null || !alerts.byRoute) return null;
    // the notice has to hold when the bus leaves, not when the card is opened: at 11:55 PM, last night's
    // cancelled 12:00 AM trip isn't the one leaving in five minutes
    let leaves = atMs / 1000;
    if (atMs == null) {
      const now = pacificNow();
      leaves = Date.now() / 1000 + ((sec - (now.wallSecs ?? now.secs) + 600) % 86400 + 86400) % 86400 - 600;
    }
    for (const a of routeAlerts(r.id)) {
      if (!tripCancellation(a) || !alertActive(a, leaves)) continue;
      for (const x of a.scope.trips || []) {
        if (cancellationTimeMatches(x.t, sec) && cancellationStopMatches(x.from, stopName)) return a;
      }
    }
    return null;
  }
  function stopAlerts(ids) {
    const seen = new Set(), out = [];
    for (const id of ids) for (const a of alerts.byStop.get(id) || []) if (!seen.has(a.id)) { seen.add(a.id); out.push(a); }
    return distinctAlertTrips(out.sort((x, y) => y.level - x.level));
  }
  const LEVEL = [["notice", "Notice"], ["change", "Service change"], ["stop", "Disruption"]];
  const agencyName = (a) => ({ 1: "King County Metro", 40: "Sound Transit", 29: "Community Transit", 3: "Pierce Transit", 97: "Everett Transit",
    20: "Kitsap Transit", 23: "Seattle Streetcar", 95: "Washington State Ferries", 19: "Intercity Transit", wsdot: "WSDOT",
    island: "Island Transit", wta: "WTA", skagit: "Skagit Transit", clallam: "Clallam Transit", mason: "Mason Transit", jefferson: "Jefferson Transit" })[a] || "";
  const alertIcon = (lvl) => `<span class="al-ic al-${LEVEL[lvl][0]}" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 1.6 15 14H1Z" fill="currentColor"/><path d="M8 6v3.6" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/><circle cx="8" cy="11.6" r=".95" fill="#fff"/></svg></span>`;
  const alertWhen = (a) => {
    const d = (t) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric" }).format(new Date(t * 1000));
    if (a.end && a.end < Date.now() / 1000 + 86400 * 400) {
      if (a.start && d(a.start) === d(a.end)) return d(a.end);
      return `${a.start ? d(a.start) + " – " : "Until "}${d(a.end)}`;
    }
    return a.start ? `Since ${d(a.start)}` : "";
  };
  // one alert, folded: its title; open: the details and a link
  function alertHTML(a, { routes = true } = {}) {
    const rs = routes ? [...a.routes].map((id) => RBY[id]).filter(Boolean).sort(tagOrder) : [];
    const meta = [agencyName(a.agency), alertWhen(a)].filter(Boolean).join(" · ");
    return `<li class="alert al-${LEVEL[a.level][0]}"><details><summary>${alertIcon(a.level)}<span class="al-body"><span class="al-kind">${esc((a.scope && a.scope.label) || LEVEL[a.level][1])}</span>
      <span class="al-title">${esc(a.title)}</span>${rs.length ? `<span class="al-routes">${rs.slice(0, 8).map((r) => `<button type="button" class="al-r" data-route="${esc(r.id)}">${badgeHTML(r)}</button>`).join("")}${rs.length > 8 ? `<span class="sc-more">+${rs.length - 8}</span>` : ""}</span>` : ""}</span>
      <svg class="al-chev" width="12" height="8" viewBox="0 0 12 8" aria-hidden="true"><path d="m1.5 1.5 4.5 4.5 4.5-4.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
      <div class="al-more">${a.desc ? `<p>${esc(a.desc).replace(/\n/g, "<br>")}</p>` : ""}${meta ? `<p class="al-meta">${esc(meta)}</p>` : ""}${/^https?:\/\//i.test(a.url || "") ? `<a class="al-link" href="${esc(a.url)}" target="_blank" rel="noopener">More from ${esc(agencyName(a.agency) || "the agency")}${poiIconSVG("external", 12)}</a>` : ""}</div></details></li>`;
  }
  function bindAlertList(root) {
    const sig = viewSignal();
    const opts = sig ? { signal: sig } : undefined;
    for (const b of root.querySelectorAll(".al-r[data-route]")) {
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); selectRoute(b.dataset.route); }, opts);
      previewOnHover(b);
    }
  }
  // a short line for cards: "Detour: Route 24 ..." (the most serious one) and how many more
  function alertTeaser(list) {
    if (!list.length) return "";
    const a = list[0];
    return `<div class="sc-alert al-${LEVEL[a.level][0]}">${alertIcon(a.level)}<span>${esc(a.title.length > 110 ? a.title.slice(0, 108) + "…" : a.title)}${list.length > 1 ? ` <b>+${list.length - 1} more</b>` : ""}</span></div>`;
  }
  // new alerts: refresh what's on screen
  function onAlerts() {
    if (map && map.getSource("stops")) map.getSource("stops").setData(stopsGeoJSON());
    if (map && map.getSource("stations")) refreshStations();
    if (panelView === "alerts") showAlerts(true);
    else if (!selected && panelView === "home") showHome(true);
    else if (panelView === "nearby" && lastNearbyStops) renderNearbyDepartures(lastNearbyStops, true);
    else if (selected?.type === "route" && RBY[selected.id]) fillRouteAlerts(RBY[selected.id]);
    else if (selected && stopIndex[selected.id]) fillStopAlerts(stopIndex[selected.id]);
    updatePanelToolState(panelView);
  }
  function replacePreservingFocus(el, nextHtml, findFocusKey, restoreFocus) {
    if (!el || el.innerHTML === nextHtml) return false;
    const key = el.contains(document.activeElement) ? findFocusKey(document.activeElement) : null;
    el.innerHTML = nextHtml;
    if (key) restoreFocus(el, key);
    return true;
  }
  function fillRouteAlerts(r) {
    const box = $("#routeAlerts");
    if (!box) return;
    const list = distinctAlertTrips(routeAlerts(r.id));
    const nextHtml = list.length ? `<h3 class="section">Service alerts</h3><ul class="group alerts" role="list">${list.map((a) => alertHTML(a, { routes: a.routes.size > 1 })).join("")}</ul>` : "";
    if (replacePreservingFocus(box, nextHtml,
      (el) => el.closest("[data-route]")?.dataset.route || el.closest(".alert")?.querySelector(".al-title")?.textContent,
      (root, key) => (root.querySelector(`[data-route="${CSS.escape(key)}"]`) || [...root.querySelectorAll(".alert")].find((a) => a.querySelector(".al-title")?.textContent === key)?.querySelector("summary, [tabindex]"))?.focus())) {
      bindAlertList(box);
    }
  }
  function fillStopAlerts(s) {
    const box = $("#stopAlerts");
    if (!box) return;
    const list = stopAlerts(stopIdsOf(s));
    const nextHtml = list.length ? `<h3 class="section">Service alerts</h3><ul class="group alerts" role="list">${list.map((a) => alertHTML(a)).join("")}</ul>` : "";
    if (replacePreservingFocus(box, nextHtml,
      (el) => el.closest("[data-route]")?.dataset.route || el.closest(".alert")?.querySelector(".al-title")?.textContent,
      (root, key) => (root.querySelector(`[data-route="${CSS.escape(key)}"]`) || [...root.querySelectorAll(".alert")].find((a) => a.querySelector(".al-title")?.textContent === key)?.querySelector("summary, [tabindex]"))?.focus())) {
      bindAlertList(box);
    }
  }
  function showAlerts(quiet) {
    const groups = [2, 1, 0].map((lvl) => [lvl, alerts.list.filter((a) => a.level === lvl)]).filter(([, l]) => l.length);
    const html = `<div class="alerts-view">
      <div class="view-head"><h2 class="view-title">Service alerts</h2></div>
      ${groups.length ? groups.map(([lvl, l]) => `<h2 class="section">${["Notices", "Service changes", "Disruptions"][lvl]} <span class="count">${l.length}</span></h2><ul class="group alerts" role="list">${l.map((a) => alertHTML(a)).join("")}</ul>`).join("")
        : alerts.road.length ? "" : `<p class="hint" role="status" aria-live="polite">${!LIVE ? "Live alert feeds are not enabled in this offline build." : !alerts.got ? "Checking for service alerts…" : alerts.failed ? "Some alert feeds are unavailable. Check your agency before traveling." : "No service alerts right now."}</p>`}
      ${alerts.road.length ? `<h2 class="section">Nearby highway conditions <span class="count">${alerts.road.length}</span></h2><p class="hint">WSDOT road reports in this region. Check your transit agency for route changes.</p><ul class="group alerts" role="list">${alerts.road.map((a) => alertHTML(a, { routes: false })).join("")}</ul>` : ""}
      ${alerts.failed && (groups.length || alerts.road.length) ? `<p class="hint" role="status" aria-live="polite">Some feeds are unavailable. Showing the most recently received notices.</p>` : ""}
      <p class="hint">From the agencies' live alert feeds, checked every few minutes${wsfOn() ? ", including Washington State Ferries bulletins" : ""}. Tap a route number to see it on the map.</p></div>`;
    const existing = body().querySelector(".alerts-view");
    const open = existing ? [...existing.querySelectorAll("details[open]")].map((d) => d.closest(".alert").querySelector(".al-title").textContent) : [];
    const focusAlert = existing && existing.contains(document.activeElement)
      ? document.activeElement.closest(".alert")?.querySelector(".al-title")?.textContent : null;
    if (quiet && existing) {
      resetViewAC();
      existing.outerHTML = html;
    } else setView(html);
    setPanelShell("alerts", "Service alerts", () => { panelView = "home"; showHome(); });
    for (const d of body().querySelectorAll(".alerts-view details")) if (open.includes(d.querySelector(".al-title").textContent)) d.open = true;
    if (focusAlert) {
      const match = [...body().querySelectorAll(".alerts-view .alert")].find((a) => a.querySelector(".al-title")?.textContent === focusAlert);
      match?.querySelector("summary, [data-route], [tabindex]")?.focus();
    }
    bindAlertList(body());
  }
  async function pollAlertsLoop() {
    clearTimeout(live.alertTimer);
    try {
      await pollAlerts();
      if ($("#ferryInfo") && !document.hidden) { fillFerryInfo(); loadFerryTerminals(); }
    } finally {
      live.alertTimer = setTimeout(pollAlertsLoop, 30000);
    }
  }
  live.alertTimer = setTimeout(pollAlertsLoop, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollAlerts(); });
  const geoDist = (a, b) => { const [x0, y0] = toM(a[0], a[1]), [x1, y1] = toM(b[0], b[1]); return Math.hypot(x1 - x0, y1 - y0); };
  const geoBearing = (a, b) => { const [x0, y0] = toM(a[0], a[1]), [x1, y1] = toM(b[0], b[1]); return (Math.atan2(x1 - x0, y1 - y0) * 180 / Math.PI + 360) % 360; };
  const angleDiff = (a, b) => (((b - a + 540) % 360) - 180);
  const lerpAngle = (a, b, t) => (a < 0 ? b : b < 0 ? a : ((a + angleDiff(a, b) * t) + 360) % 360);
  // A vehicle's card: its route, trip (next stops), on-time status and how full it is
  function openVehiclePopup(v, r, coords) {
    const w = freshWsfVessel(v);
    const crossing = w?.DepartingTerminalID && w.ArrivingTerminalID && w.ArrivingTerminalName ? w : null;
    const head = crossing?.ArrivingTerminalName || v.head;
    openPopup(coords, `<div class="pop"><h3>${esc(routeTitle(r))}</h3><p>${esc(r.name)}</p>${vesselLine(v.id, "p")}<div class="vtrip-slot" data-vid="${esc(String(v.id))}">${vehicleTripHTML(null, head)}</div><p class="vs-row">${vehicleLines(v.id, false)}</p>${v.label && !v.name ? `<p>Vehicle ${esc(v.label)}</p>` : ""}${routeRows([r])}</div>`, "280px");
    fillVehicleTrip(v.id, head, crossing);
  }
  // From a departure row: fly to the bus that will make that departure and open its card
  function showDepartureBus(routeId, vid, t) {
    const r = RBY[routeId];
    let v = null;
    if (vid) for (const x of live.vehicles.values()) if (String(x.vid) === String(vid) && (!x.r || x.r.id === routeId)) { v = x; break; }
    if (!v || !r) {
      showToast(t > 1200 || !vid
        ? "This bus isn't on its way yet. It shows on the map once its trip starts."
        : "This bus isn't sharing its location right now.", 3200);
      return;
    }
    const pos = vehPos(v, performance.now());
    map.flyTo({ center: pos, zoom: Math.max(map.getZoom(), 15), duration: calm() ? 0 : 700 });
    map.once("moveend", () => openVehiclePopup(v, r, vehPos(v, performance.now())));
  }
  // ---- live vehicles ride their own route. A GPS fix is placed on the route's path (the trip
  // shapes in schedule.json, which follow the real streets), and between two fixes the vehicle
  // drives along that path instead of sliding in a straight line: a straight glide cut corners,
  // left the line part-way (so the marker vanished and came back), and its heading was a raw GPS
  // reading that could point across the street. The heading now is the path's own direction at
  // the vehicle, and the direction of travel is the trip pattern's, confirmed by the vehicle's
  // progress along it or its reported bearing; until it is known, no pointer is drawn (Nov 27).
  let pathsByRoute = null;
  function routePaths(r) {
    if (!SCHED || !r) return null;
    if (!pathsByRoute) {
      pathsByRoute = new Map();
      const seen = new Set();
      for (const p of SCHED.patterns) {
        if (!p.route || !p.pts || p.pts.length < 2 || seen.has(p.c)) continue;
        seen.add(p.c);
        if (!pathsByRoute.has(p.route.id)) pathsByRoute.set(p.route.id, []);
        pathsByRoute.get(p.route.id).push(p);
      }
    }
    return pathsByRoute.get(r.id) || null;
  }
  const PATH_REACH = 120; // a fix farther than this from every path of its route is off route (to or from the garage)
  // every place along a path that comes within reach of point m (a loop or an out-and-back can
  // pass the same street twice): [{ s: distance along the path, d: metres off it }]
  function pathHits(p, m, reach = PATH_REACH) {
    const P = p.pts, C = p.cum, out = [];
    let run = null;
    for (let k = 0; k < P.length - 1; k++) {
      const ax = P[k][0], ay = P[k][1], dx = P[k + 1][0] - ax, dy = P[k + 1][1] - ay, L2 = dx * dx + dy * dy;
      if (Math.abs(m[0] - ax) > reach + Math.abs(dx) + 1 || Math.abs(m[1] - ay) > reach + Math.abs(dy) + 1) { run = null; continue; }
      const u = L2 > 0 ? Math.max(0, Math.min(1, ((m[0] - ax) * dx + (m[1] - ay) * dy) / L2)) : 0;
      const d = Math.hypot(ax + dx * u - m[0], ay + dy * u - m[1]);
      if (d > reach) { run = null; continue; }
      const h = { s: C[k] + (C[k + 1] - C[k]) * u, d };
      if (run && h.d < run.d) Object.assign(run, h);
      else if (!run) { run = h; out.push(run); }
    }
    return out;
  }
  // the point at distance s along a path, and the path's direction there (degrees from north)
  function pathAt(p, s) {
    const C = p.cum, P = p.pts;
    s = Math.max(0, Math.min(C[C.length - 1], s));
    let lo = 0, hi = C.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (C[mid] <= s) lo = mid; else hi = mid; }
    const t = Math.min(1, Math.max(0, (s - C[lo]) / ((C[hi] - C[lo]) || 1)));
    // the direction over the next and previous ~12 m, so a vertex doesn't flick the pointer
    const a = pathPoint(p, s - 12), b = pathPoint(p, s + 12);
    const x = P[lo][0] + (P[hi][0] - P[lo][0]) * t, y = P[lo][1] + (P[hi][1] - P[lo][1]) * t;
    return { pos: toLonLat([x, y]), b: (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI + 360) % 360 };
  }
  function pathPoint(p, s) {
    const C = p.cum, P = p.pts;
    s = Math.max(0, Math.min(C[C.length - 1], s));
    let lo = 0, hi = C.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (C[mid] <= s) lo = mid; else hi = mid; }
    const t = Math.min(1, Math.max(0, (s - C[lo]) / ((C[hi] - C[lo]) || 1)));
    return [P[lo][0] + (P[hi][0] - P[lo][0]) * t, P[lo][1] + (P[hi][1] - P[lo][1]) * t];
  }
  // where along its path a path-riding vehicle is shown at time now
  const pathS = (v, now) => v.s0 + (v.s1 - v.s0) * Math.min(1, Math.max(0, (now - v.t0) / (v.dur || POLL_MS)));
  // A new fix for a vehicle on route r: which path it is on, and where along it. prev is the
  // vehicle as shown so far (or null), bearing its reported heading (or null).
  // A bus whose GPS has no fix yet reports 0,0 (seven Metro buses at 9:30 AM on Dec 23): it isn't on the map
  const realFix = (v) => v.lat > 45 && v.lat < 50 && v.lon > -126 && v.lon < -120;
  // A stop id from a live feed ("1_2010" or "2010", agency a) as this map names it ("kcm-2010")
  function ownStopId(id, a) {
    id = String(id || "");
    if (!id) return null;
    if (!ownStopId.rev) ownStopId.rev = Object.fromEntries(Object.entries((LIVE && LIVE.stopAgency) || {}).map(([k, v]) => [String(v), k]));
    const i = id.indexOf("_"), ag = i > 0 ? id.slice(0, i) : a, rest = i > 0 ? id.slice(i + 1) : id;
    if (LIVESTOP.own.has(`${ag}_${rest}`)) return LIVESTOP.own.get(`${ag}_${rest}`);
    const key = ownStopId.rev[ag] || ownStopId.rev[a];
    return key ? `${key}-${rest}` : null;
  }
  // where along path p its stop `stop` lies at or after s - near (metres), or null
  function stopAhead(p, stop, s, near) {
    if (!p.s || !p.d) return null;
    const L = p.cum[p.cum.length - 1], D = p.d[p.d.length - 1] || 1;
    for (let i = 0; i < p.s.length; i++) if (p.s[i] === stop && p.d[i] / D * L >= s - near) return p.d[i] / D * L;
    return null;
  }
  const stopTellsWay = (paths, stop) => !!stop && paths.some((p) => p.s && p.s.includes(stop)) && paths.some((p) => !p.s || !p.s.includes(stop));
  function placeOnPath(r, lonlat, bearing, prev, now, hint = null) {
    const paths = routePaths(r);
    if (!paths || !paths.length) return null;
    const m = toM(lonlat[0], lonlat[1]);
    const lastM = prev && prev.fixM, curS = prev && prev.pat ? pathS(prev, now) : null;
    // the stop the vehicle is at or heading to counts only if it tells the way: some of the route's
    // paths serve it and some don't (a stop both directions serve says nothing)
    const byStop = hint && stopTellsWay(paths, hint.stop) ? hint : null;
    let best = null;
    for (const p of paths) {
      for (const h of pathHits(p, m)) {
        let score = h.d, sure = false;
        if (byStop) {
          // a path that doesn't reach that stop from here is the other direction's (or a variant's)
          if (stopAhead(p, byStop.stop, h.s, byStop.near) == null) score += 150;
          else { score -= 15; sure = true; }
        }
        // progress along this path since the last fix says which way the vehicle goes
        if (lastM) {
          const back = pathHits(p, lastM).reduce((q, x) => (!q || Math.abs(x.s - h.s) < Math.abs(q.s - h.s) ? x : q), null);
          if (back) {
            const prog = h.s - back.s;
            if (prog < -20) score += 400; // driving this path backwards: it's the other direction's
            else if (prog > 20) { score -= 30; sure = true; }
          }
        }
        if (bearing != null) {
          const tb = pathAt(p, h.s).b;
          if (Math.abs(angleDiff(tb, bearing)) > 100) score += 300; else { score -= 10; sure = true; }
        }
        if (prev && prev.pat === p) {
          score -= 25; // stay on the path it was on
          if (curS != null) score += Math.min(200, Math.abs(h.s - curS) / 20); // ...at the place it was
          if (prev.sure) sure = true;
        }
        if (!best || score < best.score) best = { p, s: h.s, d: h.d, score, sure };
      }
    }
    return best;
  }
  function vehPos(v, now) {
    if (v.pat) return pathAt(v.pat, pathS(v, now)).pos;
    // glide from the last shown spot to the newest report across the polling interval,
    // stopping smoothly at the destination so live vehicles never skate or overshoot
    if (!v.from || !v.to) return v.to || [0, 0];
    if (v.from[0] === v.to[0] && v.from[1] === v.to[1]) return v.to;
    const dur = v.dur || POLL_MS;
    const t = Math.min(1, Math.max(0, (now - v.t0) / dur));
    if (t >= 1) return v.to;
    return [v.from[0] + (v.to[0] - v.from[0]) * t, v.from[1] + (v.to[1] - v.from[1]) * t];
  }
  async function pollLive() {
    if (!LIVE || !enabled.has("live") || document.hidden || live.polling) return;
    live.polling = true;
    const res = [];
    try {
      const restPos = new Set(LIVE.rest || []);
      const ags = LIVE.key ? LIVE.agencies.slice() : [], turn = (live.round = (live.round || 0) + 1) % (ags.length || 1);
      const oba = ags.slice(turn).concat(ags.slice(0, turn));
      const obaSources = oba.map((a) => [a, restPos.has(a)
        ? `${LIVE.status}/${a}.json?key=${encodeURIComponent(LIVE.key)}&includeReferences=true`
        : `${LIVE.base}/${a}.pb?key=${encodeURIComponent(LIVE.key)}`, restPos.has(a)]);
      const extByOrigin = new Map();
      for (const f of LIVE.feeds || []) {
        const org = feedOrigin(f.url);
        if (!extByOrigin.has(org)) extByOrigin.set(org, []);
        extByOrigin.get(org).push([f.agency, f.url]);
      }
      const runOba = async () => {
        let slowed = Date.now() < live.pauseUntil;
        for (const [a, url, rest] of obaSources) {
          if (slowed) continue;
          try {
            const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
            if (r.status === 429) { live.pauseUntil = Date.now() + retryDelayMs(r); slowed = true; continue; }
            if (!r.ok) throw new Error(String(r.status));
            let list;
            if (rest) {
              const j = await r.json();
              if (j && j.code === 429) { live.pauseUntil = Date.now() + retryDelayMs(r); slowed = true; continue; }
              if (j?.code !== 200 || !Array.isArray(j.data?.list)) throw new Error("positions unavailable");
              list = restVehicles(a, j);
            } else list = parseVehicles(new Uint8Array(await r.arrayBuffer()));
            res.push({ status: "fulfilled", value: [a, list] });
          } catch (e) {
            res.push({ status: "rejected", reason: e });
          }
          await new Promise((ok) => setTimeout(ok, 350));
        }
        // On time or late: one agency's vehicle status per round (King County Metro every other round).
        // The status is also the only thing that says which way a vehicle goes before it has moved:
        // no OneBusAway feed sends a heading or a stop (Nov 29: none of 550 vehicles in seven feeds did).
        // A train held at a station, or any vehicle in the first rounds after the page opened, showed a
        // bare circle until its agency's turn came, one round in thirteen for Sound Transit (4 min).
        // So each round also asks (up to four more) agencies that have vehicles whose way isn't known yet
        // and that weren't asked in the last minute, most such vehicles first.
        if (LIVE.key && LIVE.status && Date.now() >= live.pauseUntil) {
          const order = LIVE.agencies.filter((a) => !(LIVE.rest || []).includes(a)).flatMap((a) => (a === "1" ? ["1"] : ["1", a]));
          const asked = (live.statusAt = live.statusAt || {});
          const turnAg = order[live.statusTurn++ % order.length];
          const unsure = new Map();
          for (const x of res) {
            const ag = x.status === "fulfilled" && x.value[0];
            if (!ag || ag === turnAg || !order.includes(ag) || Date.now() - (asked[ag] || 0) < 60000) continue;
            for (const v of x.value[1]) {
              if (!v.route || (v.bearing != null && v.bearing > 0) || v.stop || !RTMAP.get(`${ag}_${v.route}`)) continue;
              const known = live.vehicles.get(`${ag}_${v.id || v.trip}`);
              if (known && (known.sure || (!known.pat && known.b != null && known.b >= 0))) continue;
              unsure.set(ag, (unsure.get(ag) || 0) + 1);
            }
          }
          const statusAgs = [turnAg, ...[...unsure].sort((p, q) => q[1] - p[1]).slice(0, 4).map((x) => x[0])];
          for (const a of statusAgs) {
            if (Date.now() < live.pauseUntil) break;
            try {
              const r = await fetch(`${LIVE.status}/${a}.json?key=${encodeURIComponent(LIVE.key)}&includeReferences=false`, { cache: "no-store", signal: AbortSignal.timeout(12000) });
              if (r.status === 429) live.pauseUntil = Date.now() + retryDelayMs(r);
              else if (r.ok) {
                const d = await r.json();
                if (d?.code === 429) live.pauseUntil = Date.now() + retryDelayMs(r);
                else asked[a] = Date.now(); // a failed answer is asked again next round
                for (const x of (d.data && d.data.list) || []) {
                  const ts = x.tripStatus;
                  // a stand-in is no bus: it was counted as one running on time
                  if (!ts || standInVehicle(plainId(x.vehicleId), x.location || ts.lastKnownLocation)) continue;
                  const o = ts.orientation; // degrees counterclockwise from east, along the trip's own path
                  live.status.set(a + "_" + plainId(x.vehicleId), { dev: ts.scheduleDeviation, predicted: !!ts.predicted, upd: x.lastUpdateTime, got: Date.now(),
                    occ: occCode(ts.occupancyStatus), occN: ts.occupancyCount, occCap: ts.occupancyCapacity,
                    ori: o != null && isFinite(o) ? ((90 - o) % 360 + 360) % 360 : null, next: ts.nextStop || ts.closestStop || "", trip: plainId(ts.activeTripId || x.tripId || "") });
                }
              }
            } catch (e) { /* status is a bonus; positions still work */ }
            if (a !== statusAgs[statusAgs.length - 1]) await new Promise((ok) => setTimeout(ok, 350));
          }
        }
      };
      const extTasks = [...extByOrigin.entries()].map(async ([org, list]) => {
        for (const [a, url] of list) {
          if (originPaused(org)) continue;
          try {
            const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
            if (r.status === 429) { pauseOrigin(org, retryDelayMs(r)); continue; }
            if (!r.ok) throw new Error(String(r.status));
            const arr = parseVehicles(new Uint8Array(await r.arrayBuffer()));
            res.push({ status: "fulfilled", value: [a, arr] });
          } catch (e) {
            res.push({ status: "rejected", reason: e });
          }
        }
      });
      await Promise.allSettled([pollWsf(), runOba(), ...extTasks]);
    } catch (e) {
      /* unexpected poll failure */
    }
    const now = performance.now(), wall = Date.now() / 1000;
    let ok = 0;
    for (const x of res) {
      if (x.status !== "fulfilled") continue;
      ok++;
      const [a, list] = x.value, seen = new Set();
      live.fresh = live.fresh || {};
      live.fresh[a] = Date.now();
      for (const v of list) {
        try {
          if (!v.route || (v.ts && wall - v.ts > 300) || schedVehicle(v.id) || !realFix(v)) continue;
          const r = RTMAP.get(`${a}_${v.route}`);
          if (!r || LINEIDX[r.id] == null) continue;
          const id = `${a}_${v.id || v.trip}`, to = [v.lon, v.lat];
          seen.add(id);
          const prev = live.vehicles.get(id);
          // Washington State Ferries' boats go by name (OneBusAway's vehicle number is WSF's vessel id)
          const name = a === "95" && WSF_VESSELS[v.id] ? WSF_VESSELS[v.id] : "";
          if (prev) { prev.unseenAt = 0; prev.leaving = 0; }
          // On land, the vehicle rides its route's path (placeOnPath). A bearing of exactly 0 is how
          // many feeds say "unknown", so it doesn't count as north.
          // Most buses report no heading at all, so until one had moved 20 m along its route between two
          // fixes it showed no pointer (a bus waiting at a stop or a layover never got one: Nov 28).
          // Two more things say which way it goes: the stop it is at or heading to (the feed's own
          // stop_id, else OneBusAway's next stop) and OneBusAway's heading along the bus's trip.
          const st = live.status.get(a + "_" + plainId(v.id));
          const stFresh = st && Date.now() - st.got < 120000 && (!st.trip || !v.trip || st.trip === plainId(v.trip)) ? st : null;
          let brg = v.bearing != null && isFinite(v.bearing) && v.bearing > 0 ? v.bearing : null;
          const hint = v.stop ? { stop: ownStopId(v.stop, a), near: 80 } : stFresh && stFresh.next ? { stop: ownStopId(stFresh.next, a), near: 600 } : null;
          if (brg == null && stFresh && stFresh.ori != null) brg = stFresh.ori;
          const samePrev = prev && prev.r && prev.r.id === r.id ? prev : null;
          const placed = a !== "95" && CAT[dkey(r)]?.group !== "water" ? placeOnPath(r, to, brg, samePrev, now, hint && hint.stop ? hint : null) : null;
          const extra = { ts: v.ts, label: v.label || (prev && prev.label), vid: v.id, name, head: v.head || (prev && prev.head),
            occ: occCode(v.occ) != null ? occCode(v.occ) : prev && prev.occ, occPct: v.occPct != null ? v.occPct : prev && prev.occPct };
          if (placed) {
            const fixM = toM(to[0], to[1]);
            if (samePrev && samePrev.fixM && Math.hypot(fixM[0] - samePrev.fixM[0], fixM[1] - samePrev.fixM[1]) < 1
              && (samePrev.sure || !placed.sure)) {
              // the same fix again (no new GPS reading yet): carry on as before, unless this answer is
              // the first to say which way it goes (a train held at a station, its status just in)
              Object.assign(prev, extra);
              continue;
            }
            let s0 = placed.s, s1 = placed.s, dur = POLL_MS;
            if (samePrev) {
              if (prev.pat === placed.p) s0 = pathS(prev, now);
              else {
                // onto another path (or off a free glide): start from where it's shown, if that's on the new path
                const shown = toM(...vehPos(prev, now));
                const h = pathHits(placed.p, shown, 60).reduce((q, x) => (!q || Math.abs(x.s - placed.s) < Math.abs(q.s - placed.s) ? x : q), null);
                if (h) s0 = h.s;
              }
              const dt = prev.fixAt ? (now - prev.fixAt) / 1000 : POLL_MS / 1000, ds = s1 - s0;
              if (ds < 0 && ds > -150) s1 = s0; // GPS drifting back at a stop: hold still, never reverse
              else if (ds < 0 || ds > Math.max(500, dt * 35)) s0 = s1; // not a drive anyone could make: place it there
              dur = prev.fixAt ? Math.min(30000, Math.max(5000, now - prev.fixAt)) : POLL_MS;
            }
            const st = { pat: placed.p, s0, s1, t0: now, dur, sure: placed.sure || !!(samePrev && samePrev.pat === placed.p && samePrev.sure),
              fixM, fixAt: now, r, from: null, to, b: -1, b0: -1, curB: null, snap: false, ...extra };
            if (prev) Object.assign(prev, st);
            else live.vehicles.set(id, { id, agency: a, born: now, ...st });
            continue;
          }
          if (prev && prev.pat) { prev.pat = null; prev.from = vehPos(prev, now); prev.to = prev.from; prev.snap = true; }
          if (prev) {
            const isSame = prev.to && Math.hypot(to[0] - prev.to[0], to[1] - prev.to[1]) < 0.00001;
            const rawFrom = isSame ? to : vehPos(prev, now);
            const d = geoDist(rawFrom, to);
            const routeChanged = prev.r && r && prev.r.id !== r.id;
            const isStale = (prev.t0 && (now - prev.t0 > 25000)) || (prev.ts && v.ts && (v.ts - prev.ts > 45));
            const maxGlide = a === "95" ? 1100 : 380;
            const snap = routeChanged || isStale || d > maxGlide || prev.snap || isSame;
            let isBackward = false;
            if (!snap && prev.b != null && prev.b >= 0 && d > 0) {
              const moveBearing = geoBearing(rawFrom, to);
              const revDiff = Math.abs(((moveBearing - prev.b + 540) % 360) - 180);
              // Backward GPS drift while stopped/slowing: don't glide backwards
              if (revDiff > 100 && d < 40) isBackward = true;
            }
            const isRail = isRailRoute(r);
            let from = (snap || isBackward) ? (isBackward ? (prev.to || to) : to) : rawFrom;
            let targetTo = isBackward ? from : to;
            // Where the vehicle actually went (or, for rail, the track it's on), trusted over a
            // reported heading: agencies' GPS bearing fields are often stale, noisy or just the
            // last compass reading, and taking that blindly is what pointed buses and trains
            // across the street instead of along it. Computed first, not as a fallback, so a bad
            // reported bearing never wins outright.
            let moveB = null;
            if (isRail && !snap) {
              const sFrom = onLine(r, from, -1);
              const sTo = onLine(r, targetTo, -1);
              if (sFrom && sTo) {
                const trackD = geoDist(sFrom[0], sTo[0]);
                if (trackD < 10) {
                  // Stationary at a station or signal: keep previous heading and don't glide sideways
                  from = targetTo = sTo[0];
                } else {
                  from = sFrom[0];
                  targetTo = sTo[0];
                  const mb = geoBearing(from, targetTo);
                  const sMove = onLine(r, targetTo, mb);
                  moveB = sMove && sMove[1] >= 0 ? sMove[1] : mb;
                }
              }
            }
            if (moveB == null && d > 12 && !isBackward) {
              const mb = geoBearing(from, targetTo);
              if (prev.b == null || prev.b < 0 || Math.abs(((mb - prev.b + 540) % 360) - 180) <= 100) {
                moveB = mb;
              }
            }
            let b = prev.b;
            if (Number.isFinite(v.bearing) && v.bearing > 0) {
              // A reported heading that flatly contradicts where the vehicle actually moved (or
              // the track it's on) isn't trustworthy; fall back to the computed one instead.
              b = (moveB != null && Math.abs(((v.bearing - moveB + 540) % 360) - 180) > 100) ? moveB : v.bearing;
            } else if (moveB != null) {
              b = moveB;
            } else if ((b == null || b < 0) && brg != null) {
              b = brg; // off its paths (to or from the garage) and not yet moved: OneBusAway's heading
            }
            const b0 = snap ? b : (prev.curB != null ? prev.curB : (prev.b != null && prev.b >= 0 ? prev.b : b));
            const occ = occCode(v.occ);
            const dur = prev.t0 && !snap ? Math.min(30000, Math.max(5000, now - prev.t0)) : POLL_MS;
            Object.assign(prev, { from, to: targetTo, t0: now, dur, r, b0, b, ts: v.ts, label: v.label || prev.label, vid: v.id, name, head: v.head || prev.head,
              occ: occ != null ? occ : prev.occ, occPct: v.occPct != null ? v.occPct : prev.occPct, snap: false });
          } else {
            const bInit = brg != null ? brg : -1;
            live.vehicles.set(id, { id, agency: a, born: now, from: to, to, t0: now, dur: POLL_MS, r, b0: bInit, b: bInit, ts: v.ts, label: v.label, vid: v.id, name, head: v.head,
              occ: occCode(v.occ), occPct: v.occPct, snap: false });
          }
        } catch (e) { /* one odd report doesn't stop the rest */ }
      }
      // A vehicle missing from one answer is usually still out there (feeds skip vehicles now and
      // then): it stays where it is for a minute, then fades out, instead of vanishing and popping
      // back in a round later.
      for (const v of live.vehicles.values()) if (v.agency === a && !seen.has(v.id)) {
        if (!v.unseenAt) v.unseenAt = Date.now();
        else if (Date.now() - v.unseenAt > 60000 && !v.leaving) v.leaving = now;
      }
    }
    // an agency we haven't heard from in three minutes: its vehicles are out of date, fade them out
    for (const v of live.vehicles.values()) if (live.fresh && Date.now() - (live.fresh[v.agency] || 0) > 180000 && !v.leaving) v.leaving = now;
    if (syncWsfVessels(now)) ok++;
    if ($("#ferryInfo")) { fillFerryInfo(); loadFerryTerminals(); }
    live.error = ok === 0;
    if (ok) live.last = Date.now();
    live.polling = false;
    renderLive(now);
    updateLiveUI();
  }
  // ---- timetable estimates: where each scheduled trip should be right now
  let SCHED = null;
  const PT_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" });
  const ymdOf = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, "0")}${String(t.getUTCDate()).padStart(2, "0")}`; };
  // The timetable for a date: its sample day (weekday, Saturday, Sunday), or, on a holiday or
  // after a service change, that date's own trips (the sample day nearest it, with the routes
  // that differ swapped for their real trips that day; see special_days in process_gtfs.py).
  function schedDayKey(ymd, wkey) {
    // Past the dates the build looked ahead, a date borrows its sample day. Where that day has trips
    // of a timetable that is over by then, the date gets a variant of its own without them.
    if (SCHED?.special && SCHED.special[ymd] === undefined && Object.values(SCHED.ends || {}).some((last) => ymd > last)) {
      const looked = (SCHED.looked ||= new Set());
      if (!looked.has(ymd)) {
        looked.add(ymd);
        const running = new Set((SCHED.days[wkey] || []).map(([pi]) => SCHED.patterns[pi].r));
        const drop = [...running].filter((ri) => timetableOver(ROUTES[ri], ymd));
        if (drop.length) SCHED.special[ymd] = SCHED.variants.push({ base: wkey, drop, add: [] }) - 1;
      }
    }
    const v = SCHED && SCHED.special ? SCHED.special[ymd] : undefined;
    if (v === undefined || !SCHED.variants || !SCHED.variants[v]) return wkey;
    const k = "v" + v;
    if (!SCHED.days[k]) {
      const V = SCHED.variants[v], drop = new Set(V.drop);
      const list = (SCHED.days[V.base] || []).filter(([pi]) => !drop.has(SCHED.patterns[pi].r)).concat(V.add);
      list.sort((a, b) => a[1] - b[1]);
      SCHED.days[k] = list;
      if (SCHED.byPat) {
        const m = new Map();
        for (const [pi, s0, du] of list) { if (!m.has(pi)) m.set(pi, []); m.get(pi).push([s0, du]); }
        SCHED.byPat[k] = m;
      }
    }
    return k;
  }
  // GTFS seconds count from local noon minus 12 elapsed hours, even when midnight has a
  // different offset. 20:00 UTC is noon or 1 PM in Seattle, away from either clock change.
  const serviceStarts = new Map();
  function serviceStart(y, m, d) {
    const probe = Date.UTC(y, m - 1, d, 20);
    if (!serviceStarts.has(probe)) {
      const hour = +PT_FMT.formatToParts(new Date(probe)).find((p) => p.type === "hour").value;
      serviceStarts.set(probe, probe - hour * 3600000);
    }
    return serviceStarts.get(probe);
  }
  function pacificAt(date) {
    const at = date instanceof Date ? date : new Date();
    const parts = Object.fromEntries(PT_FMT.formatToParts(at).map((p) => [p.type, p.value]));
    const key = (w) => (w === "Sat" ? "saturday" : w === "Sun" ? "sunday" : "weekday");
    const prevW = { Mon: "Sun", Tue: "Mon", Wed: "Tue", Thu: "Wed", Fri: "Thu", Sat: "Fri", Sun: "Sat" }[parts.weekday];
    const y = +parts.year, mo = +parts.month, d = +parts.day, ymd = ymdOf(y, mo, d);
    const day = schedDayKey(ymd, key(parts.weekday)), prev = schedDayKey(ymdOf(y, mo, d - 1), key(prevW));
    const start = serviceStart(y, mo, d);
    const wallSecs = (+parts.hour % 24) * 3600 + +parts.minute * 60 + +parts.second + at.getMilliseconds() / 1000;
    return {
      day, prev, ymd, special: day[0] === "v", date: at, wallSecs, secs: (at.getTime() - start) / 1000,
      prevSpan: (start - serviceStart(y, mo, d - 1)) / 1000,
      nextSpan: (serviceStart(y, mo, d + 1) - start) / 1000,
    };
  }
  function pacificNow() {
    return pacificAt(new Date());
  }
  // ---- where the water is (data/water.json, drawn by pipeline/build_water.py): a walk over a bay is not a walk
  let WATER = null, waterPromise = null;
  const WATER_WALK_MAX_M = 140;  // longest stretch of open water a walking line may run over (a canal bridge/seawall is shorter)
  function loadWater() {
    if (!waterPromise) {
      waterPromise = fetch("data/water.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(async (d) => {
        const img = new Image();
        img.src = "data:image/png;base64," + d.png;
        await img.decode();
        const cv = document.createElement("canvas");
        cv.width = d.w; cv.height = d.h;
        const cx = cv.getContext("2d", { willReadFrequently: true });
        cx.drawImage(img, 0, 0);
        const px = cx.getImageData(0, 0, d.w, d.h).data, m = new Uint8Array(d.w * d.h);
        for (let i = 0; i < m.length; i++) m[i] = px[i * 4] > 127 ? 1 : 0;
        WATER = { z: d.z, x0: d.x0, y0: d.y0, px: d.px, w: d.w, h: d.h, m };
      }).catch((e) => { waterPromise = null; console.warn("water map unavailable; walks are not checked against it", e); });
    }
    return waterPromise;
  }
  function isWater(lat, lon) {
    const n = 2 ** WATER.z, r = lat * Math.PI / 180;
    const x = Math.floor(((lon + 180) / 360 * n - WATER.x0) * WATER.px);
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n - WATER.y0) * WATER.px);
    return x >= 0 && y >= 0 && x < WATER.w && y < WATER.h && WATER.m[y * WATER.w + x] === 1;
  }
  // can a person walk the straight line between two points? Not if it runs over open water for hundreds
  // of metres (the water is unknown, so the walk is allowed, when the map didn't load)
  function walkable(la1, lo1, la2, lo2, dist) {
    if (!WATER) return true;
    const d = dist != null ? dist : distMeters(la1, lo1, la2, lo2);
    if (d < 100) return true;
    const steps = Math.max(4, Math.ceil(d / 25)), step = d / steps;
    let run = 0;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (isWater(la1 + (la2 - la1) * t, lo1 + (lo2 - lo1) * t)) { run += step; if (run > WATER_WALK_MAX_M) return false; } else run = 0;
    }
    return true;
  }
  let schedPromise = null;
  let schedFailedAt = 0;
  // a failed download is retried (at most every 5 s) instead of being remembered for the session
  function loadSchedule(force) {
    if (schedPromise && !force && !(schedFailedAt && Date.now() - schedFailedAt > 5000)) return schedPromise;
    schedFailedAt = 0;
    return (schedPromise = loadScheduleOnce());
  }
  async function loadScheduleOnce() {
    try {
      await loadWater();  // before the planner can start: its walking links depend on it
      const d = await fetch("data/schedule.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
      // a pattern with "b" shares another's path, distances, stops and timepoints and carries only its own timing
      for (const p of d.patterns) {
        if (p.b != null) {
          const b = d.patterns[p.b];
          p.c = b.c; p.d = b.d; p.s = b.s;
          if (p.tp === undefined && b.tp !== undefined) p.tp = b.tp;
          if (!b.pts) { b.pts = b.c.map(([x, y]) => toM(x, y)); b.cum = cumLen(b.pts); }
          p.pts = b.pts; p.cum = b.cum;
        } else if (!p.pts) {
          p.pts = p.c.map(([x, y]) => toM(x, y));
          p.cum = cumLen(p.pts);
        }
        p.route = ROUTES[p.r];
      }
      SCHED = d;
      buildDepIndex();
      buildNightIndex();
      if (specialFilter === "nightowl" && typeof refreshStations === "function") { refreshStations(); rebuild(); applyLayerToggles(); renderLive(); if (panelView === "home") showHome(true); }
      renderVehicles();
      updateLiveUI();
      if (selected && selected.type === "route" && activeRouteObj && RBY[selected.id] === activeRouteObj && typeof refreshRouteAfterSched === "function") {
        refreshRouteAfterSched();
      } else if ((selected?.type === "stop" || selected?.type === "station") && stopIndex[selected.id] && typeof refreshStopAfterSched === "function") {
        refreshStopAfterSched();
      }
    } catch (e) { schedFailedAt = Date.now(); console.warn("timetable estimates unavailable", e); }
  }
  function estPos(p, frac) {
    const f = p.f, d = p.d;
    let k = 0;
    while (k < f.length - 2 && f[k + 1] <= frac) k++;
    const span = f[k + 1] - f[k], u = span > 0 ? Math.min(1, Math.max(0, (frac - f[k]) / span)) : 0;
    const dist = d[k] + (d[k + 1] - d[k]) * u;
    const c = p.cum, P = p.pts;
    let lo = 0, hi = c.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (c[mid] <= dist) lo = mid; else hi = mid; }
    const t = Math.min(1, Math.max(0, (dist - c[lo]) / ((c[hi] - c[lo]) || 1)));
    const x = P[lo][0] + (P[hi][0] - P[lo][0]) * t, y = P[lo][1] + (P[hi][1] - P[lo][1]) * t;
    return { pos: [LON0 + x / KX, LAT0 + y / KY], b: (Math.atan2(P[hi][0] - P[lo][0], P[hi][1] - P[lo][1]) * 180 / Math.PI + 360) % 360 };
  }
  let estCache = { at: -1, out: [] };
  function estVehicles() {
    if (!SCHED) return [];
    const nowS = Math.floor(Date.now() / 100); // 100 ms buckets: smooth glide, one computation per bucket
    if (estCache.at === nowS) return estCache.out;
    const now = pacificNow(), { day, prev, secs, prevSpan, nextSpan } = now, out = [];
    const add = (list, t, tag) => {
      if (!list) return;
      for (let j = 0; j < list.length; j++) {
        const [pi, s0, du] = list[j];
        if (s0 > t) break;
        if (t > s0 + du) continue;
        if (!(du > 0)) continue;
        const p = SCHED.patterns[pi];
        if (!p || !p.f || !p.cum) continue;
        const e = estPos(p, (t - s0) / du);
        out.push({ id: tag + j, r: p.route, pos: e.pos, b: e.b, est: true });
      }
    };
    add(SCHED.days[day], secs, "e");
    add(SCHED.days[prev], secs + prevSpan, "p"); // trips of the previous service day
    if (secs >= nextSpan) add(SCHED.days[planNextDay(now)], secs - nextSpan, "n");
    estCache = { at: nowS, out };
    return out;
  }

  // ---- one renderer for both sources: live positions when the feed is working,
  //      timetable estimates otherwise (and always in the claude.ai preview)
  function vehMode() {
    if (LIVE && live.last && !live.error && Date.now() - live.last < 90000) return "live";
    return SCHED ? "est" : null;
  }
  // How bright each route's vehicles are: the same as its line. A vehicle of a route that is
  // lit (selected, hovered, or focused by a card: a trip, a stop, "Stay on board") stays full;
  // every other one fades with the rest of the network, whether a hover faded it (hovDim) or
  // a selection or focus did (netDim). Only the hover fade used to reach the vehicles, so behind
  // a focus that dims the network to 0.18-0.38 every bus stayed fully lit (Nov 28).
  function vehFader() {
    const lit = new Set();
    if (selected && selected.type === "route") lit.add(selected.id);
    if (hovDim.ids && hovDim.ids !== BIKE_DIM) for (const id of hovDim.ids) lit.add(id);
    if (hoverKey) for (const r of hoverRoutes) if (r) lit.add(r.id);
    const rest = Math.min(hovDim.ids ? hovDim.v : 1, netDim < 1 ? Math.max(0.25, netDim) : 1);
    return (id) => (lit.has(id) ? 1 : rest);
  }
  function renderVehicles(now = performance.now()) {
    if (!map || !map.getSource("vehicles")) return;
    const mode = live.mode = vehMode();
    let list = [];
    if (!enabled.has("live")) list = [];
    else if (mode === "live") {
      for (const v of [...live.vehicles.values()]) {
        // a report over five minutes old: fade it out rather than drop it
        if (v.ts && Date.now() / 1000 - v.ts > 300 && !v.leaving) v.leaving = now;
        // new vehicles fade in, departing ones fade out (half a second), instead of popping
        const fade = v.leaving ? 1 - (now - v.leaving) / 500 : v.born ? Math.min(1, (now - v.born) / 500) : 1;
        if (v.leaving && fade <= 0) { live.vehicles.delete(v.id); continue; }
        let pos, b;
        if (v.pat) {
          const at = pathAt(v.pat, pathS(v, now));
          pos = at.pos; b = v.sure ? at.b : -1;
        } else {
          const t = Math.min(1, Math.max(0, (now - v.t0) / (v.dur || POLL_MS)));
          pos = vehPos(v, now);
          b = (v.b0 != null && v.b != null && v.b >= 0 && v.b0 >= 0) ? lerpAngle(v.b0, v.b, t) : v.b;
        }
        v.curB = b;
        list.push({ id: v.id, r: v.r, pos, b, name: v.name, fade: Math.max(0, Math.min(1, fade)) });
      }
      // a route's timetable estimates stand in only while its agency's live feed is out (the same
      // three minutes after which its live vehicles go), so the two never swap back and forth
      list.push(...estVehicles().filter((v) => !(v.r.rt || []).some((rt) => Date.now() - (live.fresh?.[rt.split("_")[0]] || 0) < 180000)));
    }
    else if (mode === "est") list = estVehicles();
    live.current = list;
    const sel = selected && selected.type === "route" ? selected.id : null;
    // vehicles thin out as you zoom out, more than the lines do: hundreds of markers would cover
    // the map. Trains, RapidRide and boats always; frequent buses from 11.5; the rest from 12.5.
    const z = map.getZoom();
    const bounds = map.getBounds(), pad = (bounds.getNorth() - bounds.getSouth()) * (map.isMoving() ? 0.5 : 0.1);
    const nearView = (p) => p[0] >= bounds.getWest() - pad && p[0] <= bounds.getEast() + pad && p[1] >= bounds.getSouth() - pad && p[1] <= bounds.getNorth() + pad;
    const tier = Math.min(tierFor(z), z >= 12.5 ? 2 : z >= 11.5 ? 1 : 0);
    const feats = [], markerGrid = new Map(), spacing = 38;
    const priority = (v) => v.r ? CAT[dkey(v.r)]?.prio ?? 99 : 99;
    const ordered = sel ? list : list.slice().sort((a, b) => Number(!!a.est) - Number(!!b.est) || priority(a) - priority(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const anyCatOn = LAYERS.some((l) => enabled.has(l.key) && KEY_NAME[l.key]);
    const fadeOf = vehFader();
    for (const v of ordered) {
      const r = v.r;
      if (!r || LINEIDX[r.id] == null) continue;
      if (specialFilter && !routeMatchesFilter(r)) continue;
      if (sel ? sel !== r.id : ((anyCatOn && !enabledCat(r.cat)) || CAT[dkey(r)].tier > tier)) continue;
      if (CAT[dkey(r)].group !== "water" && !nearView(v.pos)) continue;
      const c = tagColor(r);
      const snapped = onLine(r, v.pos, v.b == null ? -1 : v.b);
      if (!snapped) continue;
      const [pos, b] = snapped;
      if (!nearView(pos)) continue;
      // Keep the overview readable. A chosen route shows every one of its vehicles.
      if (!sel && CAT[dkey(r)].group !== "water") {
        const p = map.project(pos), gx = Math.floor(p.x / spacing), gy = Math.floor(p.y / spacing);
        let crowded = false;
        for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++)
          if ((markerGrid.get(x + "," + y) || []).some((q) => Math.hypot(p.x - q.x, p.y - q.y) < spacing)) crowded = true;
        if (crowded) continue;
        const key = gx + "," + gy;
        if (!markerGrid.has(key)) markerGrid.set(key, []);
        markerGrid.get(key).push(p);
      }
      feats.push({ type: "Feature", properties: { id: v.id, r: r.id, c, tc: c, lab: v.name || tagLabel(r), b: Math.round(b), m: vehKind(r),
        s: 20 - CAT[dkey(r)].prio, est: v.est ? 1 : 0, o: +(fadeOf(r.id) * (v.fade != null ? v.fade : 1)).toFixed(3) }, geometry: { type: "Point", coordinates: pos } });
    }
    let liveCount = 0, estCount = 0;
    for (const f of feats) {
      if (f.properties.est) estCount++;
      else liveCount++;
    }
    live.count = feats.length;
    live.liveCount = liveCount;
    live.estCount = estCount;
    map.getSource("vehicles").setData({ type: "FeatureCollection", features: feats });
    // the HUD text changes at most once a second: no need to rewrite it every frame
    if (typeof updateLiveHud === "function" && (!renderVehicles.hudAt || performance.now() - renderVehicles.hudAt > 1000)) {
      renderVehicles.hudAt = performance.now();
      updateLiveHud();
    }
  }
  const renderLive = renderVehicles;
  // Live positions are GPS fixes on the street; the map draws lines in lanes and simplified, so a
  // vehicle is moved onto its own route's line (the nearest point of that line, if it's close)
  // and turned to follow it.
  let vehIx = null, vehIxSel = null, hitIx = null;
  // A vehicle moves a fraction of a pixel per frame, so its snapped spot is remembered and reused
  // until it has moved half a pixel (or the layout, selection or zoom step changes).
  const snapMemo = new Map();
  function onLine(r, pos, b) {
    const i = LINEIDX[r.id], key = dkey(r);
    const isWater = CAT[key]?.group === "water";
    const isRail = isRailRoute(r);
    const sel = selected && selected.type === "route" && selected.id === r.id;
    const ix = sel ? (vehIxSel = vehIxSel || segIndex(lastSelFeats)) : (vehIx = vehIx || segIndex(lastFeats));
    if (!ix) return isWater ? [pos, b] : null;
    const mpp = MPP0 / 2 ** map.getZoom();
    const pm = toM(pos[0], pos[1]), q = Math.max(0.5, mpp * 0.5);
    const memoKey = r.id + "|" + (sel ? 1 : 0) + "|" + Math.round(Math.log2(mpp) * 4) + "|" + Math.round(pm[0] / q) + "," + Math.round(pm[1] / q) + "|" + (b < 0 ? -1 : Math.round(b / 15));
    if (snapMemo.has(memoKey)) return snapMemo.get(memoKey);
    if (snapMemo.size > 6000) snapMemo.clear();
    const out = onLineCalc(r, pos, b, i, key, isWater, isRail, sel, ix, mpp, pm);
    snapMemo.set(memoKey, out);
    return out;
  }
  function onLineCalc(r, pos, b, i, key, isWater, isRail, sel, ix, mpp, pm) {
    // a boat only ever sails its own lane, so it goes onto it from any distance (a position report
    // can be a long way off the drawn line, which put boats in open water); on land, only when close
    const reach = isWater ? 8000 : Math.max(50, 26 * mpp);
    const hit = sel ? nearestOn(ix, pm, reach, null) : nearestOn(ix, pm, reach, null, routeGrid(ix, i, key));
    if (!hit) return isWater ? [pos, b] : null;
    if (isWater) return [toLonLat(hit.q), b];
    let finalB = b;
    if (b >= 0) {
      let hb = (Math.atan2(hit.dir[0], hit.dir[1]) * 180 / Math.PI + 360) % 360;
      const diff = Math.abs(((hb - b + 540) % 360) - 180);
      const streetAngle = diff > 90 ? (hb + 180) % 360 : hb;
      const alignDiff = Math.abs(((streetAngle - b + 540) % 360) - 180);
      // Rail vehicles (trains, streetcars, monorail) must always follow the track geometry —
      // they cannot travel or point perpendicularly across their rails even if raw GPS drifts.
      // For road vehicles (buses), snap when corridor is aligned (<= 45°), but preserve smoothed
      // rotation through intersection turns.
      finalB = isRail ? streetAngle : (alignDiff <= 45 ? streetAngle : b);
    }
    return [toLonLat(hit.q), finalB];
  }
  // the animation loop already redraws vehicles while it runs; this only covers when it isn't
  setInterval(() => { if (map && enabled.has("live") && !document.hidden && !map.isMoving() && !liveAnimRaf) renderVehicles(); }, 1000);

  // Live vehicle status: early (< -60s), on schedule (< 3m), delayed (3–7m), late (> 7m)
  function vehicleStatus(v) {
    const st = v && live.status.get(v.agency + "_" + plainId(v.vid));
    if (!st || !st.predicted || !Number.isFinite(st.dev) || Date.now() - st.got > 10 * 60000) return null;
    const dev = st.dev;
    if (dev <= -60) {
      const m = Math.round(Math.abs(dev) / 60);
      return { text: `${m} min early`, cls: "early" };
    }
    if (dev < 180) {
      return { text: "On time (under 3 min)", cls: "ok" };
    }
    const m = Math.round(dev / 60);
    if (dev < 420) {
      return { text: `${m} min delayed (3–7 min)`, cls: "slow" };
    }
    return { text: `${m} min late (over 7 min)`, cls: "late" };
  }
  // "Standing room only · 48 of 60" — how busy a vehicle is, from its own report if it carries
  // one, otherwise from its agency's status report. Riders' counts come only from the REST feed.
  function vehicleOccupancy(v) {
    if (!v) return null;
    const st = live.status.get(v.agency + "_" + plainId(v.vid));
    const fresh = st && Date.now() - st.got <= 10 * 60000 ? st : null;
    // through occCode again: whatever the caller hands us, only 0-6 can reach OCC_TEXT
    const code = occCode(v.occ != null ? v.occ : fresh && fresh.occ != null ? fresh.occ : null);
    if (code == null) return null;
    const n = fresh && fresh.occN, cap = fresh && fresh.occCap;
    const detail = n > 0 && cap > 0 ? `${n} of ${cap}` : v.occPct > 0 ? `${v.occPct}% full` : "";
    return { code, text: OCC_TEXT[code], cls: OCC_CLS[code], detail };
  }
  const CLOCK = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
  function updatedText(ts) {
    if (!ts) return "Live position";
    const age = Math.max(0, Math.round(Date.now() / 1000 - ts));
    return `Updated ${age < 60 ? age + " s" : Math.round(age / 60) + " min"} ago · ${CLOCK.format(new Date(ts * 1000))}`;
  }
  // Where a live vehicle is going and what stop it's heading for next, asked of OneBusAway for
  // that one vehicle when its popup opens
  const tripCache = new Map();
  async function vehicleTrip(id) {
    const hit = tripCache.get(id);
    if (hit && Date.now() - hit.at < 20000) return hit.v;
    if (!LIVE?.key || !LIVE.status) return null;
    const url = `${LIVE.status.replace("vehicles-for-agency", "trip-for-vehicle")}/${encodeURIComponent(id)}.json?key=${encodeURIComponent(LIVE.key)}&includeStatus=true&includeTrip=true&includeSchedule=false`;
    try {
      const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
      if (!r.ok) return null;
      const d = await r.json(), e = d.data && d.data.entry, ref = (d.data && d.data.references) || {};
      if (!e) return null;
      const trip = (ref.trips || []).find((t) => t.id === e.tripId), st = e.status || {};
      const stop = (ref.stops || []).find((x) => x.id === st.nextStop);
      const v = { routeId: trip?.routeId, head: tidyHeadsign(trip && trip.tripHeadsign), nextId: st.nextStop, next: stop ? stop.name : "", eta: st.nextStopTimeOffset };
      tripCache.set(id, { at: Date.now(), v });
      return v;
    } catch (e) { return null; }
  }
  function vehicleTripHTML(v, head, next) {
    const h = head || (v && v.head), n = next || (v && v.next);
    const eta = v && v.eta > 0 && next === undefined ? ` · ${Math.max(1, Math.round(v.eta / 60))} min` : "";
    return `${h ? `<p class="vtrip"><b>To ${esc(tidyHeadsign(h))}</b></p>` : ""}${n ? `<p class="vtrip">Next stop: ${esc(n)}${eta}</p>` : eta ? `<p class="vtrip">Next stop in ${eta.slice(3)}</p>` : ""}`;
  }
  function fillVehicleTrip(vid, fallbackHead, crossing) {
    const opened = popup;
    vehicleTrip(vid).then((t) => {
      const el = popup === opened && opened?.getElement()?.querySelector(".vtrip-slot");
      // OneBusAway can still be reporting the previous crossing.
      if (crossing && (t?.routeId !== wsfRouteId(crossing)
        || (t.nextId && t.nextId !== `95_${crossing.ArrivingTerminalID}`))) t = null;
      if (el && el.dataset.vid === String(vid)) el.innerHTML = vehicleTripHTML(t, crossing ? fallbackHead : t?.head || fallbackHead);
    });
  }
  function vehicleLines(id, est, tip = false) {
    if (est) return `<span class="vs-note" style="color:var(--muted)">Estimated position from timetable (not GPS)</span>`;
    const v = live.vehicles.get(id), st = vehicleStatus(v);
    // the newest report for this vehicle: its position, or its agency's status report
    const raw = v && live.status.get(v.agency + "_" + plainId(v.vid));
    const ts = Math.max((v && v.ts) || 0, raw && raw.upd ? raw.upd / 1000 : 0);
    const oc = vehicleOccupancy(v);
    return `${st ? `<span class="vs vs-${st.cls}">${st.text}</span>` : ""}`
      + `${oc ? occPill(oc, tip) : ""}`
      + `<span class="vs-note">Live GPS fix · ${esc(updatedText(ts))}</span>`;
  }
  // three people; pointing at them names it, a tap writes it out beside them
  let occOpen = false;
  function occPill(oc, tip) {
    const t = esc(oc.text + (oc.detail ? ` · ${oc.detail}` : ""));
    if (tip) return `<span class="vs vo-pill vo-${oc.cls}">${occMeter(oc.code)}<span>${t}</span></span>`; // a hover card can't be pointed into: it says it
    return `<button type="button" class="vs vo-pill vo-${oc.cls}" title="${t}" aria-label="How full: ${t}" aria-expanded="${occOpen}">${occMeter(oc.code)}<span class="vo-text">${t}</span></button>`;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.(".vo-pill");
    if (b) { occOpen = b.getAttribute("aria-expanded") !== "true"; b.setAttribute("aria-expanded", occOpen); }
  });

  function liveStatusText() {
    if (!enabled.has("live")) return "Buses, trains and ferries on the move";
    const mode = vehMode();
    const liveCount = live.liveCount != null ? live.liveCount : 0;
    const estCount = live.estCount != null ? live.estCount : (live.count || 0);
    const total = live.count || 0;
    if (mode === "live") {
      const sec = Math.round((Date.now() - live.last) / 1000);
      if (liveCount > 0 && estCount > 0) {
        return `Live GPS & timetable · ${liveCount} live, ${estCount} scheduled · updated ${sec < 5 ? "just now" : sec + " s ago"}`;
      } else if (liveCount > 0) {
        return `Live GPS · ${nWord(liveCount, "vehicle")} on map · updated ${sec < 5 ? "just now" : sec + " s ago"}`;
      } else if (estCount > 0) {
        return `Estimated from timetable · ${nWord(estCount, "vehicle")} on map`;
      } else {
        // live feeds are working; there's just nothing running in this part of the map
        return `Live GPS · no vehicles in view · updated ${sec < 5 ? "just now" : sec + " s ago"}`;
      }
    }
    if (mode === "est") {
      const why = !LIVE ? (MODE === "bundled" ? " (live positions on website)" : " (live feed not configured)") : Date.now() < live.pauseUntil ? " (live feed busy)" : live.error ? " (live feed unreachable)" : "";
      return `Estimated from timetable · ${total} on this map${why}`;
    }
    return "Loading…";
  }
  function updateLiveUI() {
    const d = document.getElementById("liveDesc");
    if (d) d.textContent = liveStatusText();
    const chip = document.getElementById("liveChip");
    if (chip && selected && selected.type === "route") {
      const running = (live.current || []).filter((v) => v.r && v.r.id === selected.id), n = running.length;
      chip.hidden = !enabled.has("live") || !live.mode;
      // say where the count comes from by the vehicles themselves; with none, by the feed's mode
      const est = running.filter((v) => v.est).length;
      const source = n === 0 ? (live.mode === "est" ? " (timetable)" : "") : est === n ? " (timetable)" : est ? ` (${n - est} live, ${est} timetable)` : "";
      chip.querySelector("span.n").textContent = (n === 0 ? "None running right now" : `${n} running now`) + source;
      if (typeof refreshRouteDeparturesCard === "function" && document.getElementById("routeDepsCardSlot")) {
        refreshRouteDeparturesCard();
      }
    }
  }
  let liveAnimRaf = 0, lastAnimMs = 0, lastActiveTime = Date.now();
  // How long until the vehicles are worth drawing again. Up close 15 times a second (enough for the
  // eased glide); zoomed out a bus covers less than a pixel a second, so once per third of a pixel
  // at 30 m/s is just as smooth (it was 15 times a second at every zoom, each one laid out in the
  // workers and repainted under the glass). During a pan the camera gets the frames: the markers are
  // anchored to the map, and `renderVehicles` draws a wider margin so none are missing at the edge.
  function vehicleStep(now) {
    if (map.isMoving()) return 320;
    if (live.mode === "live") for (const v of live.vehicles.values()) if (v.leaving || (v.born && now - v.born < 600)) return 66; // a fade is under way
    return Math.max(66, Math.min(500, 1000 * 0.33 * (MPP0 / 2 ** map.getZoom()) / 30));
  }
  function animVehicles(now) {
    liveAnimRaf = 0;
    if (!enabled.has("live") || document.hidden || !map || !map.getSource("vehicles")) return;
    lastActiveTime = Date.now();
    // Every redraw hands the map a new set of markers to lay out in its tile workers. While a zoom
    // is under way the markers (anchored to the map) wait: a vehicle moves a few metres in that
    // time, and the workers have the new zoom's streets, labels and lines to lay out first. Nor
    // is a new set handed over before the last one is on the map, so a slow device never builds
    // a queue of them (it was 15 a second, whatever the workers could keep up with).
    if (now - lastAnimMs >= vehicleStep(now) && !map.isZooming() && map.isSourceLoaded("vehicles")) {
      lastAnimMs = now;
      renderVehicles(now);
    }
    liveAnimRaf = requestAnimationFrame(animVehicles);
  }
  function startAnim() {
    if (!liveAnimRaf && enabled.has("live") && !document.hidden) {
      liveAnimRaf = requestAnimationFrame(animVehicles);
    }
  }
  function stopAnim() {
    if (liveAnimRaf) { cancelAnimationFrame(liveAnimRaf); liveAnimRaf = 0; }
  }
  function startLive() {
    if (!LIVE) return;
    if (!live.active) {
      live.active = true;
      // a loop belongs to one start: switched off and on during a poll, the old loop's poll
      // finishes and stops, so two loops never poll side by side (twice the requests)
      const gen = (live.gen = (live.gen || 0) + 1);
      const loop = async () => {
        if (!live.active || live.gen !== gen) return;
        try { await pollLive(); } finally {
          if (live.active && live.gen === gen) live.timer = setTimeout(loop, POLL_MS);
        }
      };
      pollAlerts();
      loop();
    }
    startAnim();
  }
  function stopLive() {
    live.active = false;
    clearTimeout(live.timer);
    live.timer = 0;
    stopAnim();
    renderVehicles();
    updateLiveUI();
  }
  // A vehicle: a round badge in its line's color with a white symbol (bus, train, streetcar,
  // boat), and a separate pointer showing which way it's going.
  const VEH_PX = 60, VEH_R = 10;
  function vehGlyph(ctx, mode, color) {
    const fillW = () => { ctx.fillStyle = "#fff"; ctx.fill(); };
    const fillC = () => { ctx.fillStyle = color; ctx.fill(); };
    const rr = (x, y, w, h, r) => { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); };
    const dot = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); };
    const line = (pts, w) => { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (const q of pts.slice(1)) ctx.lineTo(q[0], q[1]);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = w; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(); };
    if (mode === "bus") {
      rr(-0.62, -0.8, 1.24, 1.38, 0.24); fillW();
      rr(-0.46, -0.62, 0.92, 0.5, 0.08); fillC();
      dot(-0.31, 0.3, 0.09); fillC(); dot(0.31, 0.3, 0.09); fillC();
      rr(-0.52, 0.5, 0.26, 0.3, 0.06); fillW(); rr(0.26, 0.5, 0.26, 0.3, 0.06); fillW();
    } else if (mode === "rail" || mode === "tram") {
      const top = mode === "rail" ? -0.84 : -0.6;
      rr(-0.58, top, 1.16, 0.5 - top, mode === "rail" ? 0.36 : 0.22); fillW();
      rr(-0.42, top + 0.2, 0.84, 0.46, 0.1); fillC();
      dot(-0.27, 0.24, 0.085); fillC(); dot(0.27, 0.24, 0.085); fillC();
      line([[-0.3, 0.5], [-0.52, 0.88]], 0.13); line([[0.3, 0.5], [0.52, 0.88]], 0.13);
      if (mode === "tram") { line([[-0.28, -0.62], [0, -0.94], [0.28, -0.62]], 0.11); line([[-0.2, -0.94], [0.2, -0.94]], 0.11); }
    } else { // boat
      ctx.beginPath(); ctx.moveTo(-0.9, 0.02); ctx.lineTo(0.9, 0.02); ctx.lineTo(0.62, 0.5); ctx.lineTo(-0.62, 0.5); ctx.closePath(); fillW();
      rr(-0.52, -0.4, 0.94, 0.46, 0.08); fillW();
      for (const x of [-0.4, -0.13, 0.14]) { rr(x, -0.28, 0.19, 0.16, 0.04); fillC(); }
      rr(0.12, -0.74, 0.22, 0.4, 0.05); fillW();
      ctx.beginPath(); ctx.moveTo(-0.84, 0.74);
      for (let i = 0; i < 4; i++) { const x0 = -0.84 + i * 0.42; ctx.quadraticCurveTo(x0 + 0.105, 0.62, x0 + 0.21, 0.74); ctx.quadraticCurveTo(x0 + 0.315, 0.86, x0 + 0.42, 0.74); }
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 0.11; ctx.lineCap = "round"; ctx.stroke();
    }
  }
  // The legend's service symbols are the map's own vehicle markers (same drawing), so what
  // the key shows is exactly what rides the lines.
  const SYM_CACHE = new Map();
  function vehSymbolURL(color, mode) {
    const key = color + ":" + mode;
    if (SYM_CACHE.has(key)) return SYM_CACHE.get(key);
    const S = 48, cv = document.createElement("canvas");
    cv.width = cv.height = S;
    const ctx = cv.getContext("2d"), c = S / 2, R = 19;
    ctx.beginPath(); ctx.arc(c, c, R + 3.5, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
    ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.save(); ctx.translate(c, c); ctx.scale(R * 0.6, R * 0.6); vehGlyph(ctx, mode, color); ctx.restore();
    let url = "";
    try { url = cv.toDataURL("image/png"); } catch (e) { /* a locked-down canvas: no symbol */ }
    SYM_CACHE.set(key, url);
    return url;
  }
  // the vehicle symbol for each service type in the key (none for on-demand areas)
  function keySymbol(key) {
    const P = LINE[theme];
    const m = { link: ["rail", P.link1], rail: ["rail", P.sounder], streetcar: ["tram", P.streetcar], monorail: ["tram", P.monorail],
      rapid: ["bus", P.rapidride], frequent: ["bus", P.frequent], local: ["bus", P.local], peak: ["bus", P.peak], water: ["boat", P.wsf] }[key];
    if (!m) return "";
    const url = vehSymbolURL(m[1], m[0]);
    return url ? `<img class="sw-sym" src="${url}" alt="" width="16" height="16" decoding="async">` : "";
  }
  function drawVehicle(id) {
    const [kind, color, mode] = id.split(":");
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const S = Math.round(VEH_PX * dpr), cv = document.createElement("canvas");
    cv.width = cv.height = S;
    const ctx = cv.getContext("2d", { willReadFrequently: true }), c = S / 2, R = VEH_R * dpr;
    if (kind === "vdir") {
      // One smooth shape: the badge drawn out into a rounded point, circle and point joined by
      // the lines tangent to both, so the outline never breaks or kinks. One white border and one
      // soft shadow go around the whole of it (the shadow straight under, as the shape turns).
      // The layer turns it to the heading; the upright symbol is drawn on top ("vglyph").
      // Nov 28: the point used to be a separate wedge laid over a round badge, and read as a
      // circle with an arrow stuck to it.
      const Ro = R + 2 * dpr, T = Ro * 1.72, rt = 2.6 * dpr, up = -Math.PI / 2;
      const hull = (r1, r2) => {
        const a = Math.acos((r1 - r2) / T);
        ctx.beginPath();
        ctx.moveTo(c + r1 * Math.cos(up + a), c + r1 * Math.sin(up + a));
        ctx.lineTo(c + r2 * Math.cos(up + a), c - T + r2 * Math.sin(up + a));
        ctx.arc(c, c - T, r2, up + a, up - a, true);
        ctx.lineTo(c + r1 * Math.cos(up - a), c + r1 * Math.sin(up - a));
        ctx.arc(c, c, r1, up - a, up + a, true);
        ctx.closePath();
      };
      ctx.shadowColor = "rgba(0,0,0,.3)"; ctx.shadowBlur = 3.5 * dpr;
      hull(Ro, rt); ctx.fillStyle = "#fff"; ctx.fill();
      ctx.shadowColor = "transparent";
      hull(R, Math.max(0.5 * dpr, rt - 2 * dpr)); ctx.fillStyle = color; ctx.fill();
    } else if (kind === "vglyph") {
      // the symbol alone, upright, for the shape under it; the colored disc behind it is drawn
      // again so the symbol's cut-outs land on exactly that color
      ctx.beginPath(); ctx.arc(c, c, R - 0.6 * dpr, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
      ctx.save(); ctx.translate(c, c); ctx.scale(R * 0.6, R * 0.6);
      vehGlyph(ctx, mode || "bus", color);
      ctx.restore();
    } else {
      ctx.shadowColor = "rgba(0,0,0,.3)"; ctx.shadowBlur = 3.5 * dpr; ctx.shadowOffsetY = 1 * dpr;
      ctx.beginPath(); ctx.arc(c, c, R + 2 * dpr, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
      ctx.save(); ctx.translate(c, c); ctx.scale(R * 0.6, R * 0.6);
      vehGlyph(ctx, mode || "bus", color);
      ctx.restore();
    }
    const d = ctx.getImageData(0, 0, S, S);
    if (!map.hasImage(id)) map.addImage(id, { width: S, height: S, data: d.data }, { pixelRatio: dpr });
  }
  function onTabResumed() {
    const elapsed = Date.now() - lastActiveTime;
    lastActiveTime = Date.now();
    if (elapsed > 3000) {
      // The tab was inactive or in background:
      // Snap all existing vehicles to their latest known spot immediately so they
      // never skate across water or parks from old positions.
      for (const v of live.vehicles.values()) {
        v.from = v.to;
        v.snap = true;
      }
      for (const [id, v] of live.vehicles) {
        if (v.ts && (Date.now() / 1000 - v.ts > 150)) {
          live.vehicles.delete(id);
        }
      }
      if (live.timer) {
        // pollLive fetches and rate-limits one agency at a time, committing each as it lands;
        // rendering through that would show returning vehicles pop into their real position
        // one agency's worth at a time. Stay frozen until the whole catch-up poll is in, so
        // they all jump together instead of visibly scattering into place.
        stopAnim();
        pollLive().finally(startAnim);
        return;
      }
    }
    if (live.timer) pollLive();
    startAnim();
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      if (themeName() !== theme) applyTheme();
      onTabResumed();
    } else {
      lastActiveTime = Date.now();
      stopAnim();
    }
  });
  window.addEventListener("pageshow", () => { if (themeName() !== theme) applyTheme(); });
  window.addEventListener("focus", () => {
    if (!document.hidden) onTabResumed();
  });
  // Switching to another application window doesn't always flip document.visibilityState
  // (the tab can stay "visible" while simply unfocused, and some browsers only throttle its
  // rendering rather than pausing it) — pin the away time on blur too, so onTabResumed's
  // elapsed-time check is reliable instead of depending on how aggressively that was throttled.
  window.addEventListener("blur", () => {
    lastActiveTime = Date.now();
    stopAnim();
  });
  setInterval(updateLiveUI, 3000);

  // ---------------------------------------------------------------- selection
  const GROUPS = ["water", "bus", "rapid", "rail"];
  // ---------------------------------------------------------------- route stops on hover / selection
  // Stops of the route in focus: a soft glow (halo) and a white dot ringed in the route's color.
  // They appear together with a fade and a gentle spring (no sequence): see popIn.
  const END = ["case", [">", ["coalesce", ["get", "end"], 0], 0], 1.55, 1];
  const stopRadius = (mult, sc = 1) => { const k = THICK[settings.thickness] * mult * sc;
    return ["interpolate", ["linear"], ["zoom"], 9, ["*", 1.6 * k, END], 12, ["*", 3 * k, END], 15, ["*", 4.6 * k, END], 18, ["*", 7 * k, END]]; };
  const stopStroke = (mult, sc = 1) => { const k = THICK[settings.thickness] * Math.sqrt(mult) * sc;
    return ["interpolate", ["linear"], ["zoom"], 9, 1.2 * k, 14, 2.2 * k, 18, 3 * k]; };
  function stopGroup(prefix, src, P, mult = 1) {
    const susp = theme === "dark" ? "#ff6b7f" : "#d0213b";
    return [
      { id: `${prefix}-stops-halo`, type: "circle", source: src,
        paint: { "circle-radius": stopRadius(mult * 2.5),
          "circle-color": ["case", ["==", ["get", "suspended"], 1], susp, ["get", "c"]],
          "circle-opacity": prefix === "hl" ? 0.42 : 0.2, "circle-blur": 0.85 } },
      { id: `${prefix}-stops`, type: "circle", source: src,
        paint: { "circle-radius": stopRadius(mult),
          "circle-color": ["case", ["==", ["get", "suspended"], 1], susp, P.stopFill],
          "circle-stroke-color": ["case", ["==", ["get", "suspended"], 1], "#ffffff", ["get", "c"]],
          "circle-stroke-width": stopStroke(mult), "circle-pitch-alignment": "map" } },
    ];
  }
  const anims = {};
  function popIn(prefix, mult = 1) {
    cancelAnimationFrame(anims[prefix]);
    const halo = prefix === "hl" ? 0.42 : 0.2;
    const set = (sc, op) => {
      map.setPaintProperty(`${prefix}-stops`, "circle-radius", stopRadius(mult, sc));
      map.setPaintProperty(`${prefix}-stops`, "circle-stroke-width", stopStroke(mult, sc));
      map.setPaintProperty(`${prefix}-stops`, "circle-opacity", op);
      map.setPaintProperty(`${prefix}-stops`, "circle-stroke-opacity", op);
      map.setPaintProperty(`${prefix}-stops-halo`, "circle-radius", stopRadius(mult * 2.5, 0.6 + 0.4 * sc));
      map.setPaintProperty(`${prefix}-stops-halo`, "circle-opacity", halo * op);
    };
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) { set(1, 1); return; }
    const t0 = performance.now(), DUR = prefix === "hl" ? 420 : 560;
    const frame = (now) => {
      const t = Math.max(0, Math.min(1, (now - t0) / DUR)); // a frame can start just before t0
      // damped spring from 38% size: a slight overshoot (about 7%) and a soft settle
      const sc = t >= 1 ? 1 : 1 - 0.62 * Math.exp(-6.5 * t) * Math.cos(9.5 * t);
      const op = t >= 1 ? 1 : 1 - Math.pow(1 - Math.min(1, t / 0.55), 3);
      set(sc, op);
      if (t < 1) anims[prefix] = requestAnimationFrame(frame);
    };
    set(0.38, 0);
    anims[prefix] = requestAnimationFrame(frame);
  }
  function popOut(prefix, done) {
    cancelAnimationFrame(anims[prefix]);
    if (!map.getLayer(`${prefix}-stops`)) { done(); return; }
    const halo = prefix === "hl" ? 0.42 : 0.2, t0 = performance.now(), DUR = 160;
    const frame = (now) => {
      const t = Math.max(0, Math.min(1, (now - t0) / DUR)), op = 1 - t * t;
      map.setPaintProperty(`${prefix}-stops`, "circle-opacity", op);
      map.setPaintProperty(`${prefix}-stops`, "circle-stroke-opacity", op);
      map.setPaintProperty(`${prefix}-stops-halo`, "circle-opacity", halo * op);
      if (t < 1) anims[prefix] = requestAnimationFrame(frame);
      else done();
    };
    anims[prefix] = requestAnimationFrame(frame);
  }
  // stops of a route, each once: { id, name, lon, lat, end } (end: 2 last stop, 1 first stop)
  const stopCache = new Map();
  function routeStops(r) {
    if (stopCache.has(r.id)) return stopCache.get(r.id);
    const seen = new Map();
    for (const p of r.patterns || []) {
      const n = (p.stops || []).length;
      (p.stops || []).forEach((sid, i) => {
        const st = stopIndex[sid];
        if (!st) return;
        const key = st.key + "|" + st.lon, end = i === n - 1 ? 2 : i === 0 ? 1 : 0;
        const f = seen.get(key);
        if (f) { f.end = Math.max(f.end, end); return; }
        seen.set(key, { id: sid, name: st.name, lon: st.lon, lat: st.lat, end });
      });
    }
    const list = [...seen.values()];
    stopCache.set(r.id, list);
    return list;
  }
  const curbStops = (r) => r.cat === "rapidride" || r.cat === "swift" || CAT[dkey(r)]?.group === "bus"; // a pole on each side of the street
  function stopFeatures(routes, withEnds) {
    const color = keyColor(dkey(routes[0])), seen = new Map();
    for (const r of routes) {
      for (const st of routeStops(r)) {
        const k = st.lon + "," + st.lat;
        if (seen.has(k)) continue;
        const susp = stopIsSuspended(st.id);
        seen.set(k, { type: "Feature", properties: { id: st.id, name: st.name, c: color, curb: curbStops(r) ? 1 : 0, end: withEnds ? st.end : 0, suspended: susp ? 1 : 0 },
          geometry: { type: "Point", coordinates: [st.lon, st.lat] } });
      }
    }
    return [...seen.values()];
  }
  const fc = (features) => ({ type: "FeatureCollection", features });
  const toLonLat = (q) => [LON0 + q[0] / KX, LAT0 + q[1] / KY];
  // The drawn lines (lon/lat) as segments in meters, in a grid for quick nearest-point lookups.
  // Loose ends: line ends that no other piece continues from (where the drawing stops).
  // how far point p (meters) is from line feature f's center (meters)
  function distTo(f, p) {
    const g = f.geometry, parts = g.type === "MultiLineString" ? g.coordinates : [g.coordinates];
    let best = Infinity;
    for (const cs of parts) {
      for (let k = 0; k + 1 < cs.length; k++) {
        const a = toM(cs[k][0], cs[k][1]), b = toM(cs[k + 1][0], cs[k + 1][1]);
        const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy;
        if (!L2) continue;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2));
        best = Math.min(best, Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy));
      }
    }
    return best;
  }
  function segIndex(feats) {
    const cell = 160, grid = new Map(), segs = [], endCount = new Map();
    const ek = (c) => c[0].toFixed(6) + "," + c[1].toFixed(6);
    for (const f of feats) {
      const cs = f.geometry.coordinates;
      for (const c of [cs[0], cs[cs.length - 1]]) endCount.set(ek(c), (endCount.get(ek(c)) || 0) + 1);
      const P = cs.map(([x, y]) => toM(x, y));
      for (let i = 0; i < P.length - 1; i++) {
        const a = P[i], b = P[i + 1], n = segs.push([a, b, f.properties]) - 1;
        for (let gx = Math.floor(Math.min(a[0], b[0]) / cell); gx <= Math.floor(Math.max(a[0], b[0]) / cell); gx++)
          for (let gy = Math.floor(Math.min(a[1], b[1]) / cell); gy <= Math.floor(Math.max(a[1], b[1]) / cell); gy++) {
            const key = gx + "," + gy;
            if (!grid.has(key)) grid.set(key, []);
            grid.get(key).push(n);
          }
      }
    }
    const loose = [];
    for (const f of feats) {
      const cs = f.geometry.coordinates;
      for (const c of [cs[0], cs[cs.length - 1]]) if (endCount.get(ek(c)) === 1) loose.push(toM(c[0], c[1]));
    }
    return { cell, grid, segs, loose };
  }
  // The segments each route may snap to, as its own small grid (built on first use, once per
  // layout): a route's own lines, or the shared corridor lines it is part of. A vehicle then only
  // looks at its route's geometry instead of every route's in a crowded downtown cell.
  function routeGrid(ix, i, key) {
    if (!ix.parts) {
      const parts = new Map(), add = (k, n) => { const a = parts.get(k); if (a) a.push(n); else parts.set(k, [n]); };
      ix.segs.forEach((sg, n) => {
        const pr = sg[2];
        if (pr.r >= 0) add("r" + pr.r, n);
        else { const e = EDGES[pr.e]; if (e) for (const l of e.l) add(l + "|" + pr.cat, n); }
      });
      ix.parts = parts; ix.rgrids = new Map();
    }
    const gk = i + "|" + key;
    let g = ix.rgrids.get(gk);
    if (g) return g;
    g = new Map();
    for (const list of [ix.parts.get("r" + i), ix.parts.get(gk)]) {
      if (!list) continue;
      for (const n of list) {
        const [a, b] = ix.segs[n];
        for (let gx = Math.floor(Math.min(a[0], b[0]) / ix.cell); gx <= Math.floor(Math.max(a[0], b[0]) / ix.cell); gx++)
          for (let gy = Math.floor(Math.min(a[1], b[1]) / ix.cell); gy <= Math.floor(Math.max(a[1], b[1]) / ix.cell); gy++) {
            const k = gx + "," + gy, c = g.get(k);
            if (c) { if (c[c.length - 1] !== n && !c.includes(n)) c.push(n); } else g.set(k, [n]);
          }
      }
    }
    ix.rgrids.set(gk, g);
    return g;
  }
  function nearestOn(ix, p, maxD, accept, grid = ix.grid) {
    let best = null, bd = maxD, dir = null, bp = null;
    const R = Math.ceil(maxD / ix.cell), gx = Math.floor(p[0] / ix.cell), gy = Math.floor(p[1] / ix.cell), seen = new Set();
    const scan = (cx, cy) => {
      const list = grid.get(cx + "," + cy);
      if (!list) return;
      for (const n of list) {
        if (seen.has(n)) continue;
        seen.add(n);
        const [a, b, props] = ix.segs[n];
        if (accept && !accept(props)) continue;
        const vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2));
        const qx = a[0] + t * vx, qy = a[1] + t * vy, d = Math.hypot(qx - p[0], qy - p[1]);
        if (d < bd) { bd = d; best = [qx, qy]; dir = [vx, vy]; bp = props; }
      }
    };
    // Rings of grid cells around the point, nearest first. Anything in ring r+1 or beyond is at
    // least r cells away, so once the best hit is closer than that, the search is over. (The old
    // square sweep read every cell within the reach, thousands of them for a boat.)
    for (let r = 0; r <= R; r++) {
      if (best && bd <= (r - 1) * ix.cell) break;
      if (r === 0) { scan(gx, gy); continue; }
      for (let dx = -r; dx <= r; dx++) { scan(gx + dx, gy - r); scan(gx + dx, gy + r); }
      for (let dy = -r + 1; dy <= r - 1; dy++) { scan(gx - r, gy + dy); scan(gx + r, gy + dy); }
    }
    return best ? { q: best, d: bd, dir, props: bp } : null;
  }
  // Put stops onto the line drawn for their route, and leave out stops the drawn line doesn't
  // reach (beyond a loose end, or away from a highlighted stretch).
  function snapStops(stopFeats, lineFeats, mode) {
    if (!lineFeats || !lineFeats.length) return [];
    const ix = segIndex(lineFeats), mpp = MPP0 / 2 ** map.getZoom();
    // a selected route's own stops reach out further: where a one-way pair is drawn as one bundle,
    // the stops of the street that was folded into it sit a block away from the line
    const maxD = mode === "route" ? Math.max(140, 24 * mpp) : Math.max(30, 13 * mpp);
    const endTol = Math.max(20, 10 * mpp);
    const out = [];
    for (const f of stopFeats) {
      const p = toM(...f.geometry.coordinates);
      const hit = nearestOn(ix, p, maxD);
      if (!hit) continue;
      // snapped onto a loose end from well beyond it: the drawing doesn't get to this stop
      if (hit.d > endTol && ix.loose.some((e) => Math.hypot(e[0] - hit.q[0], e[1] - hit.q[1]) < 1)) continue;
      // which side of the line the stop is on, and how far out the line's edge is (meters)
      const ux = p[0] - hit.q[0], uy = p[1] - hit.q[1], L = Math.hypot(ux, uy);
      const side = f.properties.curb && !f.properties.end && L >= 3 ? [ux / L, uy / L] : null;
      out.push({ ...f, side, edge: ((hit.props?.wm || 0) * (hit.props?.zu || 0) * MPP0) / 2, geometry: { type: "Point", coordinates: toLonLat(hit.q) } });
    }
    return out;
  }
  let selStopsFor = null, hovStopsKey = "";
  // A stop usually comes as a pair, one on each side of the street (one per direction). On the
  // single line the map draws they land close together and read as double dots, so stops
  // within ~24 px (and at most 38 m) of each other along the line become one dot that stands for both.
  // Pairs further apart (the far corners of a crossing, 100 m on Aurora) merge too while their dots
  // would touch; once there is room, each bus stop's dot sits on its own side of the line, so two
  // directions don't look like two stops in a row (issue 38).
  function mergeStops(feats, lineFeats) {
    const mpp = MPP0 / 2 ** map.getZoom(), d = Math.min(38, Math.max(16, 20 * mpp)), pair = Math.min(160, 17 * mpp), out = [];
    const facing = (a, b) => !!(a && b) && a[0] * b[0] + a[1] * b[1] < 0;
    // two bus stops not known to be on the same side of the street
    const other = (o, f) => !!(o.f.properties.curb && f.properties.curb) && (!o.side || !f.side || facing(o.side, f.side));
    for (const f of feats) {
      const p = toM(...f.geometry.coordinates);
      let g = null, gd = Infinity;
      for (const o of out) {
        const x = Math.hypot(o.m[0] - p[0], o.m[1] - p[1]);
        if (x < gd && (x < d || (x < pair && o.n === 1 && other(o, f)))) { g = o; gd = x; }
      }
      const { side, edge, ...feat } = f;
      if (!g) { out.push({ m: p, n: 1, side, edge, f: { ...feat, properties: { ...f.properties, ids: f.properties.id } } }); continue; }
      g.m = [(g.m[0] * g.n + p[0]) / (g.n + 1), (g.m[1] * g.n + p[1]) / (g.n + 1)];
      g.n++;
      if (!side || facing(g.side, side)) g.side = null; // both directions: in the middle
      g.f.properties.ids += "," + f.properties.id;
      g.f.properties.end = Math.max(g.f.properties.end || 0, f.properties.end || 0);
    }
    const ix = lineFeats && lineFeats.length ? segIndex(lineFeats) : null;
    return out.map((g) => {
      let pt = ix ? (nearestOn(ix, g.m, 80)?.q || g.m) : g.m;
      if (g.side) pt = [pt[0] + g.side[0] * g.edge, pt[1] + g.side[1] * g.edge];
      return { ...g.f, geometry: { type: "Point", coordinates: toLonLat(pt) } };
    });
  }
  function setStops(prefix, stopFeats, lineFeats, mode, animate) {
    const src = map && map.getSource(prefix === "sel" ? "selstops" : "hoverstops");
    if (!src) return;
    src.setData(fc(lineFeats ? mergeStops(snapStops(stopFeats, lineFeats, mode), lineFeats) : []));
    if (animate) popIn(prefix);
  }
  function showRouteStops(r) {
    cancelAnimationFrame(anims.sel);
    selStopsFor = null; // the next build (with this route's line) pops its stops in
    if (!r && map && map.getSource("selstops")) map.getSource("selstops").setData(fc([]));
  }
  // streetcar stations sit on the streetcar's drawn line (it runs in a lane beside the buses)
  function refreshStations() {
    const src = map && map.getSource("stations");
    if (!src) return;
    const data = stationsGeoJSON();
    // a selected streetcar is drawn down the middle of its street: its stations go there
    const selCar = selected && selected.type === "route" && RBY[selected.id] && RBY[selected.id].cat === "streetcar";
    const lines = (selCar ? lastSelFeats : lastFeats).filter((f) => f.properties.cat === "streetcar");
    if (lines.length) {
      const ix = segIndex(lines), maxD = Math.max(45, 24 * MPP0 / 2 ** map.getZoom());
      for (const f of data.features) {
        if (f.properties.snap !== "streetcar") continue;
        const hit = nearestOn(ix, toM(...f.geometry.coordinates), maxD);
        if (hit) f.geometry = { type: "Point", coordinates: toLonLat(hit.q) };
      }
    }
    src.setData(data);
  }
  // the stop under the pointer, drawn bigger on top
  let hlId = "";
  function highlightStop(f) {
    const src = map && map.getSource("stophl");
    if (!src) return;
    const id = f ? f.properties.id : "";
    if (id === hlId) return;
    hlId = id;
    if (!f) { cancelAnimationFrame(anims.hl); src.setData(fc([])); return; }
    const s = stopIndex[id], rs = s ? (s.routes || []).map((x) => RBY[x]).filter(Boolean).sort(tagOrder) : [];
    const c = f.properties.c || f.properties.stroke || (rs[0] ? keyColor(dkey(rs[0])) : BASE[theme].stopStroke);
    const susp = stopIsSuspended(id);
    src.setData(fc([{ type: "Feature", properties: { id, c, end: 0, suspended: susp ? 1 : 0 }, geometry: { type: "Point", coordinates: f.geometry.coordinates } }]));
    popIn("hl", 2.5);
  }

  function highlightStopById(id) {
    if (!id) { highlightStop(null); return; }
    const s = stopIndex[id] || (STOPS?.stops && STOPS.stops.find((x) => x.id === id)) || (STOPS?.stations && STOPS.stations.find((x) => x.id === id));
    if (!s) { highlightStop(null); return; }
    const rs = (s.routes || []).map((x) => RBY[x]).filter(Boolean).sort(tagOrder);
    const c = rs[0] ? keyColor(dkey(rs[0])) : BASE[theme].stopStroke;
    highlightStop({
      properties: { id: s.id, c },
      geometry: { type: "Point", coordinates: stopSnapped.get(s.id) || [s.lon, s.lat] }
    });
  }

  function previewStopOnHover(el) {
    const id = el.dataset.stop;
    if (!id) return;
    const on = () => highlightStopById(id);
    const off = () => highlightStopById(null);
    const opts = body().contains(el) ? viewOpts() : undefined;
    el.addEventListener("mouseenter", on, opts);
    el.addEventListener("focus", on, opts);
    el.addEventListener("mouseleave", off, opts);
    el.addEventListener("blur", off, opts);
  }

  // ---------------------------------------------------------------- next departures at a stop
  // From the timetable: each pattern lists its stops (s) and when along the trip each is reached
  // (f, a share of the trip's duration), so a stop's departures are start + f * duration.
  let DEP = null;
  function buildDepIndex() {
    DEP = new Map();
    SCHED.patterns.forEach((p, pi) => (p.s || []).forEach((sid, i) => {
      const st = stopIndex[sid], k = st ? st.key : sid;
      if (!DEP.has(k)) DEP.set(k, []);
      DEP.get(k).push([pi, i]);
    }));
    // trips of one vehicle block that go on as another route (agency block_id), by trip
    SCHED.thr = new Map();
    for (const [a, sa, b, sb] of SCHED.through || []) {
      const k = a + "|" + sa;
      if (!SCHED.thr.has(k)) SCHED.thr.set(k, []);
      SCHED.thr.get(k).push([b, sb]);
    }
    // the agencies' minimum transfer times: "from stop|to stop" -> [[from route, to route, seconds]]
    SCHED.xferMap = new Map();
    for (const [fs, ts, ra, rb, sec] of SCHED.xfer || []) {
      const k = fs + "|" + ts;
      if (!SCHED.xferMap.has(k)) SCHED.xferMap.set(k, []);
      SCHED.xferMap.get(k).push([ra, rb, sec]);
    }
    SCHED.byPat = {};
    const withTrips = SCHED.withTrips = new Set();
    for (const [day, trips] of Object.entries(SCHED.days)) {
      const m = new Map();
      for (const [pi, s0, du] of trips) { if (!m.has(pi)) m.set(pi, []); m.get(pi).push([s0, du]); }
      SCHED.byPat[day] = m;
      for (const pi of m.keys()) withTrips.add(pi);
    }
    // Some patterns only carry geometry for ended timetables. Include dates with extra trips too.
    for (const v of SCHED.variants || []) for (const [pi] of v.add || []) withTrips.add(pi);
  }
  const isPatTimepoint = (p, i) => {
    if (!p) return false;
    if (p.tp === 1) return true;
    if (Array.isArray(p.tp)) return p.tp.includes(i);
    return i === 0 || (p.s && i === p.s.length - 1);
  };
  function exactSchedSec(p, i, s0, du, off = 0) {
    const raw = s0 + p.f[i] * du - off;
    if (isPatTimepoint(p, i)) {
      const snapMin = Math.round(raw / 60) * 60;
      return Math.abs(raw - snapMin) <= 22 ? snapMin : Math.round(raw);
    }
    return Math.round(raw);
  }
  const schedInstant = (now, sec) => new Date((now.date instanceof Date ? now.date.getTime() : Date.now()) + (sec - now.secs) * 1000);
  function departureDays(now, windowS) {
    const days = [[now.day, 0], [now.prev, now.prevSpan ?? 86400]];
    const nextSpan = now.nextSpan ?? 86400;
    if (now.secs + windowS > nextSpan && typeof planNextDay === "function") days.push([planNextDay(now), -nextSpan]);
    return days;
  }
  function departureWallSec(now, sec, dt) {
    return (now.prevSpan ?? 86400) === 86400 && (now.nextSpan ?? 86400) === 86400
      ? ((Math.round(sec) % 86400) + 86400) % 86400
      : pacificAt(dt).wallSecs;
  }
  function stopDirectionLastClock(r, pat, stopIds, at = pacificNow()) {
    if (!SCHED || !DEP || !r || !stopIds || !stopIds.length) return null;
    const keys = [...new Set(stopIds.map((id) => stopIndex[id]?.key || id).filter(Boolean))];
    let maxSec = -1;
    for (const k of keys) {
      for (const [pi, i] of DEP.get(k) || []) {
        const p = SCHED.patterns[pi];
        if (!p || !p.f || i >= p.f.length - 1 || (p.nb && p.nb.includes(i))) continue;
        if (ROUTES[p.r]?.id !== r.id) continue;
        if (pat && !patternGoesTheWay(p, i, pat, stopIds)) continue;
        for (const [s0, du] of (SCHED.byPat?.[at.day]?.get(pi)) || []) {
          const sec = exactSchedSec(p, i, s0, du, 0);
          if (sec > maxSec) maxSec = sec;
        }
      }
    }
    if (maxSec < 0) return null;
    return CLOCK.format(schedInstant(at, maxSec));
  }
  function nextDepartures(keys, limit = 4, windowS = 5400, at = pacificNow(), closedPlatforms) {
    if (!SCHED || !DEP) return null;
    const now = at, out = [], days = departureDays(now, windowS);
    for (const k of keys) {
      for (const [pi, i] of DEP.get(k) || []) {
        const p = SCHED.patterns[pi];
        if (!p || !p.f || !p.s || !p.s.length || i >= p.f.length - 1 || (p.nb && p.nb.includes(i))) continue; // the end of the line, or no pickup here
        // A station shares one lookup key across platforms. The pattern has the actual platform ID.
        if (closedPlatforms?.has(p.s[i])) continue;
        const isTp = isPatTimepoint(p, i);
        for (const [day, off] of days) {
          for (const [s0, du] of (SCHED.byPat[day] && SCHED.byPat[day].get(pi)) || []) {
            const absSec = exactSchedSec(p, i, s0, du, off);
            const t = absSec - now.secs;
            if (!(t >= -20 && t <= windowS)) continue;
            const r = ROUTES[p.r];
            if (!r) continue;
            const to = p.s[p.s.length - 1], toName = patternDest(p);
            const dt = schedInstant(now, absSec);
            out.push({ t, r, to, toName, isTp, absSec, atMs: dt.getTime(), stopKey: k, clock: CLOCK.format(dt), secsOfDay: departureWallSec(now, absSec, dt), key: r.id + "|" + toName, at: p.s[i], trip: pi + "|" + (s0 - off) });
          }
        }
      }
    }
    // the same bus listed twice (overlapping service calendars, twin patterns, a loop that passes the
    // stop again, the two platforms of a G Line stop): keep one. Another bus of the line at the same
    // platform a minute or more later is a departure of its own (two 4s at Boston St, 10:10 and 10:12)
    out.sort((a, b) => a.t - b.t);
    const last = new Map(), passed = new Map(), res = [];
    for (const d of out) {
      const was = last.get(d.key), before = passed.get(d.trip);
      passed.set(d.trip, d.t);
      if (before != null && d.t - before < 150) continue;
      if (was && d.t - was.t < 150 && !(d.t - was.t >= 59 && d.at === was.at && d.trip !== was.trip)) continue;
      last.set(d.key, d);
      res.push(d);
      if (res.length >= limit) break;
    }
    return res;
  }
  const placeName = (sid) => ((stopIndex[sid] && stopIndex[sid].name) || "").replace(/\s*[-–]\s*Bay\s*\w+$/i, "").replace(/\s+Bay\s+\w+$/i, "");
  // where a timetable pattern ends, as a rider reads it: the vehicle's sign (a trip headsign, kept in
  // the timetable only where it says more than the last stop's name or the stop is off the map's
  // list, as Portland is for the Cascades), else the last stop
  // agencies capitalise every word of a headsign ("Madrona Park Via E Union St", "University Of
  // Washington Medical Center"): "via", "of" and "and" inside one are lower case, as in a sentence
  const tidyHeadsign = (s) => String(s || "").replace(/\s+/g, " ").trim().replace(/(?<=\S )(Via|Of|And)(?= \S)/g, (w) => w.toLowerCase());
  const patternDest = (p) => (p && (p.h ? tidyHeadsign(p.h) : (p.s && p.s.length ? placeName(p.s[p.s.length - 1]) : ""))) || "";

  // ---------------------------------------------------------------- real departures
  // The timetable above answers the moment a rider points at a stop and is always there.
  // This asks OneBusAway what the agency actually predicts for that stop and, when an answer
  // comes back, puts those times in its place. It keeps its own rate-limit pause, so a busy
  // departures call never stops the buses on the map from moving.
  const depCache = { byStop: new Map(), pause: 0, inflight: new Map(), hoverTimer: 0, lastErr: null };
  const DEP_FRESH = 30000;    // a stop's predictions are worth reusing for half a minute
  const LIVE_STALE_MS = 120000; // > 2 min old prediction is marked stale
  const LIVE_REVERT_MS = 300000; // > 5 min old prediction falls back to timetable
  const DEP_MAX_STOPS = 4;    // a station gathers many platforms; ask about the first few
  const DEP_WAIT = 220;       // let the pointer settle before asking about a hovered stop
  let routeDepReqSeq = 0;
  let stopDepReqSeq = 0;
  // "kcm-75403" is OneBusAway's "1_75403": the same stop, the agency named a different way
  function obaStop(id) {
    if (LIVESTOP.live.has(id)) return LIVESTOP.live.get(id);
    const i = String(id || "").indexOf("-");
    if (i < 0) return null;
    const a = LIVE && LIVE.stopAgency && LIVE.stopAgency[id.slice(0, i)];
    return a ? `${a}_${id.slice(i + 1)}` : null;
  }
  // The map draws some neighbouring stops as one (both sides of 3rd Ave at James St): the agency
  // answers for each on its own, so ask for the ones merged in as well, after the stops named.
  const withMerged = (ids) => [...new Set([...ids, ...ids.flatMap((id) => stopIndex[id]?.alias || [])])];
  const obaStopsFor = (ids) => [...new Set(withMerged(ids).map(obaStop).filter(Boolean))].slice(0, DEP_MAX_STOPS);
  function readDeparture(x) {
    if (x.departureEnabled === false) return null;  // the end of the line: buses arrive, they don't leave
    const id = x.vehicleId ? plainId(x.vehicleId) : "", ts = x.tripStatus || {};
    const noBus = standInVehicle(id, ts.lastKnownLocation || ts.lastLocationUpdateTime > 0);
    // With no bus behind it, a time is live news only where the agency's feed has moved it off the
    // timetable. The engine's stand-in takes its times from the timetable to begin with.
    const timetabled = noBus && (schedVehicle(id) || x.predictedDepartureTime === x.scheduledDepartureTime);
    const at = (timetabled && x.scheduledDepartureTime) || (x.predictedDepartureTime > 0 ? x.predictedDepartureTime : x.scheduledDepartureTime);
    const r = RTMAP.get(x.routeId);
    if (!at || !r || LINEIDX[r.id] == null) return null;
    const stStr = String(x.status || "").toUpperCase();
    const lastUpd = x.lastUpdateTime > 0 ? (x.lastUpdateTime > 1e12 ? x.lastUpdateTime : x.lastUpdateTime * 1000) : 0;
    return { at, sch: x.scheduledDepartureTime > 0 ? x.scheduledDepartureTime : 0, trip: x.tripId || "", r, toName: tidyHeadsign(x.tripHeadsign), live: !timetabled && !!(x.predicted && x.predictedDepartureTime > 0), vid: noBus ? "" : id, noBus,
      cancelled: stStr === "CANCELED" || stStr === "CANCELLED", lastUpd,
      occ: occCode(x.occupancyStatus != null ? x.occupancyStatus : x.predictedOccupancy) };
  }
  function loadStopDepartures(obaId) {
    if (depCache.inflight.has(obaId)) return depCache.inflight.get(obaId);
    // offline: say so without an in-flight entry. Inside the async body this returned before the
    // finally that clears it, so the stop stayed "loading" and was never asked again once back online
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      depCache.lastErr = "offline";
      depCache.byStop.set(obaId, { got: Date.now(), list: null, error: "offline" });
      return Promise.resolve();
    }
    const run = (async () => {
      try {
        // no includeReferences=false here: on this server it makes the answer a bare "null"
        const r = await fetch(`${LIVE.deps}/${encodeURIComponent(obaId)}.json?key=${encodeURIComponent(LIVE.key)}`
          + "&minutesBefore=0&minutesAfter=90", { cache: "no-store", signal: AbortSignal.timeout(12000) });
        if (r.status === 429) {
          const wait = retryDelayMs(r, 60000);
          depCache.pause = Date.now() + wait;
          depCache.lastErr = "rate_limit";
          depCache.byStop.set(obaId, { got: Date.now(), list: null, error: "rate_limit" });
          return;
        }
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        if (j && j.code === 429) {
          depCache.pause = Date.now() + 60000;
          depCache.lastErr = "rate_limit";
          depCache.byStop.set(obaId, { got: Date.now(), list: null, error: "rate_limit" });
          return;
        }
        // anything that isn't a proper answer is "no answer" (the timetable stays), never "no departures"
        if (!j || j.code !== 200 || !j.data || !j.data.entry || !Array.isArray(j.data.entry.arrivalsAndDepartures)) throw new Error("no answer");
        depCache.lastErr = null;
        depCache.byStop.set(obaId, { got: Date.now(), list: j.data.entry.arrivalsAndDepartures.map(readDeparture).filter(Boolean), error: null, curMs: j.currentTime || Date.now() });
      } catch (e) {
        // the timetable still answers; don't ask again for this stop straight away
        const errKind = (typeof navigator !== "undefined" && navigator.onLine === false) ? "offline" : "unavailable";
        depCache.lastErr = errKind;
        depCache.byStop.set(obaId, { got: Date.now(), list: null, error: errKind });
      } finally {
        depCache.inflight.delete(obaId);
      }
    })();
    depCache.inflight.set(obaId, run);
    return run;
  }
  // Ask the agency for live departures at stopIds. Hover callers debounce via hoverTimer; panel callers
  // start immediately and share any in-flight promise for the same OBA stop.
  function ensureDepartures(stopIds, onReady, { debounce = 0 } = {}) {
    if (debounce > 0) clearTimeout(depCache.hoverTimer);
    if (!LIVE?.key || !LIVE.deps) return;
    const ids = obaStopsFor(stopIds);
    if (!ids.length) return;
    if (Date.now() < depCache.pause) {
      if (onReady) queueMicrotask(() => onReady());
      return;
    }
    const now = Date.now();
    const pending = [];
    const need = ids.filter((id) => {
      if (depCache.inflight.has(id)) { pending.push(depCache.inflight.get(id)); return false; }
      const c = depCache.byStop.get(id);
      return !c || now - c.got > DEP_FRESH;
    });
    if (!need.length) {
      if (pending.length && onReady) Promise.all(pending).then(() => onReady());
      return;
    }
    const start = () => Promise.all([...pending, ...need.map(loadStopDepartures)]).then(() => onReady && onReady());
    if (debounce > 0) depCache.hoverTimer = setTimeout(start, debounce);
    else start();
  }
  function liveStopStatus(stopIds) {
    const ids = obaStopsFor(stopIds);
    if (!LIVE?.key || !LIVE.deps) return { state: "sched_only", loading: false, checkedAt: 0, error: null, staleMin: 0 };
    if (typeof navigator !== "undefined" && navigator.onLine === false) return { state: "offline", loading: false, checkedAt: 0, error: "offline", staleMin: 0 };
    const now = Date.now();
    if (now < depCache.pause) {
      const latest = Math.max(0, ...ids.map((id) => depCache.byStop.get(id)?.got || 0));
      return { state: "rate_limited", loading: false, checkedAt: latest, error: "rate_limit", staleMin: 0 };
    }
    // the freshest live prediction decides: one bus far down the list that hasn't reported for 4 min
    // made the card say "(stale)" under rows that were each, rightly, live (each row judges its own age)
    let loading = false, checkedAt = 0, err = null, maxCacheAgeMs = 0, minPredAgeMs = Infinity, hasEntries = false;
    for (const id of ids) {
      if (depCache.inflight.has(id)) loading = true;
      const e = depCache.byStop.get(id);
      if (!e) continue;
      if (e.got > checkedAt) checkedAt = e.got;
      if (e.error && !e.list) err = err || e.error;
      if (Array.isArray(e.list)) {
        hasEntries = true;
        maxCacheAgeMs = Math.max(maxCacheAgeMs, Math.max(0, now - e.got));
        const refNow = e.curMs ? e.curMs + Math.max(0, now - e.got) : now;
        for (const item of e.list) {
          if (item.live && item.lastUpd > 0) minPredAgeMs = Math.min(minPredAgeMs, Math.max(0, refNow - item.lastUpd));
        }
      }
    }
    const maxAgeMs = Math.max(maxCacheAgeMs, Number.isFinite(minPredAgeMs) ? minPredAgeMs : 0);
    if (err && !hasEntries) return { state: err === "rate_limit" ? "rate_limited" : err, loading, checkedAt, error: err, staleMin: 0 };
    if (loading && !hasEntries) return { state: "loading", loading: true, checkedAt, error: null, staleMin: 0 };
    if (hasEntries && maxCacheAgeMs > LIVE_REVERT_MS) return { state: "reverted", loading, checkedAt, error: "stale", staleMin: Math.round(maxCacheAgeMs / 60000) };
    if (hasEntries && maxAgeMs > LIVE_STALE_MS) return { state: "stale", loading, checkedAt, error: null, staleMin: Math.max(2, Math.round(maxAgeMs / 60000)) };
    if (hasEntries) return { state: "live", loading, checkedAt, error: null, staleMin: 0 };
    return { state: "pending", loading, checkedAt, error: null, staleMin: 0 };
  }
  // what we've been told about this stop, or null if we haven't been told anything yet
  function liveDepartures(stopIds, limit = 4) {
    if (!LIVE?.key || !LIVE.deps) return null;
    const now = Date.now();
    let told = false, all = [];
    const keyOf = new Map(withMerged(stopIds).map((sid) => [obaStop(sid), stopIndex[sid]?.key]));
    for (const id of obaStopsFor(stopIds)) {
      const e = depCache.byStop.get(id);
      if (!e || !Array.isArray(e.list)) continue;
      // Expired cached live predictions (> 5 min old) revert to scheduled timetable instead of impersonating fresh live data
      if (now - e.got > LIVE_REVERT_MS) continue;
      told = true;
      for (const item of e.list) {
        const refMs = item.lastUpd > 0 ? Math.min(e.got, item.lastUpd) : e.got;
        const ageMs = Math.max(0, now - refMs);
        if (item.live && ageMs > LIVE_REVERT_MS) {
          if (item.sch > 0) all.push({ ...item, stopKey: keyOf.get(id), at: item.sch, live: false, reverted: true, ageMs });
          continue;
        }
        all.push({ ...item, stopKey: keyOf.get(id), stale: item.live && ageMs > LIVE_STALE_MS, ageMs, got: e.got });
      }
    }
    if (!told) return null;
    const departure = (d) => ({
      t: (d.at - now) / 1000,
      atMs: d.at,
      schMs: d.sch || 0,
      // the timetable time says which planned trip it is
      s: d.sch ? (d.sch - now) / 1000 : null,
      r: d.r,
      toName: d.toName,
      stopKey: d.stopKey,
      live: d.live,
      stale: !!d.stale,
      reverted: !!d.reverted,
      ageMin: d.ageMs ? Math.round(d.ageMs / 60000) : 0,
      cancelled: !!d.cancelled,
      occ: d.occ,
      vid: d.vid,
      noBus: !!d.noBus,
    });
    // Keep trips that already left for matching to their timetable, including early departures.
    const gone = all.filter((d) => d.at - now <= -30000 && d.sch > 0).map(departure);
    all = all.filter((d) => d.at - now > -30000).sort((a, b) => a.at - b.at);
    // one bus listed at two platforms of the same station: keep one. Two trips of a route running
    // close together (a late bus with the next one behind it) are two buses: their timetable times differ
    const res = [], kept = [];
    for (const d of all) {
      if (kept.some((x) => x.r === d.r && d.at - x.at < 150000 && (x.trip && x.trip === d.trip
        || (x.toName === d.toName && !(x.sch && d.sch && Math.abs(x.sch - d.sch) >= 150000))))) continue;
      kept.push(d);
      res.push(departure(d));
      if (res.length >= limit) break;
    }
    res.gone = gone;
    return res;
  }
  // minutes until a departure t seconds from now, counted as the clocks beside it read: a bus at
  // 12:22 is "8 min" away at 12:14:40, as the phone's own clock says, not 7 (rounded seconds). Every
  // "in N min" uses this, so a card's countdown, its "Leave in" buttons and its clock times agree
  // (Dec 17: one trip card said "in 7 min · 12:22 PM" and "Leave in 8 min · 12:22 PM")
  const minsUntil = (t) => { const now = Date.now() / 1000; return Math.max(0, Math.floor((now + t) / 60) - Math.floor(now / 60)); };
  // "No Saturday service", "No weekday service", "No service on this date" (lower-casing the day
  // name wrote "No saturday service")
  const noServiceText = (ds, where = "") => (ds.dayName === "Weekday" ? `No weekday service${where}` : /^(Saturday|Sunday)$/.test(ds.dayName) ? `No ${ds.dayName} service${where}` : `No service${where} on this date`);
  const depMinutes = (t) => (t < 60 ? "Due now" : minsUntil(t) + " min");
  function liveStatusLineHTML(status, fallbackNote = "") {
    if (!status) return "";
    const chk = status.checkedAt ? ` · Checked ${CLOCK.format(new Date(status.checkedAt))}` : "";
    if (status.state === "offline") return `Offline · showing saved timetable`;
    if (status.state === "rate_limited") return `Live predictions paused (too many requests) · showing scheduled times${chk}`;
    if (status.state === "unavailable") return `Live predictions unavailable · showing scheduled times${chk}`;
    if (status.state === "reverted") return `Live data was ${status.staleMin} min old · showing scheduled times${chk}`;
    if (status.state === "stale") return `Live predictions updated ${status.staleMin} min ago${chk}`;
    if (status.state === "loading") return `Checking live predictions… showing timetable meanwhile`;
    if (status.state === "live") return `From agency & timetable${chk}`;
    if (fallbackNote) return fallbackNote;
    return LIVE?.key && LIVE?.deps ? `Scheduled timetable${chk}` : `Published timetable · live predictions unavailable`;
  }
  // A time that isn't live is the timetable's, so it is worded as the timetable's row for that trip
  // is: "Estimated" where this stop is between timepoints.
  const asTimetabled = (d, sched) => (d.live ? d : { ...d, isTp: sched.find((x) => x.r.id === d.r.id && Math.abs(x.t - d.t) <= 120)?.isTp });
  // One list from the agency's departures and the timetable's. Each departure of the agency's takes the
  // timetable trip it is (same route, same timetable time) out of the list, however late its bus is:
  // left in, it read as a second bus at the old time. The two word a sign differently ("Downtown
  // Seattle", and "Downtown Seattle Ballard" in the timetable), so one name may begin the other; with
  // other words it is the same trip only at the same stop, since both ways can leave a station together.
  // A later trip goes by the agency's shorter name, so a stop has one group for it.
  // `gone`: buses that have left; a timetable trip that left early is no departure to wait for.
  function withTimetable(live, sched, gone = []) {
    const words = (s) => String(s || "").toLowerCase().replace(/^to\s+/, "").replace(/[^a-z0-9]+/g, " ").trim() + " ";
    const begins = (a, b) => { const x = words(a), y = words(b); return x === " " || y === " " || x.startsWith(y) || y.startsWith(x); };
    const left = new Set(sched), open = new Set([...live, ...gone]);
    for (const fits of [(l, s) => begins(l.toName, s.toName), (l, s) => l.stopKey && l.stopKey === s.stopKey]) {
      for (const l of open) {
        let best = null, gap = 120001;
        for (const s of left) {
          const d = Math.abs((l.schMs || l.atMs) - s.atMs);
          if (s.r === l.r && d < gap && fits(l, s)) { best = s; gap = d; }
        }
        if (best) { left.delete(best); open.delete(l); }
      }
    }
    const rest = [...left].map((s) => {
      const l = live.find((x) => x.r === s.r && x.toName && words(s.toName).startsWith(words(x.toName)));
      return l ? { ...s, toName: l.toName } : s;
    });
    return [...live, ...rest].sort((a, b) => a.t - b.t);
  }
  function depRowsHTML(keys, stopIds, opts = {}) {
    const now = pacificNow();
    const stopObj = opts.stopObj || (stopIds[0] ? stopIndex[stopIds[0]] : null);
    const stopNameStr = stopObj?.name || STOPNAMES[stopIds[0]] || "";
    const stopClosed = stopObj?.stops?.length ? stopIsSuspended(stopObj) : stopIds.some(stopIsSuspended);
    const closedPlatforms = closedPlatformsOf(stopObj);
    const openIds = stopIds.filter((id) => !closedPlatforms.has(id));
    const status = liveStopStatus(openIds);
    const live = liveDepartures(openIds, 36);
    const sched = nextDepartures(keys, 45, 7200, now, closedPlatforms);
    // the agency answers for the routes it tracks; the others keep their timetable departures (Dec 27:
    // one live bus emptied the card of every route without one)
    const useLive = !!(live && (live.length || live.gone.length));
    const rawList = useLive ? withTimetable(live.map((d) => asTimetabled(d, sched || [])), sched || [], live.gone) : sched;
    if (!rawList) return "";
    if (stopClosed) {
      return `<div class="sc-closed-note" role="status" aria-live="polite">Stop temporarily closed — check alerts before boarding.</div>`;
    }
    if (!rawList.length) {
      const over = stopTimetableOver(stopIds);
      if (over) return `<div class="sc-foot">${esc(noTimetableText(over))}</div>`;
      const foot = liveStatusLineHTML(status, "Published timetable");
      return `<div class="sc-foot" role="status" aria-live="polite" aria-atomic="true">No departures in the next 2 hours · ${esc(foot)}</div>`;
    }
    return departureListHTML(rawList, now, stopNameStr, status, opts.limit || 6);
  }
  function departureListHTML(list, now, stopNameStr, status, limit) {
    const rows = list.slice(0, limit).map((d) => {
      const to = d.toName || placeName(d.to);
      const dt = d.atMs ? new Date(d.atMs) : schedInstant(now, d.absSec ?? (now.secs + d.t));
      const clock = d.clock || CLOCK.format(dt);
      const secsDay = d.secsOfDay != null ? d.secsOfDay : Math.round(pacificAt(dt).wallSecs / 60) * 60;
      const cancelA = !d.live && cancelledAt(d.r, stopNameStr, secsDay, dt.getTime());
      const isCancelled = !!d.cancelled || !!cancelA;
      const isLive = !!d.live && !d.reverted && !isCancelled;
      const isEst = !isLive && !isCancelled && d.isTp === false;
      const sourceText = isCancelled ? "Cancelled"
        : (isLive && d.stale) ? `Live (${d.ageMin} min old)`
        : isLive ? "Live"
        : isEst ? "Estimated"
        : "Scheduled";
      const sourceCls = isCancelled ? " is-cancelled" : isLive ? (d.stale ? " is-stale" : " is-live") : isEst ? " is-est" : " is-sched";
      const etaText = isCancelled ? "Cancelled" : depMinutes(d.t);
      const bus = busNumber(d.vid);
      const aria = `${routeTitle(d.r)} to ${to || "destination"}, ${sourceText}${isCancelled ? "" : `, ${clock} (${etaText})`}${bus ? `, vehicle ${bus}` : ""}`;
      const occ = !isCancelled && d.occ != null
        ? `<span class="sc-occ vo-${OCC_CLS[d.occ]}" role="img" aria-label="${esc(OCC_TEXT[d.occ])}" title="${esc(OCC_TEXT[d.occ])}">${occMeter(d.occ)}</span>` : "<span></span>";
      return `<div class="sc-row press${isCancelled ? " is-cancelled" : ""}" data-route="${esc(d.r.id)}" role="button" tabindex="0" aria-label="${esc(aria)}" title="${esc(routeTitle(d.r) + " — " + sourceText)}">${badgeHTML(d.r)}<span class="sc-main"><span class="sc-to">${esc(to)}</span><span class="sc-meta"><span class="dep-src${sourceCls}">${esc(sourceText)}</span> · <span class="num">${esc(clock)}</span>${bus ? ` · #${esc(bus)}` : ""}</span></span>${occ}<span class="sc-t${isLive && !d.stale ? " is-live" : ""}${isCancelled ? " is-cancelled" : ""} num">${isLive && !d.stale ? `<span class="rd-live-waves" aria-hidden="true">${poiIconSVG("signal", 11)}</span>` : ""}${esc(etaText)}</span></div>`;
    }).join("");
    const foot = liveStatusLineHTML(status);
    return `<div class="sc-next">${rows}</div><div class="sc-foot" role="status" aria-live="polite" aria-atomic="true">${esc(foot)}</div>`;
  }
  // the answer arrived while the card is still up: put the real times in place
  function repaintStopDeps(key, keys, stopIds) {
    if (tipKey !== key) return;
    const box = document.getElementById("scDeps");
    if (!box) return;
    replacePreservingFocus(box, depRowsHTML(keys, stopIds, { mode: "tooltip", limit: 4 }),
      (el) => el.closest("[data-route]")?.dataset.route,
      (root, routeId) => root.querySelector(`.sc-row[data-route="${CSS.escape(routeId)}"]`)?.focus());
    tipFit();
  }
  function stopCard(id, end, ids) {
    const all = (ids ? String(ids).split(",") : [id]).map((x) => stopIndex[x]).filter(Boolean);
    const s = all[0];
    if (!s) return "";
    const rs = [...new Set(all.flatMap((x) => x.routes || []))].map((x) => RBY[x]).filter((r) => r && LINEIDX[r.id] != null).sort(tagOrder);
    const keys = [...new Set(all.flatMap((x) => [x.key, ...((x.stops || []).map((sid) => stopIndex[sid] && stopIndex[sid].key).filter(Boolean))]))];
    const stopIds = [...new Set(all.flatMap(stopIdsOf))];
    const codes = [...new Set(all.map((x) => x.code).filter(Boolean))];
    const kind = s.kind === "stop" ? (codes.length > 1 ? `Stops ${esc(codes.join(" & "))}` : codes.length ? `Stop ${esc(codes[0])}` : "Bus stop") : "Station";
    const susp = stopIsSuspended(s.id), moved = !susp && stopIsMoved(s.id);
    let h = `<div class="sc"><div class="sc-name">${esc(s.name)}${susp ? ` <span class="stop-susp-pill">${poiIconSVG("alert", 12)} Closed</span>` : moved ? ` <span class="stop-susp-pill is-moved">${poiIconSVG("alert", 12)} Moved</span>` : ""}</div><div class="sc-sub">${susp ? `<span style="color:var(--cancel-fg);font-weight:600">Service suspended</span> · ` : ""}${kind} · ${rs.length} route${rs.length === 1 ? "" : "s"}${end === 2 ? " · <b>Last stop</b>" : end === 1 ? " · <b>Trips start here</b>" : ""}</div>`;
    if (susp) h += `<div class="stop-susp-banner" role="status" style="margin:4px 0 6px;padding:6px 8px;font-size:var(--fs-caption)"><span class="susp-icon" aria-hidden="true" style="font-size:14px">${poiIconSVG("alert", 14)}</span><span><strong>Stop closed</strong> · Regular transit service is currently suspended</span></div>`;
    if (rs.length) h += `<div class="sc-badges">${rs.slice(0, 10).map((r) => `<span class="tip-r" data-route="${esc(r.id)}" role="button" tabindex="0" aria-label="Show ${esc(routeTitle(r))} on the map" title="Show ${esc(routeTitle(r))} on the map">${badgeHTML(r)}</span>`).join("")}${rs.length > 10 ? `<span class="sc-more">+${rs.length - 10}</span>` : ""}</div>`;
    h += alertTeaser(stopAlerts(stopIds));
    h += `<div id="scDeps">${depRowsHTML(keys, stopIds, { mode: "tooltip", limit: 4, stopObj: s })}</div>`;
    // the timetable is on screen already; ask the agency what it actually predicts
    ensureDepartures(stopIds, () => repaintStopDeps(`stop:${id}:${end}`, keys, stopIds), { debounce: DEP_WAIT });
    return h + "</div>";
  }

  // ---------------------------------------------------------------- route departures & live ETA
  let activeRouteStop = null;
  let activeRoutePatIdx = 0;
  let activeRouteObj = null;

  // does a timetable pattern leaving this stop go the way the chosen direction (a route pattern) goes?
  // A stop the chosen pattern doesn't serve says nothing, so everything counts then.
  function patternGoesTheWay(p, i, pat, stopIds) {
    if (!pat || !pat.stops || pat.stops.length < 2) return true;
    const here = pat.stops.findIndex((x) => stopIds.includes(x));
    if (here < 0) return true;
    const ahead = new Set(pat.stops.slice(here + 1));
    if (!ahead.size) return true; // the chosen direction ends here: boarding at its terminus, so every way out counts
    const rest = p.s.slice(i + 1);
    // most of what comes next on the pattern is what comes next on the chosen direction
    return rest.length > 0 && rest.filter((x) => ahead.has(x)).length * 2 >= rest.length;
  }
  // a live departure's headsign against the chosen direction: dropped only when it names another
  // direction of the same route (agencies word headsigns differently from stop names, so an
  // unknown one is accepted)
  function liveHeadsignFits(r, pat, toName) {
    const n = (x) => String(x || "").toLowerCase().replace(/\b(to|via|station|bay|stop)\b/g, "").replace(/[^a-z0-9]+/g, "");
    const want = n(pat && pat.headsign), got = n(toName);
    if (!want || !got || want.includes(got) || got.includes(want)) return true;
    const others = (r.patterns || []).filter((q) => q !== pat && q.headsign && n(q.headsign) !== want).map((q) => n(q.headsign));
    return !others.some((o) => o && (got.includes(o) || o.includes(got)));
  }

  function getRouteDeparturesForStop(r, stop, pat = null) {
    if (!r || !stop) return { list: [], hasLive: false, hasStale: false, hasCancelled: false, heroEta: null, stop: null, stopState: "", feedStatus: { state: "sched_only" }, daySummary: null, lastClock: null, schedLoaded: !!SCHED };
    const st = typeof stop === "object" && stop ? stop : (stopIndex[stop] || { id: stop, key: stop, name: STOPNAMES[stop] || stop });
    const stName = st.name || STOPNAMES[st.id] || st.id;
    const keys = [...new Set([st.key, ...((st.stops || []).map((sid) => stopIndex[sid] && stopIndex[sid].key).filter(Boolean))])];
    const stopIds = stopIdsOf(st);
    const now = pacificNow();
    const nowSecs = now.secs;
    const stState = stopState(st);
    const closedPlatforms = closedPlatformsOf(st);
    const openIds = stopIds.filter((id) => !closedPlatforms.has(id));
    const feedStatus = liveStopStatus(openIds);
    const daySummary = depTimeSummary(r, now);

    // 1. Live departures from OneBusAway (if cached & not expired past LIVE_REVERT_MS)
    const live = liveDepartures(openIds, 25);
    const liveMatches = [];
    if (live && live.length) {
      for (const d of live) {
        if (!d.r) continue;
        // the same route, by identity: two routes can share a label ("Ferry") or a number (Metro 1, Everett 1)
        if (d.r.id !== r.id && d.r !== r) continue;
        if (!liveHeadsignFits(r, pat, d.toName)) continue;
        const dt = new Date(d.atMs || (Date.now() + d.t * 1000));
        const secsDay = Math.round(pacificAt(dt).wallSecs / 60) * 60;
        const cancelAlert = (!d.live || d.cancelled) ? cancelledAt(r, stName, secsDay, dt.getTime()) : null;
        liveMatches.push({
          t: d.t,
          atMs: d.atMs,
          schMs: d.schMs || 0,
          clock: CLOCK.format(dt),
          isLive: !!d.live && !d.reverted,
          stale: !!d.stale,
          ageMin: d.ageMin || 0,
          isTp: true,
          cancelled: !!d.cancelled || !!cancelAlert,
          cancelAlert,
          toName: d.toName || (pat ? (pat.headsign || placeName(pat.stops[pat.stops.length - 1])) : ""),
          occ: d.occ,
          vid: d.vid
        });
      }
    }

    // 2. Scheduled departures from timetable (DEP & SCHED)
    const schedMatches = [];
    if (SCHED && DEP) {
      const days = departureDays(now, 7200);
      for (const k of keys) {
        for (const [pi, i] of DEP.get(k) || []) {
          const p = SCHED.patterns[pi];
          if (!p || !p.f || i >= p.f.length - 1 || (p.nb && p.nb.includes(i))) continue;
          if (closedPlatforms.has(p.s[i])) continue;
          const rObj = ROUTES[p.r];
          if (!rObj || rObj.id !== r.id) continue;
          if (!patternGoesTheWay(p, i, pat, stopIds)) continue;
          const toName = patternDest(p);
          const isTp = isPatTimepoint(p, i);
          for (const [day, off] of days) {
            for (const [s0, du] of (SCHED.byPat[day] && SCHED.byPat[day].get(pi)) || []) {
              const absSec = exactSchedSec(p, i, s0, du, off);
              const t = absSec - nowSecs;
              if (!(t >= -20 && t <= 7200)) continue; // within 2 hours
              const dt = schedInstant(now, absSec);
              const secsDay = departureWallSec(now, absSec, dt);
              const cancelAlert = cancelledAt(r, stName, secsDay, dt.getTime());
              schedMatches.push({
                t,
                atMs: dt.getTime(),
                schMs: dt.getTime(),
                clock: CLOCK.format(dt),
                absSec,
                isLive: false,
                stale: false,
                ageMin: 0,
                isTp,
                cancelled: !!cancelAlert,
                cancelAlert,
                toName: toName || (pat ? (pat.headsign || placeName(pat.stops[pat.stops.length - 1])) : "")
              });
            }
          }
        }
      }
    }

    // Merge live agency rows and scheduled timetable rows cleanly so an earlier or un-predicted
    // scheduled trip (or cancelled timetable trip) is never dropped when a later bus has GPS.
    const sameScheduledTrip = (lm, sd) => {
      // a late bus is the trip it was planned as, not also the next one it now runs beside
      if (lm.schMs && sd.atMs) return Math.abs(lm.schMs - sd.atMs) <= 120000;
      return Math.abs((lm.atMs || 0) - (sd.atMs || 0)) <= 120000 && (!lm.toName || !sd.toName || lm.toName === sd.toName);
    };
    for (const lm of liveMatches) {
      const sd = !lm.isLive && schedMatches.find((x) => sameScheduledTrip(lm, x));
      if (sd) lm.isTp = sd.isTp;
    }
    const combined = [...liveMatches];
    for (const sd of schedMatches) {
      if (live?.gone?.some((g) => g.r?.id === r.id && liveHeadsignFits(r, pat, g.toName) && Math.abs(g.schMs - sd.atMs) <= 60000)) continue;
      if (!liveMatches.some((lm) => sameScheduledTrip(lm, sd))) combined.push(sd);
    }
    combined.sort((a, b) => a.t - b.t || Number(b.isLive) - Number(a.isLive));
    const deduped = [];
    for (const d of combined) {
      if (!deduped.some((x) => Math.abs(x.t - d.t) < 90 && x.toName === d.toName)) deduped.push(d);
      if (deduped.length >= 6) break;
    }
    const list = deduped;

    const formatted = list.slice(0, 5).map((d) => {
      const waitMin = minsUntil(d.t);
      let timeText = "";
      if (d.cancelled) {
        timeText = "Cancelled";
      } else if (d.t < 60) {
        timeText = "Due now";
      } else if (d.t < 3600) {
        timeText = `${waitMin} min`;
      } else {
        timeText = d.clock || CLOCK.format(schedInstant(now, nowSecs + d.t));
      }
      return {
        ...d,
        waitMin,
        timeText
      };
    });

    // Classify closed stop / suspended route / cancelled departures BEFORE choosing headline ETA
    let heroEta = null;
    const cancelledPrefix = formatted.findIndex((d) => !d.cancelled);
    const activeRuns = formatted.filter((d) => !d.cancelled);
    if (stState === "closed") {
      heroEta = { isLive: false, closed: true, text: "Stop closed", note: "Service at this stop is currently closed — check nearby stops." };
    } else if (isRouteSuspended(r)) {
      heroEta = { isLive: false, suspended: true, text: "Service suspended", note: "Trips on this route are currently suspended." };
    } else if (activeRuns.length > 0) {
      const first = activeRuns[0];
      const skippedCount = cancelledPrefix > 0 ? cancelledPrefix : 0;
      const firstCancelled = skippedCount > 0 ? formatted[0] : null;
      heroEta = {
        isLive: !!first.isLive && !first.stale,
        stale: !!first.stale,
        text: first.t < 60 ? "Due now" : `in ${first.waitMin} min`,
        toName: first.toName,
        clock: first.clock,
        isTp: first.isTp,
        skippedCancelled: skippedCount,
        note: firstCancelled ? `${firstCancelled.clock} trip cancelled — next ${currentVehWord(r)} ${first.t < 60 ? "due now" : `in ${first.waitMin} min`}` : "",
      };
    } else if (formatted.length > 0) {
      heroEta = {
        isLive: false,
        allCancelled: true,
        text: "Cancelled",
        note: formatted.length === 1 ? "Next scheduled departure is cancelled." : "All upcoming departures shown are cancelled.",
      };
    }

    const lastClock = SCHED ? stopDirectionLastClock(r, pat, stopIds, now) : null;
    return {
      list: formatted,
      hasLive: activeRuns.some((d) => d.isLive && !d.stale),
      hasStale: activeRuns.some((d) => d.stale),
      hasCancelled: formatted.some((d) => d.cancelled),
      heroEta,
      stop: st,
      stopState: stState,
      feedStatus,
      daySummary,
      lastClock,
      schedLoaded: !!SCHED,
    };
  }

  function routeDeparturesCardHTML(r, stop, pat, depData) {
    if (!stop) return "";
    const name = stop.name || STOPNAMES[stop.id] || stop.id;
    const bayMatch = name.match(/\bBay\s+([A-Z0-9]+)\b/i);
    const bayBadge = bayMatch ? `<span class="bay-pill">Bay ${esc(bayMatch[1])}</span>` : "";
    const cleanName = name.replace(/\s*-\s*Bay\s+[A-Z0-9]+/i, "").trim();

    let hasWalk = false, walkMin = 0, walkDist = 0;
    if (userCoords && Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lng) && stop.lat && stop.lon) {
      walkDist = Math.round(distMeters(userCoords.lat, userCoords.lng, stop.lat, stop.lon));
      if (walkDist <= 3000) {
        hasWalk = true;
        walkMin = Math.max(1, Math.round(walkDist / 75));
      }
    }

    const headsignText = (pat?.headsign || routeTitle(r)).replace(/^to\s+/i, "");
    const list = depData?.list || [];
    const hasLive = depData?.hasLive || false;
    const heroEta = depData?.heroEta;
    const stopIds = stopIdsOf(stop), here = pat?.stops?.findIndex((id) => stopIds.includes(id)) ?? -1;
    // At the terminus the countdown can be for a trip back the other way.
    const heroHeadsign = here > 0 && here === pat.stops.length - 1 && heroEta?.toName
      ? heroEta.toName.replace(/^to\s+/i, "") : headsignText;
    const stopClosed = depData?.stopState === "closed";
    const stopMoved = depData?.stopState === "moved";
    const ds = depData?.daySummary || depTimeSummary(r);
    const feedStatus = depData?.feedStatus || { state: "sched_only" };

    const heroText = heroEta
      ? heroEta.text
      : ds?.ended ? "No timetable"
      : (!depData?.schedLoaded ? "Loading timetable…" : (ds && !ds.active ? noServiceText(ds) : "No departures right now"));
    const heroIsLive = !!(heroEta && heroEta.isLive && !stopClosed);

    // past the timetable with nothing live: no departures to say where they came from
    const noTimes = !!ds?.ended && !list.length;
    const staleBadgeMin = Math.max(feedStatus.staleMin || 0, ...list.filter((d) => d.stale).map((d) => d.ageMin || 0), 2);
    const statusBadgeText = stopClosed ? "Stop closed"
      : heroEta?.suspended ? "Suspended"
      : heroEta?.allCancelled ? "Cancelled"
      : hasLive ? "Live predictions"
      : noTimes ? ""
      : depData?.hasStale ? `Stale live (${staleBadgeMin} min old)`
      : feedStatus.state === "rate_limited" ? "Live paused · Timetable"
      : feedStatus.state === "offline" ? "Offline · Timetable"
      : feedStatus.state === "unavailable" ? "Live unavailable · Timetable"
      : feedStatus.state === "loading" ? "Checking live…"
      : "Scheduled timetable";

    let rowsHTML = "";
    if (stopClosed) {
      rowsHTML = `
        <div class="rd-no-deps is-closed">
          <span class="rd-no-deps-icon">${poiIconSVG("alert", 16)}</span>
          <div class="rd-no-deps-text">
            <strong>Do not board at this stop — currently closed</strong>
            <p>${esc(heroEta?.note || "Check service alerts or pick an open stop below.")}</p>
          </div>
        </div>`;
    } else if (list.length > 0) {
      rowsHTML = list.map((d) => {
        const clock = d.clock || CLOCK.format(new Date(Date.now() + Math.max(0, d.t) * 1000));
        const srcLabel = d.cancelled ? "Cancelled"
          : (d.isLive && d.stale) ? `Live (${d.ageMin} min old)`
          : d.isLive ? "Live prediction"
          : d.isTp === false ? "Estimated"
          : "Scheduled";
        const srcCls = d.cancelled ? "is-cancelled" : d.isLive ? (d.stale ? "is-stale" : "is-live") : d.isTp === false ? "is-est" : "is-sched";
        const dest = d.toName || headsignText;
        const bus = busNumber(d.vid);
        const vidNote = d.isLive && bus ? ` · Vehicle #${bus}` : "";
        const timePart = d.cancelled ? clock : d.t >= 3600 ? `in ${d.waitMin} min` : clock;
        const aria = `${routeTitle(r)} to ${dest}, ${srcLabel}, ${clock}${d.cancelled ? "" : `, ${d.waitMin < 1 ? "due now" : `in ${d.waitMin} min`}`}${bus ? `, vehicle ${bus}` : ""}`;
        return `
        <button type="button" class="rd-dep-row press${d.cancelled ? " is-cancelled" : ""}" data-route="${esc(r.id)}" data-vid="${esc(d.vid || "")}" data-t="${Math.round(d.t)}"
          aria-label="${esc(aria)}" title="${d.vid ? "Show this vehicle on the map" : "Show trip schedule details"}">
          <div class="rd-dep-dest-col">
            <span class="rd-dep-dest-name">${esc(dest)}</span>
            <span class="rd-dep-sub"><span class="dep-src ${srcCls}">${esc(srcLabel)}</span> · <span class="num">${esc(timePart)}</span>${esc(vidNote)}</span>
          </div>
          <div class="rd-dep-time-col${d.isLive && !d.cancelled ? (d.stale ? " is-stale" : " is-live") : ""}${d.cancelled ? " is-cancelled" : ""}">
            ${d.isLive && !d.cancelled && !d.stale ? `<span class="rd-live-waves" aria-hidden="true">${poiIconSVG("signal", 13)}</span>` : ""}
            <span class="rd-dep-time-text num">${esc(d.timeText)}</span>
          </div>
        </button>`;
      }).join("");
    } else if (ds?.ended) {
      rowsHTML = `
        <div class="rd-no-deps">
          <span class="rd-no-deps-icon">${poiIconSVG("clock", 16)}</span>
          <div class="rd-no-deps-text">
            <strong>${esc(noTimetableText(ds.ended))}</strong>
            <p>${esc(r.agency)} has not published later times. Check with them before you travel.</p>
          </div>
        </div>`;
    } else if (!depData?.schedLoaded) {
      rowsHTML = `
        <div class="rd-no-deps">
          <span class="rd-no-deps-icon">${poiIconSVG("clock", 16)}</span>
          <div class="rd-no-deps-text">
            <strong>Loading timetable…</strong>
            <p>Reading stop departure times for ${esc(ds?.dayName || "today")}.</p>
          </div>
        </div>`;
    } else {
      const noTitle = ds && !ds.active
        ? noServiceText(ds, " on this route")
        : "No upcoming departures in the next 2 hours";
      const hintParts = [];
      if (depData?.lastClock) hintParts.push(`Last scheduled departure here today: ${depData.lastClock}`);
      else if (ds?.active && ds.first && ds.last) hintParts.push(`${ds.dayName} hours: ${ds.first.replace(" ", " ")} – ${ds.last.replace(" ", " ")}`);
      else if (ds && !ds.active) {
        const nextTxt = typeof nextServiceNotice === "function" ? nextServiceNotice(r, routeTripsToday(r)) : "";
        if (nextTxt) hintParts.push(nextTxt);
      }
      if (!hintParts.length) hintParts.push("See service pattern and timetable below.");
      rowsHTML = `
        <div class="rd-no-deps">
          <span class="rd-no-deps-icon">${poiIconSVG("clock", 16)}</span>
          <div class="rd-no-deps-text">
            <strong>${esc(noTitle)}</strong>
            <p>${esc(hintParts.join(" · "))}</p>
          </div>
        </div>`;
    }

    const originLabel = stopClosed ? "Stop closed"
      : stopMoved ? "Temporary stop nearby · check alerts"
      : hasWalk ? `Walk to boarding stop (${walkMin} min · ${walkDist} m)`
      : "Board at";
    const lastDepMeta = (!stopClosed && depData?.lastClock && list.length > 0)
      ? `<p class="rd-last-note">Last scheduled departure here today · <span class="num">${esc(depData.lastClock)}</span></p>` : "";
    const statusFoot = noTimes ? "" : liveStatusLineHTML(feedStatus, "Published timetable");

    return `
      <div class="route-departures-card" id="routeDepsCard">
        <div class="rd-header-bar">
          <h3 class="rd-section-title">Next departures</h3>
          ${statusBadgeText ? `<span class="rd-live-tag${heroIsLive ? " is-live" : ""}${stopClosed || heroEta?.allCancelled ? " is-alert" : ""}">
            ${heroIsLive ? `<span class="pulse" aria-hidden="true"></span>` : ""}${esc(statusBadgeText)}
          </span>` : ""}
        </div>

        <div class="rd-origin-bar${stopClosed ? " is-closed" : ""}">
          <div class="rd-origin-left">
            <span class="rd-origin-icon">${hasWalk ? poiIconSVG("walk", 16) : poiIconSVG(stopClosed ? "alert" : "bus", 16)}</span>
            <div class="rd-origin-text">
              <span class="rd-origin-sub">${esc(originLabel)}</span>
              <span class="rd-origin-name">${esc(cleanName)}${bayBadge}</span>
            </div>
          </div>
          ${hasWalk ? `<div class="rd-origin-walk"><span class="rd-walk-min num">${walkMin} min</span><span class="rd-walk-dist num">${walkDist} m</span></div>`
            : `<button type="button" class="rd-change-stop-btn press" id="rdChangeStopBtn">Change stop</button>`}
        </div>

        <div class="rd-card-body">
          <div class="rd-route-hero">
            <div class="rd-route-meta">
              <span class="rd-route-badge">${badgeHTML(r, "sm")}</span>
              <span class="rd-route-headsign">${esc(heroHeadsign)}</span>
            </div>
            <div class="rd-hero-eta${heroIsLive ? " is-live" : ""}${stopClosed || heroEta?.allCancelled || heroEta?.suspended ? " is-alert" : ""}">
              ${heroIsLive ? `<span class="rd-live-waves" aria-hidden="true">${poiIconSVG("signal", 14)}</span>` : ""}
              <span class="rd-hero-eta-val num">${esc(heroText)}</span>
            </div>
          </div>
          ${heroEta?.note ? `<p class="rd-hero-note">${esc(heroEta.note)}</p>` : ""}

          <div class="rd-dep-list" id="rdDepList">
            ${rowsHTML}
          </div>
          ${lastDepMeta}
          ${statusFoot ? `<p class="rd-status-foot">${esc(statusFoot)}</p>` : ""}

          <div class="rd-footer">
            <button type="button" class="rd-all-deps-btn press" id="rdAllDepsBtn" data-stop="${esc(stop.key || stop.id)}" title="View all routes serving this stop">
              <span>All departures at this stop</span>
              <svg class="rd-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function bindRouteDeparturesEvents() {
    const slot = document.getElementById("routeDepsCardSlot");
    if (!slot) return;
    const vo = viewOpts();
    const allBtn = slot.querySelector("#rdAllDepsBtn");
    if (allBtn) {
      allBtn.addEventListener("click", () => {
        if (activeRouteStop) selectStop(activeRouteStop.key || activeRouteStop.id);
      }, vo);
    }
    const chgBtn = slot.querySelector("#rdChangeStopBtn");
    if (chgBtn) {
      chgBtn.addEventListener("click", () => {
        const sl = $("#stoplist");
        if (sl) { sl.scrollIntoView({ behavior: "smooth", block: "start" }); sl.querySelector("button")?.focus(); }
      }, vo);
    }
  }

  function refreshRouteDeparturesCard() {
    const slot = document.getElementById("routeDepsCardSlot");
    if (!slot || !activeRouteObj || !activeRouteStop) return;
    const r = activeRouteObj;
    const pats = (r.patterns || []).filter((p) => p.stops && p.stops.length);
    const pat = pats[activeRoutePatIdx] || pats[0];
    const depData = getRouteDeparturesForStop(r, activeRouteStop, pat);
    const nextHtml = routeDeparturesCardHTML(r, activeRouteStop, pat, depData);
    if (replacePreservingFocus(slot, nextHtml,
      (el) => el.id || (el.classList?.contains("rd-dep-row") ? `t:${el.dataset.t || ""}` : null),
      (root, key) => (key.startsWith("t:")
        ? root.querySelector(`.rd-dep-row[data-t="${CSS.escape(key.slice(2))}"]`)
        : root.querySelector(`#${CSS.escape(key)}`))?.focus())) {
      bindRouteDeparturesEvents();
    }
  }
  function fetchRouteStopDepartures(r, stop) {
    if (!r || !stop) return;
    const reqSeq = ++routeDepReqSeq;
    const reqRouteId = r.id;
    const reqStopKey = stop.key || stop.id;
    ensureDepartures(stopIdsOf(stop), () => {
      if (reqSeq !== routeDepReqSeq || !selected || selected.type !== "route" || selected.id !== reqRouteId) return;
      if (!activeRouteStop || (activeRouteStop.key || activeRouteStop.id) !== reqStopKey) return;
      refreshRouteDeparturesCard();
    });
  }
  function refreshRouteAfterSched() {
    if (!selected || selected.type !== "route" || !activeRouteObj) return;
    const r = activeRouteObj;
    refreshRouteDeparturesCard();
    const badges = body().querySelector(".freq-badge-row");
    if (badges) badges.outerHTML = routeBadgesHTML(r);
    const details = body().querySelector(".route-schedule-details");
    if (details) details.innerHTML = routeScheduleHTML(r);
  }
  function refreshStopAfterSched() {
    if (selected?.type !== "stop" && selected?.type !== "station") return;
    const s = stopIndex[selected.id];
    const box = $("#stopPanelDeps");
    if (!s || !box) return;
    if (selected.type === "station") return showStop(s);
    const keys = [...new Set([s.key, ...((s.stops || []).map((sid) => stopIndex[sid] && stopIndex[sid].key).filter(Boolean))])];
    box.innerHTML = depRowsHTML(keys, stopIdsOf(s), { mode: "panel", limit: 8, stopObj: s }) || '<p class="hint" role="status" aria-live="polite">No upcoming departures listed right now.</p>';
  }

  function handleRouteStopClick(stopId) {
    if (!selected || selected.type !== "route" || !activeRouteObj) return false;
    const r = activeRouteObj;
    const pats = (r.patterns || []).filter((p) => p.stops && p.stops.length);
    if (!pats.length) return false;

    let foundPatIdx = -1;
    for (let i = 0; i < pats.length; i++) {
      if (pats[i].stops.includes(stopId)) {
        foundPatIdx = i;
        break;
      }
    }
    if (foundPatIdx === -1) {
      const targetKey = stopIndex[stopId]?.key || stopId;
      for (let i = 0; i < pats.length; i++) {
        if (pats[i].stops.some((sid) => (stopIndex[sid]?.key || sid) === targetKey)) {
          foundPatIdx = i;
          break;
        }
      }
    }
    if (foundPatIdx === -1) return false;

    if (foundPatIdx !== activeRoutePatIdx) {
      const tabBtns = body().querySelectorAll(".segmented button");
      if (tabBtns[foundPatIdx]) {
        tabBtns[foundPatIdx].click();
      }
    }

    const st = stopIndex[stopId] || { id: stopId, key: stopId, name: STOPNAMES[stopId] || stopId };
    activeRouteStop = st;

    $("#stoplist")?.querySelectorAll(".stop-row-btn").forEach((btn) => {
      const match = (btn.dataset.sid === stopId || btn.dataset.stop === (st.key || stopId));
      btn.classList.toggle("is-active", match);
      btn.setAttribute("aria-pressed", String(match));
      const rBadge = btn.querySelector(".stop-row-right");
      if (rBadge) {
        rBadge.innerHTML = match ? `<span class="stop-active-badge">Boarding</span>` : `<span class="stop-tap-hint">Departures</span>`;
      }
    });

    if (st.lon && st.lat) {
      map.flyTo({ center: [st.lon, st.lat], zoom: Math.max(map.getZoom(), 15), duration: 600 });
      highlightStop({ type: "Feature", geometry: { type: "Point", coordinates: [st.lon, st.lat] }, properties: { id: st.id, name: st.name } });
    }

    refreshRouteDeparturesCard();
    fetchRouteStopDepartures(r, activeRouteStop);

    return true;
  }


  // one-way arrow: a small chevron in the line's color with a white edge
  function drawArrow(id) {
    const color = id.slice(4);
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const w = Math.round(14 * dpr), h = Math.round(12 * dpr), cv = document.createElement("canvas");
    cv.width = w; cv.height = h;
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    const path = () => { ctx.beginPath(); ctx.moveTo(3 * dpr, 2.5 * dpr); ctx.lineTo(10.5 * dpr, 6 * dpr); ctx.lineTo(3 * dpr, 9.5 * dpr); };
    path(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 4.2 * dpr; ctx.stroke();
    path(); ctx.strokeStyle = color; ctx.lineWidth = 2.2 * dpr; ctx.stroke();
    const d = ctx.getImageData(0, 0, w, h);
    if (!map.hasImage(id)) map.addImage(id, { width: w, height: h, data: d.data }, { pixelRatio: dpr });
  }

  // after a display setting changes: stops and stations follow the line thickness too
  function restyleStops() {
    if (!map) return;
    for (const L of transitLayers(BASE[theme])) {
      if (L.type !== "line" || !map.getLayer(L.id) || !L.paint["line-width"]) continue;
      map.setPaintProperty(L.id, "line-width", L.paint["line-width"]);
    }
    for (const L of stopLayers(BASE[theme])) {
      if (!map.getLayer(L.id) || L.type !== "circle") continue;
      for (const [k, v] of Object.entries(L.paint || {})) map.setPaintProperty(L.id, k, v);
    }
  }

  // Fade the network back (level < 1) so one route stands out; 1 restores it.
  let netDim = 1;
  function setNetDim(level) {
    // A chosen bike route keeps the rest of the map faded. Whatever lets go of a hover, a focus or
    // a card asks for 1 here (focusOff when the pointer leaves the map or a pan starts, a card's
    // mouseleave), and that used to undo the bike's fade while its card was still open (Nov 28).
    if (level === 1 && trailHlCat != null) level = 0.38;
    if (!map || !map.getLayer("line-bus") || level === netDim) return;
    netDim = level;
    if (ribbons) map.triggerRepaint();
    else for (const L of transitLayers(BASE[theme])) {
      if (L.source !== "net" || L.type !== "line") continue;
      const base = L.paint["line-opacity"] != null ? L.paint["line-opacity"] : 1;
      map.setPaintProperty(L.id, "line-opacity", level === 1 ? base : typeof base === "number" ? base * level : ["*", base, level]);
    }
    paintBadges(200);
    if (!liveAnimRaf) renderVehicles();
    // Bike trails are lines too: a selected route or trail dims every other line on the map,
    // not just other routes. setBikeLegendHover/setTrailSelection refine this further (by
    // facility or by name) right after calling setNetDim, so this generic fade is their base.
    for (const id of TRAIL_LINE_LAYERS) {
      if (!map.getLayer(id)) continue;
      const base = trailBase(id, "line-opacity");
      map.setPaintProperty(id, "line-opacity", level === 1 ? base : (typeof base === "number" ? base * level : base));
    }
    if (map.getLayer("trail-labels")) {
      const baseTO = trailBase("trail-labels", "text-opacity");
      map.setPaintProperty("trail-labels", "text-opacity", level === 1 ? baseTO : (typeof baseTO === "number" ? baseTO * level : baseTO));
    }
    if (trailHlCat != null) refreshTrailPaint(); // the bike refinement on top of the generic fade
    syncHoverDim(); // a hover fade only applies on top of the full-strength map
  }

  // ---------------------------------------------------------------- hover dim
  // Pointing at a route fades the rest of the map back a little (like a click does, but
  // lighter): every other line, tag, stop, station, vehicle, trail and service area eases to
  // HOVER_DIM, while the hovered route, its stops and its own number tags stay at full
  // strength. Only when nothing is selected: a selection already dims the map further.
  const HOVER_DIM = 0.5;
  const hovDim = { v: 1, from: 1, to: 1, t0: 0, dur: 1, raf: 0, ids: null, idx: null, slot: 0, key: "", clearT: 0 };
  // Layers this fade owns outright, and layers it shares with setNetDim (touched only while
  // netDim is 1, so a selection's stronger dim always wins).
  const DIM_OWN = [["stops", "circle-opacity"], ["stops", "circle-stroke-opacity"], ["stop-name", "text-opacity"],
    ["stations", "circle-opacity"], ["stations", "circle-stroke-opacity"], ["arrows", "icon-opacity"],
    ["dart-fill", "fill-opacity"], ["dart-line", "line-opacity"], ["access-fill", "fill-opacity"], ["access-line", "line-opacity"],
    ["flex-fill", "fill-opacity"], ["flex-line", "line-opacity"], ["flex", "text-opacity"],
    ["snow-case", "line-opacity"], ["snow-line", "line-opacity"], ["snow-label", "text-opacity"]];
  const dimBase = new Map();
  function dimPaint(id, prop, f, dur) {
    if (!map.getLayer(id)) return;
    const key = id + ":" + prop;
    if (!dimBase.has(key)) dimBase.set(key, id.startsWith("trail-") ? trailBase(id, prop) : map.getPaintProperty(id, prop));
    const base = dimBase.get(key);
    let v;
    if (base == null) v = f;
    else if (typeof base === "number") v = base * f;
    else if (Array.isArray(base) && base[0] === "interpolate" && JSON.stringify(base[2]) === '["zoom"]') {
      v = base.slice(); for (let i = 4; i < v.length; i += 2) v[i] = typeof v[i] === "number" ? v[i] * f : v[i];
    } else return; // data-driven: changing it would re-tile the source; leave it
    try {
      map.setPaintProperty(id, prop + "-transition", { duration: dur, delay: 0 });
      map.setPaintProperty(id, prop, v);
    } catch (e) { /* layer mid-rebuild */ }
  }
  // dashed (rush-hour, DART) routes are thin and broken, so the rest fades further for them
  const HOVER_DIM_DASHED = 0.32;
  const hoverDimTarget = () => {
    if (!hovDim.ids || netDim !== 1) return 1;
    if (hovDim.ids === BIKE_DIM || hovDim.ids === BIKE_KIND_DIM) return HOVER_DIM_DASHED; // a bike line is thin: the rest fades further
    for (const id of hovDim.ids) { const r = RBY[id], c = r && CAT[dkey(r)]; if (c && c.dash && c.group !== "water") return HOVER_DIM_DASHED; }
    return HOVER_DIM;
  };
  // ids: route ids that stay bright (a Set), or null when nothing is hovered
  function setHoverDim(ids) {
    hovDim.ids = ids && ids.size ? ids : null;
    hovDim.idx = hovDim.ids ? new Set([...hovDim.ids].map((id) => LINEIDX[id]).filter((i) => i != null)) : null;
    syncHoverDim();
    if (!liveAnimRaf) renderVehicles();
  }
  function syncHoverDim() {
    if (!map || !map.getLayer("line-bus")) return;
    const to = hoverDimTarget(), dur = calm() ? 0 : to < 1 ? 200 : 190;
    if (to !== hovDim.to) {
      for (const [id, prop] of DIM_OWN) if (!(snowHover && id.startsWith("snow-"))) dimPaint(id, prop, to, dur); // (its snow path stays bright with the route)
      tagHov = to;
      if (netDim === 1) {
        paintBadges(dur);
        for (const id of TRAIL_LINE_LAYERS) dimPaint(id, "line-opacity", to, dur);
        dimPaint("trail-labels", "text-opacity", to, dur);
        if (!ribbons) for (const L of transitLayers(BASE[theme])) if (L.source === "net" && L.type === "line") dimPaint(L.id, "line-opacity", to, dur);
      }
      cancelAnimationFrame(hovDim.raf);
      Object.assign(hovDim, { from: hovDim.v, to, t0: performance.now(), dur: Math.max(1, dur) });
      const frame = (now) => {
        const t = Math.min(1, (now - hovDim.t0) / hovDim.dur);
        hovDim.v = hovDim.from + (hovDim.to - hovDim.from) * (1 - Math.pow(1 - t, 3));
        if (ribbons) map.triggerRepaint();
        if (!liveAnimRaf && hovDim.ids) renderVehicles();
        hovDim.raf = t < 1 ? requestAnimationFrame(frame) : 0;
        if (!hovDim.raf && !liveAnimRaf) renderVehicles();
      };
      hovDim.raf = requestAnimationFrame(frame);
    }
    hoverTags();
  }
  // The hovered route's own tags, as placed on screen right now, redrawn at full strength.
  function hoverTags() {
    if (!map.getSource("hovlabels0")) return;
    const want = hovDim.to < 1 && hovDim.idx;
    let feats = [];
    if (want) {
      for (const f of qrf(undefined, { layers: ["badges"] })) {
        const rs = String(f.properties.k || "").split(":")[1];
        if (rs && rs.split(".").some((i) => hovDim.idx.has(+i))) feats.push({ type: "Feature", properties: { k: f.properties.k }, geometry: f.geometry });
      }
    }
    const key = feats.map((f) => f.properties.k + f.geometry.coordinates.join()).sort().join("|");
    if (key === hovDim.key) return;
    const fresh = !hovDim.key;
    hovDim.key = key;
    clearTimeout(hovDim.clearT);
    const cur = hovDim.slot, next = 1 - cur, dur = calm() ? 0 : 180;
    const fadeTo = (i, o, d) => { try { map.setPaintProperty(`hov-badges-${i}`, "icon-opacity-transition", { duration: d, delay: 0 }); map.setPaintProperty(`hov-badges-${i}`, "icon-opacity", o); } catch (e) {} };
    const clearSlot = (i) => { map.getSource(`hovlabels${i}`)?.setData(fc([])); fadeTo(i, 0, 0); };
    if (feats.length) {
      // A fresh hover: the tags are already at full strength underneath, so the copy goes on
      // at once (no dip while the rest fades). Between routes, the two copies cross-fade.
      map.getSource(`hovlabels${next}`).setData(fc(feats));
      fadeTo(next, 1, fresh ? 0 : dur);
      fadeTo(cur, 0, dur);
      hovDim.slot = next;
      hovDim.clearT = setTimeout(() => { if (hovDim.slot !== cur) clearSlot(cur); }, dur + 60);
    } else {
      // Hover over: keep the copy until the tags underneath are back at full strength.
      hovDim.clearT = setTimeout(() => { if (!hovDim.key) { clearSlot(0); clearSlot(1); } }, (calm() ? 0 : 200) + 40);
    }
  }
  function applySelectionStyle() {
    if (!map || !map.getLayer("line-bus")) return;
    const dim = !!(selected && selected.type === "route");
    if (!ribbons) for (const g of GROUPS) {
      for (const id of [`glass-${g}`, `center-${g}`, `dots-${g}`, `ties-${g}`]) map.setLayoutProperty(id, "visibility", dim ? "none" : "visible");
      for (const id of [`case-${g}`, `shadow-${g}`]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", dim ? "none" : "visible");
    }
    // Keep enough of the surrounding network visible to orient a rider while
    // leaving the selected line unmistakably in front.
    setNetDim(dim ? 0.38 : 1);
    // the selected route shows its own arrows; the faded network's would only be noise
    if (map.getLayer("arrows")) map.setLayoutProperty("arrows", "visibility", dim ? "none" : "visible");
  }
  // history entries this page pushed itself: Back may only go "back" onto one of those, never off
  // to whatever site the visitor came from
  let appPushes = 0;
  // the tab and the history entry name the page they show ("Route 44 · To Ballard ... · Puget Sound
  // Transit Map"), so Back's long-press list and bookmarks aren't all the same title
  const BASE_TITLE = document.title;
  function stopLink(h, s, search = "") {
    // Older pages look up the whole hash, so keep the place in the query.
    return `${search ? search + "&" : "?"}at=${h}@${s.lat.toFixed(4)},${s.lon.toFixed(4)}#${h}`;
  }
  function setHash(h, push = false, name = "", stop = null) {
    let search = location.search;
    const params = new URLSearchParams(search);
    if (params.has("at")) {
      params.delete("at");
      search = params.size ? "?" + params : "";
    }
    const url = location.pathname + (stop ? stopLink(h, stop, search) : search + (h ? "#" + h : ""));
    document.title = name ? `${name} · ${BASE_TITLE}` : BASE_TITLE;
    try {
      if (push) { history.pushState({ hash: h }, "", url); appPushes++; }
      else history.replaceState({ hash: h }, "", url);
    } catch { /* sandboxed */ }
  }
  function selectRoute(id, { fit = true, push = true } = {}) {
    const r = RBY[id];
    if (!r) return;
    if (!SCHED) loadSchedule();
    if (trailHlCat != null) setTrailSelection(null);
    selected = { type: "route", id };
    setHash("route-" + id, push, routeTitle(r));
    // The route under the pointer was just drawn for the hover: show that path as the selection
    // at once, while the worker lays out the whole view around it (a click used to wait for that
    // layout before anything changed, and only then fly).
    const early = ribbons && routeCache.get(routeCacheKey([LINEIDX[id]]));
    if (early) { ribbons.update("sel", KCTMRibbons.compile(early, { selected: true })); map.triggerRepaint(); }
    rebuild();
    applySelectionStyle();
    showRouteStops(r);
    showRoute(r);
    renderLive();
    announce(`Route selected: ${routeTitle(r)}`);
    if (r.cat === "dart") highlightDartArea(id);
    else highlightDartArea(null);
    if (fit && r.bbox && r.bbox[0] < 180) {
      // Draw the selection at the current zoom first, then fly: a build that lands while the
      // camera moves waits for moveend, so flying at once left the route faint until the end.
      const go = () => {
        if (pendingFit !== go) return;
        pendingFit = null; clearTimeout(pendingFitTimer);
        if (!selected || selected.id !== id) return;
        map.fitBounds([[r.bbox[0], r.bbox[1]], [r.bbox[2], r.bbox[3]]], { padding: padLeft(fitPadding()), maxZoom: 15, duration: 800 });
      };
      pendingFit = go; pendingFitIdx = LINEIDX[id];
      clearTimeout(pendingFitTimer);
      pendingFitTimer = setTimeout(go, 450);
      if (appliedSelIdx === pendingFitIdx || early) go();
    }
  }
  let pendingFit = null, pendingFitIdx = -1, pendingFitTimer = 0, appliedSelIdx = -1;
  function selectStop(id, { fly = true, push = true } = {}) {
    const s = stopIndex[id];
    if (!s) return;
    if (!SCHED) loadSchedule();
    if (trailHlCat != null) setTrailSelection(null);
    selected = { type: s.kind === "stop" ? "stop" : "station", id };
    setHash((s.kind === "stop" ? "stop-" : "station-") + id, push, s.name, s);
    rebuild();
    applySelectionStyle();
    showRouteStops(null);
    highlightDartArea(null);
    showStop(s);
    announce(`${s.kind === "stop" ? "Stop" : "Station"} selected: ${s.name}`);
    if (fly) map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), s.kind === "stop" ? 16 : 14.5), padding: fitPadding(), duration: 800 });
  }
  function clearSelection({ push = false } = {}) {
    if (panelView === "directions") return;
    if (trailHlCat != null) setTrailSelection(null);
    selected = null; activeRouteStop = null; activeRouteObj = null;
    panelView = "home"; corridorRoutes = [];
    setHash("", push);
    closePopup();
    if (typeof clearPlaceMarker === "function") clearPlaceMarker();
    rebuild();
    applySelectionStyle();
    if (typeof highlightStop === "function") highlightStop(null);
    showRouteStops(null);
    highlightDartArea(null);
    showHome();
    renderLive();
    openSheet("peek");
  }
  function fitPadding() {
    const rect = $("#panel")?.getBoundingClientRect();
    if (isSideDock()) {
      const left = rect && rect.width > 0 ? Math.round(rect.right + 20) : 412;
      return { top: 44, bottom: 44, left: Math.min(left, Math.round(window.innerWidth * 0.55)), right: 56 };
    }
    const usedBottom = rect && rect.height > 0 ? Math.round(window.innerHeight - rect.top) : Math.round(window.innerHeight * 0.54);
    return { top: 64, bottom: Math.min(Math.round(window.innerHeight * 0.62), Math.max(150, usedBottom + 16)), left: 24, right: 56 };
  }

  // flyTo keeps its padding on the map afterwards (so + and - zoom about the stop, clear of the panel), and
  // fitBounds adds its own to that: a route opened from a stop on a phone had the panel's height twice, more than
  // the screen, and the map ended up zoomed out somewhere else (Dec 24). This is what is still to add.
  function padLeft(want) {
    const has = map.getPadding();
    return Object.fromEntries(Object.entries(want).map(([side, px]) => [side, px - (has[side] || 0)]));
  }

  let onTaskBack = null;
  // the one number for "how many alerts", on the Alerts tab and on the home page's row
  const alertCount = () => { const nDis = alerts.list.filter((a) => a.level === 2).length; return { n: nDis || alerts.list.length, nDis }; };
  function updatePanelToolState(view) {
    const ab = $("#toolAlertsBadge");
    if (ab) {
      // red counts what the page opens on, Disruptions; without any, a grey count of the other transit
      // notices. WSDOT's highway reports are on the page but not in the count (it said a red "166" for
      // 9 disruptions, 73 changes and notices and 84 road reports)
      const { n: nAl, nDis } = alertCount();
      ab.textContent = String(nAl);
      ab.hidden = !nAl;
      ab.classList.toggle("is-quiet", !nDis);
      const btn = $("#toolAlertsBtn");
      if (btn) btn.setAttribute("aria-label", !alerts.list.length ? "Alerts" : nDis ? `Alerts: ${nWord(nDis, "disruption")}, ${alerts.list.length - nDis} other` : `Alerts: ${nWord(alerts.list.length, "notice")}`);
    }
    for (const btn of document.querySelectorAll("#panelToolsBar [data-tool]")) {
      const act = btn.dataset.tool === view;
      btn.classList.toggle("is-active", act);
      btn.setAttribute("aria-current", act ? "page" : "false");
    }
  }
  function setPanelShell(view, title = "", onBack = null) {
    panelView = view;
    const p = $("#panel");
    if (p) p.dataset.view = view;
    const isHome = view === "home";
    const isDir = view === "directions";
    const hh = $("#homeHead"), th = $("#taskHead"), dp = $("#dirPanel");
    if (hh) hh.hidden = !isHome;
    if (th) th.hidden = isHome;
    if (dp) dp.hidden = !isDir;
    const backEl = $("#back"), closeEl = $("#dirClose"), lbl = $("#taskHeadTitle"), homeBtn = $("#taskHomeBtn");
    if (backEl) backEl.hidden = isDir;
    if (closeEl) closeEl.hidden = !isDir;
    if (lbl) lbl.textContent = title || (isDir ? "Trip planner" : "");
    onTaskBack = typeof onBack === "function" ? onBack : null;
    if (homeBtn) homeBtn.hidden = isHome || isDir || (!appPushes && !location.hash);
    updatePanelToolState(view);
  }
  function closeAllToHome({ hash = "" } = {}) {
    if (typeof cancelMapPick === "function") cancelMapPick();
    if (panelView === "directions") closeTripPlanner();
    selected = null; activeRouteStop = null; activeRouteObj = null;
    panelView = "home"; corridorRoutes = [];
    setHash(hash);
    closePopup();
    if (typeof clearPlaceMarker === "function") clearPlaceMarker();
    if (typeof highlightStop === "function") highlightStop(null);
    showRouteStops(null);
    highlightDartArea(null);
    setNetDim(1);
    focusOff();
    rebuild();
    applySelectionStyle();
    showHome();
    renderLive();
    openSheet("peek");
  }

  // ---------------------------------------------------------------- panel views
  const body = () => $("#panelBody");
  // After the search box hands off to a card, keep keyboard users in place: focus the card's
  // heading (not focusable by Tab, so it doesn't add a stop) instead of dropping to the page.
  function focusPanelHeading() {
    setTimeout(() => {
      const ae = document.activeElement;
      if (ae && ae !== document.body && ae.id !== "q") return; // something else took focus
      const h = body().querySelector("h1, h2, .view-head, .name");
      if (!h) return;
      if (!h.hasAttribute("tabindex")) h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    }, 80);
  }
  let viewAC = null;
  const viewSignal = () => viewAC?.signal;
  const viewOpts = () => (viewAC ? { signal: viewAC.signal } : undefined);
  function resetViewAC() { viewAC?.abort(); viewAC = new AbortController(); return viewAC.signal; }
  function setView(html) {
    resetViewAC();
    const b = body();
    b.innerHTML = `<div class="view">${html}</div>`;
    b.scrollTop = 0;
  }
  const feedText = () => Object.keys(META.feeds).join(", ");

  // ---------------------------------------------------------------- toast, favorites & sharing
  const FAVS_KEY = "stm_favs_v2";
  function readFavs() {
    try {
      const raw = localStorage.getItem(FAVS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        routes: Array.isArray(parsed.routes) ? parsed.routes : [],
        stops: Array.isArray(parsed.stops) ? parsed.stops : [],
        at: Object.assign(Object.create(null), parsed.at),
        // a damaged record must not stop the page from starting
        trips: Array.isArray(parsed.trips) ? parsed.trips.filter((t) => [t?.orig, t?.dest].every((e) => e && (e.isLocation || (Number.isFinite(e.lat) && Number.isFinite(e.lon))))) : [],
      };
    } catch {
      return { routes: [], stops: [], at: Object.create(null), trips: [] };
    }
  }
  const CANT_SAVE = "This browser doesn't let the map save anything"; // private windows, blocked site data
  function saveFavs(f) {
    try { localStorage.setItem(FAVS_KEY, JSON.stringify(f)); return true; } catch { return false; }
  }
  const favStopPlace = (s) => [s.name, s.lat, s.lon];
  const favStopName = (name) => name.toLowerCase().replace(/\s/g, "");
  function findFavStop([name, lat, lon], except = null) {
    const key = name == null ? null : favStopName(name);
    const agency = except?.split("-")[0];
    let best = null, meters = 60, sameAgency = null, agencyMeters = 60;
    for (const s of [...STOPS.stops, ...STOPS.stations]) {
      if (s.id === except || (key !== null && favStopName(s.name) !== key)) continue;
      const d = distMeters(lat, lon, s.lat, s.lon);
      if (d <= meters) { best = s; meters = d; }
      if (agency && s.id.startsWith(agency + "-") && d <= agencyMeters) { sameAgency = s; agencyMeters = d; }
    }
    // Rounded coordinates can put another agency's nearby pole slightly closer.
    return sameAgency && agencyMeters <= meters + 10 ? sameAgency : best;
  }
  function resolveFavStops(f) {
    const shown = new Map(f.stops.map((id) => [id, id]));
    if (!STOPS) return shown;
    const moved = new Map();
    let changed = false;
    for (const id of shown.keys()) {
      const s = Object.hasOwn(stopIndex, id) ? stopIndex[id] : null;
      const at = f.at[id];
      if (!Array.isArray(at) || typeof at[0] !== "string" || !Number.isFinite(at[1]) || !Number.isFinite(at[2])) {
        if (s) { f.at[id] = favStopPlace(s); changed = true; }
      } else if (!s || distMeters(at[1], at[2], s.lat, s.lon) > 250) {
        const next = findFavStop(at);
        if (next) { shown.set(id, next.id); moved.set(id, next); }
        else shown.delete(id); // keep the old place so a later feed can recover it
      }
    }
    // A recovered stop can use an id still needed by an unresolved favorite.
    const held = new Set(f.stops.filter((id) => !shown.has(id)));
    for (const id of held) {
      for (const [old, next] of moved) if (next.id === id) held.add(old);
    }
    const remapped = [...moved].filter(([id]) => !held.has(id));
    if (remapped.length) {
      const savedId = (id) => held.has(id) ? id : moved.get(id)?.id ?? id;
      for (const [id] of remapped) delete f.at[id];
      for (const [, next] of remapped) f.at[next.id] = favStopPlace(next);
      f.stops = [...new Set(f.stops.map(savedId))];
      saveFavs(f);
      return new Map([...shown].map(([id, current]) => [savedId(id), current]));
    }
    if (changed) saveFavs(f);
    return shown;
  }
  function getFavs() {
    const f = readFavs();
    return { ...f, stops: [...new Set(resolveFavStops(f).values())] };
  }
  // a stop two agencies share has two ids (kcm-64650 is kcm-64980): saved under either, it is one stop
  const sameFavStop = (a, b) => a === b || (stopIndex[a] && stopIndex[a] === stopIndex[b]);
  function isFav(type, id) {
    return type === "route" ? readFavs().routes.includes(id) : getFavs().stops.some((x) => sameFavStop(x, id));
  }
  function toggleFav(type, id) {
    const f = readFavs();
    const key = type === "route" ? "routes" : "stops";
    const remove = new Set();
    if (type === "route") {
      if (f.routes.includes(id)) remove.add(id);
    } else {
      for (const [saved, shown] of resolveFavStops(f)) if (sameFavStop(shown, id)) remove.add(saved);
    }
    const added = !remove.size;
    if (!added) {
      f[key] = f[key].filter((x) => !remove.has(x));
      if (key === "stops") for (const saved of remove) delete f.at[saved];
      showToast("Removed from favorites");
    } else {
      if (!f[key].includes(id)) f[key].push(id);
      if (key === "stops" && stopIndex[id]) f.at[id] = favStopPlace(stopIndex[id]);
      showToast("Saved to favorites");
    }
    if (!saveFavs(f)) { showToast(CANT_SAVE); return !added; }
    if (specialFilter === "favs") {
      refreshStations();
      rebuild();
      renderLive();
    }
    return added;
  }
  // "Your location" is one end wherever the rider was when it was saved; the rest go by where they are
  const sameEnd = (a, b) => (a.isLocation && b.isLocation) || (Math.abs(a.lat - b.lat) < 0.001 && Math.abs(a.lon - b.lon) < 0.001);
  const favTripIndex = (trips, orig, dest) => trips.findIndex((t) => sameEnd(t.orig, orig) && sameEnd(t.dest, dest));
  function isFavTrip(orig, dest) {
    return Boolean(orig && dest) && favTripIndex(getFavs().trips || [], orig, dest) >= 0;
  }
  function toggleFavTrip(orig, dest, it) {
    const f = readFavs();
    const trips = f.trips || [];
    const idx = favTripIndex(trips, orig, dest);
    let added = false;
    if (idx >= 0) {
      trips.splice(idx, 1);
      showToast("Trip removed from saved");
    } else {
      const origName = orig.isLocation ? "Your location" : orig.name;
      const destName = dest.isLocation ? "Your location" : dest.name;
      const summary = it ? (it.type === "direct" ? it.route.short || it.route.label : it.type === "transfer" ? `${it.r1.short || it.r1.label} ➔ ${it.r2.short || it.r2.label}` : it.type === "multi" ? it.legs.map((leg) => leg.route.short || leg.route.label).join(" ➔ ") : "Walk") : "";
      trips.push({
        id: "trip-" + Date.now(),
        name: `${origName} → ${destName}`,
        orig: { lat: orig.lat, lon: orig.lon, name: origName, isLocation: !!orig.isLocation },
        dest: { lat: dest.lat, lon: dest.lon, name: destName, isLocation: !!dest.isLocation },
        summary,
        duration: it?.totalDuration || null,
        type: it?.type || "direct",
      });
      added = true;
      showToast("Trip saved to favorites");
    }
    f.trips = trips;
    if (!saveFavs(f)) { showToast(CANT_SAVE); return !added; }
    return added;
  }
  function removeFavTrip(id) {
    const f = readFavs();
    f.trips = (f.trips || []).filter((t) => t.id !== id);
    saveFavs(f);
    showToast("Saved trip removed");
  }

  function announce(msg) {
    const lr = $("#liveAnnounce");
    if (!lr) return;
    lr.textContent = "";
    requestAnimationFrame(() => { if (lr) lr.textContent = msg || ""; });
  }
  let toastTimer = null;
  function showToast(msg, duration = 2400) {
    announce(msg);
    const t = $("#toast");
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    t.classList.remove("toast-out");
    t.classList.add("toast-in");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.classList.remove("toast-in");
      t.classList.add("toast-out");
      toastTimer = setTimeout(() => { t.hidden = true; }, 280); // a new toast clears this too
    }, duration);
  }

  async function shareTarget({ title, text, url }) {
    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch (e) {
        if (e.name === "AbortError") return;
      }
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
        showToast("Link copied to clipboard ✓");
      } else {
        const prevFocus = document.activeElement;
        const input = document.createElement("input");
        input.value = url;
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        document.body.removeChild(input);
        prevFocus?.focus?.({ preventScroll: true });
        showToast("Link copied to clipboard ✓");
      }
    } catch {
      showToast("Could not copy link");
    }
  }

  function directionsHTML(lat, lon, name) {
    const qName = encodeURIComponent(name || "Transit Stop");
    const appleUrl = `https://maps.apple.com/?daddr=${lat},${lon}&dirflg=r&q=${qName}`;
    const googleUrl = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=transit`;
    const transitAppUrl = `https://transitapp.com/r?lat=${lat}&lon=${lon}`;
    return `<div class="dir-actions">
      <span class="dir-label">Directions</span>
      <div class="dir-app-btns">
        <button class="dir-inapp-btn dest press" type="button" data-dir-dest-lat="${lat}" data-dir-dest-lon="${lon}" data-dir-dest-name="${esc(name)}" data-dir-dest="${lat},${lon},${esc(name)}" aria-label="Plan trip to ${esc(name)}">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>
          <span>Plan a trip here</span>
        </button>
        <button class="dir-inapp-btn orig press" type="button" data-dir-orig-lat="${lat}" data-dir-orig-lon="${lon}" data-dir-orig-name="${esc(name)}" data-dir-orig="${lat},${lon},${esc(name)}" aria-label="Trip from ${esc(name)}">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>
          <span>Trip from here</span>
        </button>
      </div>
      <span class="dir-label" style="font-size:var(--fs-caption2);opacity:0.85">Open in a maps app</span>
      <div class="dir-btns">
        <a class="dir-btn apple press" href="${appleUrl}" target="_blank" rel="noopener">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M11.182.008C11.148-.03 9.923.023 8.857 1.18c-1.066 1.156-.902 2.482-.878 2.516s1.52.087 2.475-1.258.762-2.391.728-2.43m3.314 11.733c-.048-.096-2.325-1.234-2.113-3.422s1.675-2.789 1.698-2.854-.597-.79-1.254-1.157a3.7 3.7 0 0 0-1.563-.434c-.108-.003-.483-.095-1.254.116-.508.139-1.653.589-1.968.607-.316.018-1.256-.522-2.267-.665-.647-.125-1.333.131-1.824.328-.49.196-1.422.754-2.074 2.237-.652 1.482-.311 3.83-.067 4.56s.625 1.924 1.273 2.796c.576.984 1.34 1.667 1.659 1.899s1.219.386 1.843.067c.502-.308 1.408-.485 1.766-.472.357.013 1.061.154 1.782.539.571.197 1.111.115 1.652-.105.541-.221 1.324-1.059 2.238-2.758q.52-1.185.473-1.282"/></svg>
          <span>Apple Maps</span>
        </a>
        <a class="dir-btn google press" href="${googleUrl}" target="_blank" rel="noopener">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>
          <span>Google Maps</span>
        </a>
        <a class="dir-btn transit press" href="${transitAppUrl}" target="_blank" rel="noopener">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z"/></svg>
          <span>Transit App</span>
        </a>
      </div>
    </div>`;
  }

  const serviceDays = new WeakMap(), serviceStops = new WeakMap();
  const SERVICE_GAP = 2.5 * 3600;
  // "24 hours" is for routes that never leave a rider waiting two hours: the all-night ones run at least every 90
  // minutes, while the 65, 67, 124, 160 and the weekday H Line stop for over two hours before morning.
  const ALL_NIGHT_GAP = 2 * 3600;
  function routeDayTrips(r, day) {
    const list = SCHED?.days[day];
    if (!list) return [];
    if (!serviceDays.has(list)) {
      const byRoute = new Map();
      for (const t of list) {
        const ri = SCHED.patterns[t[0]].r;
        if (!byRoute.has(ri)) byRoute.set(ri, []);
        byRoute.get(ri).push(t);
      }
      serviceDays.set(list, byRoute);
    }
    return serviceDays.get(list).get(LINEIDX[r.id]) || [];
  }

  // Follow one direction at a stop so trips the other way can't fill a gap.
  function serviceDepartures(trips) {
    if (serviceStops.has(trips)) return serviceStops.get(trips);
    const hops = new Map();
    for (const [pi, s0, du] of trips) {
      const p = SCHED.patterns[pi];
      for (let i = 0; i < p.s.length - 1; i++) {
        if (p.nb?.includes(i)) continue;
        const hop = `${p.s[i]}>${p.s[i + 1]}`;
        if (!hops.has(hop)) hops.set(hop, []);
        hops.get(hop).push(exactSchedSec(p, i, s0, du));
      }
    }
    for (const times of hops.values()) times.sort((a, b) => a - b);
    serviceStops.set(trips, hops);
    return hops;
  }

  const capFirst = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  function hoursText(w) { return capFirst(w.length > 2 ? `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}` : w.join(" and ")); }

  function serviceWindows(trips) {
    const windows = [];
    for (const [, start] of trips) {
      const last = windows[windows.length - 1];
      if (!last || start - last[1] >= SERVICE_GAP) windows.push([start, start]);
      else last[1] = start;
    }
    return windows;
  }

  function serviceHours(r, at) {
    const trips = routeDayTrips(r, at.day);
    if (!trips.length) return { allNight: false, windows: [] };
    const prev = routeDayTrips(r, at.prev), next = routeDayTrips(r, planNextDay(at));
    const before = serviceDepartures(prev), after = serviceDepartures(next);
    const allNight = [...serviceDepartures(trips)].some(([hop, times]) => {
      const prevTimes = before.get(hop) || [], nextTimes = after.get(hop) || [];
      if ((prevTimes.length + times.length + nextTimes.length - 1) * ALL_NIGHT_GAP <= 86400) return false;
      const clock = [...prevTimes.filter((t) => t > 86400 - ALL_NIGHT_GAP).map((t) => t - 86400), ...times,
        ...nextTimes.filter((t) => t < ALL_NIGHT_GAP).map((t) => t + 86400)].sort((a, b) => a - b);
      const first = clock.findLastIndex((t) => t <= 0), last = clock.findIndex((t) => t >= 86400);
      return first >= 0 && last >= 0 && clock.slice(first + 1, last + 1)
        .every((t, i) => t - clock[first + i] < ALL_NIGHT_GAP);
    });
    if (allNight) return { allNight, windows: [] };
    const windows = serviceWindows(trips);
    const beforeMidnight = serviceWindows(prev).at(-1), afterMidnight = serviceWindows(next)[0];
    const early = windows[0], late = windows[windows.length - 1];
    // Join across midnight only if the resulting window is shorter than a full day.
    const overnight = (eve, am) => eve && am && am[1] < eve[0]
      && am[0] + 86400 - eve[1] < SERVICE_GAP;
    const fromPrev = overnight(beforeMidnight, early);
    if (fromPrev) {
      early[0] = Math.min(early[0], beforeMidnight[0] - 86400);
      early[1] = Math.max(early[1], beforeMidnight[1] - 86400);
    }
    const intoNext = overnight(late, afterMidnight);
    if (intoNext) late[1] = Math.max(late[1], afterMidnight[1] + 86400);
    // Keep the ordinary first/last wording when there is one service window.
    if (windows.length < 2 && !fromPrev && !intoNext) return { allNight, windows: [] };
    const clock = (s) => {
      s = (s % 86400 + 86400) % 86400;
      const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
      return h === 0 && m === 0 ? "midnight" : `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
    };
    return { allNight, windows: [...new Set(windows.map(([a, b]) => a === b ? clock(a) : `${clock(a)} – ${clock(b)}`))] };
  }

  function rushOnly(trips) {
    return trips.length >= 2 && trips.every(([, t]) =>
      (t >= 6 * 3600 && t < 9 * 3600) || (t >= 15 * 3600 && t < 18 * 3600));
  }

  // The published headway is a count in the busier direction. Check the waits too.
  function regularHeadway(trips, min, h0, h1) {
    const start = h0 * 3600, end = h1 * 3600, limit = (min + Math.max(1, min * 0.15)) * 60;
    return [...serviceDepartures(trips).values()].some((times) => {
      const inPeriod = times.filter((t) => t >= start && t <= end);
      return inPeriod.length >= 2 && end - inPeriod[inPeriod.length - 1] <= limit
        && inPeriod.every((t, i) => t - (i ? inPeriod[i - 1] : start) <= limit);
    });
  }

  function routeCardFrequency(w, trips, tile = false) {
    if (!w?.active) return tile ? "No service" : `No ${w.dayName.toLowerCase()} service`;
    if (w.trips === 1) return tile ? "1<small> trip a day</small>" : "1 trip a day";
    const min = (w.mid_n >= 3 && w.mid) || (w.eve_n >= 3 && w.eve);
    if (min) return `Every ${min}${tile ? "<small> min</small>" : " min"}`;
    if (w.dayKey === "weekday" && rushOnly(trips)) return tile ? "Rush hour" : "Rush hour only";
    return tile ? `${w.trips}<small> trips</small>` : `${nWord(w.trips, "trip")} (${w.dayName})`;
  }

  function isLateNightSpan(w, allNight) {
    if (!w) return false;
    if (allNight) return true;
    if (!w.last) return false;
    const m = w.last.match(/(\d+):(\d+)\s*(AM|PM)/i);
    if (!m) return false;
    let h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    const isPM = m[3].toUpperCase() === "PM";
    if (isPM && h !== 12) h += 12;
    if (!isPM && h === 12) h = 0;
    const totalMinutes = h * 60 + min;
    return totalMinutes >= 21 * 60 + 30 || totalMinutes <= 4 * 60 + 30;
  }

  function routeBadgesHTML(r, at = pacificNow()) {
    const w = depTimeSummary(r, at);
    if (!w) return "";
    if (w.ended) return `<div class="freq-badge-row"><span class="freq-pill headway">${poiIconSVG("calendar", 13)} ${esc(noTimetableText(w.ended))}</span></div>`;
    const trips = routeDayTrips(r, at.day);
    const headwayText = routeCardFrequency(w, trips);
    const { allNight, windows } = serviceHours(r, at);
    const spanText = !w.active ? (runDays(r)?.full || "Runs other days")
      : allNight ? "24 hours · Night Owl"
      : windows.length ? hoursText(windows)
      : w.last ? `Last trip ${w.last.replace(" ", " ")}` : "";
    const peakText = (w.active && w.am_n && w.am && w.mid && w.am < w.mid) ? `Peak: every ${w.am} min` : "";
    const everyday = isEveryday(r);
    const days = runDays(r);
    const runsPill = days ? `<span class="freq-pill ${everyday ? "everyday" : "parttime"}" title="${esc(days.full)}">${poiIconSVG(everyday ? "calendar" : "clock", 13)} ${esc(days.pill)}</span>` : "";
    const isNight = w.active && isLateNightSpan(w, allNight);
    const spanIcon = isNight
      ? `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M6 .278a.768.768 0 0 1 .08.858 7.208 7.208 0 0 0-.878 3.46c0 4.021 3.278 7.277 7.318 7.277.527 0 1.04-.055 1.533-.16a.787.787 0 0 1 .81.316.733.733 0 0 1-.031.893A8.349 8.349 0 0 1 8.344 16C3.734 16 0 12.286 0 7.71 0 4.266 2.114 1.312 5.124.06A.752.752 0 0 1 6 .278z"/></svg>`
      : `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1.5a2 2 0 0 0-2 2v.29C4.24 4.55 3 6.38 3 8.5v3l-1.5 1.5v.5h13v-.5L13 11.5v-3c0-2.12-1.24-3.95-3-4.71V3.5a2 2 0 0 0-2-2zm-1.5 13a1.5 1.5 0 0 0 3 0h-3z"/></svg>`;
    return `<div class="freq-badge-row">
      <span class="freq-pill headway" title="Frequency for ${esc(w.dayName)}"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0a8 8 0 1 0 8 8A8 8 0 0 0 8 0zm.5 4.5v3.25l2.5 1.5-.75 1.25-3.25-2V4.5z"/></svg>${esc(headwayText)}</span>
      ${spanText ? `<span class="freq-pill span" title="${esc(w.dayName)} hours of service">${spanIcon}${esc(spanText)}</span>` : ""}
      ${runsPill}
      ${peakText ? `<span class="freq-pill peak" title="Morning peak frequency"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.251.068a.5.5 0 0 1 .227.58L9.677 6.5H13a.5.5 0 0 1 .364.843l-8 8.5a.5.5 0 0 1-.842-.49L6.323 9.5H3a.5.5 0 0 1-.364-.843l8-8.5a.5.5 0 0 1 .615-.089z"/></svg>${esc(peakText)}</span>` : ""}
    </div>`;
  }

  // Filter bar: one chip per kind of service + special filters (Night Owl, Snow)
  const FILTERS = [
    { key: "Trains", label: "Trains", color: () => LINE[theme].link },
    { key: "Buses", label: "Buses", color: () => LINE[theme].frequent },
    { key: "On the water", label: "Ferries", color: () => LINE[theme].wsf },
    { key: "Trails", label: "Bike network", color: () => theme === "dark" ? "#2dd4bf" : "#059669" },
    { key: "On demand", label: "On demand", color: () => FLEX[theme] },
  ];
  const SPECIAL_FILTERS = [
    { key: "favs", label: "Saved routes", color: () => "#ffcc00" },
    { key: "nightowl", label: "Night Owl", color: () => "#5e5ce6" },
    { key: "snow", label: "Snow routes", color: () => "#00c7be" },
  ];
  const filterMemory = {};

  // Any row that scrolls sideways (filter chips, bike pills, calendar presets) fades on the side
  // where more is hidden, so nothing looks sliced off at the panel edge.
  const FADE_ROWS = ".filter-bar, .bike-filter-pills, .cal-presets, .cal-quick-times";
  function fadeEdges(el) {
    el.classList.toggle("more-left", el.scrollLeft > 4);
    el.classList.toggle("more-right", el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }
  function fadeAll(root = document) { for (const el of root.querySelectorAll(FADE_ROWS)) fadeEdges(el); }
  document.addEventListener("scroll", (e) => { if (e.target.matches && e.target.matches(FADE_ROWS)) fadeEdges(e.target); }, { capture: true, passive: true });
  window.addEventListener("resize", () => fadeAll());
  {
    let fadeRaf = 0;
    const schedule = () => { if (!fadeRaf) fadeRaf = requestAnimationFrame(() => { fadeRaf = 0; fadeAll(); }); };
    new MutationObserver(schedule).observe(document.querySelector("aside") || document.body, { childList: true, subtree: true });
    schedule();
  }
  function renderFilterBar() {
    const bar = $("#filterBar");
    if (!bar) return;
    const chips = FILTERS.map((f) => {
      const grp = LAYER_GROUPS.find((g) => g.title === f.key);
      const on = grp.items.some((l) => enabled.has(l.key));
      return `<button type="button" class="fchip${on ? " on" : ""}" data-f="${esc(f.key)}" aria-pressed="${on}"><span class="dot" style="background:${f.color()}"></span>${esc(f.label)}</button>`;
    });
    const specials = SPECIAL_FILTERS.map((f) => {
      const on = specialFilter === f.key;
      return `<button type="button" class="fchip${on ? " on" : ""}" data-f="${esc(f.key)}" data-special="1" aria-pressed="${on}"><span class="dot" style="background:${f.color()}"></span>${esc(f.label)}</button>`;
    });
    bar.innerHTML = chips.concat(specials).join("");
    for (const b of bar.querySelectorAll(".fchip")) b.addEventListener("click", () => {
      if (b.dataset.special) {
        const k = b.dataset.f;
        const hadFocus = document.activeElement === b;
        setSpecialFilter(specialFilter === k ? null : k);
        if (hadFocus) bar.querySelector(`.fchip[data-f="${CSS.escape(k)}"]`)?.focus();
        return;
      }
      const grp = LAYER_GROUPS.find((g) => g.title === b.dataset.f);
      const onNow = grp.items.filter((l) => enabled.has(l.key)).map((l) => l.key);
      if (onNow.length) {
        filterMemory[grp.title] = onNow;
        onNow.forEach((k) => enabled.delete(k));
      } else {
        const back = filterMemory[grp.title] || grp.items.filter((l) => l.on).map((l) => l.key);
        (back.length ? back : grp.items.map((l) => l.key)).forEach((k) => enabled.add(k));
      }
      const nextOn = grp.items.some((l) => enabled.has(l.key));
      b.classList.toggle("on", nextOn);
      b.setAttribute("aria-pressed", String(nextOn));
      store.set("layers4", [...enabled]);
      applyLayerToggles();
      renderLive();
      if (!selected && panelView === "home") showHome(true);
    });
  }

  function setSpecialFilter(k) {
    specialFilter = k;
    renderFilterBar();
    refreshStations();
    rebuild();
    applyLayerToggles();
    renderLive();
    showHome(true);
  }

  // Home is deliberately small: what's moving, what the lines mean, and one way in to the
  // full set of switches ("Layers"). Everything advanced lives on the Layers page.
  let panelView = "home", corridorRoutes = [];
  // the service types in the Guide, in the order a rider meets them
  // Explore's Layers icon: three stacked sheets, the top one outlined, the two under it solid,
  // drawn in the panel's accent (18 px, like the other Explore icons)
  const LAYERS_ICON = `<svg class="layers-ic" viewBox="0 0 20 20" aria-hidden="true">
    <path d="M10 2.4 17.3 6.3 10 10.2 2.7 6.3Z" fill="currentColor" fill-opacity=".16" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
    <path d="m2.9 9.9 7.1 3.8 7.1-3.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="m2.9 13.5 7.1 3.8 7.1-3.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/></svg>`;
  const SERVICE_TYPES = [
    ["link", "Sound Transit light rail: the 1, 2 and T Lines"],
    ["rail", "Sounder commuter trains and Amtrak Cascades intercity trains"],
    ["streetcar", "Seattle Streetcar: First Hill and South Lake Union lines"],
    ["monorail", "Seattle Center Monorail, Westlake Center to Seattle Center"],
    ["rapid", "Bus rapid transit: frequent all-day buses with fewer stops"],
    ["frequent", "Buses every 15 minutes or better most of the day"],
    ["local", "Buses every 20 to 60 minutes through the day"],
    ["peak", "Weekday rush-hour trips only (dashed line)"],
    ["water", "Washington State Ferries across Puget Sound, King County Water Taxi and Kitsap Fast Ferries (dashed line)"],
    ["dart", "Dial-a-Ride: a bus that can leave its route on request inside the dashed area"],
    ["flex", "Metro Flex: on-demand rides anywhere inside the zone, booked by app or phone"],
  ];
  const KEY_NAME = {
    link: "Link light rail", rail: "Sounder & Amtrak", streetcar: "Streetcar", monorail: "Monorail",
    rapid: "RapidRide & Swift", frequent: "Frequent bus", local: "All-day bus", peak: "Rush-hour bus",
    water: "Ferries & Water Taxi", dart: "Dial-a-Ride area", flex: "Metro Flex zone", access: "Access area",
    trails: "Bike lanes, greenways & trails",
  };
  const isDefaultLayers = () => LAYERS.every((l) => enabled.has(l.key) === l.on)
    && Object.keys(SETTINGS_DEFAULT).every((k) => settings[k] === SETTINGS_DEFAULT[k]);
  const SETTING_ROWS = [
    { key: "busDetail", name: "Bus routes when zoomed out", opts: [["less", "Fewer"], ["normal", "Some"], ["more", "All"]] },
    { key: "tags", name: "Route numbers", opts: [["fewer", "Fewer"], ["normal", "Normal"], ["more", "More"]] },
    { key: "thickness", name: "Line thickness", opts: [["thin", "Thin"], ["normal", "Normal"], ["bold", "Bold"]] },
    { key: "theme", name: "Appearance", opts: [["", "Auto"], ["light", "Light"], ["dark", "Dark"]] },
  ];
  const settingValue = (key) => (key === "theme" ? document.documentElement.getAttribute("data-theme") || "" : settings[key]);
  function placeThumb(seg, i, animate) {
    const thumb = seg.querySelector(".seg-thumb");
    const n = seg.querySelectorAll("button").length;
    thumb.style.width = `calc(${100 / n}% - 4px)`;
    if (animate && thumb.style.transform !== `translateX(${i * 100}%)`) {
      thumb.classList.remove("moving"); void thumb.offsetWidth; thumb.classList.add("moving");
    }
    thumb.style.transform = `translateX(${i * 100}%)`;
  }
  function renderFavTripRow(t) {
    return `<li><div class="row trip-fav-row">
      <span class="icon tint is-fav">${poiIconSVG("star", 18)}</span>
      <button type="button" class="txt trip-fav-open" data-fav-trip-plan="${esc(t.id)}" title="Plan this trip again">
        <span class="name">${esc(t.name)}</span>
        <span class="desc">${t.duration ? `${t.duration} min · ` : ""}${esc(t.summary || "Saved trip")}</span>
      </button>
      <button type="button" class="fav-del-btn press" data-del-trip="${esc(t.id)}" title="Remove saved trip" aria-label="Remove saved trip ${esc(t.name)}">
        <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><path d="M5.5 5.5A.5.5 0 0 1 6 6v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm2.5 0a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm3 .5a.5.5 0 0 0-1 0v6a.5.5 0 0 0 1 0V6z"/><path fill-rule="evenodd" d="M14.5 3a1 1 0 0 1-1 1H13v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h-.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1H6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1h3.5a1 1 0 0 1 1 1v1zM4.118 4 4 4.059V13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.059L11.882 4H4.118zM2.5 3V2h11v1h-11z"/></svg>
      </button>
    </div></li>`;
  }
  // A saved end that says "Your location" meant where the rider was then. Reopening the trip names where
  // they are now; with no fix, it keeps the old coordinates under an honest name instead.
  function resolveSavedEnd(pt) {
    if (!pt || !pt.isLocation) return Promise.resolve(pt);
    const here = (lat, lon) => ({ lat, lon, name: "Your location", isLocation: true });
    const earlier = { lat: pt.lat, lon: pt.lon, name: "Earlier location", isLocation: false };
    if (userCoords) return Promise.resolve(here(userCoords.lat, userCoords.lng));
    if (!navigator.geolocation) return Promise.resolve(earlier);
    return new Promise((done) => navigator.geolocation.getCurrentPosition(
      (pos) => { userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude }; done(here(pos.coords.latitude, pos.coords.longitude)); },
      () => done(earlier),
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
    ));
  }
  // Finding the rider can take seconds: by then they may have opened something else, or another trip
  let savedTripSeq = 0;
  function openSavedTrip(trip) {
    const typed = () => ["#dirOrig", "#dirDest"].map((s) => $(s)?.value).join("\n");
    const seq = ++savedTripSeq, from = panelView, serial = tripSerial, text = typed();
    return Promise.all([resolveSavedEnd(trip.orig), resolveSavedEnd(trip.dest)]).then(([orig, dest]) => {
      if (seq === savedTripSeq && panelView === from && tripSerial === serial && typed() === text) openTripPlanner({ orig, dest });
    });
  }
  function bindFavListEvents() {
    for (const b of body().querySelectorAll("[data-route]")) {
      b.addEventListener("click", () => selectRoute(b.dataset.route));
      previewOnHover(b);
    }
    for (const b of body().querySelectorAll("[data-stop]")) {
      b.addEventListener("click", () => selectStop(b.dataset.stop));
    }
    for (const b of body().querySelectorAll("[data-fav-trip-plan]")) {
      b.addEventListener("click", () => {
        const id = b.dataset.favTripPlan;
        const trip = (getFavs().trips || []).find((t) => t.id === id);
        if (trip) openSavedTrip(trip);
      });
    }
    for (const b of body().querySelectorAll("[data-del-trip]")) {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const hadFocus = document.activeElement === b;
        const dels = [...body().querySelectorAll("[data-del-trip]")];
        const idx = dels.indexOf(b);
        removeFavTrip(b.dataset.delTrip);
        showHome(true);
        if (hadFocus) {
          const next = body().querySelectorAll("[data-del-trip]");
          (next[Math.min(idx, next.length - 1)] || $("#clearFavFilter") || $("#openLayers"))?.focus();
        }
      });
    }
    $("#toggleFavFilter")?.addEventListener("click", (e) => {
      const hadFocus = document.activeElement === e.currentTarget;
      specialFilter = specialFilter === "favs" ? null : "favs";
      renderFilterBar();
      refreshStations();
      rebuild();
      applyLayerToggles();
      renderLive();
      showHome(true);
      if (hadFocus) ($("#toggleFavFilter") || $("#clearFavFilter"))?.focus();
    });
    $("#clearFavFilter")?.addEventListener("click", (e) => {
      const hadFocus = document.activeElement === e.currentTarget;
      specialFilter = null;
      renderFilterBar();
      refreshStations();
      rebuild();
      applyLayerToggles();
      renderLive();
      showHome(true);
      if (hadFocus) ($("#toggleFavFilter") || $("#openLayers"))?.focus();
    });
  }
  // Compact 1-line link at foot of Home pointing to full About view (attribution, data freshness & privacy).
  function aboutFooterHTML() {
    const built = builtText({ month: "short", day: "numeric", year: "numeric" }), age = dataAgeDays();
    return `<footer class="about-foot">
      <p>${built ? `Updated ${esc(built)}${age > STALE_DAYS ? " (may be out of date)" : ""} · ` : ""}Unofficial open-data transit map.</p>
    </footer>`;
  }
  function showAbout() {
    panelView = "about";
    const built = builtText(), age = dataAgeDays();
    const staleWarn = age != null && age > STALE_DAYS;
    const html = `<div class="about-view">
      <div class="hero">
        <span class="hero-icon-badge is-accent" aria-hidden="true">${poiIconSVG("legend", 20)}</span>
        <div><h2>About Puget Sound Transit Map</h2><p>Independent open-data transit explorer</p></div>
      </div>
      ${staleWarn ? `<div class="stop-susp-banner is-moved"><span class="susp-icon">${poiIconSVG("alert", 16)}</span><div><strong>Timetable data may be out of date</strong><p>Last built ${esc(built)}. Verify critical departures directly with your agency.</p></div></div>` : ""}
      <div class="home-empty-card">
        <h2>Independent, unofficial project</h2>
        <p>Not affiliated with Sound Transit, King County Metro, Community Transit, Pierce Transit, WSDOT / Washington State Ferries, or any public transit operator.</p>
      </div>
      <h3 class="section">Data &amp; freshness</h3>
      <ul class="group" role="list">
        <li class="row"><span class="icon tint">${poiIconSVG("clock", 18)}</span><span class="txt"><span class="name">Published schedules</span><span class="desc">${built ? `Updated ${esc(built)} (${age} day${age === 1 ? "" : "s"} ago)` : "Regional GTFS bundles"}</span></span></li>
        <li class="row"><span class="icon tint">${poiIconSVG("bus", 18)}</span><span class="txt"><span class="name">Agencies included</span><span class="desc">${esc(feedText())}</span></span></li>
        <li class="row"><span class="icon tint">${poiIconSVG("map", 18)}</span><span class="txt"><span class="name">Map, trails &amp; addresses</span><span class="desc">King County GIS, SDOT, OpenFreeMap, OpenMapTiles &amp; Photon (OSM)</span></span></li>
      </ul>
      <h3 class="section">Privacy &amp; licence</h3>
      <div class="home-empty-card">
        <p>${window.ATLAS_COUNTED ? "No accounts or cookies. Cloudflare counts visits to this site without cookies; the stops, trips and places you look at are not sent to it." : "No accounts, cookies, or tracking."} Favorites and display settings stay in your browser. Your GPS location is requested only when you tap Locate or Use my location. Map code is MIT-licensed; transit schedules belong to each agency. <a href="https://github.com/dingus-sys/Seattle-Transit-Map" target="_blank" rel="noopener">Source on GitHub</a></p>
      </div>
    </div>`;
    setView(html);
    setPanelShell("about", "About", () => { panelView = "home"; showHome(); });
  }
  function showHome(quiet) {
    if (panelView === "directions") return renderTripPlanView();
    if (panelView === "layers") return showLayers(quiet);
    if (panelView === "alerts") return showAlerts(quiet);
    if (panelView === "through-routes") return showThroughRoutesGuide(quiet);
    if (panelView === "legend") return showLegendGuide(quiet);
    if (panelView === "about") return showAbout();
    if (panelView === "corridor") return showCorridor(null, quiet);
    if (panelView === "nearby") return lastNearbyStops && renderNearbyDepartures(lastNearbyStops);

    if (specialFilter === "favs") {
      const favs = getFavs();
      const favRoutes = (favs.routes || []).map((id) => RBY[id]).filter(Boolean).sort(tagOrder);
      const favStops = [...new Set((favs.stops || []).map((id) => stopIndex[id]).filter(Boolean))];
      const favTrips = (favs.trips || []);
      const totalSaved = favRoutes.length + favStops.length + favTrips.length;
      const html = `<div class="home-view">
        <div class="hero">
          <span class="hero-icon-badge is-fav" aria-hidden="true">${poiIconSVG("star", 20)}</span>
          <div><h2>Saved routes, stops &amp; trips</h2><p>${totalSaved} saved item${totalSaved === 1 ? "" : "s"}</p></div>
        </div>
        <p class="hint">The map and vehicle tracking are currently filtered to <b>only show your saved routes</b>.</p>
        <button type="button" class="fchip on" id="clearFavFilter" style="margin: 0 0 14px 0; background: var(--panel-sub); color: var(--ink);">${poiIconSVG("close", 13)} Show all transit routes on map</button>
        ${favRoutes.length ? `<h3 class="section">${favRoutes.length} saved transit route${favRoutes.length > 1 ? "s" : ""}</h3>${routeRows(favRoutes)}` : `<p class="hint">No transit routes saved yet. Tap <b>Favorite</b> on any route to pin it here.</p>`}
        ${favTrips.length ? `<h3 class="section" style="margin-top:16px">${favTrips.length} saved trip${favTrips.length > 1 ? "s" : ""}</h3><ul class="group" role="list">${favTrips.map(renderFavTripRow).join("")}</ul>` : ""}
        ${favStops.length ? `<h3 class="section" style="margin-top:16px">${favStops.length} saved stop${favStops.length > 1 ? "s" : ""}</h3><ul class="group" role="list">${favStops.map((s) => `<li><button type="button" class="row" data-stop="${esc(s.key || s.id)}"><span class="icon"><span class="stop-glyph" aria-hidden="true"></span></span><span class="txt"><span class="name">${esc(s.name)}</span><span class="desc">${s.kind === "stop" ? `Bus stop ${s.code ? "#" + s.code : ""}` : "Station"} · ${nWord((s.routes || []).length, "route")}</span></span><svg class="chev" width="8" height="13" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5 6.5 6.5l-5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button></li>`).join("")}</ul>` : ""}
      </div>`;
      setView(html);
      setPanelShell("home", "");
      bindFavListEvents();
      return;
    }

    if (specialFilter === "nightowl") {
      const owlRoutes = ROUTES.filter((r) => isNightOwl(r) && LINEIDX[r.id] != null).sort(tagOrder);
      const allNightRoutes = owlRoutes.filter((r) => nightTrips(r) >= ALL_NIGHT_TRIPS || !NIGHT), fewNightRoutes = owlRoutes.filter((r) => NIGHT && nightTrips(r) < ALL_NIGHT_TRIPS);
      const html = `<div class="home-view">
        <div class="hero">
          <span class="hero-icon-badge is-night" aria-hidden="true">${poiIconSVG("night", 20)}</span>
          <div><h2>Night Owl Network</h2><p>Service from midnight to 5:00 AM</p></div>
        </div>
        <p class="hint">Routes with a trip running between midnight and 5:00 AM on the timetable${NIGHT ? "" : " (loading the timetable…)"}.</p>
        ${allNightRoutes.length ? `<h3 class="section">${allNightRoutes.length} all-night route${allNightRoutes.length > 1 ? "s" : ""}</h3>${routeRows(allNightRoutes)}` : ""}
        ${fewNightRoutes.length ? `<h3 class="section">${fewNightRoutes.length} with a few overnight trips</h3>${routeRows(fewNightRoutes)}` : ""}
        ${owlRoutes.length ? "" : `<p class="hint">No route runs in those hours on the timetable.</p>`}
      </div>`;
      setView(html);
      setPanelShell("home", "");
      for (const b of body().querySelectorAll("[data-route]")) {
        b.addEventListener("click", () => selectRoute(b.dataset.route));
        previewOnHover(b);
      }
      return;
    }

    if (specialFilter === "snow") {
      const snowRoutes = ROUTES.filter((r) => isSnowRoute(r) && LINEIDX[r.id] != null).sort(tagOrder);
      const html = `<div class="home-view">
        <div class="hero">
          <span class="hero-icon-badge is-snow" aria-hidden="true">${poiIconSVG("snow", 20)}</span>
          <div><h2>Winter Snow Network</h2><p>Emergency Snow Network (ESN)</p></div>
        </div>
        ${snowCardHTML({ hide: false })}
        <p class="hint">Designated arterial routes operating during severe winter storms. Avoids steep hill grades and unplowed neighborhood streets.</p>
        <p class="hint">Dashed lines show where routes go on their snow routes.</p>
        <h3 class="section">${nWord(snowRoutes.length, "Snow Network route")}</h3>
        ${routeRows(snowRoutes)}
      </div>`;
      setView(html);
      setPanelShell("home", "");
      bindSnowCard(viewOpts());
      for (const b of body().querySelectorAll("[data-route]")) {
        b.addEventListener("click", () => selectRoute(b.dataset.route));
        previewOnHover(b);
      }
      return;
    }

    const shown = LAYERS.filter((l) => enabled.has(l.key)).length;
    const nTransit = alerts.list.length, nRoad = alerts.road.length, nAl = nTransit + nRoad;
    const worst = Math.max(alerts.list[0]?.level || 0, alerts.road[0]?.level || 0);
    const nStop = alerts.list.filter((a) => a.level === 2).length, nChg = alerts.list.filter((a) => a.level === 1).length, nNotice = nTransit - nStop - nChg;
    const alertRow = !LIVE ? "" : `<li><button class="row nav-row" id="openAlerts" type="button">
        <span class="icon al-row-ic">${alertIcon(nAl ? worst : 0)}</span>
        <span class="txt"><span class="name">Service alerts${nTransit ? `<span class="count">${alertCount().n}</span>` : ""}</span><span class="desc">${!alerts.got ? "Checking…" : !nAl ? alerts.failed ? "Some feeds unavailable" : "None right now"
          : [nStop ? nWord(nStop, "disruption") : "", nChg ? nWord(nChg, "change") : "", nNotice ? nWord(nNotice, "notice") : "", nRoad ? nWord(nRoad, "road report") : ""].filter(Boolean).join(" · ")}</span></span>
        <svg class="chev" width="8" height="14" viewBox="0 0 8 14" aria-hidden="true"><path d="m1.5 1.5 5 5.5-5 5.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button></li>`;
    const keys = LAYERS.filter((l) => KEY_NAME[l.key] && enabled.has(l.key));
    const live = enabled.has("live");

    const favs = getFavs();
    const favRoutes = (favs.routes || []).map((id) => RBY[id]).filter(Boolean);
    const favStops = [...new Set((favs.stops || []).map((id) => stopIndex[id]).filter(Boolean))];
    const favTrips = (favs.trips || []);
    const hasFavs = favRoutes.length > 0 || favStops.length > 0 || favTrips.length > 0;
    const favSectionHTML = hasFavs ? `
      <div class="fav-header-wrap">
        <h2 class="section fav-header">Saved <span class="fav-sub">${nWord(favRoutes.length + favStops.length + favTrips.length, "item")}</span></h2>
        <button type="button" class="fav-filter-toggle${specialFilter === "favs" ? " active" : ""}" id="toggleFavFilter" aria-pressed="${specialFilter === "favs"}">
          ${specialFilter === "favs" ? "Showing saved only" : "Filter map to saved"}
        </button>
      </div>
      <ul class="group" role="list">
        ${favTrips.map(renderFavTripRow).join("")}
        ${favRoutes.map((r) => `<li><button type="button" class="row route-row" data-route="${esc(r.id)}">
          ${badgeHTML(r)}
          <span class="txt"><span class="name">${esc(routeTitle(r))}</span><span class="desc">${esc(r.name)}</span></span>
          <span class="hw num">${esc(freqText(r))}</span>
          <svg class="chev" width="8" height="13" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5 6.5 6.5l-5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button></li>`).join("")}
        ${favStops.map((s) => `<li><button type="button" class="row" data-stop="${esc(s.key || s.id)}">
          <span class="icon"><span class="stop-glyph" aria-hidden="true"></span></span>
          <span class="txt"><span class="name">${esc(s.name)}</span><span class="desc">${s.kind === "stop" ? `Bus stop ${s.code ? "#" + s.code : ""}` : "Station"} · ${nWord((s.routes || []).length, "route")}</span></span>
          <svg class="chev" width="8" height="13" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5 6.5 6.5l-5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button></li>`).join("")}
      </ul>`
      : `<div class="home-empty-card">
          <h2>Saved routes, stops &amp; trips</h2>
          <p>Tap Save on any route, stop, or planned trip to check next departures here in one tap.</p>
        </div>`;

    const throughRoutePreview = [RBY["metro-1"], RBY["metro-14"]].filter(Boolean);
    const throughRoutesHomeHTML = `<li><button type="button" class="row nav-row" id="openThroughRoutes">
          <span class="icon">${poiIconSVG("transfer", 18)}</span>
          <span class="txt"><span class="name">Stay on board through Downtown</span><span class="desc">Buses that continue as another route</span></span>
          <svg class="chev" width="8" height="14" viewBox="0 0 8 14" aria-hidden="true"><path d="m1.5 1.5 5 5.5-5 5.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button></li>`;

    const nonTrailKeys = keys.filter((l) => l.key !== "trails");
    const hasTrails = enabled.has("trails");
    const bikeLegendHTML = hasTrails ? bikeLegendCardHTML() : "";
    const offlineBanner = typeof navigator !== "undefined" && navigator.onLine === false
      ? `<p class="stop-susp-banner is-moved" id="offlineHomeBanner"><strong>Offline</strong> — showing cached map and published timetables.</p>` : "";

    const html = `<div class="home-view">
      ${offlineBanner}
      ${snowCardHTML()}
      ${favSectionHTML}
      <h3 class="section">Explore</h3>
      <ul class="group" role="list">
        <li><button class="row nav-row" id="openLayers" type="button">
          <span class="icon">${LAYERS_ICON}</span>
          <span class="txt"><span class="name">Layers</span><span class="desc">${shown} of ${LAYERS.length} shown${isDefaultLayers() ? "" : " · customized"}</span></span>
          <svg class="chev" width="8" height="14" viewBox="0 0 8 14" aria-hidden="true"><path d="m1.5 1.5 5 5.5-5 5.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button></li>
        <li><button class="row nav-row" id="openLegendGuide" type="button">
          <span class="icon">${poiIconSVG("legend", 18)}</span>
          <span class="txt"><span class="name">Transit guide &amp; legend</span><span class="desc">Service levels, bus runs &amp; symbols</span></span>
          <svg class="chev" width="8" height="14" viewBox="0 0 8 14" aria-hidden="true"><path d="m1.5 1.5 5 5.5-5 5.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button></li>
        ${throughRoutesHomeHTML}
        ${alertRow}
      </ul>
      ${nonTrailKeys.length ? `<div class="svc-key-card">
        <div class="svc-key-head"><h2 class="section">On the map</h2>
          <button type="button" class="bike-info-btn" id="svcInfoBtn" aria-label="What each kind of line means, and how many routes it has" aria-expanded="false" aria-controls="svcInfo">i</button></div>
        <div class="bike-info svc-info" id="svcInfo" role="dialog" aria-label="Service types" hidden>${svcInfoHTML()}</div>
        <ul class="key-grid" role="list">${nonTrailKeys.map((l) =>
        `<li><span class="sw">${swatch(l)}${keySymbol(l.key)}</span><span>${esc(KEY_NAME[l.key])}</span></li>`).join("")}</ul></div>` : ""}
      ${bikeLegendHTML}
      ${!keys.length ? `<p class="hint">Every layer is off. Turn some on in Layers.</p>` : `<p class="hint">Tap any line or stop on the map for next departures.</p>`}
      ${aboutFooterHTML()}
    </div>`;
    const existing = body().querySelector(".home-view");
    // a quiet refresh (new alerts, a filter) keeps an open "i" card open, pinned or not
    const openInfo = existing ? [...existing.querySelectorAll(".bike-info:not([hidden])")].map((e) => [e.id, e.dataset.pinned === "1"]) : [];
    if (quiet && existing) {
      resetViewAC();
      existing.outerHTML = html;
    } else setView(html);
    setPanelShell("home", "");
    const opts = viewOpts();
    bindSnowCard(opts);
    $("#openLayers")?.addEventListener("click", () => { panelView = "layers"; showLayers(); openSheet("half"); }, opts);
    const homeTr = $("#openThroughRoutes");
    if (homeTr) {
      homeTr.addEventListener("click", () => { panelView = "through-routes"; showThroughRoutesGuide(); openSheet("half"); }, opts);
      homeTr.addEventListener("mouseenter", () => {
        if (panelView === "home") {
          setNetDim(0.35);
          focusRoutes(throughRoutePreview, false, { glow: true, widthScale: 1.58 });
        }
      }, opts);
      homeTr.addEventListener("mouseleave", () => {
        if (panelView === "home") {
          setNetDim(1);
          focusOff();
        }
      }, opts);
    }
    $("#openLegendGuide")?.addEventListener("click", () => { panelView = "legend"; showLegendGuide(); openSheet("half"); }, opts);
    const oa = $("#openAlerts");
    if (oa) oa.addEventListener("click", () => { panelView = "alerts"; showAlerts(); openSheet("half"); }, opts);
    bindFavListEvents();
    // the keys' "i" (transit and bikes): hovering it (or its card) shows what each kind means; a click keeps it open
    for (const [ib, info] of [["#svcInfoBtn", "#svcInfo"], ["#bikeInfoBtn", "#bikeInfo"]].map(([a, b]) => [body().querySelector(a), body().querySelector(b)])) {
      if (!ib || !info) continue;
      let pinned = false, t = 0;
      const show = (on) => { clearTimeout(t); info.hidden = !on; info.dataset.pinned = on && pinned ? "1" : ""; ib.setAttribute("aria-expanded", on ? "true" : "false"); ib.classList.toggle("on", on); };
      const was = quiet && openInfo.find(([id]) => id === info.id);
      if (was) { pinned = was[1]; show(true); }
      const later = () => { clearTimeout(t); if (!pinned) t = setTimeout(() => show(false), 220); };
      ib.addEventListener("click", (e) => { e.stopPropagation(); pinned = !(pinned && !info.hidden); show(pinned); }, opts);
      for (const el of [ib, info]) {
        el.addEventListener("mouseenter", () => { clearTimeout(t); if (info.hidden) show(true); }, opts);
        el.addEventListener("mouseleave", later, opts);
      }
      info.querySelector(".bike-info-x").addEventListener("click", (e) => { e.stopPropagation(); pinned = false; show(false); ib.focus(); }, opts);
      info.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); pinned = false; show(false); ib.focus(); } }, opts);
      ib.addEventListener("keydown", (e) => { if (e.key === "Escape" && !info.hidden) { e.stopPropagation(); pinned = false; show(false); } }, opts);
    }
    body().querySelectorAll(".bike-filter-pill, .bike-legend-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cat = btn.dataset.bikeCat || null;
        bikeFacilityFilter = (bikeFacilityFilter === cat && cat !== null) ? null : cat;
        const hadFocus = document.activeElement === btn;
        applyLayerToggles();
        showHome(true);
        // the key is drawn again: keep the keyboard on the control that was pressed
        if (hadFocus) body().querySelector(`[data-bike-cat="${CSS.escape(btn.dataset.bikeCat || "")}"]${btn.classList.contains("bike-filter-pill") ? ".bike-filter-pill" : ".bike-legend-row"}`)?.focus();
      }, opts);
      btn.addEventListener("mouseenter", () => { if (panelView === "home") setBikeLegendHover(btn.dataset.bikeCat || "all"); }, opts);
      btn.addEventListener("mouseleave", () => { if (panelView === "home") setBikeLegendHover(null); }, opts);
    });
  }

  function showThroughRoutesGuide(quiet) {
    panelView = "through-routes";
    const pairsHTML = THROUGH_ROUTES.map((tr) => {
      const routes = tr.ids.map((id) => RBY[id]).filter(Boolean);
      return `
        <div class="tr-guide-card" data-tr-preview="${esc(tr.ids.join(","))}" tabindex="0" role="group" aria-label="Through-route pair: ${esc(routes.map((r) => routeTitle(r)).join(" to "))}">
          <div class="tr-guide-header">
            <span class="tr-time-tag">${esc(tr.time === "all-day" ? "All day" : tr.time)}</span>
          </div>
          <div class="tr-guide-pair">
            <div class="tr-col tr-route-item" data-tr-route="${esc(routes[0]?.id || "")}" tabindex="0" role="button" title="Highlight ${esc(routes[0] ? routeTitle(routes[0]) : "")}">
              ${routes[0] ? badgeHTML(routes[0]) : ""}
              <span class="tr-route-title">${esc(routes[0] ? routeTitle(routes[0]) : "")}</span>
            </div>
            <span class="tr-guide-arrow" aria-hidden="true">➔</span>
            <div class="tr-col">
              ${routes.slice(1).map((r) => `<div class="tr-pair-sub tr-route-item" data-tr-route="${esc(r.id)}" tabindex="0" role="button" title="Highlight ${esc(routeTitle(r))}">${badgeHTML(r)} <span class="tr-route-title">${esc(routeTitle(r))}</span></div>`).join("")}
            </div>
          </div>
          <p class="tr-guide-desc">${esc(tr.desc)}</p>
          <div class="tr-guide-actions">
            ${routes.map((r) => `<button type="button" class="tr-partner-btn press" data-tr-select="${esc(r.id)}" title="Follow ${esc(routeTitle(r))}">${badgeHTML(r)} <span>View route</span></button>`).join("")}
          </div>
        </div>`;
    }).join("");

    const html = `${backBtn}
      <div class="through-routes-view">
        <div class="hero">
          <span class="hero-icon-badge is-rail" aria-hidden="true">${poiIconSVG("transfer", 20)}</span>
          <div>
            <h2>Stay on board</h2>
            <p>Direct downtown transfer pairs</p>
          </div>
        </div>
        <p class="hint">Metro pairs these routes through Downtown Seattle. Stay on board to continue your trip across town without paying another fare or transferring at the curb.</p>
        <div class="tr-list">
          ${pairsHTML}
        </div>
      </div>`;
    setView(html);
    setPanelShell("through-routes", "Stay on board", () => {
      panelView = "home";
      setNetDim(1);
      focusOff();
      showHome();
    });
    const vo = viewOpts();

    let previewTimer = 0;
    body().querySelectorAll("[data-tr-preview]").forEach((card) => {
      const cardRoutes = String(card.dataset.trPreview || "").split(",").map((id) => RBY[id]).filter(Boolean);
      let itemHoverTimer = 0;

      const previewAll = () => {
        clearTimeout(previewTimer);
        clearTimeout(itemHoverTimer);
        if (panelView !== "through-routes") return;
        setNetDim(0.35);
        if (cardRoutes.length) focusRoutes(cardRoutes, false, { glow: true, widthScale: 1.58 });
      };

      const revertAll = () => {
        clearTimeout(previewTimer);
        clearTimeout(itemHoverTimer);
        previewTimer = setTimeout(() => {
          if (panelView === "through-routes" && !card.matches(":hover")) {
            setNetDim(1);
            focusOff();
          }
        }, 180);
      };

      card.addEventListener("mouseenter", () => {
        const hoveredItem = card.querySelector(".tr-partner-btn:hover, [data-tr-route]:hover");
        if (hoveredItem) {
          const rid = hoveredItem.dataset.trSelect || hoveredItem.dataset.trRoute;
          const r = RBY[rid];
          if (r) {
            clearTimeout(previewTimer);
            clearTimeout(itemHoverTimer);
            setNetDim(0.18);
            focusRoutes([r], false, { glow: true, widthScale: 1.85 });
            return;
          }
        }
        previewAll();
      }, vo);

      card.addEventListener("mouseleave", revertAll, vo);

      const items = card.querySelectorAll("[data-tr-select], [data-tr-route]");
      items.forEach((item) => {
        const rid = item.dataset.trSelect || item.dataset.trRoute;
        const r = RBY[rid];
        if (!r) return;

        const onEnter = (e) => {
          clearTimeout(previewTimer);
          clearTimeout(itemHoverTimer);
          setNetDim(0.18);
          focusRoutes([r], false, { glow: true, widthScale: 1.85 });
          item.classList.add("is-hovered");
          card.querySelectorAll(`[data-tr-select="${rid}"], [data-tr-route="${rid}"]`).forEach((el) => el.classList.add("is-active-strand"));
        };

        const onLeave = () => {
          item.classList.remove("is-hovered");
          card.querySelectorAll(`[data-tr-select="${rid}"], [data-tr-route="${rid}"]`).forEach((el) => el.classList.remove("is-active-strand"));
          clearTimeout(itemHoverTimer);
          itemHoverTimer = setTimeout(() => {
            if (panelView === "through-routes" && card.matches(":hover")) {
              previewAll();
            }
          }, 40);
        };

        item.addEventListener("mouseenter", onEnter, vo);
        item.addEventListener("mouseleave", onLeave, vo);
        item.addEventListener("focus", onEnter, vo);
        item.addEventListener("blur", onLeave, vo);
        item.addEventListener("click", (e) => {
          e.stopPropagation();
          selectRoute(r.id, { fit: true });
        }, vo);
      });

      card.addEventListener("focusin", (e) => {
        const item = e.target.closest("[data-tr-select], [data-tr-route]");
        if (item) {
          const rid = item.dataset.trSelect || item.dataset.trRoute;
          const r = RBY[rid];
          if (r) {
            clearTimeout(previewTimer);
            clearTimeout(itemHoverTimer);
            setNetDim(0.18);
            focusRoutes([r], false, { glow: true, widthScale: 1.85 });
            return;
          }
        }
        previewAll();
      }, vo);

      card.addEventListener("focusout", (e) => {
        if (!card.contains(e.relatedTarget)) revertAll();
      }, vo);
    });
  }

  function showLegendGuide(quiet) {
    panelView = "legend";
    const busBlue = LINE[theme].local;
    const peakColor = LINE[theme].peak;
    const rapidRed = LINE[theme].rapidride;
    const freqColor = LINE[theme].frequent;

    const html = `${backBtn}
      <div class="legend-guide-view">
        <div class="hero">
          <span class="hero-icon-badge guide-hero-ic is-accent" aria-hidden="true">${poiIconSVG("legend", 20)}</span>
          <div>
            <h2>Transit guide & legend</h2>
            <p>Service types, service levels and the symbols on the map</p>
          </div>
        </div>

        <div class="legend-card">
          <div class="legend-section">
            <h3 class="legend-sec-title">Service types</h3>
            ${SERVICE_TYPES.map(([key, desc]) => `<div class="legend-row svc-row">
              <span class="svc-key">${swatch({ key })}${keySymbol(key)}</span>
              <div><strong>${esc(KEY_NAME[key])}</strong><br><span class="muted">${esc(desc)}</span></div>
            </div>`).join("")}
            <p class="legend-note">The round marker riding a line is a vehicle: its symbol says train, streetcar, bus or boat, and its point shows which way it is heading. Solid markers are live GPS positions; slightly faded ones are where the timetable puts a trip right now.</p>
          </div>

          <div class="legend-section">
            <h3 class="legend-sec-title">Frequent bus service</h3>
            <div class="legend-row">
              <span class="legend-swatch" style="background:${freqColor};height:5px"></span>
              <div><strong>Frequent bus route</strong><br><span class="muted">Runs every 10–15 minutes or better, all day every day</span></div>
            </div>
            <div class="legend-row">
              <span class="legend-swatch" style="background:${rapidRed};height:5px"></span>
              <div><strong>RapidRide &amp; Swift</strong><br><span class="muted">High-frequency bus rapid transit (Lines A–H &amp; Swift Blue, Green, Orange)</span></div>
            </div>
          </div>

          <div class="legend-section">
            <h3 class="legend-sec-title">All-day service (every 20–60 min)</h3>
            <div class="legend-row">
              <span class="legend-swatch" style="background:${busBlue};height:4px"></span>
              <div><strong>Main route</strong><br><span class="muted">Standard all-day service most of the day</span></div>
            </div>
            <div class="legend-row">
              <span class="legend-swatch dashed" style="color:${peakColor};height:3px"></span>
              <div><strong>Certain trips or peak only</strong><br><span class="muted">Runs during commute rush hours or select scheduled trips</span></div>
            </div>
            <div class="legend-row">
              <span class="legend-swatch" style="background:${freqColor};height:3px"></span>
              <div><strong>Infrequent section of frequent route</strong><br><span class="muted">Outlying branch with reduced off-peak frequency</span></div>
            </div>
          </div>

          <div class="legend-section">
            <h3 class="legend-sec-title">Special & on-demand service</h3>
            <div class="legend-row">
              <span class="legend-swatch dashed" style="color:${peakColor};height:3px"></span>
              <div><strong>Peak-only bus</strong><br><span class="muted">Weekday commute hours only</span></div>
            </div>
            <div class="legend-row">
              <span class="legend-swatch" style="background:repeating-linear-gradient(45deg, ${LINE[theme].dart}, ${LINE[theme].dart} 4px, transparent 4px, transparent 8px);height:14px;border-radius:4px"></span>
              <div><strong>DART / Metro Flex service</strong><br><span class="muted">Request pick-up/drop-off anywhere within the service zone</span></div>
            </div>
            <div class="legend-row">
              <span class="legend-swatch dashed" style="color:${LINE[theme].wsf};height:4px"></span>
              <div><strong>Ferries & Water Taxi</strong><br><span class="muted">WSF across Puget Sound, King County Water Taxi &amp; Kitsap Fast Ferries</span></div>
            </div>
            <div class="legend-row">
              <span class="legend-swatch" style="background:${LINE[theme].streetcar};height:4px"></span>
              <div><strong>Seattle Streetcar</strong><br><span class="muted">First Hill (FH) & South Lake Union (SL) lines</span></div>
            </div>
            <div class="legend-row">
              <span class="legend-swatch" style="background:${LINE[theme].monorail};height:4px"></span>
              <div><strong>Seattle Center Monorail</strong><br><span class="muted">Westlake Center to Seattle Center</span></div>
            </div>
          </div>

          <div class="legend-section">
            <h3 class="legend-sec-title">Bus runs & badge types</h3>
            <div class="legend-row">
              <div class="legend-badge-sample">
                <span class="badge" style="background:${busBlue};color:${lum(busBlue) > 0.206 ? "#1d1d1f" : "#ffffff"}"><span class="bt">128</span></span>
                <span class="badge" style="background:${freqColor};color:${lum(freqColor) > 0.206 ? "#1d1d1f" : "#ffffff"}"><span class="bt">44</span></span>
              </div>
              <div><strong>Route numbers</strong><br><span class="muted">Each route&rsquo;s number in its service type&rsquo;s color; its card says which days it runs</span></div>
            </div>

            <div class="legend-row">
              <div class="legend-badge-sample">
                <span class="badge suspended" style="background:${busBlue};color:${lum(busBlue) > 0.206 ? "#1d1d1f" : "#ffffff"}"><span class="bt">111</span></span>
              </div>
              <div><strong>Suspended service</strong><br><span class="muted">Line through badge or red stop circle indicates closed/suspended service</span></div>
            </div>
          </div>

          <div class="legend-section">
            <h3 class="legend-sec-title">Through-routes (stay on board)</h3>
            <div class="legend-row">
              <span class="legend-inline-icon">${poiIconSVG("transfer", 18)}</span>
              <div><strong>Direct downtown transfers</strong><br><span class="muted">Paired routes that continue through Downtown Seattle without a transfer or second fare</span></div>
            </div>
            <button type="button" class="legend-nav-btn press" id="legendOpenThrough">View all 6 through-route pairs ➔</button>
          </div>

          <div class="legend-section">
            <h3 class="legend-sec-title">Connections & points of interest</h3>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("star", 18)}</span> <div><strong>Point of interest</strong> · Sights, waterfront, Space Needle</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("school", 18)}</span> <div><strong>College / University</strong> · UW, Seattle U, SPU, SCC, Bellevue College</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("hospital", 18)}</span> <div><strong>Hospital / Medical center</strong> · Harborview, Swedish, Children's, UWMC</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("stadium", 18)}</span> <div><strong>Stadium / Arena</strong> · Lumen Field, T-Mobile Park, Climate Pledge</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("library", 18)}</span> <div><strong>Public library</strong> · Seattle Central Library & regional branches</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("park", 18)}</span> <div><strong>Park / Green space</strong> · Discovery Park, Green Lake, Seward Park</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("ferry_terminal", 18)}</span> <div><strong>Ferry terminal</strong> · Colman Dock Pier 52, Bainbridge, Bremerton, Kingston, Pier 50</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("transit_center", 18)}</span> <div><strong>Transit center & transfer hub</strong> · Bellevue TC, Mountlake Terrace, Federal Way</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("station", 18)}</span> <div><strong>Rail station</strong> · Link Light Rail 1, 2 &amp; T Lines, Sounder &amp; Amtrak</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("pr", 18)}</span> <div><strong>Park & Ride</strong> · Commuter parking garages & lots (Northgate, Eastgate)</div></div>
            <div class="legend-row"><span class="legend-inline-icon">${poiIconSVG("bike", 18)}</span> <div><strong>Bike facilities</strong> · SDOT, county trails &amp; OSM: bike lanes, greenways, sharrows &amp; multi-use trails (the "i" in the bike key explains each)</div></div>
          </div>
        </div>
      </div>`;
    setView(html);
    setPanelShell("legend", "Transit guide & legend", () => {
      panelView = "home";
      showHome();
    });
    const vo = viewOpts();
    $("#legendOpenThrough")?.addEventListener("click", () => {
      panelView = "through-routes";
      showThroughRoutesGuide();
    }, vo);
  }
  const layersHead = () => `<h2 class="view-title">Layers</h2>${isDefaultLayers() ? "" : `<button class="text-btn" id="resetLayers" type="button">Reset</button>`}`;
  function bindReset() {
    const b = $("#resetLayers");
    if (!b) return;
    b.addEventListener("click", () => {
      enabled.clear();
      for (const l of LAYERS) if (l.on) enabled.add(l.key);
      Object.assign(settings, SETTINGS_DEFAULT);
      restyleStops();
      store.set("layers4", [...enabled]);
      store.set("settings", settings);
      applyLayerToggles();
      renderLive();
      showLayers(true);
    }, viewOpts());
  }
  function showLayers(quiet) {
    const parts = [`<div class="view-head">${layersHead()}</div>`];
    for (const grp of LAYER_GROUPS) {
      parts.push(`<h2 class="section">${esc(grp.title)}</h2><ul class="group" role="list">`);
      for (const l of grp.items) {
        const count = l.cats.length ? ROUTES.filter((r) => l.cats.includes(r.cat) && LINEIDX[r.id] != null).length : null;
        const on = enabled.has(l.key);
        parts.push(`<li class="row layer${on ? "" : " off"}" data-key="${l.key}">
          <span class="icon">${swatch(l)}</span>
          <span class="txt"><span class="name">${esc(l.name)}${count ? `<span class="count">${count}</span>` : ""}</span><span class="desc"${l.key === "live" ? ' id="liveDesc"' : ""}>${esc(l.key === "live" ? liveStatusText() : l.desc)}</span></span>
          <label class="switch"><input type="checkbox" id="lyr-${l.key}" ${on ? "checked" : ""} aria-label="Show ${esc(l.name)}"><span class="track"><span class="knob"></span></span></label>
        </li>`);
      }
      parts.push(`</ul>`);
    }
    parts.push(`<h2 class="section">Display</h2><ul class="group settings" role="list">${SETTING_ROWS.map((r) => {
      const cur = settingValue(r.key);
      return `<li data-s="${r.key}"><span class="sname" id="s-${r.key}">${esc(r.name)}</span><div class="segmented" role="radiogroup" aria-labelledby="s-${r.key}">${r.opts.map(([v, t]) =>
        `<button type="button" role="radio" data-v="${v}" aria-checked="${v === cur}" aria-selected="${v === cur}">${esc(t)}</button>`).join("")}<span class="seg-thumb" aria-hidden="true"></span></div></li>`;
    }).join("")}</ul>`);
    parts.push(`<p class="hint">Streets are drawn as service lines: one green line for all the frequent buses on a street, one blue line for the all-day buses, and so on, with the route numbers on tags.</p>
      <p class="credits">Routes and schedules from the agencies' open GTFS feeds (${esc(feedText())}). DART areas and regional trails from King County GIS and regional open data; Seattle bike network from SDOT GIS; Metro Flex zones from King County Metro. Base map © OpenStreetMap contributors via OpenFreeMap.</p>`);
    const existing = body().querySelector(".layers-view");
    if (quiet && existing) {
      resetViewAC();
      existing.innerHTML = parts.join("");
    } else setView(`<div class="layers-view">${parts.join("")}</div>`);
    setPanelShell("layers", "Map layers", () => { panelView = "home"; showHome(); });
    const vo = viewOpts();
    bindReset();
    for (const li of body().querySelectorAll(".settings > li")) {
      const seg = li.querySelector(".segmented"), key = li.dataset.s;
      const buttons = [...seg.querySelectorAll("button")];
      placeThumb(seg, Math.max(0, buttons.findIndex((b) => b.dataset.v === settingValue(key))), false);
      buttons.forEach((b, i) => b.addEventListener("click", () => {
        buttons.forEach((x) => { x.setAttribute("aria-checked", String(x === b)); x.setAttribute("aria-selected", String(x === b)); });
        placeThumb(seg, i, true);
        if (key === "theme") {
          if (b.dataset.v) document.documentElement.setAttribute("data-theme", b.dataset.v);
          else document.documentElement.removeAttribute("data-theme");
          store.set("theme", b.dataset.v);
          return;
        }
        settings[key] = b.dataset.v;
        store.set("settings", settings);
        rebuild();
        restyleStops();
        renderLive();
        body().querySelector(".view-head").innerHTML = layersHead();
        bindReset();
      }, vo));
    }
    for (const li of body().querySelectorAll(".layer")) {
      const input = li.querySelector("input");
      const toggle = (v) => {
        const key = li.dataset.key;
        if (v) enabled.add(key); else enabled.delete(key);
        li.classList.toggle("off", !v);
        input.checked = v;
        store.set("layers4", [...enabled]);
        applyLayerToggles();
        body().querySelector(".view-head").innerHTML = layersHead();
        bindReset();
      };
      input.addEventListener("change", () => toggle(input.checked), vo);
      li.addEventListener("click", (e) => { if (!e.target.closest(".switch")) toggle(!input.checked); }, vo);
    }
  }
  // The bike key: a row per kind (each filters the map to it), grouped by how far it keeps bikes
  // from cars, with each kind's share of Seattle's network, and an "i" that explains every kind.
  const BIKE_SHORT = { trail: "Paved path away from traffic", pbl: "Lane walled off by posts, curbs or parked cars",
    offst: "Path beside the road or on a bridge", buffered: "Painted lane with a striped buffer", lane: "Painted lane beside traffic",
    climb: "Painted lane on the uphill side only", greenway: "Calm residential street, 20 mph", sharrow: "Markings in a lane shared with cars",
    unknown: "No type recorded by SDOT", unpaved: "Unpaved regional trail" };
  // miles of each kind in SDOT's own network (bikes.json stats), and their shares
  function bikeShares() {
    const mi = (BIKES && BIKES.stats && BIKES.stats.sdot_miles) || null;
    if (!mi) return null;
    const total = Object.values(mi).reduce((a, b) => a + b, 0);
    if (!total) return null;
    const kind = Object.fromEntries(Object.entries(mi).map(([k, v]) => [k, v / total]));
    const fam = {};
    for (const d of BIKE_KINDS) if (kind[d.k]) fam[d.fam] = (fam[d.fam] || 0) + kind[d.k];
    return { mi, total, kind, fam, fetched: BIKES.stats.fetched || "" };
  }
  const pct = (x) => (x >= 0.095 ? Math.round(x * 100) + "%" : x >= 0.0095 ? (x * 100).toFixed(1).replace(/\.0$/, "") + "%" : x > 0 ? "<1%" : "");
  function bikeInfoHTML(sh) {
    const fams = BIKE_FAMS.filter((F) => BIKE_KINDS.some((d) => d.fam === F.f));
    const bar = sh ? `<div class="bike-info-bar" role="img" aria-label="${fams.filter((F) => sh.fam[F.f]).map((F) => `${F.name} ${pct(sh.fam[F.f])}`).join(", ")}">${
      BIKE_KINDS.filter((d) => sh.kind[d.k]).map((d) => `<span style="flex:${sh.kind[d.k].toFixed(4)};background:${bikeCol(d.k)}" title="${esc(d.name)} ${pct(sh.kind[d.k])}"></span>`).join("")}</div>` : "";
    const unprot = sh ? (sh.fam.paint || 0) + (sh.fam.shared || 0) : 0;
    const sum = sh ? `<p class="bike-info-sum"><b>${pct(unprot)}</b> of Seattle's ${Math.round(sh.total)} miles of bike network has nothing solid between bikes and cars: ${pct(sh.fam.paint || 0)} is painted lanes and ${pct(sh.fam.shared || 0)} is streets shared with traffic. <b>${pct(sh.fam.sep || 0)}</b> is separated from traffic.</p>` : "";
    const groups = fams.map((F) => {
      const ks = BIKE_KINDS.filter((d) => d.fam === F.f);
      return `<li class="bike-info-fam"><div class="bike-info-fam-head"><b>${esc(F.name)}</b>${sh && sh.fam[F.f] ? `<span class="bike-info-pct">${pct(sh.fam[F.f])}</span>` : ""}</div>
        ${F.desc ? `<p class="bike-info-fam-desc">${esc(F.desc)}</p>` : ""}
        <ul role="list">${ks.map((d) => `<li class="bike-info-kind"><span class="sw">${bikeSwatch(d.k)}</span><span class="txt"><span class="nm"><b>${esc(d.name)}</b>${sh && sh.kind[d.k] ? `<span class="bike-info-pct">${pct(sh.kind[d.k])} · ${sh.mi[d.k] >= 10 ? Math.round(sh.mi[d.k]) : sh.mi[d.k].toFixed(1)} mi</span>` : ""}</span><span class="ds">${esc(d.desc)}</span></span></li>`).join("")}</ul></li>`;
    }).join("");
    return `<div class="bike-info-head"><b>What each kind of bike line means</b><button type="button" class="bike-info-x" aria-label="Close">×</button></div>
      ${sum}${bar}<ul class="bike-info-list" role="list">${groups}</ul>
      <p class="bike-info-src">Shares by length of SDOT's own bike map (its Existing Bike Facilities and Multi-use Trails${sh && sh.fetched ? `, downloaded ${esc(sh.fetched)}` : ""}). Gravel trails are outside Seattle, from county data.</p>`;
  }
  // The transit key's "i": what each kind of line means, how many routes of it are on the map
  // and how they run (midday weekday headway, hours a day, weekends), all from the timetables,
  // then how to read the drawing itself. Counts are of the routes on the map (LINES).
  const SVC_GROUPS = [["Trains", ["link", "rail", "streetcar", "monorail"]], ["Buses", ["rapid", "frequent", "local", "peak"]],
    ["On the water", ["water"]], ["On demand", ["dart", "flex"]]];
  function svcStats(key) {
    const item = LAYERS.find((l) => l.key === key);
    if (key === "flex") { const n = (AREAS && AREAS.flex && AREAS.flex.features || []).length; return n ? { n, unit: n === 1 ? "zone" : "zones" } : null; }
    if (!item || !item.cats.length) return null;
    const rs = LINES.filter((r) => r && item.cats.includes(r.cat));
    if (!rs.length) return null;
    const med = (xs) => { xs = xs.filter((x) => x != null).sort((a, b) => a - b); const h = xs.length >> 1; return !xs.length ? null : xs.length % 2 ? xs[h] : (xs[h - 1] + xs[h]) / 2; };
    const timed = rs.filter((r) => !timetableOver(r));
    const wk = timed.map((r) => (r.sched && r.sched.weekday) || {});
    const mid = med(wk.map((w) => (w.mid_n >= 3 ? w.mid : null)));
    const span = med(wk.map((w) => w.span_h));
    const wkend = timed.filter((r) => r.sched && ((r.sched.saturday && r.sched.saturday.trips) || (r.sched.sunday && r.sched.sunday.trips))).length;
    const rail = ["link", "rail", "streetcar", "monorail"].includes(key);
    return { n: rs.length, unit: rail ? (rs.length === 1 ? "line" : "lines") : rs.length === 1 ? "route" : "routes", mid, span, wkend, timed: timed.length };
  }
  function svcInfoHTML() {
    const P = LINE[theme];
    const color = { link: P.link1, rail: P.sounder, streetcar: P.streetcar, monorail: P.monorail, rapid: P.rapidride, frequent: P.frequent,
      local: P.local, peak: P.peak, water: P.wsf, dart: P.dart, flex: FLEX[theme] };
    const desc = Object.fromEntries(SERVICE_TYPES);
    const st = Object.fromEntries(SVC_GROUPS.flatMap(([, ks]) => ks).map((k) => [k, svcStats(k)]));
    const n = (ks) => ks.reduce((a, k) => a + ((st[k] && k !== "flex" && st[k].n) || 0), 0);
    const total = n(["link", "rail", "streetcar", "monorail", "rapid", "frequent", "local", "peak", "water", "dart"]);
    const often = n(["link", "streetcar", "monorail", "rapid", "frequent"]);
    const facts = (k) => {
      const s = st[k];
      if (!s || k === "flex") return "";
      const bits = [];
      if (s.mid != null && s.mid < 60) bits.push(`Midday about every ${Math.round(s.mid)} min`);
      if (s.span) bits.push(`${bits.length ? "" : "Runs "}${Math.round(s.span)} hours a day`);
      if (s.wkend && s.wkend === s.timed) bits.push(s.n > 1 ? "all run weekends" : "runs weekends");
      else if (s.wkend) bits.push(`${s.wkend} of ${s.timed} run weekends`);
      else if (s.timed) bits.push("weekdays only"); // (nothing to say when every timetable has run out)
      return bits.join(" · ");
    };
    const bar = total ? `<div class="bike-info-bar" role="img" aria-label="${SVC_GROUPS.flatMap(([, ks]) => ks).filter((k) => st[k] && k !== "flex").map((k) => `${KEY_NAME[k]} ${st[k].n}`).join(", ")}">${
      SVC_GROUPS.flatMap(([, ks]) => ks).filter((k) => st[k] && k !== "flex").map((k) => `<span style="flex:${st[k].n};background:${color[k]}" title="${esc(KEY_NAME[k])}: ${st[k].n}"></span>`).join("")}</div>` : "";
    const groups = SVC_GROUPS.map(([name, ks]) => {
      ks = ks.filter((k) => st[k]);
      if (!ks.length) return "";
      return `<li class="bike-info-fam"><div class="bike-info-fam-head"><b>${esc(name)}</b></div>
        <ul role="list">${ks.map((k) => `<li class="bike-info-kind svc-info-kind"><span class="sw">${swatch({ key: k })}${keySymbol(k)}</span><span class="txt"><span class="nm"><b>${esc(KEY_NAME[k])}</b><span class="bike-info-pct">${st[k].n} ${st[k].unit}</span></span><span class="ds">${esc(desc[k] || "")}</span>${facts(k) ? `<span class="ds svc-facts">${esc(facts(k))}</span>` : ""}</span></li>`).join("")}</ul></li>`;
    }).join("");
    const how = [
      ["Wider bands", "More routes share that street. Point at a band to pick out each route; tap it to choose one."],
      ["Dashed lines", "Rush-hour and part-day buses, boats, and the areas a Dial-a-Ride bus can leave its route in."],
      ["Route numbers", "Tags along each line; \u201c+3\u201d means three more routes share it."],
      ["Small chevrons", "The street is one way for those buses, in the direction they point."],
      ["Markers with a point", "Trains, buses and boats, pointing the way they are heading. Solid ones are live GPS; slightly faded ones are where the timetable puts a trip."],
    ];
    return `<div class="bike-info-head"><b>What each kind of line means</b><button type="button" class="bike-info-x" aria-label="Close">×</button></div>
      ${total ? `<p class="bike-info-sum"><b>${nWord(total, "route")}</b> ${total === 1 ? "is" : "are"} on the map. <b>${often}</b> of them come every 15 minutes or better most of the day; ${st.local ? `<b>${st.local.n}</b> run all day, less often; ` : ""}${st.peak ? `<b>${st.peak.n}</b> run only at rush hour or a few times a day.` : ""}</p>` : ""}
      ${bar}<ul class="bike-info-list" role="list">${groups}
        <li class="bike-info-fam"><div class="bike-info-fam-head"><b>Reading the map</b></div>
          <ul role="list" class="svc-how">${how.map(([a, b]) => `<li><b>${esc(a)}</b> ${esc(b)}</li>`).join("")}</ul></li></ul>
      <p class="bike-info-src">From the agencies' timetables${builtText() ? `, updated ${esc(builtText())}` : ""}. Midday is 9 AM to 3 PM on a weekday, in the busier direction; hours are first to last trip.</p>`;
  }
  function bikeLegendCardHTML() {
    const sh = bikeShares(), f = bikeFacilityFilter;
    const pill = (cat, label) => `<button type="button" class="bike-filter-pill${(f || "") === cat ? " active" : ""}" data-bike-cat="${cat}" aria-pressed="${(f || "") === cat}">${label}</button>`;
    const rows = BIKE_FAMS.map((F) => {
      const ks = BIKE_KINDS.filter((d) => d.fam === F.f && (d.k !== "unknown" || (sh && sh.kind.unknown)));
      if (!ks.length) return "";
      return `<li class="bike-legend-fam" aria-hidden="true">${esc(F.name)}${sh && sh.fam[F.f] && F.f !== "other" ? ` · ${pct(sh.fam[F.f])}` : ""}</li>` + ks.map((d) => `
          <li role="none"><button type="button" class="bike-legend-row${f === d.k ? " active" : ""}" data-bike-cat="${d.k}" aria-pressed="${f === d.k}" title="${f === d.k ? "Show every kind again" : `Show only ${esc(bikePlural(d))}`}">
            <span class="sw">${bikeSwatch(d.k)}</span>
            <span class="lbl"><span class="lbl-name">${esc(d.name)}</span><span class="lbl-desc">${esc(BIKE_SHORT[d.k] || "")}</span></span>
            ${sh && sh.kind[d.k] ? `<span class="lbl-pct">${pct(sh.kind[d.k])}</span>` : ""}
          </button></li>`).join("");
    }).join("");
    return `
      <div class="bike-legend-card">
        <div class="bike-legend-head">
          <h3 class="bike-legend-title">Bike network & trails</h3>
          <span class="bike-legend-src muted">SDOT, county trails &amp; OSM</span>
          <button type="button" class="bike-info-btn" id="bikeInfoBtn" aria-label="What each kind means, and how much of the network it is" aria-expanded="false" aria-controls="bikeInfo">i</button>
        </div>
        <div class="bike-info" id="bikeInfo" role="dialog" aria-label="Bike facility kinds" hidden>${bikeInfoHTML(sh)}</div>
        <div class="bike-filter-pills" role="group" aria-label="Filter bike facilities">
          ${pill("", "All kinds")}${pill("fam:sep", "Separated")}${pill("fam:paint", "Painted lanes")}${pill("fam:shared", "Shared streets")}
        </div>
        <ul class="bike-legend-list" role="list">${rows}
        </ul>
      </div>`;
  }
  // a key swatch for a kind of bike line: its color and dashes on a white casing, like the map's
  function bikeSwatch(type) {
    const d = BIKE_BY[type];
    if (!d) return `<svg viewBox="0 0 46 32"></svg>`;
    const cas = theme === "dark" ? "#041d16" : "#ffffff", col = d.c[theme === "dark" ? 1 : 0], w = 4.4 * d.w / 1.4;
    const dash = d.dash ? ` stroke-dasharray="${d.dash.map((x) => (x * w).toFixed(1)).join(" ")}"` : "";
    return `<svg viewBox="0 0 46 32" aria-hidden="true"><path d="M5 16 H41" stroke="${cas}" stroke-width="${(w + 3).toFixed(1)}" stroke-linecap="round"/><path d="M5 16 H41" stroke="${col}" stroke-width="${w.toFixed(1)}"${d.dash ? "" : ' stroke-linecap="round"'}${dash}/></svg>`;
  }

  function swatch(l) {
    const P = LINE[theme];
    const tube = (c, w, y, kind) => {
      const d = `M6 ${y} H24`;
      let s = `<path d="${d}" stroke="${c}" stroke-width="${w}" stroke-linecap="round" fill="none"${kind === "dash" ? ' stroke-dasharray="4 6"' : ""}/>`;
      if (kind === "solid" && (l.key === "link" || BASE[theme].stripe)) s += `<path d="${d}" stroke="#fff" stroke-width="${(w * 0.3).toFixed(2)}" stroke-linecap="round" fill="none"/>`;
      if (kind === "dots") s += `<path d="${d}" stroke="${BASE[theme].dot}" stroke-width="${(w * 0.34).toFixed(2)}" stroke-linecap="round" stroke-dasharray="0.1 3.4" fill="none"/>`;
      if (kind === "ties") s += `<path d="${d}" stroke="#fff" stroke-width="${(w * 0.6).toFixed(2)}" stroke-dasharray="2 2.5" fill="none"/>`;
      return s;
    };
    const one = {
      link: [P.link1, 6, "solid"], rail: [P.sounder, 5, "ties"], streetcar: [P.streetcar, 4.6, "solid"], monorail: [P.monorail, 4.6, "solid"],
      rapid: [P.rapidride, 5.4, "dots"], frequent: [P.frequent, 5, "glass"], local: [P.local, 3.8, "glass"], peak: [P.peak, 3.2, "dash"],
      water: [P.wsf, 3.2, "dash"], dart: [P.dart, 3, "dash"],
    }[l.key];
    if (one) return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true">${tube(one[0], one[1], 15, one[2])}</svg>`;
    if (l.key === "flex") return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true"><rect x="5" y="7" width="20" height="16" rx="4" fill="${FLEX[theme]}" fill-opacity="0.18" stroke="${FLEX[theme]}" stroke-width="2"/></svg>`;
    if (l.key === "trails") {
      const c = theme === "dark" ? "#2dd4bf" : "#059669";
      return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true"><circle cx="8" cy="19" r="4.2" stroke="${c}" stroke-width="1.8" fill="none"/><circle cx="22" cy="19" r="4.2" stroke="${c}" stroke-width="1.8" fill="none"/><path d="M8 19 L13.5 12.5 L19.5 12.5 L22 19 M13.5 12.5 L11.5 8.5 M19.5 12.5 L15 19 M15 19 L15 11" stroke="${c}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`;
    }
    if (l.key === "access") return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true"><rect x="6" y="8" width="18" height="14" rx="4" fill="#7b5cc4" fill-opacity=".18" stroke="#7b5cc4" stroke-width="1.4" stroke-dasharray="3 2"/></svg>`;
    if (l.key === "live") return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true"><circle cx="15" cy="15" r="9" fill="${P.frequent}" opacity=".18"/><path d="M15 7.5 L20.5 19.5 L15 16.8 L9.5 19.5 Z" fill="${P.frequent}" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
    if (l.key === "stops") return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true">${tube(P.frequent, 4, 15, "glass")}<circle cx="11" cy="15" r="3.2" fill="#fff" stroke="#8e8e93" stroke-width="1.5"/><circle cx="20" cy="15" r="3.2" fill="#fff" stroke="#8e8e93" stroke-width="1.5"/></svg>`;
    if (l.key === "pois") { // two of the map's own place markers: a park behind a museum
      const pin = (cx, cy, kind) => `<circle cx="${cx}" cy="${cy}" r="8.4" fill="${poiColor(kind)}" stroke="${theme === "dark" ? "#1c1c1e" : "#fff"}" stroke-width="1.4"/>`
        + `<g transform="translate(${cx - 5.3} ${cy - 5.3})" style="color:#fff">${poiIconSVG(kind, 10.6)}</g>`;
      return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true">${pin(10.5, 11.5, "park")}${pin(19.5, 18.5, "museum")}</svg>`;
    }
    return `<svg class="swatch-svg" viewBox="0 0 30 30" aria-hidden="true"></svg>`;
  }

  const fmtH = (h) => { const hh = h % 24; return `${hh % 12 || 12}${hh < 12 ? "a" : "p"}`; };
  function getPugetSoundNow() {
    try {
      const d = new Date();
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles",
        weekday: "short",
        hour: "numeric",
        minute: "numeric",
        hourCycle: "h23"
      }).formatToParts(d);
      const getP = (type) => parts.find((p) => p.type === type)?.value;
      const weekdayStr = getP("weekday");
      const hour = parseInt(getP("hour") || "0", 10);
      const minute = parseInt(getP("minute") || "0", 10);
      const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const dayOfWeek = dayMap[weekdayStr] ?? d.getDay();
      const decHour = hour + minute / 60;
      return { dayOfWeek, decHour, hour, minute };
    } catch {
      const d = new Date();
      return { dayOfWeek: d.getDay(), decHour: d.getHours() + d.getMinutes() / 60, hour: d.getHours(), minute: d.getMinutes() };
    }
  }

  function getCurrentSchedSlot() {
    const { dayOfWeek, decHour } = getPugetSoundNow();
    let d = dayOfWeek;
    let period = "mid";
    if (decHour < 3) {
      d = (d + 6) % 7;
      period = "late";
    } else if (decHour >= 3 && decHour < 6) {
      period = "early";
    } else if (decHour >= 6 && decHour < 9) {
      period = "am";
    } else if (decHour >= 9 && decHour < 15) {
      period = "mid";
    } else if (decHour >= 15 && decHour < 18) {
      period = "pm";
    } else if (decHour >= 18 && decHour < 22) {
      period = "eve";
    } else {
      period = "late";
    }
    const dayKey = d === 0 ? "sunday" : d === 6 ? "saturday" : "weekday";
    return { dayKey, period, decHour };
  }

  // this route's trips on the service day it is now (from the timetable), and the trips from the day
  // before that are still running after midnight; null until the timetable has loaded
  function routeTripsToday(r, now = pacificNow()) {
    if (!SCHED || !r) return null;
    const ri = ROUTES.findIndex((x) => x.id === r.id);
    if (ri < 0) return null;
    const mine = ([pi]) => SCHED.patterns[pi] && SCHED.patterns[pi].r === ri;
    const v = SCHED.special && SCHED.special[now.ymd];
    const variant = v !== undefined && SCHED.variants ? SCHED.variants[v] : null;
    const y = +now.ymd.slice(0, 4), m = +now.ymd.slice(4, 6) - 1, d = +now.ymd.slice(6);
    const wd = new Date(Date.UTC(y, m, d)).getUTCDay();
    const baseDow = wd === 0 ? "sunday" : wd === 6 ? "saturday" : "weekday";
    const baseDiffers = !!(variant && variant.base !== baseDow);
    const routeSpecial = !!(variant && (baseDiffers
      || variant.drop.includes(ri)
      || variant.add.some(([pi]) => SCHED.patterns[pi] && SCHED.patterns[pi].r === ri)));
    return {
      ri,
      ymd: now.ymd,
      baseDow,
      special: routeSpecial,
      baseDiffers,
      trips: routeDayTrips(r, now.day),
      // the evening before's trips still to end; a night bus among them may not have left yet
      running: (SCHED.days[now.prev] || []).filter((t) => mine(t) && t[1] + t[2] - now.prevSpan > now.secs),
      onRoad: (SCHED.days[now.prev] || []).some((t) => mine(t) && t[1] - now.prevSpan <= now.secs && t[1] + t[2] - now.prevSpan > now.secs),
    };
  }

  function nextServiceNotice(r, today) {
    const ri = today.ri;
    const y0 = +today.ymd.slice(0, 4), m0 = +today.ymd.slice(4, 6) - 1, d0 = +today.ymd.slice(6);
    const todayDate = new Date(Date.UTC(y0, m0, d0));
    const isWeekend = todayDate.getUTCDay() === 0 || todayDate.getUTCDay() === 6;
    let nextDate = null;
    for (let off = 1; off <= 90; off++) {
      const dt = new Date(todayDate.getTime() + off * 86400000);
      const ymd = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, "0")}${String(dt.getUTCDate()).padStart(2, "0")}`;
      const wd = dt.getUTCDay();
      const wk = wd === 0 ? "sunday" : wd === 6 ? "saturday" : "weekday";
      const dk = schedDayKey(ymd, wk);
      if ((SCHED.days[dk] || []).some(([pi]) => SCHED.patterns[pi] && SCHED.patterns[pi].r === ri)) {
        nextDate = dt;
        break;
      }
    }
    if (!nextDate) return "No trips scheduled in the current timetable window.";
    const fmt = nextDate.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
    if (isWeekend && !r.sched?.saturday && !r.sched?.sunday && nextDate.getUTCDay() === 1) {
      return `Weekend service paused — resumes ${fmt}`;
    }
    if (today.baseDiffers) return `Holiday schedule today · Next service: ${fmt}`;
    return `Next service: ${fmt}`;
  }

  function sameServiceTrips(a, b) {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    const keys = (trips) => trips.map((t) => t.join("/")).sort();
    const other = keys(b);
    return keys(a).every((t, i) => t === other[i]);
  }

  // 3 to 6 AM: whether the day's first trip has left, is close, or is hours away
  function earlyStatus(first, decHour) {
    const m = /^(\d+):(\d+) ([AP])M$/.exec(first);
    const at = m ? (+m[1] % 12) + (m[3] === "P" ? 12 : 0) + +m[2] / 60 : 24;
    const hours = "Early morning hours (3a–6a).";
    if (at >= 3 && at <= decHour) return { title: `Running since ${first}`, detail: `${hours} The first departure of the day was at ${first}.`, active: true };
    return { title: at - decHour <= 1 && at > decHour ? `Service begins soon at ${first}` : `Service begins at ${first}`, detail: `${hours} First departure of the day is at ${first}.`, active: at - decHour <= 1 && at > decHour };
  }

  function scheduleTable(r) {
    const over = timetableOver(r);
    if (over) return `<p class="hint">${esc(noTimetableText(over))}. The line stays on the map until ${esc(r.agency)} publishes its next timetable.</p>`;
    if (!r.sched) return `<p class="hint">No published schedule table available for this route.</p>`;
    const curSlot = getCurrentSchedSlot();
    const days = [["weekday", "Weekday"], ["saturday", "Sat"], ["sunday", "Sun"]];

    const curSchedDay = r.sched[curSlot.dayKey];
    let statusTitle = "";
    let statusDetail = "";
    let isServiceActive = false;

    const curPeriodMeta = (META.periods || []).find(([k]) => k === curSlot.period);
    const curPeriodLabel = curPeriodMeta ? curPeriodMeta[1] : (curSlot.period === "early" ? "Early morning" : "Current schedule");
    const curPeriodHours = curPeriodMeta ? `${fmtH(curPeriodMeta[2])}–${fmtH(curPeriodMeta[3])}` : "";

    if (!curSchedDay) {
      statusTitle = "No service today";
      statusDetail = `This route does not operate on ${curSlot.dayKey === "sunday" ? "Sundays" : curSlot.dayKey === "saturday" ? "Saturdays" : "weekdays"}.`;
    } else if (curSlot.period === "early") {
      if (curSchedDay.first) {
        const s = earlyStatus(curSchedDay.first, curSlot.decHour);
        statusTitle = s.title;
        statusDetail = s.detail;
        isServiceActive = s.active;
      } else {
        statusTitle = "No service during early morning hours";
        statusDetail = "Service resumes later today.";
      }
    } else {
      const waitMin = curSchedDay[curSlot.period];
      const numTrips = curSchedDay[curSlot.period + "_n"];
      if (waitMin && numTrips > 2) {
        isServiceActive = true;
        statusTitle = `Running every ${waitMin} min right now`;
        statusDetail = `${curPeriodLabel} (${curPeriodHours}) · Typical wait in busier direction`;
      } else if (numTrips && numTrips > 0) {
        isServiceActive = true;
        statusTitle = `${numTrips} scheduled trip${numTrips > 1 ? "s" : ""} in this period`;
        statusDetail = `${curPeriodLabel} (${curPeriodHours}) · Limited scheduled departures`;
      } else {
        statusTitle = "No service right now";
        if (curSchedDay.first && curSchedDay.last) {
          statusDetail = `Operates today from ${curSchedDay.first} to ${curSchedDay.last}.`;
        } else {
          statusDetail = `No departures scheduled during ${curPeriodLabel.toLowerCase()} (${curPeriodHours}).`;
        }
      }
    }

    // The table above is the typical weekday, Saturday or Sunday. What runs today can differ (a holiday
    // timetable, a service change), and the timetable knows: say what today's trips are.
    const at = pacificNow(), today = routeTripsToday(r, at);
    const todayMatches = today && sameServiceTrips(today.trips, routeDayTrips(r, today.baseDow));
    const markToday = todayMatches && (curSlot.decHour >= 3
      || sameServiceTrips(routeDayTrips(r, at.prev), routeDayTrips(r, curSlot.dayKey)));
    if (today && !today.trips.length && !today.running.length) {
      isServiceActive = false;
      statusTitle = "No service today";
      statusDetail = nextServiceNotice(r, today);
    } else if (today && today.special && !todayMatches) {
      const meta = curPeriodMeta;
      const n = meta ? today.trips.filter(([, s0]) => s0 >= meta[2] * 3600 && s0 < meta[3] * 3600).length : 0;
      isServiceActive = n > 0 || today.onRoad;
      statusTitle = n > 0 ? `${n} scheduled trip${n > 1 ? "s" : ""} in this period` : today.onRoad ? "A trip is running now" : "No service right now";
      statusDetail = `${curPeriodLabel}${curPeriodHours ? ` (${curPeriodHours})` : ""} · Today runs a holiday or special timetable`;
    }

    const statusBanner = `<div class="sched-now-status${isServiceActive ? " active" : " off"}">
      <div class="sched-now-status-head">
        <span class="sched-now-dot-live"></span>
        <span class="sched-now-status-title">${esc(statusTitle)}</span>
      </div>
      <div class="sched-now-status-sub">${esc(statusDetail)}</div>
    </div>`;

    const cell = (d, k) => {
      const s = r.sched[d];
      const isNow = markToday && d === curSlot.dayKey && k === curSlot.period;
      if (!s) {
        if (isNow) {
          return `<td class="none sched-cell-now"><div class="sched-now-box"><span class="sched-now-tag"><span class="sched-now-pulse-dot"></span>NOW</span><span class="sched-now-val">—</span></div></td>`;
        }
        return `<td class="none">—</td>`;
      }
      const n = s[k + "_n"];
      if (!n) {
        if (isNow) {
          return `<td class="none sched-cell-now"><div class="sched-now-box"><span class="sched-now-tag"><span class="sched-now-pulse-dot"></span>NOW</span><span class="sched-now-val">—</span></div></td>`;
        }
        return `<td class="none">—</td>`;
      }
      const isGood = s[k] <= 15;
      if (n <= 2) {
        const text = `${n} trip${n > 1 ? "s" : ""}`;
        if (isNow) {
          return `<td class="sched-cell-now"><div class="sched-now-box"><span class="sched-now-tag"><span class="sched-now-pulse-dot"></span>NOW</span><span class="sched-now-val">${esc(text)}</span></div></td>`;
        }
        return `<td>${esc(text)}</td>`;
      }
      const text = `${s[k]} min`;
      if (isNow) {
        return `<td class="${isGood ? "good " : ""}sched-cell-now"><div class="sched-now-box${isGood ? " good" : ""}"><span class="sched-now-tag"><span class="sched-now-pulse-dot"></span>NOW</span><span class="sched-now-val">${esc(text)}</span></div></td>`;
      }
      return `<td class="${isGood ? "good" : ""}">${esc(text)}</td>`;
    };

    const rows = META.periods.map(([k, label, h0, h1]) => {
      const isNowRow = (k === curSlot.period);
      return `<tr><th scope="row" class="${isNowRow ? "sched-row-now" : ""}">${isNowRow ? '<span class="sched-row-live-dot" aria-hidden="true"></span>' : ""}${esc(label)}<small>${fmtH(h0)}–${fmtH(h1)}</small></th>${days.map(([d]) => cell(d, k)).join("")}</tr>`;
    }).join("");

    const span = days.map(([d]) => {
      const s = r.sched[d];
      if (!s) return `<td class="none">No service</td>`;
      const sample = SCHED?.dates?.[d];
      const sampleAt = sample ? pacificAt(new Date(Date.UTC(+sample.slice(0, 4), +sample.slice(4, 6) - 1, +sample.slice(6), 20))) : null;
      const { allNight, windows } = serviceHours(r, { ...sampleAt, day: d });
      if (allNight) return `<td>24 hours</td>`;
      // (a line may break after the dash, never inside a time)
      if (windows.length) return `<td class="sched-windows">${windows.map((t) => `<span>${esc(capFirst(t)).replace(/ (AM|PM|–)/g, "\u00a0$1")}</span>`).join("")}</td>`;
      return `<td>${s.first.replace(" ", " ")}<br>${s.last.replace(" ", " ")}</td>`;
    }).join("");

    const theadCols = days.map(([d, l]) => {
      const isToday = markToday && d === curSlot.dayKey;
      return `<th scope="col" class="${isToday ? "sched-col-today" : ""}">${l}${isToday ? ' <span class="sched-today-pill">Today</span>' : ""}</th>`;
    }).join("");

    return `${statusBanner}<div class="group table-group" tabindex="0" role="region" aria-label="Timetable"><table class="sched"><thead><tr><th><span class="vh">Stop</span></th>${theadCols}</tr></thead>
      <tbody>${rows}<tr><th scope="row">First / last</th>${span}</tr></tbody></table></div>`;
  }
  const dayLabel = () => {
    const d = META.days;
    const f = (s) => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6)).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `Wed ${f(d.weekday)}, Sat ${f(d.saturday)} and Sun ${f(d.sunday)}, ${d.weekday.slice(0, 4)}`;
  };
  const backBtn = "";

  const PARK_AND_RIDES = [
    { name: "Northgate Station Garage & P&R", stalls: 1497, bikes: "BikeLink on-demand lockers & cages", agency: "Sound Transit / Metro", lon: -122.3278, lat: 47.7027, transit: "1 Line Light Rail, Route 40, 67, 320, 345, 348" },
    { name: "Lynnwood City Center Station Garage", stalls: 1670, bikes: "BikeLink secure lockers & bike cage", agency: "Sound Transit", lon: -122.2963, lat: 47.8152, transit: "1 Line Light Rail, Swift Orange, Swift Blue, CT 201/202" },
    { name: "Mountlake Terrace Transit Center", stalls: 890, bikes: "BikeLink lockers & racks", agency: "Sound Transit", lon: -122.3135, lat: 47.7885, transit: "1 Line Light Rail, CT 112, 119, 130" },
    { name: "Shoreline North / 185th Station Garage", stalls: 500, bikes: "Secure bike room & lockers", agency: "Sound Transit", lon: -122.3292, lat: 47.7634, transit: "1 Line Light Rail, Route 333, 348" },
    { name: "Shoreline South / 148th Station Garage", stalls: 500, bikes: "Secure bike room & lockers", agency: "Sound Transit", lon: -122.3299, lat: 47.7365, transit: "1 Line Light Rail, Route 333, 345, 348" },
    { name: "Eastgate Park & Ride", stalls: 1614, bikes: "BikeLink lockers & bike shelter", agency: "King County Metro", lon: -122.1456, lat: 47.5768, transit: "Route 212, 218, 226, 240, 241, 245" },
    { name: "South Kirkland Park & Ride", stalls: 830, bikes: "BikeLink lockers & storage", agency: "King County Metro", lon: -122.1932, lat: 47.6439, transit: "Route 249, 250, 255" },
    { name: "Mercer Island Park & Ride", stalls: 447, bikes: "BikeLink lockers", agency: "Sound Transit / Metro", lon: -122.2331, lat: 47.5878, transit: "2 Line Light Rail, Route 204, 216" },
    { name: "Overlake Transit Center", stalls: 320, bikes: "BikeLink lockers", agency: "Sound Transit", lon: -122.1385, lat: 47.6447, transit: "2 Line Light Rail, RapidRide B Line, Route 225, 245, 250, 545" },
    { name: "South Bellevue Station Garage", stalls: 1500, bikes: "BikeLink lockers & bike room", agency: "Sound Transit", lon: -122.1882, lat: 47.5898, transit: "2 Line Light Rail, Route 241, 249" },
    { name: "Redmond Technology Station Garage", stalls: 300, bikes: "BikeLink lockers", agency: "Sound Transit", lon: -122.1287, lat: 47.6416, transit: "2 Line Light Rail, RapidRide B Line, Route 245, 249, 542, 545" },
    { name: "Angle Lake Station Garage", stalls: 1120, bikes: "Secure bike lockers & racks", agency: "Sound Transit", lon: -122.2985, lat: 47.4441, transit: "1 Line Light Rail, RapidRide A Line" },
    { name: "Federal Way Transit Center", stalls: 1190, bikes: "BikeLink lockers", agency: "Sound Transit", lon: -122.3082, lat: 47.3175, transit: "RapidRide A Line, ST 574, 577, 578, PT 402, 500" },
    { name: "Tukwila International Blvd Station", stalls: 600, bikes: "BikeLink lockers", agency: "Sound Transit", lon: -122.2858, lat: 47.4636, transit: "1 Line Light Rail, RapidRide F Line, Route 124, 128" },
    { name: "Kent Station Garage", stalls: 996, bikes: "BikeLink lockers", agency: "Sound Transit", lon: -122.2335, lat: 47.3838, transit: "Sounder S Line, RapidRide I Line, Route 150, 160, 161, 168" },
    { name: "Auburn Station Garage", stalls: 633, bikes: "BikeLink lockers", agency: "Sound Transit", lon: -122.2285, lat: 47.3075, transit: "Sounder S Line, ST 578, Route 180, 181, 184" },
    { name: "Sumner Station Park & Ride", stalls: 602, bikes: "Bike lockers & racks", agency: "Sound Transit", lon: -122.2415, lat: 47.2036, transit: "Sounder S Line, PT 496, ST 596" },
    { name: "Puyallup Station Garage", stalls: 1065, bikes: "Bike lockers & racks", agency: "Sound Transit", lon: -122.2965, lat: 47.1908, transit: "Sounder S Line, PT 400, 402, 409, 425" },
    { name: "Tacoma Dome Station Garage", stalls: 2283, bikes: "BikeLink lockers & bike room", agency: "Pierce Transit / Sound Transit", lon: -122.4225, lat: 47.2405, transit: "Sounder S Line, T Line Light Rail, Amtrak Cascades, ST 574, 590, 594" },
    { name: "Kenmore Park & Ride", stalls: 603, bikes: "Bike lockers & racks", agency: "King County Metro", lon: -122.2474, lat: 47.7562, transit: "522 Express" },
    { name: "Bothell Park & Ride", stalls: 220, bikes: "Bike lockers", agency: "King County Metro", lon: -122.2081, lat: 47.7592, transit: "Route 238, 522 Express" },
    { name: "Kingsgate Park & Ride", stalls: 502, bikes: "Bike lockers", agency: "King County Metro", lon: -122.1793, lat: 47.7121, transit: "Route 239, 252, 257, 930" }
  ];

  function hubRoutesSummary(lon, lat, fallback, keepNamedRail = false) {
    if (!STOPS || !RBY) return fallback;
    const nearby = [
      ...(STOPS.stations || []).filter((s) => !s.ext && distMeters(lat, lon, s.lat, s.lon) <= 500),
      ...(STOPS.stops || []).filter((s) => !s.ext && distMeters(lat, lon, s.lat, s.lon) <= 350),
    ];
    const seen = new Set(), routes = [];
    for (const st of nearby) {
      for (const rid of st.routes || []) {
        if (seen.has(rid)) continue;
        const r = RBY[rid];
        if (!r || LINEIDX[rid] == null) continue;
        seen.add(rid);
        routes.push(r);
      }
    }
    if (!routes.length) return fallback;
    // A garage can serve a station whose map point is beyond the search radius.
    if (keepNamedRail) {
      const named = fallback.split(/,| & /).map((s) => s.trim().replace(/ Light Rail$/, ""));
      for (const r of ROUTES) {
        if (!seen.has(r.id) && LINEIDX[r.id] != null && isRailRoute(r) && named.includes(routeTitle(r))) routes.push(r);
      }
    }
    routes.sort(tagOrder);
    const link = routes.filter((r) => r.cat === "link").map((r) => `${r.label} Line`);
    const rail = routes.filter((r) => r.cat === "sounder" || r.cat === "amtrak").map((r) => shortLabel(r));
    const ferry = routes.filter((r) => r.cat === "ferry" || r.cat === "watertaxi").map((r) => routeTitle(r));
    const spec = routes.filter((r) => r.cat === "monorail" || r.cat === "streetcar").map((r) => routeTitle(r));
    const brt = routes.filter((r) => r.cat === "rapidride" || r.cat === "swift").map((r) => (r.cat === "swift" ? shortLabel(r) : `RapidRide ${r.label}`));
    const bus = routes.filter((r) => !["link", "sounder", "amtrak", "ferry", "watertaxi", "monorail", "streetcar", "rapidride", "swift"].includes(r.cat)).map((r) => r.label);
    const parts = [];
    if (link.length) parts.push(`${[...new Set(link)].join(" & ")} Light Rail`);
    if (rail.length) parts.push([...new Set(rail)].join(", "));
    if (spec.length) parts.push([...new Set(spec)].join(", "));
    if (ferry.length) parts.push([...new Set(ferry)].slice(0, 3).join(", "));
    if (brt.length) parts.push([...new Set(brt)].join(", "));
    if (bus.length) {
      const uniq = [...new Set(bus)];
      const shown = uniq.slice(0, 8);
      parts.push(`Route${shown.length === 1 ? "" : "s"} ${shown.join(", ")}${uniq.length > 8 ? ` (+${uniq.length - 8} more)` : ""}`);
    }
    return parts.join(", ") || fallback;
  }

  function refreshDynamicHubTransit() {
    for (const d of KEY_DESTINATIONS) d.transit = hubRoutesSummary(d.coords[0], d.coords[1], d.transit);
    for (const pr of PARK_AND_RIDES) pr.transit = hubRoutesSummary(pr.lon, pr.lat, pr.transit, true);
  }

  const STEEP_HILLS = [
    {
      id: "hill-counterbalance",
      name: "Queen Anne Counterbalance (14% - 18.5% Grade)",
      short: "Counterbalance",
      grade: "14% - 18.5%",
      lon: -122.3564,
      lat: 47.6258,
      location: "Queen Anne Ave N between W Roy St and W Galer St",
      routes: ["2", "13", "29"],
      snowBypass: "Route 2 & 13 bypass Queen Anne Counterbalance via 1st Ave N or 6th Ave W during winter storms.",
      desc: "One of Seattle's steepest transit street corridors, historically operated with an underground cable counterbalance streetcar from 1898 to 1940. Electric trolleybuses use regenerative electric braking to negotiate this hill."
    },
    {
      id: "hill-james",
      name: "James Street Hill (16% Grade)",
      short: "James St Hill",
      grade: "16%",
      lon: -122.3275,
      lat: 47.6045,
      location: "James St between 3rd Ave and 9th Ave (First Hill)",
      routes: ["3", "4"],
      snowBypass: "Route 3 & 4 divert via Yesler Way / Boren Ave during adverse snow weather.",
      desc: "Steep ascent connecting Downtown Seattle and Pioneer Square with First Hill hospitals (Harborview Medical Center). One of the first transit street segments diverted when icy road conditions occur."
    },
    {
      id: "hill-madison",
      name: "Madison Street Corridor (12% - 14% Grade)",
      short: "Madison Incline",
      grade: "12% - 14%",
      lon: -122.3282,
      lat: 47.6095,
      location: "Madison St between 1st Ave and 8th Ave",
      routes: ["G-Line", "G", "12"],
      snowBypass: "RapidRide G Line operates high-traction 60-ft hybrid electric buses. Heavy snow advisory may restrict operation.",
      desc: "Historic cable car corridor connecting Elliott Bay to First Hill and Capitol Hill. Today traversed by the RapidRide G Line with center-running transit priority and median stations."
    },
    {
      id: "hill-denny",
      name: "Denny Way Hill (10% - 12% Grade)",
      short: "Denny Way Hill",
      grade: "10% - 12%",
      lon: -122.3385,
      lat: 47.6186,
      location: "Denny Way between Broad St and Fairview / Bellevue Ave",
      routes: ["8"],
      snowBypass: "Route 8 frequently faces delays and winter diversions at the Denny / Fairview bottleneck.",
      desc: "Traversed by Metro Route 8 ('The L8') across the Denny Regrade edge between Belltown, South Lake Union, and Capitol Hill."
    },
    {
      id: "hill-yesler",
      name: "Yesler Way (11% Grade)",
      short: "Yesler Way",
      grade: "11%",
      lon: -122.3235,
      lat: 47.6018,
      location: "Yesler Way between 3rd Ave and 8th Ave (First Hill / ID)",
      routes: ["27"],
      snowBypass: "Treated as primary winter arterial serving Harborview Hospital and Central District.",
      desc: "Site of Seattle's first cable car line (1888) connecting Pioneer Square to Lake Washington."
    }
  ];

  const THROUGH_ROUTES = [
    {
      ids: ["metro-1", "metro-14"],
      shorts: ["1", "14"],
      time: "all-day",
      desc: "Stay on board through Downtown Seattle to travel between Kinnear (Queen Anne) and Mount Baker. No transfer or extra fare required.",
    },
    {
      ids: ["metro-2", "metro-13"],
      shorts: ["2", "13"],
      time: "all-day",
      desc: "Buses from West Queen Anne (Route 2) and Seattle Pacific (Route 13) continue through Downtown Seattle to Madrona Park as Route 2.",
    },
    {
      ids: ["metro-5", "metro-21"],
      shorts: ["5", "21"],
      time: "all-day",
      desc: "Stay on board through Downtown Seattle to travel between Shoreline CC / Greenwood and Westwood Village / Arbor Heights without transferring.",
    },
    {
      ids: ["metro-24", "metro-33", "metro-124"],
      shorts: ["24", "33", "124"],
      time: "all-day",
      desc: "Buses from West Magnolia (Route 24) and Discovery Park (Route 33) continue through Downtown Seattle to Tukwila International Blvd Station as Route 124.",
    },
    {
      ids: ["metro-28", "metro-131", "metro-132"],
      shorts: ["28", "131", "132"],
      time: "all-day",
      desc: "Buses from Whittier Heights and Fremont (Route 28) continue through Downtown Seattle to Georgetown, South Park, and Burien as Routes 131 and 132.",
    },
    {
      ids: ["metro-33", "metro-27"],
      shorts: ["33", "27"],
      time: "Early morning and weekends",
      desc: "During early morning hours and weekends, Route 33 (Discovery Park) continues through Downtown Seattle as Route 27 to Colman Park / Leschi.",
    },
  ];

  function getThroughRouteInfo(r) {
    if (!r) return null;
    const isMetro = r.agencyShort === "Metro" || r.agency === "Metro" || r.agency === "King County Metro" || (r.id && r.id.startsWith("metro-"));
    if (!isMetro) return null;
    const tr = THROUGH_ROUTES.find((t) => t.ids.includes(r.id) || t.shorts.includes(r.short));
    if (!tr) return null;
    let partnerIds = [];
    if (r.short === "1") partnerIds = ["metro-14"];
    else if (r.short === "14") partnerIds = ["metro-1"];
    else if (r.short === "2") partnerIds = ["metro-13"];
    else if (r.short === "13") partnerIds = ["metro-2"];
    else if (r.short === "5") partnerIds = ["metro-21"];
    else if (r.short === "21") partnerIds = ["metro-5"];
    else if (r.short === "24") partnerIds = ["metro-124"];
    else if (r.short === "33") partnerIds = ["metro-124", "metro-27"];
    else if (r.short === "124") partnerIds = ["metro-24", "metro-33"];
    else if (r.short === "28") partnerIds = ["metro-131", "metro-132"];
    else if (r.short === "131" || r.short === "132") partnerIds = ["metro-28"];
    else if (r.short === "27") partnerIds = ["metro-33"];
    else partnerIds = tr.ids.filter((id) => id !== r.id);
    const partners = partnerIds.map((id) => RBY[id]).filter(Boolean);
    return { ...tr, partners };
  }

  function isThroughRoutedPair(r1, r2) {
    if (!r1 || !r2) return false;
    const info = getThroughRouteInfo(r1);
    return !!(info && r1.id !== r2.id && info.partners.some((p) => p.id === r2.id && (p.agency || "") === (r2.agency || "")));
  }

  function routeScheduleHTML(r) {
    const at = pacificNow(), w = depTimeSummary(r, at);
    const trips = routeDayTrips(r, at.day);
    const freq = routeCardFrequency(w, trips, true);
    const { allNight, windows } = serviceHours(r, at);
    const span = (!w?.active || !w.first) ? "—" : allNight ? "24 hours" : windows.length ? hoursText(windows)
      : `${w.first.replace(" ", " ")} – ${w.last.replace(" ", " ")}`;
    const tileFreqLabel = w ? `${w.dayName} frequency` : "Frequency";
    const tileHoursLabel = w ? `${w.dayName} hours` : "Service hours";
    return `<summary>Service pattern and timetable</summary>
      ${w?.ended ? "" : `<div class="tiles">
        <div class="tile"><span class="k">${esc(tileFreqLabel)}</span><span class="v">${freq}</span></div>
        <div class="tile"><span class="k">${esc(tileHoursLabel)}</span><span class="v sm">${esc(span)}</span></div>
      </div>`}
      ${scheduleTable(r)}
      ${w?.ended ? "" : `<p class="foot">Typical wait in the busier direction, from the published schedule for ${esc(dayLabel())}.</p>`}`;
  }

  function showRoute(r) {
    const pats = (r.patterns || []).filter((p) => p.stops && p.stops.length);
    const color = keyColor(dkey(r));
    const fav = isFav("route", r.id);
    const steepHill = STEEP_HILLS.find((h) => h.routes.includes(r.short) || h.routes.includes(r.label) || h.routes.includes(r.id) || (r.short === "G" && h.id === "hill-madison"));
    const showHillNotice = steepHill && (specialFilter === "snow" || enabled.has("trails"));
    const isSnow = specialFilter === "snow";
    const hillNotice = showHillNotice ? `<div class="hill-note"><span class="hill-icon">${poiIconSVG(isSnow ? "snow" : "bike", 16)}</span><span><strong>${isSnow ? "Winter snow bypass" : "Steep incline corridor"} (${steepHill.grade}):</strong> ${esc(isSnow ? steepHill.snowBypass : `Traverses ${steepHill.location}. ${steepHill.snowBypass}`)}</span></div>` : "";
    const snowBanner = specialFilter === "snow" ? `<div class="snow-banner"><span class="snow-icon">${poiIconSVG(isSnowRoute(r) ? "snow" : "alert", 16)}</span><span>${isSnowRoute(r) ? "<strong>Active winter snow route:</strong> Operates on plowed arterials during winter storms. Avoids steep hills and non-essential branches." : "<strong>Suspended during snow emergencies:</strong> This route is not part of the Emergency Snow Network and pauses during severe winter conditions."}</span></div>` : "";
    const trInfo = getThroughRouteInfo(r);
    const throughRouteHTML = trInfo && trInfo.partners.length ? `
      <div class="through-route-card">
        <div class="tr-badge-row">
          <div class="tr-header-left">
            <span class="tr-icon">${poiIconSVG("transfer", 17)}</span>
            <span class="tr-title">Stay on board</span>
          </div>
          <span class="tr-time-tag">${esc(trInfo.time === "all-day" ? "All day" : trInfo.time)}</span>
        </div>
        <div class="tr-continuation">
          <span class="tr-from">${badgeHTML(r)}</span>
          <span class="tr-arrow" aria-hidden="true">➔</span>
          <div class="tr-targets">
            ${trInfo.partners.map((p) => `<button type="button" class="tr-partner-btn press" data-tr-route="${esc(p.id)}">${badgeHTML(p)} <span>${esc(routeTitle(p))}</span></button>`).join("")}
          </div>
        </div>
        <p class="tr-desc">${esc(trInfo.desc)}</p>
      </div>` : "";
    const isSusp = isRouteSuspended(r);
    const suspBanner = isSusp ? `<div class="route-susp-banner"><span class="susp-icon">${poiIconSVG("alert", 16)}</span><span><strong>Route temporarily suspended:</strong> Trips on this route are currently not operating due to an active service disruption or seasonal suspension.</span></div>` : "";
    const initialHead = (pats[0]?.headsign || r.name || "").replace(/^to\s+/i, "");
    let html = `${suspBanner}
      <div class="hero">${badgeHTML(r, "xl")}<div><h2>${esc(routeTitle(r))}${initialHead ? ` · To ${esc(initialHead)}` : ""}</h2><p>${esc(r.name)}</p><div class="hero-agency">${esc(r.agency)}${CAT_NAME[r.cat] ? ` · ${esc(CAT_NAME[r.cat])}` : ""}</div></div></div>
      <div class="card-actions">
        <button type="button" class="action-btn fav-btn press${fav ? " is-fav" : ""}" id="routeFavBtn" data-fav-route="${esc(r.id)}" aria-label="${fav ? "Remove from saved" : "Save route"}">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          <span>${fav ? "Saved" : "Save"}</span>
        </button>
        <button type="button" class="action-btn share-btn press" id="routeShareBtn" aria-label="Share route link">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
          <span>Share</span>
        </button>
      </div>
      <div id="routeSnow">${snowRouteHTML(r)}</div>
      ${onSnowRouting(r) ? "" : snowBanner}
      ${routeBadgesHTML(r)}
      ${throughRouteHTML}
      <div id="routeAlerts"></div>
      <div id="routeDepsCardSlot"></div>
      ${r.id.startsWith("wsf-") ? showFerryInfo([...new Set(pats.flatMap((p) => p.stops).filter((id) => /^wsf-\d+$/.test(id)).map((id) => +id.slice(4)))]) : ""}
      <details class="route-schedule-details">${routeScheduleHTML(r)}</details>
      ${hillNotice}`;
    if (pats.length) {
      html += `<h3 class="section">Stops</h3><div class="segmented" role="tablist" aria-label="Direction">${pats.map((p, i) =>
        `<button role="tab" type="button" id="dirTab-${i}" aria-controls="stoplistPanel" aria-selected="${i === 0}" data-i="${i}">To ${esc((p.headsign || "terminal").replace(/^to\s+/i, ""))}</button>`).join("")}<span class="seg-thumb" aria-hidden="true"></span></div>
        <div role="tabpanel" id="stoplistPanel" aria-labelledby="dirTab-0"><ol class="group stoplist" id="stoplist" style="--line-c:${color};--line-fg:${lum(color) > 0.206 ? "#1d1d1f" : "#ffffff"}"></ol></div>`;
    }
    if (/^https?:\/\//i.test(r.url || "")) html += `<a class="link-out press" href="${esc(r.url)}" target="_blank" rel="noopener">Official schedule and alerts${poiIconSVG("external", 12)}</a>`;
    setView(html);
    setPanelShell("route", `${routeTitle(r)}${initialHead ? ` · To ${initialHead}` : ""}`, () => {
      if (corridorRoutes.length) { showCorridor(null); return; }
      if (appPushes > 0 && window.history.state?.hash) history.back();
      else clearSelection({ push: false });
    });
    const vo = viewOpts();
    $("#routeFavBtn")?.addEventListener("click", () => {
      const isNow = toggleFav("route", r.id);
      const b = $("#routeFavBtn");
      if (b) {
        b.classList.toggle("is-fav", isNow);
        b.querySelector("span").textContent = isNow ? "Saved" : "Save";
        b.setAttribute("aria-label", isNow ? "Remove from saved" : "Save route");
      }
    }, vo);
    $("#routeShareBtn")?.addEventListener("click", () => {
      shareTarget({
        title: `${routeTitle(r)} · ${r.name}`,
        text: `Puget Sound Transit Map: ${routeTitle(r)}`,
        url: `${location.origin}${location.pathname}#route-${r.id}`
      });
    }, vo);
    // a departure row: show that bus (where it is and its trip), or say why it can't be shown yet
    document.getElementById("routeDepsCardSlot")?.addEventListener("click", (e) => {
      const b = e.target.closest(".rd-dep-row");
      if (b) showDepartureBus(b.dataset.route, b.dataset.vid, +b.dataset.t || 0);
    }, vo);
    $("#routeViewDepsBtn")?.addEventListener("click", () => {
      const card = document.getElementById("routeDepsCard");
      if (card) {
        card.scrollIntoView({ behavior: "smooth", block: "center" });
        card.classList.remove("deps-pulse");
        void card.offsetWidth;
        card.classList.add("deps-pulse");
      }
    }, vo);
    body().querySelectorAll(".through-route-card [data-tr-route]").forEach((b) => {
      const p = RBY[b.dataset.trRoute];
      if (!p) return;
      const highlightPartner = () => {
        setNetDim(0.18);
        focusRoutes([p], false, { glow: true, widthScale: 1.85 });
      };
      const restoreRouteFocus = () => {
        if (selected && selected.type === "route") {
          setNetDim(0.38);
          focusOff();
        } else {
          setNetDim(1);
          focusOff();
        }
      };
      b.addEventListener("mouseenter", highlightPartner, vo);
      b.addEventListener("mouseleave", restoreRouteFocus, vo);
      b.addEventListener("focus", highlightPartner, vo);
      b.addEventListener("blur", restoreRouteFocus, vo);
      b.addEventListener("click", () => {
        selectRoute(p.id, { fit: true });
      }, vo);
    });

    activeRouteObj = r;
    activeRoutePatIdx = 0;
    const pickDefaultRouteStop = (patIdx) => {
      const pat = pats[patIdx];
      if (!pat || !pat.stops || !pat.stops.length) return null;
      if (userCoords) {
        let best = null, minD = Infinity;
        for (const sid of pat.stops) {
          const s = stopIndex[sid];
          if (!s) continue;
          const d = distMeters(userCoords.lat, userCoords.lng, s.lat, s.lon);
          if (d < minD) { minD = d; best = s; }
        }
        if (best && minD <= 4000) return best;
      }
      const s0 = pat.stops[0];
      return stopIndex[s0] || { id: s0, key: s0, name: STOPNAMES[s0] || s0 };
    };
    activeRouteStop = pickDefaultRouteStop(0);

    const renderStops = (i, userSwitch = false) => {
      activeRoutePatIdx = i;
      const p = pats[i];
      const newHead = (p.headsign || r.name || "").replace(/^to\s+/i, "");
      const heroH2 = body().querySelector(".hero h2");
      if (heroH2) heroH2.textContent = `${routeTitle(r)}${newHead ? ` · To ${newHead}` : ""}`;
      const thTitle = $("#taskHeadTitle");
      if (thTitle && selected?.type === "route" && selected.id === r.id) thTitle.textContent = `${routeTitle(r)}${newHead ? ` · To ${newHead}` : ""}`;
      if (!p.stops.includes(activeRouteStop?.id)) {
        const curName = activeRouteStop?.name?.trim().toLowerCase();
        const sameStreetStop = curName && p.stops.map((sid) => stopIndex[sid]).find((s) => s && s.name?.trim().toLowerCase() === curName && distMeters(s.lat, s.lon, activeRouteStop.lat || s.lat, activeRouteStop.lon || s.lon) < 180);
        activeRouteStop = sameStreetStop || pickDefaultRouteStop(i);
      }
      if (userSwitch && activeRouteStop?.lon && activeRouteStop?.lat) {
        highlightStop({ type: "Feature", geometry: { type: "Point", coordinates: [activeRouteStop.lon, activeRouteStop.lat] }, properties: { id: activeRouteStop.id, name: activeRouteStop.name } });
      }
      refreshRouteDeparturesCard();
      if (activeRouteStop) fetchRouteStopDepartures(r, activeRouteStop);
      $("#stoplist").innerHTML = p.stops.map((sid) => {
        const s = stopIndex[sid];
        const susp = s && stopIsSuspended(s.id);
        const name = s ? s.name : STOPNAMES[sid] || sid;
        const isActive = activeRouteStop && (activeRouteStop.id === sid || activeRouteStop.key === (s?.key || sid));
        return `<li class="stop-item${isActive ? " is-active-departure" : ""}">
          <button type="button" data-sid="${esc(sid)}" data-stop="${esc(s ? s.key : sid)}" class="stop-row-btn${isActive ? " is-active" : ""}${susp ? " is-suspended" : ""}" aria-pressed="${isActive ? "true" : "false"}" title="View next departures from this stop">
            <span class="stop-row-left">
              <span class="stop-name${susp ? " suspended-text" : ""}">${esc(name)}</span>
              ${susp ? `<span class="stop-susp-pill">${poiIconSVG("alert", 12)} Closed</span>` : ""}
            </span>
            <span class="stop-row-right">
              ${isActive ? `<span class="stop-active-badge">Boarding</span>` : `<span class="stop-tap-hint">Departures</span>`}
            </span>
          </button>
        </li>`;
      }).join("");
      for (const b of $("#stoplist").querySelectorAll(".stop-row-btn")) {
        b.addEventListener("click", () => {
          handleRouteStopClick(b.dataset.sid || b.dataset.stop);
        }, viewOpts());
      }
      const tabs = [...body().querySelectorAll(".segmented button")];
      tabs.forEach((t) => t.setAttribute("aria-selected", String(+t.dataset.i === i)));
      const tabPanel = document.getElementById("stoplistPanel");
      if (tabPanel) tabPanel.setAttribute("aria-labelledby", `dirTab-${i}`);
      const thumb = body().querySelector(".seg-thumb");
      if (thumb) {
        thumb.style.width = `calc(${100 / tabs.length}% - 4px)`;
        if (thumb.style.transform && thumb.style.transform !== `translateX(${i * 100}%)`) {
          thumb.classList.remove("moving"); void thumb.offsetWidth; thumb.classList.add("moving");
        }
        thumb.style.transform = `translateX(${i * 100}%)`;
      }
    };
    if (pats.length) {
      renderStops(0, false);
      for (const t of body().querySelectorAll(".segmented button")) t.addEventListener("click", () => renderStops(+t.dataset.i, true), viewOpts());
    } else {
      refreshRouteDeparturesCard();
      if (activeRouteStop) fetchRouteStopDepartures(r, activeRouteStop);
    }
    fillRouteAlerts(r);
    if ($("#ferryInfo")) { fillFerryInfo(); loadFerryTerminals(); }
    updateLiveUI();
    openSheet("half");
  }
  function routeRows(rs) {
    return `<ul class="group" role="list">${rs.map((r) => `<li><button type="button" class="row route-row" data-route="${esc(r.id)}">${badgeHTML(r)}<span class="txt"><span class="name">${esc(routeTitle(r))}</span><span class="desc">${esc(r.name)}</span></span><span class="hw">${esc(freqText(r))}</span><svg class="chev" width="8" height="13" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5 6.5 6.5l-5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button></li>`).join("")}</ul>`;
  }
  function showCorridor(routes = null, quiet = false) {
    if (routes) corridorRoutes = [...new Set(routes.map((r) => r.id))];
    if (quiet && body().querySelector(".corridor-picker")) { $("#corridorQuery")?._rerender?.(); return; }
    selected = null;
    if (!quiet) {
      setHash("", false);
      applySelectionStyle();
      showRouteStops(null);
    }
    panelView = "corridor";
    renderLive();
    setNetDim(1);
    focusRoutes(corridorRoutes.map((id) => RBY[id]), false, { glow: true, widthScale: 1.65 });
    const query = routes ? "" : $("#corridorQuery")?.value || "";
    const rs = corridorRoutes.map((id) => RBY[id]).filter(Boolean).sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { numeric: true }) || tagOrder(a, b));
    setView(`<div class="corridor-picker"><h2 class="view-title">Choose a route</h2>
      <p class="hint">${nWord(rs.length, "route")} here. Choose a route to follow its full path.</p>
      <label class="corridor-filter"><span class="sr-only">Filter routes here</span><input id="corridorQuery" type="search" placeholder="Route number or destination" autocomplete="off"></label>
      <p class="corridor-count" id="corridorCount" aria-live="polite"></p><div id="corridorList"></div></div>`);
    setPanelShell("corridor", "Choose a route", () => { focusOff(); clearSelection({ push: false }); });
    const input = $("#corridorQuery"); input.value = query;
    const vo = viewOpts();
    const render = () => {
      const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matching = rs.filter((r) => words.every((w) => `${r.label} ${routeTitle(r)} ${r.name} ${r.agency || ""}`.toLowerCase().includes(w)));
      $("#corridorCount").textContent = words.length ? `${matching.length} of ${rs.length} routes` : "All routes here";
      $("#corridorList").innerHTML = matching.length ? routeRows(matching) : '<p class="hint">No matching routes.</p>';
      for (const b of $("#corridorList").querySelectorAll("[data-route]")) {
        b.addEventListener("click", () => { focusOff(); selectRoute(b.dataset.route, { fit: true }); }, vo); previewOnHover(b);
      }
    };
    input._rerender = render;
    input.addEventListener("input", () => { focusOff(); render(); }, vo); render();
    if (!quiet) openSheet("half");
  }
  function stopPanelDepsHTML(s, keys, stopIds) {
    const isMulti = s.kind !== "stop" || (s.stops && s.stops.length > 1) || (s.routes && s.routes.length > 1);
    if (!isMulti) return depRowsHTML(keys, stopIds, { mode: "panel", limit: 8, stopObj: s });
    const now = pacificNow();
    const stopClosed = stopIsSuspended(s);
    if (stopClosed) return `<div class="sc-closed-note">Stop temporarily closed — check alerts before boarding.</div>`;
    const closedPlatforms = closedPlatformsOf(s);
    const openIds = stopIds.filter((id) => !closedPlatforms.has(id));
    const status = liveStopStatus(openIds);
    const live = liveDepartures(openIds, 36) || [];
    const sched = nextDepartures(keys, 45, 7200, now, closedPlatforms) || [];
    if (!live.length && !sched.length) {
      if (!SCHED && !live.length) return "";
      const over = stopTimetableOver(stopIds);
      if (over) return `<div class="sc-foot">${esc(noTimetableText(over))}</div>`;
      return `<div class="sc-foot">No departures in the next 2 hours · ${esc(liveStatusLineHTML(status, "Published timetable"))}</div>`;
    }
    const merged = withTimetable(live.map((d) => asTimetabled({ ...d, isTp: true }, sched)), sched, live.gone);
    const groups = new Map();
    for (const d of merged) {
      const dest = (d.toName || placeName(d.to) || "").replace(/^to\s+/i, "");
      const gKey = `${d.r.id}|${dest}`;
      if (!groups.has(gKey)) groups.set(gKey, { r: d.r, dest, items: [] });
      const arr = groups.get(gKey).items;
      if (arr.length < 3) arr.push(d);
    }
    const sortedGroups = [...groups.values()].sort((a, b) => tagOrder(a.r, b.r) || a.dest.localeCompare(b.dest));
    // One group uses the plain list, including the later timetable trips.
    if (sortedGroups.length === 1) return departureListHTML(merged, now, s.name, status, 8);
    const groupsHTML = sortedGroups.map((g) => {
      const rows = g.items.map((d) => {
        const dt = d.atMs ? new Date(d.atMs) : schedInstant(now, d.absSec ?? (now.secs + d.t));
        const clock = d.clock || CLOCK.format(dt);
        const secsDay = d.secsOfDay != null ? d.secsOfDay : Math.round(pacificAt(dt).wallSecs / 60) * 60;
        const isCancelled = !!d.cancelled || (!d.live && !!cancelledAt(d.r, s.name, secsDay, dt.getTime()));
        const isLive = !!d.live && !d.reverted && !isCancelled;
        const isEst = !isLive && !isCancelled && d.isTp === false;
        const sourceText = isCancelled ? "Cancelled" : (isLive && d.stale) ? `Live (${d.ageMin} min old)` : isLive ? "Live prediction" : isEst ? "Estimated" : "Scheduled";
        const sourceCls = isCancelled ? "is-cancelled" : isLive ? (d.stale ? "is-stale" : "is-live") : isEst ? "is-est" : "is-sched";
        const etaText = isCancelled ? "Cancelled" : depMinutes(d.t);
        const bus = busNumber(d.vid);
        const aria = `${routeTitle(d.r)}${g.dest ? ` to ${g.dest}` : ""}, ${sourceText}${isCancelled ? "" : `, ${clock} (${etaText})`}${bus ? `, vehicle ${bus}` : ""}`;
        return `<div class="sc-row press${isCancelled ? " is-cancelled" : ""}" data-route="${esc(d.r.id)}" role="button" tabindex="0" aria-label="${esc(aria)}">${badgeHTML(d.r)}<span class="sc-main"><span class="sc-to">${esc(g.dest || routeTitle(d.r))}</span><span class="sc-meta"><span class="dep-src ${sourceCls}">${esc(sourceText)}</span> · <span class="num">${esc(clock)}</span>${bus ? ` · #${esc(bus)}` : ""}</span></span><span></span><span class="sc-t${isLive && !d.stale ? " is-live" : ""}${isCancelled ? " is-cancelled" : ""} num">${isLive && !d.stale ? `<span class="rd-live-waves" aria-hidden="true">${poiIconSVG("signal", 11)}</span>` : ""}${esc(etaText)}</span></div>`;
      }).join("");
      return `<div class="dep-group"><div class="dep-group-head">${badgeHTML(g.r, "sm")}<span>${esc(g.dest ? `${routeTitle(g.r)} · To ${g.dest}` : routeTitle(g.r))}</span></div><div class="sc-next">${rows}</div></div>`;
    }).join("");
    return `${groupsHTML}<div class="sc-foot">${esc(liveStatusLineHTML(status))}</div>`;
  }
  function stopPanelRouteIds(s) {
    const routes = new Set(s.routes || []);
    // The departure key can cover several platforms. Check where each trip actually boards.
    for (const sid of s.stops || []) {
      for (const [pi, i] of DEP?.get(stopIndex[sid]?.key || sid) || []) {
        const p = SCHED.patterns[pi], rid = ROUTES[p.r]?.id;
        if (rid && !routes.has(rid) && SCHED.withTrips.has(pi) && p.s[i] === sid && i < p.f.length - 1 && !p.nb?.includes(i) &&
            stopNoticeState([sid], [rid]) !== "closed") routes.add(rid);
      }
    }
    return routes;
  }
  function showStop(s) {
    const routeIds = stopPanelRouteIds(s);
    const rs = [...routeIds].map((id) => RBY[id]).filter(Boolean).sort(tagOrder);
    const isFerry = s.kind === "ferry" || s.id.includes("wsf") || s.id.includes("ferry") || /ferry|water taxi|colman dock|pier 50|pier 52/i.test(s.name);
    const isTc = /transit center|transfer center|transfer station/i.test(s.name);
    const isRail = s.kind === "station" || rs.some((r) => ["link", "sounder", "amtrak"].includes(r.cat));
    const kind = isFerry ? "Ferry terminal" : isTc ? "Transit center / Transfer hub" : isRail ? "Rail station" : (s.code ? `Bus stop #${s.code}` : "Bus stop");
    const fav = isFav("stop", s.id);
    const keys = [...new Set([s.key, ...((s.stops || []).map((sid) => stopIndex[sid] && stopIndex[sid].key).filter(Boolean))])];
    const stopIds = stopIdsOf(s);
    const bayMatch = s.name.match(/\bBay\s+([A-Z0-9]+)\b/i);
    const bayBadge = bayMatch ? `<span class="bay-pill">Bay ${esc(bayMatch[1])}</span>` : "";
    const cleanName = s.name.replace(/\s*-\s*Bay\s+[A-Z0-9]+/i, "").trim();
    const elevatorHTML = isRail ? `<a class="elevator-link press" href="https://www.soundtransit.org/ride-with-us/service-alerts" target="_blank" rel="noopener">Live station elevator &amp; escalator status ${poiIconSVG("external", 12)}</a>` : "";
    const isSusp = stopIsSuspended(s.id), isMoved = !isSusp && stopIsMoved(s.id);
    const suspBanner = isMoved ? `
      <div class="stop-susp-banner is-moved">
        <span class="susp-icon">${poiIconSVG("alert", 16)}</span>
        <div>
          <strong>Stop moved</strong>
          <p>Buses still serve this stop, from a temporary spot nearby. The notice below says where.</p>
        </div>
      </div>` : isSusp ? `
      <div class="stop-susp-banner">
        <span class="susp-icon">${poiIconSVG("alert", 16)}</span>
        <div>
          <strong>Service suspended · Stop temporarily closed</strong>
          <p>Buses are currently bypassing or not serving this stop due to an active service disruption or detour.</p>
        </div>
      </div>` : "";
    let glyphHtml = `<span class="stop-glyph${s.kind === "stop" ? "" : " big"}" aria-hidden="true"></span>`;
    if (isFerry) {
      glyphHtml = `<span class="hero-icon-badge is-ferry" aria-hidden="true">${poiIconSVG("ferry_terminal", 22)}</span>`;
    } else if (isTc) {
      glyphHtml = `<span class="hero-icon-badge is-tc" aria-hidden="true">${poiIconSVG("transit_center", 22)}</span>`;
    } else if (isRail) {
      glyphHtml = `<span class="hero-icon-badge is-rail" aria-hidden="true">${poiIconSVG("station", 22)}</span>`;
    }
    setPanelShell("stop", cleanName, () => {
      if (corridorRoutes.length) {
        showCorridor(null);
        return;
      }
      if (appPushes > 0 && window.history.state?.hash) {
        history.back();
      } else {
        panelView = "home";
        clearSelection({ push: false });
      }
    });
    let html = `<div class="hero stop-hero press" data-stop="${esc(s.id)}" role="button" tabindex="0" title="Highlight stop on map">${glyphHtml}<div><h2>${esc(cleanName)}${bayBadge}</h2><p>${esc(kind)}</p></div></div>
      ${elevatorHTML}
      <div class="card-actions">
        <button type="button" class="action-btn fav-btn press${fav ? " is-fav" : ""}" id="stopFavBtn" data-fav-stop="${esc(s.id)}" aria-label="${fav ? "Remove from saved" : "Save stop"}">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          <span>${fav ? "Saved" : "Save"}</span>
        </button>
        <button type="button" class="action-btn share-btn press" id="stopShareBtn" aria-label="Share stop link">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
          <span>Share</span>
        </button>
      </div>
      ${suspBanner}
      <div id="stopAlerts"></div>${showFerryInfo(ferryTerminalIds(s))}
      <h3 class="section">Upcoming departures</h3><div id="stopPanelDeps" aria-live="polite">${stopPanelDepsHTML(s, keys, stopIds) || `<p class="hint">${SCHED ? "No upcoming departures listed right now." : "Loading schedule departures…"}</p>`}</div>
      ${directionsHTML(s.lat, s.lon, s.name)}
      <h3 class="section">${rs.length} route${rs.length === 1 ? "" : "s"} stop here</h3>${routeRows(rs)}`;
    if (s.kind !== "stop") {
      const near = nearbyStops(s, 250);
      const transfers = [...new Set(near.flatMap((x) => x.routes))].filter((id) => !routeIds.has(id)).map((id) => RBY[id]).filter(Boolean).sort(tagOrder);
      if (transfers.length) html += `<h3 class="section">Nearby transfers</h3>${routeRows(transfers)}`;
    }
    setView(html);
    const vo = viewOpts();
    $("#stopFavBtn")?.addEventListener("click", () => {
      const isNow = toggleFav("stop", s.id);
      const b = $("#stopFavBtn");
      if (b) {
        b.classList.toggle("is-fav", isNow);
        b.querySelector("span").textContent = isNow ? "Saved" : "Save";
        b.setAttribute("aria-label", isNow ? "Remove from saved" : "Save stop");
      }
    }, vo);
    $("#stopShareBtn")?.addEventListener("click", () => {
      shareTarget({
        title: `${s.name} · Transit stop`,
        text: `Puget Sound Transit Map: ${s.name}`,
        url: `${location.origin}${location.pathname}${stopLink("stop-" + s.id, s)}`
      });
    }, vo);
    const bindStopsAndRoutes = (root = body()) => {
      for (const b of root.querySelectorAll("[data-route]")) {
        b.addEventListener("click", () => selectRoute(b.dataset.route), vo);
        b.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); b.click(); } }, vo);
        previewOnHover(b);
      }
      for (const b of root.querySelectorAll("[data-stop]")) {
        b.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); b.click(); } }, vo);
        b.addEventListener("click", () => {
          if (b.dataset.stop === s.id) {
            map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), s.kind === "stop" ? 16 : 14.5), duration: 800 });
          } else {
            selectStop(b.dataset.stop);
          }
        }, vo);
        previewStopOnHover(b);
      }
    };
    bindStopsAndRoutes();
    const sReq = ++stopDepReqSeq, sId = s.id;
    ensureDepartures(stopIds, () => {
      if (sReq !== stopDepReqSeq || (selected?.type !== "stop" && selected?.type !== "station") || selected.id !== sId) return;
      const box = $("#stopPanelDeps");
      if (box) {
        box.innerHTML = stopPanelDepsHTML(s, keys, stopIds) || `<p class="hint">${SCHED ? "No upcoming departures listed right now." : "Loading schedule departures…"}</p>`;
        bindStopsAndRoutes(box);
      }
    });
    fillStopAlerts(s);
    if ($("#ferryInfo")) { fillFerryInfo(); loadFerryTerminals(); }
    openSheet("half");
  }
  function nearbyStops(s, meters) {
    const dLat = meters / 111000, dLon = meters / (111000 * Math.cos(s.lat * Math.PI / 180));
    const own = new Set(stopIdsOf(s).map((id) => stopIndex[id]?.key || id));
    const sharesPlatform = (x) => stopIdsOf(x).some((id) => own.has(stopIndex[id]?.key || id));
    return [
      ...STOPS.stops.filter((x) => !x.ext && Math.abs(x.lat - s.lat) < dLat && Math.abs(x.lon - s.lon) < dLon && (!DEP || !sharesPlatform(x))),
      ...STOPS.stations.filter((x) => !x.ext && distMeters(s.lat, s.lon, x.lat, x.lon) <= meters && !sharesPlatform(x)),
    ];
  }

  // ---------------------------------------------------------------- search
  const searchIndex = [];
  function buildSearch() {
    const STOP_AGENCY_LABEL = {
      kcm: "King County Metro", st: "Sound Transit", ct: "Community Transit", pt: "Pierce Transit",
      et: "Everett Transit", wsf: "Washington State Ferries", kt: "Kitsap Transit", it: "Intercity Transit",
      mono: "Seattle Center Monorail", amtrak: "Amtrak", skagit: "Skagit Transit", island: "Island Transit",
      clallam: "Clallam Transit", mason: "Mason Transit", jefferson: "Jefferson Transit", wta: "WTA"
    };
    const stopAgencyName = (id) => STOP_AGENCY_LABEL[String(id || "").split("-")[0]] || "";
    for (const r of ROUTES) {
      if (LINEIDX[r.id] == null) continue;
      searchIndex.push({ kind: "route", id: r.id, key: [r.label, r.short, routeTitle(r), r.name].join(" ").toLowerCase(), label: r.label.toLowerCase(), r });
    }
    for (const s of STOPS.stations) {
      const isFerry = s.kind === "ferry" || s.id.includes("wsf") || s.id.includes("ferry");
      const extraWords = [s.name, s.kind || "", ...(s.routes || []).map((rid) => RBY[rid]?.short || RBY[rid]?.name || rid)];
      if (isFerry) extraWords.push("ferry", "terminal", "dock", "boat", "wsf", "water taxi", "colman");
      // what people call the stations, beside the timetable's names
      const n = s.name.toLowerCase();
      if (n.includes("univ of washington")) extraWords.push("uw", "university of washington", "husky stadium");
      if (n.includes("int'l dist")) extraWords.push("international district", "id", "chinatown");
      if (n.includes("seatac")) extraWords.push("airport", "sea-tac", "sea tac");
      if (n.includes("tukwila int'l")) extraWords.push("tukwila international");
      if (n === "u district") extraWords.push("university district", "udistrict");
      searchIndex.push({ kind: "station", id: s.id, key: extraWords.join(" ").toLowerCase(), s });
    }
    for (const s of STOPS.stops) if (!s.ext) searchIndex.push({ kind: "stop", id: s.id, agency: stopAgencyName(s.id), key: (s.name + " " + (s.code || "")).toLowerCase(), s });
    if (BIKES) {
      // one entry per bike route (a greenway along several streets is one route), found by any of
      // its streets' names
      const names = BIKES.routes.map(() => new Set());
      for (const pc of BIKES.pieces) { const pp = BIKES.props[pc.p]; if (pp && pp.name) names[pc.b].add(pp.name); }
      BIKES.routes.forEach((r, b) => {
        if (!r.n) return;
        const pp = BIKES.props[(BIKES.pieces.find((pc) => pc.b === b) || {}).p] || {};
        const kinds = [...new Set(BIKES.pieces.filter((pc) => pc.b === b).map((pc) => (BIKE_BY[pc.k] || {}).name || ""))].join(" ");
        searchIndex.push({ kind: "trail", id: "bike" + b, key: `${r.n} ${[...names[b]].join(" ")} ${pp.cat_name || ""} ${kinds} trail bike bicycle cycling ${pp.region || ""}`.toLowerCase(), f: bikeRouteFeature(b) });
      });
    }
    for (const pr of PARK_AND_RIDES) {
      searchIndex.push({
        kind: "pr",
        id: pr.name,
        key: `${pr.name} park and ride park-and-ride p&r parking lot garage stalls transit center bikelink bike lockers ${pr.agency}`.toLowerCase(),
        pr
      });
    }
    for (const hill of STEEP_HILLS) {
      searchIndex.push({
        kind: "hill",
        id: hill.id,
        key: `${hill.name} ${hill.short} steep hill incline grade counterbalance slope snow bypass ${hill.location}`.toLowerCase(),
        hill
      });
    }
    for (const d of KEY_DESTINATIONS) {
      searchIndex.push({
        kind: "dest",
        id: d.id,
        key: `${d.name} ${d.short} ${d.desc} ${d.transit} destination sight attraction college university hospital stadium library park poi`.toLowerCase(),
        d
      });
    }
    searchIndex.push({
      kind: "guide",
      id: "guide-legend",
      view: "legend",
      title: "Transit guide & legend",
      desc: "Service levels, bus runs, infrequent routes, dashed lines & badge symbols",
      icon: "book",
      key: "transit map guide legend symbols key bus runs everyday not everyday part-time frequent infrequent peak dashed line help explanation".toLowerCase()
    });
    searchIndex.push({
      kind: "guide",
      id: "guide-through-routes",
      view: "through-routes",
      title: "Stay on board · Through-routes",
      desc: "Direct transfers through Downtown Seattle (Routes 1/14, 2/13, 5/21, 24/33/124, 28/131/132)",
      icon: "transfer",
      key: "stay on the bus through routes pairs transfer downtown seattle direct connection continuation 1 14 2 13 5 21 24 33 124 28 131 132".toLowerCase()
    });
  }
  // a station's name without the words for what it is: "Kent Station" means Kent Sounder Station, not Kent Des Moines
  function plainStation(n) { return n.toLowerCase().replace(/\b(sounder|amtrak|link|light rail|station)\b/g, " ").replace(/\s+/g, " ").trim(); }
  // what was typed, the way names are written: "#7002" is stop 7002, "3rd Ave and Pike St" is "3rd Ave & Pike St"
  function asNamed(q) { return q.toLowerCase().replace(/#\s*(?=\d)/g, "").replace(/\s+and\s+/g, " & ").replace(/\s+/g, " ").trim(); }
  function search(q) {
    q = asNamed(q);
    if (!q) { const empty = []; empty.related = []; return empty; }
    const words = q.split(" ").filter((w, i, all) => w !== "&" || all.length === 1), scored = [], relatedScored = [];
    const implied = (it, w) => (it.kind === "station" && (/^(station|stations|stn|sta)$/.test(w) || (it.s.kind === "ferry" && /^(ferry|terminal|dock)$/.test(w))))
      || (it.kind === "stop" && /^(stop|bus)$/.test(w));
    const namesKind = words.some((w) => /^(station|stn|sta|terminal)$/.test(w));
    const bare = q.replace(/\s+(station|stn|sta|terminal|stop)$/, "").trim() || q;
    const isNum = /^\d+$/.test(q);
    // a number matches a whole number: "545" finds route 545 and stop code 545, not "15451 NE 24th"
    const numRe = new Map(words.filter((w) => /^\d+$/.test(w)).map((w) => [w, new RegExp(`(^|\\D)${w}(\\D|$)`)]));
    const has = (key, w) => (numRe.has(w) ? numRe.get(w).test(key) : key.includes(w));
    for (const it of searchIndex) {
      if (!words.every((w) => has(it.key, w) || implied(it, w))) continue;
      if (it.kind === "route") {
        const exact = it.label === q || String(it.r?.short || "").toLowerCase() === q;
        let score = exact ? -120 : 0;
        if (it.r.name.toLowerCase().startsWith(q)) score -= 12;
        scored.push([score, it]);
        continue;
      }
      if (it.kind === "stop") {
        const codeExact = String(it.s.code || "").toLowerCase() === q;
        const nameMatch = it.s.name.toLowerCase().includes(bare);
        let score = codeExact ? -95 : (nameMatch ? 12 : 24);
        if (it.s.name.toLowerCase().startsWith(q)) score -= 10;
        if (isNum && !codeExact && !has(it.s.name.toLowerCase(), q)) {
          relatedScored.push([score, it]);
        } else {
          scored.push([score, it]);
        }
        continue;
      }
      if (it.kind === "station") {
        const stLower = it.s.name.toLowerCase();
        const stExact = stLower === bare || stLower === q || plainStation(stLower) === bare;
        const stAliasExact = words.every((w) => stLower.includes(w) || /^(station|stn|sta|terminal)$/.test(w));
        let score = stExact ? -125 : stAliasExact ? -60 : 8;
        if (stLower.startsWith(bare)) score -= 25;
        if (namesKind) score -= 15;
        if (isNum && !stLower.includes(q)) relatedScored.push([score, it]);
        else scored.push([score, it]);
        continue;
      }
      if (it.kind === "dest") {
        const n = it.d.name.toLowerCase(), sh = it.d.short.toLowerCase();
        const titleHit = words.every((w) => n.includes(w) || sh.includes(w));
        if (isNum || !titleHit) {
          relatedScored.push([titleHit ? 4 : 18, it]);
        } else {
          let score = (n === q || sh === q) ? -80 : (n.startsWith(q) || sh.startsWith(q)) ? -35 : 6;
          scored.push([score, it]);
        }
        continue;
      }
      let score = it.kind === "guide" ? 4 : it.kind === "pr" ? 10 : it.kind === "trail" ? 12 : it.kind === "hill" ? 16 : 20;
      if (it.kind === "guide" && (q.includes("legend") || q.includes("guide") || q.includes("through") || q.includes("transfer") || q.includes("symbol") || q.includes("run") || q.includes("badge"))) score -= 50;
      if (it.key.startsWith(q)) score -= 5;
      if (it.kind === "trail" && (q.includes("bike") || q.includes("trail") || q.includes("cycle") || q.includes("cycling") || q.includes("greenway") || q.includes("pbl") || q.includes("lane") || q.includes("sharrow") || q.includes("protected"))) score -= 30;
      if (it.kind === "pr" && (q.includes("park") || q.includes("ride") || q.includes("p&r") || q.includes("garage") || q.includes("locker"))) score -= 30;
      if (it.kind === "hill" && (q.includes("hill") || q.includes("steep") || q.includes("incline") || q.includes("grade") || q.includes("slope"))) score -= 25;
      if (isNum) relatedScored.push([score + 20, it]);
      else scored.push([score, it]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    relatedScored.sort((a, b) => a[0] - b[0]);
    const dedupeKey = (it) => (it.kind === "stop"
      ? (String(it.s.code || "").toLowerCase() === q ? `stop:${it.id}` : `stopname:${it.s.name}|${it.s.code || ""}`)
      : it.kind === "dest" ? it.d.name : it.kind === "trail" ? it.f.properties.name : it.kind === "pr" ? it.pr.name : it.kind === "hill" ? it.hill.name : it.kind === "guide" ? it.id : it.kind + it.id);
    const seen = new Set();
    const pick = (arr, cap) => arr.map((x) => x[1]).filter((it) => {
      const k = dedupeKey(it);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, cap);
    const primary = pick(scored, 9);
    const related = pick(relatedScored, 6);
    primary.related = related;
    return primary;
  }
  // A bike route as one feature (its pieces' lines, on the transit streets they share as those
  // streets' own lines), with the props of its longest piece and its name.
  const bikeFeatCache = new Map();
  function sliceEdgeByArc(c, f0, f1) {
    if (c.length < 2) return [];
    // lengths in Web Mercator, as geom.js and pipeline/build_bikes.py (UTM) measure them: both are
    // conformal, so a fraction lands on the same point. lon * cos(lat) against lat is not (0.2% off
    // between north-south and east-west), which put the end of a step metres from its neighbour's
    // start on a long segment and drew a hook at the join.
    const my = (lat) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
    const ys = c.map((q) => my(q[1]));
    const cum = [0];
    for (let i = 1; i < c.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], ys[i] - ys[i - 1]));
    }
    const L = cum[cum.length - 1];
    if (L <= 0) return [];
    let a = Math.max(0, Math.min(1, f0)) * L, b = Math.max(0, Math.min(1, f1)) * L;
    const rev = a > b;
    if (rev) [a, b] = [b, a];
    const ptAt = (d) => {
      if (d <= 0) return c[0];
      if (d >= L) return c[c.length - 1];
      let i = 0;
      while (i < cum.length - 2 && cum[i + 1] < d) i++;
      const span = cum[i + 1] - cum[i];
      const t = span > 1e-12 ? (d - cum[i]) / span : 0;
      return [c[i][0] + (c[i + 1][0] - c[i][0]) * t, c[i][1] + (c[i + 1][1] - c[i][1]) * t];
    };
    const out = [ptAt(a)];
    for (let i = 1; i < c.length - 1; i++) if (cum[i] > a + 1e-12 && cum[i] < b - 1e-12) out.push(c[i]);
    const pb = ptAt(b);
    if (pb[0] !== out[out.length - 1][0] || pb[1] !== out[out.length - 1][1]) out.push(pb);
    return rev ? out.reverse() : out;
  }
  function bikeRouteFeature(b) {
    if (bikeFeatCache.has(b)) return bikeFeatCache.get(b);
    const lines = [];
    let best = null, bestN = -1;
    for (const pc of BIKES.pieces) {
      if (pc.b !== b) continue;
      const cs = [];
      for (const st of pc.s) {
        const seg = st[0] < 0 ? st.slice(1) : sliceEdgeByArc((NET.edges[st[0]] || {}).c || [], st[1], st[2]);
        for (const q of seg) {
          const prev = cs[cs.length - 1];
          if (!prev || prev[0] !== q[0] || prev[1] !== q[1]) cs.push(q);
        }
      }
      if (cs.length >= 2) { lines.push(cs); if (cs.length > bestN) { bestN = cs.length; best = pc; } }
    }
    const r = BIKES.routes[b] || {};
    const f = { type: "Feature", properties: { ...(best ? BIKES.props[best.p] : {}), name: r.n, b, k: r.k, km: r.km },
      geometry: { type: "MultiLineString", coordinates: lines } };
    bikeFeatCache.set(b, f);
    return f;
  }
  // A bike route of one kind is a whole connected network, often along many streets (one route lights
  // as one): its cards name the street the pointer is on, and the network it belongs to.
  const bikeStreetName = (s) => (s || "").replace(/\s*\([^)]*\)\s*$/, "");
  const bikeStreetsMemo = new Map();
  // the streets a route's pieces name (each piece names its longest street, so a piece along
  // several hides the rest: `more`), the route's own street first
  function bikeStreets(b) {
    if (!bikeStreetsMemo.has(b)) {
      const len = new Map(), r = (BIKES && BIKES.routes[b]) || {};
      let more = false;
      for (const pc of (BIKES && BIKES.pieces) || []) {
        if (pc.b !== b) continue;
        const pp = BIKES.props[pc.p] || {}, n = bikeStreetName(pp.street || pp.name);
        if (n) len.set(n, (len.get(n) || 0) + (pp.length_mi || 0));
        if ((pc.n || 1) > 1) more = true;
      }
      const main = bikeStreetName(r.n);
      const names = [...len.keys()].sort((a, c) => (c === main) - (a === main) || len.get(c) - len.get(a));
      bikeStreetsMemo.set(b, { names, more, multi: names.length > 1 || more });
    }
    return bikeStreetsMemo.get(b);
  }
  // the street the pointer is on (the piece's own, or its longest when it runs along several), else
  // the route's own name
  function bikeTitle(b, here) {
    const r = (BIKES && BIKES.routes[b]) || {}, h = here && here.name ? bikeStreetName(here.street || here.name) : "";
    return bikeStreets(b).multi ? (h || bikeStreetName(r.n)) : r.n;
  }
  // "Part of one connected network, also along 2nd Ave, 4th Ave, Pike St, Dexter Ave N and more"
  function bikeNetLine(b, title, full) {
    const { names, more, multi } = bikeStreets(b);
    if (!multi) return "";
    const rest = names.filter((n) => n !== title), shown = full ? rest.slice(0, 4) : [];
    const tail = rest.length > shown.length || more ? " and more" : "";
    const k = ((BIKES && BIKES.routes[b]) || {}).k;
    return `Part of one connected ${k === "trail" || k === "unpaved" ? "trail" : "network"}${shown.length ? `, also along ${shown.map(esc).join(", ")}${tail}` : ""}`;
  }
  function bikeCard(b, here, at) {
    const r = (BIKES && BIKES.routes[b]) || {}, f = bikeRouteFeature(b), p = f.properties, k = r.k || "trail";
    const [kindName, col] = [bikeKindName(k, p), bikeTextCol(k)];
    const pillText = lum(col) > 0.206 ? "#1d1d1f" : "#ffffff";
    const icon = bikeIcon(k, 17);
    const statusBadge = p.status === "UNDERCONS" ? ` · <span class="incline-badge" style="background:#fbbf24;color:#78350f">Under construction</span>` : "";
    const title = bikeTitle(b, here) || p.name || "Bike route", net = bikeNetLine(b, title, true);
    const herePart = net ? `<p class="trail-meta">${net}</p>`
      : here && here.name && here.one !== false && here.name !== r.n ? `<p class="trail-meta">Here: <strong>${esc(here.name)}</strong></p>` : "";
    return `<div class="pop">
      <div style="display:flex;align-items:center;gap:6px;margin:2px 0 6px">
        <span style="font-size:var(--fs-caption2);font-weight:700;text-transform:uppercase;letter-spacing:0.04em;background:${col};color:${pillText};padding:2px 8px;border-radius:6px">${esc(kindName)}</span>
        ${statusBadge}
      </div>
      <h3 style="margin:0 0 4px">${icon} ${esc(title)}</h3>
      <p class="trail-meta"><strong>${k === "unpaved" ? "Gravel / unpaved surface" : "Paved surface"}</strong>${bikeMiles(r) ? ` · ${bikeMiles(r)}${net ? " in all" : ""}` : ""}${p.region ? ` · ${esc(p.region)}` : ""}</p>
      ${herePart}
      <p>${esc((BIKE_BY[k] && k !== "unpaved" && k !== "trail" ? BIKE_BY[k].desc : "") || (here && here.desc) || p.desc || (BIKE_BY[k] || BIKE_BY.trail).desc)}</p>
      ${at ? `<div style="margin-top:10px">${directionsHTML(at[1], at[0], title)}</div>` : ""}
      <p class="foot" style="margin-top:8px;font-size:var(--fs-caption2);color:var(--muted)">${p.region === "Seattle" ? "From SDOT's bike map" : `From ${esc(p.region || "county")} trail data`}</p>
    </div>`;
  }
  function selectTrail(f) {
    if (!f || !f.geometry) return;
    if (!enabled.has("trails")) {
      enabled.add("trails");
      store.set("layers4", [...enabled]);
      applyLayerToggles();
    }
    const b = f.properties.b;
    setTrailSelection(b);
    const coords = [];
    const getCoords = (c) => {
      if (typeof c[0] === "number") coords.push(c);
      else c.forEach(getCoords);
    };
    getCoords(f.geometry.coordinates);
    if (!coords.length) return;
    const lons = coords.map((c) => c[0]), lats = coords.map((c) => c[1]);
    const bounds = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
    map.fitBounds(bounds, { padding: padLeft(isNarrow() ? { top: 60, bottom: 220, left: 30, right: 30 } : { top: 60, bottom: 60, left: 400, right: 60 }), maxZoom: 14.5 });
    const mid = coords[Math.floor(coords.length / 2)];
    openPopup({ lng: mid[0], lat: mid[1] }, bikeCard(b, null, mid), "300px");
  }
  function selectPR(pr) {
    if (!pr) return;
    map.flyTo({ center: [pr.lon, pr.lat], zoom: 16, padding: fitPadding(), duration: 800 });
    const html = `<div class="pop">
      <h3>${poiIconSVG("pr", 18)} ${esc(pr.name)}</h3>
      <p class="trail-meta"><strong>${nWord(pr.stalls, "parking stall")}</strong> · ${esc(pr.agency)}</p>
      <p>${poiIconSVG("bike", 14)} <strong>Bicycle parking:</strong> ${esc(pr.bikes)}</p>
      <p>${poiIconSVG("bus", 14)} <strong>Transit connections:</strong> ${esc(pr.transit)}</p>
      <div style="margin-top:10px">${directionsHTML(pr.lat, pr.lon, pr.name)}</div>
      <p class="foot" style="margin-top:6px">Regional commuter park & ride. BikeLink lockers offer secure on-demand bike parking via app or smartcard.</p>
    </div>`;
    openPopup({ lng: pr.lon, lat: pr.lat }, html, "300px");
  }
  function selectHill(h) {
    if (!h) return;
    map.flyTo({ center: [h.lon, h.lat], zoom: 16.2, padding: fitPadding(), duration: 800 });
    const html = `<div class="pop">
      <h3>${poiIconSVG("alert", 17)} ${esc(h.name)}</h3>
      <p class="trail-meta"><span class="incline-badge">${esc(h.grade)} grade</span> · ${esc(h.location)}</p>
      <p>${esc(h.desc)}</p>
      <p>${poiIconSVG("bus", 14)} <strong>Traversing routes:</strong> ${h.routes.map(esc).join(", ")}</p>
      <p class="foot" style="color:var(--accent);margin-top:6px">${poiIconSVG("snow", 14)} <strong>Snow bypass:</strong> ${esc(h.snowBypass)}</p>
    </div>`;
    openPopup({ lng: h.lon, lat: h.lat }, html, "320px");
  }
  function clearPlaceMarker() {
    if (placeMarker) {
      placeMarker.remove();
      placeMarker = null;
    }
  }

  // a trip from where you are: the same blue mark on the map and in the steps (the map's was a
  // green "Start" while the steps showed a blue "Your location")
  const MY_LOCATION_BADGE = { bg: "#2563eb", label: "Your location" };
  function getPlaceBadge(p) {
    if (!p) return { iconKind: "place", bg: "#007aff", label: "Location" };
    // What a thing is beats what its name sounds like ("Transit Center Bay 4" is not a bay,
    // "Station Garage Park & Ride" is not a park).
    if (p.kind === "pr") return { iconKind: "pr", bg: "#0284c7", label: "Park & Ride" };
    if (p.kind === "stop") return p.isTc ? { iconKind: "transit_center", bg: "#7c3aed", label: "Transit center" } : { iconKind: "bus", bg: "#2563eb", label: "Bus stop" };
    if (p.kind === "station") return p.isFerry ? { iconKind: "ferry_terminal", bg: "#007b5f", label: "Ferry terminal" }
      : p.isTc ? { iconKind: "transit_center", bg: "#7c3aed", label: "Transit center" } : { iconKind: "station", bg: "#059669", label: "Rail station" };
    if (p.kind === "trail") return { iconKind: "bike", bg: "#059669", label: "Trail" };
    const k = (p.osm_key || p.class || "").toLowerCase();
    const v = (p.osm_value || p.type || "").toLowerCase();
    const str = `${p.name || ""} ${p.desc || ""} ${v} ${k}`.toLowerCase();
    // "Eastgate Park and Ride" is a park & ride, not a park (the parks rule below matches "park")
    if (/\b(park and ride|park & ride|p&r|station garage|transit garage)\b/i.test(str)) return { iconKind: "pr", bg: "#0284c7", label: "Park & Ride" };

    // 1. Airports & Aviation
    if (k === "aeroway" || v === "aerodrome" || v === "airport" || /\b(airport|airfield|aerodrome|heliport|helipad|seatac|sea-tac|boeing field|paine field)\b/i.test(str)) {
      return { iconKind: "airplane", bg: "#0284c7", label: "Airport" };
    }
    // 2. Ferry Terminals & Marine Docks
    if (v === "ferry_terminal" || k === "ferry" || /\b(ferry|colman dock|water taxi|pier 50|pier 52|fauntleroy|bainbridge ferry|bremerton ferry|kingston ferry|edmonds ferry|mukilteo ferry)\b/i.test(str)) {
      return { iconKind: "ferry_terminal", bg: "#007b5f", label: "Ferry terminal" };
    }
    // 3. Marinas & Boat Launches
    if (v === "marina" || /\b(marina|boat launch|yacht club|boat ramp)\b/i.test(str)) {
      return { iconKind: "marina", bg: "#0284c7", label: "Marina" };
    }
    // 4. Beaches & Coastline
    if (v === "beach" || /\b(beach|beaches|seashore|shoreline|cove|golden gardens|alki beach|madison park beach)\b/i.test(str)) {
      return { iconKind: "beach", bg: "#d97706", label: "Beach" };
    }
    // 5. Aquariums
    if (v === "aquarium" || /\b(aquarium|oceanarium)\b/i.test(str)) {
      return { iconKind: "zoo", bg: "#0284c7", label: "Aquarium" };
    }
    // 6. Zoos
    if (v === "zoo" || /\b(zoo|zoological|woodland park zoo|safari)\b/i.test(str)) {
      return { iconKind: "zoo", bg: "#15803d", label: "Zoo" };
    }
    // 7. Dog Parks
    if (v === "dog_park" || /\b(dog park|off-leash|dog area)\b/i.test(str)) {
      return { iconKind: "dog", bg: "#10b981", label: "Dog park" };
    }
    // 8. Golf Courses
    if (v === "golf_course" || /\b(golf course|golf club|driving range|golf links)\b/i.test(str)) {
      return { iconKind: "golf", bg: "#15803d", label: "Golf course" };
    }
    // 9. Lakes, Rivers, Bays & Water Bodies
    if (k === "water" || k === "waterway" || v === "lake" || v === "water" || v === "river" || v === "bay" || /\b(lake|pond|river|canal|creek|sound|bay\b|reservoir|lake washington|lake union|green lake|puget sound|elliott bay)\b/i.test(str)) {
      return { iconKind: "water", bg: "#0891b2", label: "Lake / water" };
    }
    // 10. Hospitals & Medical Centers
    if (v === "hospital" || v === "clinic" || v === "doctors" || v === "urgent_care" || /\b(hospital|medical center|medical centre|clinic|urgent care|emergency room|swedish|harborview|virginia mason|kaiser permanente|children\x27s hospital|uw medical|polyclinic)\b/i.test(str)) {
      return { iconKind: "hospital", bg: "#e11d48", label: "Hospital / medical" };
    }
    // 11. Universities & Colleges
    if (v === "university" || v === "college" || /\b(university|college|campus|uw\b|u-district|seattle university|seattle u\b|spu\b|seattle pacific|bellevue college)\b/i.test(str)) {
      return { iconKind: "school", bg: "#4f46e5", label: "University" };
    }
    // 12. Schools & Academies
    if (v === "school" || v === "kindergarten" || /\b(high school|middle school|elementary|school\b|academy|prep\b|preschool|daycare|kindergarten)\b/i.test(str)) {
      return { iconKind: "school", bg: "#2563eb", label: "School" };
    }
    // 13. Stadiums & Arenas
    if (v === "stadium" || v === "arena" || v === "sports_centre" || /\b(stadium|arena|ballpark|coliseum|lumen field|t-mobile park|climate pledge|husky stadium)\b/i.test(str)) {
      return { iconKind: "stadium", bg: "#ea580c", label: "Stadium / arena" };
    }
    // 14. Parks, Gardens & Nature
    if (v === "park" || v === "garden" || v === "nature_reserve" || v === "playground" || /\b(park|parks|garden|gardens|arboretum|preserve|greenbelt|cemetery|shelterhouse|gatehouse|cal anderson|discovery park|volunteer park|seward park|gas works)\b/i.test(str)) {
      return { iconKind: "park", bg: "#059669", label: "Park" };
    }
    // 15. Campgrounds
    if (v === "camp_site" || /\b(campground|campsite|camping)\b/i.test(str)) {
      return { iconKind: "camp", bg: "#b45309", label: "Campground" };
    }
    // 16. Libraries
    if (v === "library" || /\b(library|libraries|spl\b|kcls\b)\b/i.test(str)) {
      return { iconKind: "library", bg: "#0f766e", label: "Library" };
    }
    // 17. Museums & Science Centers
    if (v === "museum" || v === "gallery" || /\b(museum|art gallery|gallery|mopop|seattle art museum|pacific science center|chihuly|mohai|burke museum)\b/i.test(str)) {
      return { iconKind: "museum", bg: "#7c3aed", label: "Museum" };
    }
    // 18. Theaters & Performance Arts
    if (v === "theatre" || v === "cinema" || /\b(theater|theatre|cinema|playhouse|opera|symphony|benaroya|paramount|5th avenue|cinerama|siff\b)\b/i.test(str)) {
      return { iconKind: "theater", bg: "#9333ea", label: "Theater / arts" };
    }
    // 19. Music Venues
    if (v === "nightclub" || /\b(music hall|showbox|neumos|jazz alley|ballroom)\b/i.test(str)) {
      return { iconKind: "music", bg: "#8b5cf6", label: "Music venue" };
    }
    // 20. Observation Towers, Bridges & Peaks
    if (/\b(space needle|smith tower|columbia center|tower)\b/i.test(str) || v === "tower") {
      return { iconKind: "tower", bg: "#d97706", label: "Landmark / tower" };
    }
    if (/\b(bridge|viaduct)\b/i.test(str) || v === "bridge") {
      return { iconKind: "bridge", bg: "#0284c7", label: "Bridge" };
    }
    if (v === "viewpoint" || v === "peak" || /\b(viewpoint|lookout|overlook|mountain|summit|peak)\b/i.test(str)) {
      return { iconKind: "viewpoint", bg: "#b45309", label: "Viewpoint" };
    }
    // 21. Markets & Shopping
    if (k === "shop" || v === "marketplace" || v === "mall" || v === "supermarket" || v === "convenience" || /\b(market|marketplace|pike place|mall|grocery|safeway|qfc|trader joe|whole foods|costco|target|h mart|uwajimaya)\b/i.test(str)) {
      return { iconKind: "market", bg: "#db2777", label: "Market / shopping" };
    }
    // 22. Hotels & Lodging
    if (v === "hotel" || v === "motel" || v === "hostel" || v === "guest_house" || /\b(hotel|motel|inn\b|hostel|resort|lodging|marriott|hilton|hyatt|sheraton|westin)\b/i.test(str)) {
      return { iconKind: "hotel", bg: "#3b82f6", label: "Hotel" };
    }
    // 23. Coffee & Bakeries
    if (v === "cafe" || v === "bakery" || /\b(coffee|cafe|café|espresso|roaster|roastery|bakery|bakehouse|starbucks)\b/i.test(str)) {
      return { iconKind: "coffee", bg: "#b45309", label: "Coffee / cafe" };
    }
    // 24. Restaurants & Dining
    if (v === "restaurant" || v === "bar" || v === "pub" || v === "fast_food" || v === "food_court" || v === "ice_cream" || /\b(restaurant|grill|bistro|brewery|pub\b|tavern|pizzeria|sushi|diner|food|kitchen|eatery|tacos|burger|ramen|noodle|bbq|cantina|dining|delicatessen|deli)\b/i.test(str)) {
      return { iconKind: "restaurant", bg: "#c2410c", label: "Restaurant" };
    }
    // 25. Post Office
    if (v === "post_office" || /\b(post office|usps|fedex|ups store)\b/i.test(str)) {
      return { iconKind: "post", bg: "#0284c7", label: "Post office" };
    }
    // 26. Places of Worship
    if (v === "place_of_worship" || /\b(church|cathedral|temple|mosque|synagogue|chapel|parish)\b/i.test(str)) {
      return { iconKind: "worship", bg: "#7e22ce", label: "Place of worship" };
    }
    // 27. Civic / Government
    if (v === "townhall" || v === "courthouse" || v === "police" || v === "fire_station" || /\b(city hall|courthouse|justice center|convention center|police|fire station)\b/i.test(str)) {
      return { iconKind: "civic", bg: "#475569", label: "Civic / government" };
    }
    // 28. Pharmacy
    if (v === "pharmacy" || /\b(pharmacy|drugstore|walgreens|cvs|bartell)\b/i.test(str)) {
      return { iconKind: "pharmacy", bg: "#059669", label: "Pharmacy" };
    }
    // 29. Bank
    if (v === "bank" || /\b(bank|credit union|chase|wells fargo|becu)\b/i.test(str)) {
      return { iconKind: "bank", bg: "#047857", label: "Bank" };
    }
    // 30. Stations & Transit
    if (/\b(transit center|transfer center|transfer station|multimodal hub|transit hub)\b/i.test(str) || (p.kind === "station" && /transit center/i.test(p.name || ""))) {
      return { iconKind: "transit_center", bg: "#7c3aed", label: "Transit center" };
    }
    if (p.kind === "station" || v === "station" || /\b(station|link light rail|sounder|amtrak)\b/i.test(str)) {
      return { iconKind: "station", bg: "#059669", label: "Rail station" };
    }
    if (p.kind === "stop") {
      return { iconKind: "bus", bg: "#2563eb", label: "Bus stop" };
    }
    if (p.kind === "pr" || /\b(park and ride|park & ride|p&r|station garage|transit garage)\b/i.test(str)) {
      return { iconKind: "pr", bg: "#0284c7", label: "Park & Ride" };
    }
    if (p.kind === "trail") {
      return { iconKind: "bike", bg: "#059669", label: "Trail / bike" };
    }
    // 31. Residential / Street Address
    if (v === "house" || v === "building" || k === "building" || /\b\d+\s+[A-Za-z0-9\s]+(st|ave|blvd|rd|way|dr|ct|pl|lane|street|avenue|boulevard|road|drive)\b/i.test(str)) {
      return { iconKind: "home", bg: "#2563eb", label: "Address" };
    }
    return { iconKind: "place", bg: "#007aff", label: "Location" };
  }

  function showPlaceCard(place) {
    if (!place || typeof place.lat !== "number" || typeof place.lon !== "number") return;
    selected = null;
    corridorRoutes = [];
    closePopup();
    clearPlaceMarker();
    rebuild();
    applySelectionStyle();
    showRouteStops(null);

    const badge = place.badge || getPlaceBadge(place);

    const el = document.createElement("div");
    el.className = "place-pin-marker";
    el.setAttribute("role", "button");
    el.tabIndex = 0;
    el.setAttribute("aria-label", `${place.name} — show details`);
    const markerIcon = poiIconSVG(badge.iconKind || poiKindFromBadge(badge), 12);
    el.innerHTML = `<svg aria-hidden="true" width="36" height="46" viewBox="0 0 24 32" fill="none"><path d="M12 0C5.373 0 0 5.373 0 12c0 9 12 20 12 20s12-11 12-20c0-6.627-5.373-12-12-12z" fill="${badge.bg}"/><circle cx="12" cy="11" r="5.5" fill="#ffffff"/><foreignObject x="6" y="5" width="12" height="12"><div xmlns="http://www.w3.org/1999/xhtml" style="display:flex;color:${badge.bg};width:12px;height:12px">${markerIcon}</div></foreignObject></svg>`;
    placeMarker = new maplibregl.Marker({ element: el, anchor: "bottom" })
      .setLngLat([place.lon, place.lat])
      .addTo(map);

    el.addEventListener("click", (event) => {
      event.stopPropagation();
      showMapPoiPopup(place);
    });
    el.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        showMapPoiPopup(place);
      }
    });

    map.flyTo({
      center: [place.lon, place.lat],
      zoom: Math.max(map.getZoom(), 16),
      padding: fitPadding(),
      duration: 800
    });

    const nearby = findNearbyStops(place.lat, place.lon, 500);
    const nearbyRouteIds = new Set();
    for (const nb of nearby) {
      for (const rid of (nb.stop.routes || [])) {
        nearbyRouteIds.add(rid);
      }
    }
    const routes = [...nearbyRouteIds].map((rid) => RBY[rid]).filter(Boolean).sort(tagOrder);

    const placeTitle = place.name;
    const placeSubtitle = place.desc ? `${place.desc} · ${badge.label}` : badge.label;

    let html = `${backBtn}
      <div class="hero stop-hero" style="cursor:default">
        <span class="stop-glyph big" style="background:${badge.bg};color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:20px" aria-hidden="true">${poiIconSVG(badge.iconKind || poiKindFromBadge(badge), 18)}</span>
        <div>
          <h2>${esc(placeTitle)}</h2>
          <p>${esc(placeSubtitle)}</p>
        </div>
      </div>
      <div class="card-actions">
        <button type="button" class="action-btn share-btn press" id="placeShareBtn" aria-label="Share location">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
          <span>Share</span>
        </button>
      </div>
      ${directionsHTML(place.lat, place.lon, place.name)}`;

    if (routes.length) {
      html += `<h3 class="section" style="margin-top:16px">${routes.length} transit route${routes.length === 1 ? "" : "s"} within walking distance</h3>${routeRows(routes)}`;
    } else {
      html += `<div class="empty" style="padding:16px;font-size:var(--fs-footnote)">No frequent transit stops within 500 meters of this address. Tap “Plan trip here” above to find transit connections across Puget Sound.</div>`;
    }

    setView(html);
    openSheet("half");
    setPanelShell("place", placeTitle, () => {
      clearPlaceMarker();
      panelView = "home";
      showHome();
    });

    $("#placeShareBtn")?.addEventListener("click", () => {
      const q = encodeURIComponent(`${place.lat},${place.lon}`);
      shareTarget({
        title: `${place.name} · Puget Sound Transit Map`,
        text: `Puget Sound Transit Map location: ${place.name}`,
        url: `https://www.google.com/maps/search/?api=1&query=${q}`
      });
    });

    for (const b of body().querySelectorAll("[data-route]")) {
      b.addEventListener("click", () => selectRoute(b.dataset.route));
      previewOnHover(b);
    }
  }

  let searchDebounceTimer = null;
  let currentSearchResults = [];
  let relatedSearchResults = [];
  let activeSearchIdx = -1;

  function setupSearch() {
    const input = $("#q"), box = $("#results");

    const rowHTML = (it, i, attr = "data-i") => {
      const isAct = attr === "data-i" && i === activeSearchIdx;
      const actAttrs = isAct ? ' active" aria-current="true' : "";
      if (it.kind === "route") return `<button type="button" class="result${actAttrs}" ${attr}="${i}">${badgeHTML(it.r)}<span class="txt"><span class="name">${esc(routeTitle(it.r))}</span><span class="desc">${esc(it.r.name)}</span></span></button>`;
      if (it.kind === "trail") {
        const p = it.f.properties;
        const icon = bikeIcon(p.k, 17);
        const cat = bikeKindName(p.k, p);
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph" aria-hidden="true">${icon}</span><span class="txt"><span class="name">${esc(p.name)}</span><span class="desc">${esc(cat)}${p.length_mi ? ` · ${p.length_mi} mi` : ""}${p.surface === "unpaved" ? " · Gravel" : ""}${p.region ? ` (${esc(p.region)})` : ""}</span></span></button>`;
      }
      if (it.kind === "guide") {
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph is-accent" aria-hidden="true">${poiIconSVG(it.icon, 18)}</span><span class="txt"><span class="name">${esc(it.title)}</span><span class="desc">${esc(it.desc)}</span></span></button>`;
      }
      if (it.kind === "dest") {
        const d = it.d;
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph poi-search-glyph" aria-hidden="true" style="--tile-c:${poiColor(d.kind)}">${poiIconSVG(d.kind, 18)}</span><span class="txt"><span class="name">${esc(d.name)}</span><span class="desc">${esc(poiKindTitle(d.kind))} · ${esc(d.short)}</span></span></button>`;
      }
      if (it.kind === "pr") {
        const pr = it.pr;
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph is-pr" aria-hidden="true">${poiIconSVG("pr", 18)}</span><span class="txt"><span class="name">${esc(pr.name)}</span><span class="desc">${nWord(pr.stalls, "stall")} · ${esc(pr.bikes)}</span></span></button>`;
      }
      if (it.kind === "hill") {
        const h = it.hill;
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph is-warn" aria-hidden="true">${poiIconSVG("alert", 18)}</span><span class="txt"><span class="name">${esc(h.short)} <span class="incline-badge">${h.grade}</span></span><span class="desc">${esc(h.location)}</span></span></button>`;
      }
      if (it.kind === "address") {
        const p = it.place;
        const badge = p.badge || getPlaceBadge(p);
        const iconKind = badge.iconKind || poiKindFromBadge(badge);
        const tint = iconKind === "ferry_terminal" ? " is-ferry" : iconKind === "transit_center" ? " is-tc" : iconKind === "station" ? " is-rail" : iconKind === "pr" ? " is-pr" : "";
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph poi-search-glyph${tint}" aria-hidden="true"${tint ? "" : ` style="--tile-c:${poiColor(iconKind)}"`}>${poiIconSVG(iconKind, 18)}</span><span class="txt"><span class="name">${esc(p.name)}</span><span class="desc">${esc(p.desc)}${p.desc ? " · " : ""}${esc(badge.label)}</span></span></button>`;
      }
      if (it.kind === "station") {
        const isFerry = it.s.kind === "ferry" || it.s.id.includes("wsf") || it.s.id.includes("ferry") || /ferry|water taxi|dock|pier 50|pier 52/i.test(it.s.name);
        const isTc = /transit center|transfer center|transfer station/i.test(it.s.name);
        const iconKind = isFerry ? "ferry_terminal" : isTc ? "transit_center" : "station";
        const cls = isFerry ? "is-ferry" : isTc ? "is-tc" : "is-rail";
        const sub = isFerry ? "Ferry terminal" : isTc ? "Transit center" : "Station";
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph ${cls}" aria-hidden="true">${poiIconSVG(iconKind, 18)}</span><span class="txt"><span class="name">${esc(it.s.name)}</span><span class="desc">${esc(sub)}</span></span></button>`;
      }
      if (it.kind === "stop") {
        const isTc = /transit center|transfer center/i.test(it.s.name);
        if (isTc) {
          return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="trail-glyph is-tc" aria-hidden="true">${poiIconSVG("transit_center", 18)}</span><span class="txt"><span class="name">${esc(it.s.name)}</span><span class="desc">${esc([it.s.code ? `Stop #${it.s.code}` : "Transit center bay", it.agency].filter(Boolean).join(" · "))}</span></span></button>`;
        }
        const sub = [it.s.code ? `Bus stop #${it.s.code}` : "Bus stop", it.agency].filter(Boolean).join(" · ");
        return `<button type="button" class="result${actAttrs}" ${attr}="${i}"><span class="stop-glyph" aria-hidden="true"></span><span class="txt"><span class="name">${esc(it.s.name)}</span><span class="desc">${esc(sub)}</span></span></button>`;
      }
      return "";
    };

    const renderResults = (transitItems, addressItems = [], isGeocoding = false, geoFailed = false) => {
      const relatedItems = transitItems.related || [];
      currentSearchResults = [...transitItems, ...addressItems];
      relatedSearchResults = relatedItems;
      if (!currentSearchResults.length && !relatedItems.length) {
        if (isGeocoding) {
          box.innerHTML = `<div class="empty" role="status" aria-live="polite" style="color:var(--muted)">Searching transit &amp; addresses for “${esc(input.value.trim())}”…</div>`;
        } else if (geoFailed) {
          box.innerHTML = `<div class="empty" role="status" aria-live="polite">Address lookup unavailable right now — no local routes or stops match “${esc(input.value.trim())}”.</div>`;
        } else {
          box.innerHTML = `<div class="empty" role="status" aria-live="polite">No routes, stops, stations, or places match “${esc(input.value.trim())}”.</div>`;
        }
        box.hidden = false;
        return;
      }
      activeSearchIdx = Math.max(0, Math.min(activeSearchIdx, Math.max(0, currentSearchResults.length - 1)));
      let html = currentSearchResults.map((it, i) => rowHTML(it, i, "data-i")).join("");
      if (relatedItems.length) {
        html += `<details class="search-related-details"><summary>Related places (${relatedItems.length})</summary>${relatedItems.map((it, i) => rowHTML(it, i, "data-rel-i")).join("")}</details>`;
      }
      if (geoFailed) {
        html += `<div class="empty" role="status" aria-live="polite" style="padding:8px 10px;font-size:var(--fs-caption)">Address lookup unavailable right now · showing local matches.</div>`;
      }
      box.innerHTML = html;
      box.hidden = false;
    };

    const openSearchItem = (it) => {
      if (!it) return;
      box.hidden = true;
      input.value = "";
      input.blur();
      if (it.kind === "route") selectRoute(it.id);
      else if (it.kind === "guide") {
        panelView = it.view;
        if (it.view === "legend") showLegendGuide();
        else if (it.view === "through-routes") showThroughRoutesGuide();
        openSheet("half");
      }
      else if (it.kind === "dest") showDestination(it.d);
      else if (it.kind === "trail") selectTrail(it.f);
      else if (it.kind === "pr") selectPR(it.pr);
      else if (it.kind === "hill") selectHill(it.hill);
      else if (it.kind === "address") showPlaceCard(it.place);
      else selectStop(it.id);
      focusPanelHeading();
    };
    const choose = (i) => openSearchItem(currentSearchResults[i]);

    let lastTransitItems = [];
    // bumped whenever the results are dismissed or the query changes, so a slow address lookup
    // can't reopen the list or move the map after the user has moved on
    let searchGen = 0;
    const onSearchInput = () => {
      const gen = ++searchGen;
      const val = input.value.trim();
      if (!val) {
        box.hidden = true;
        currentSearchResults = [];
        relatedSearchResults = [];
        return;
      }
      lastTransitItems = search(val);
      activeSearchIdx = lastTransitItems.length ? 0 : -1;
      // purely numeric queries (routes and stop IDs like "545" or "7002") stay strictly local
      const numericOnly = /^\d+$/.test(val);
      const willGeocode = val.length >= 3 && !numericOnly;
      renderResults(lastTransitItems, [], willGeocode && !lastTransitItems.length, false);

      if (willGeocode) {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(async () => {
          if (input.value.trim() !== val || gen !== searchGen) return;
          const pois = await searchAddressesAndPois(val);
          if (input.value.trim() !== val || gen !== searchGen) return;
          const addressItems = pois.map((p) => ({ kind: "address", place: p }));
          renderResults(lastTransitItems, addressItems, false, !!searchAddressesAndPois.lastFailed && !addressItems.length);
        }, 220);
      }
    };

    input.addEventListener("input", onSearchInput);
    input.addEventListener("focus", () => {
      openSheet("full");
      onSearchInput();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!currentSearchResults.length) return;
        const n = currentSearchResults.length;
        activeSearchIdx = activeSearchIdx < 0
          ? (e.key === "ArrowDown" ? 0 : n - 1)
          : (activeSearchIdx + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        box.querySelectorAll(".result[data-i]").forEach((el, i) => {
          const on = i === activeSearchIdx;
          el.classList.toggle("active", on);
          if (on) el.setAttribute("aria-current", "true");
          else el.removeAttribute("aria-current");
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (currentSearchResults.length > 0) {
          choose(Math.max(0, activeSearchIdx));
        } else if (input.value.trim().length >= 3) {
          const val = input.value.trim();
          const gen = ++searchGen;
          showToast("Locating address…");
          searchAddressesAndPois(val).then((pois) => {
            if (gen !== searchGen || input.value.trim() !== val) return; // dismissed or edited meanwhile
            if (pois.length) {
              box.hidden = true;
              input.value = "";
              input.blur();
              showPlaceCard(pois[0]);
              focusPanelHeading();
            } else {
              showToast("No matching address found");
            }
          });
        }
      } else if (e.key === "Escape") {
        searchGen++;
        if (!box.hidden) {
          box.hidden = true;
          e.preventDefault();
        } else {
          input.blur();
        }
      }
    });
    box.addEventListener("click", (e) => {
      const rel = e.target.closest("[data-rel-i]");
      if (rel) { openSearchItem(relatedSearchResults[+rel.dataset.relI]); return; }
      const b = e.target.closest(".result[data-i]");
      if (b) choose(+b.dataset.i);
    });
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search")) { searchGen++; box.hidden = true; }
    });
  }

  // ---------------------------------------------------------------- Dynamic A to B Trip Planner
  let dirOrigin = null;      // { lat, lon, name, isLocation }
  let dirDest = null;        // { lat, lon, name, isLocation }
  let currentItineraries = [];
  let selectedItinerary = null;
  let dirActiveField = null; // "orig" or "dest" or null
  let dirDebounceTimer = null;
  let plannerStopsCache = null;
  let dirTimeMode = "leave-now";
  let dirTimeValue = "";
  const PLANNER_MAX_AHEAD_MS = 90 * 24 * 60 * 60 * 1000; // Extended 90-day forward planning range

  // The picker works in Seattle clock time whatever the computer's time zone: dirTimeValue is a
  // Pacific wall-clock "YYYY-MM-DDTHH:MM", held in local Date objects only for their date maths.
  function wallNow(plusMin = 0) {
    const p = Object.fromEntries(PT_FMT.formatToParts(new Date(Date.now() + plusMin * 60000)).map((x) => [x.type, x.value]));
    return new Date(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  }
  // The instant a Pacific wall-clock value names (picker and alerts). GTFS uses serviceStart.
  function wallToInstant(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || "");
    if (!m) return new Date(NaN);
    const want = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    let t = want + 8 * 3600000;
    for (let i = 0; i < 3; i++) {
      const p = Object.fromEntries(PT_FMT.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
      const got = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
      if (got === want) break;
      t += want - got;
    }
    return new Date(t);
  }

  function localDateTimeValue(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (!Number.isFinite(d.getTime())) return "";
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
  }

  function formatDirTimeDisplay(date) {
    if (!date || !Number.isFinite(date.getTime())) return "";
    const now = wallNow();
    const isToday = date.toDateString() === now.toDateString();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1); // not + 24 h: a day is 23 or 25 at a clock change
    const isTomorrow = date.toDateString() === tomorrow.toDateString();

    const timeStr = new Intl.DateTimeFormat("en-US", {
      hour: "numeric", minute: "2-digit"
    }).format(date);

    let dayStr;
    if (isToday) {
      dayStr = "Today";
    } else if (isTomorrow) {
      dayStr = "Tomorrow";
    } else {
      dayStr = new Intl.DateTimeFormat("en-US", {
        weekday: "short", month: "short", day: "numeric"
      }).format(date);
    }
    return `${dayStr} · ${timeStr}`;
  }

  function getDirPlanningTime() {
    const now = new Date();
    if (dirTimeMode === "leave-now") return { ...pacificAt(now), mode: dirTimeMode };
    const selected = wallToInstant(dirTimeValue);
    const max = now.getTime() + PLANNER_MAX_AHEAD_MS;
    const date = Number.isFinite(selected.getTime()) ? new Date(Math.min(Math.max(selected.getTime(), now.getTime()), max)) : new Date(now.getTime() + 15 * 60000);
    return { ...pacificAt(date), mode: dirTimeMode };
  }

  function plannerTimeLabel(context = getDirPlanningTime()) {
    if (context.mode === "leave-now") return "Leaving now";
    const when = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit"
    }).format(context.date);
    return `${context.mode === "arrive-by" ? "Arrive by" : "Depart at"} ${when}`;
  }

  let calViewYear = null;
  let calViewMonth = null;

  function openCustomDatePicker() {
    const picker = $("#dirCustomPicker");
    const trigger = $("#dirTimeTriggerBtn");
    if (!picker) return;
    picker.hidden = false;
    trigger?.classList.add("is-open");
    trigger?.setAttribute("aria-expanded", "true");
    const curDate = dirTimeValue ? new Date(dirTimeValue) : wallNow(15);
    calViewYear = curDate.getFullYear();
    calViewMonth = curDate.getMonth();
    renderCustomDatePicker();
    if (trigger && document.activeElement === trigger) {
      picker.querySelector(".cal-preset-chip, button:not([disabled]), select")?.focus({ preventScroll: true });
    }
    if (isNarrow()) openSheet("full");
    // on a phone it sits in the sheet's flow: ensure the top presets and picker stay in view
    requestAnimationFrame(() => {
      const head = $("#sheetHead");
      if (!head || !isNarrow()) return;
      const hr = head.getBoundingClientRect(), pr = picker.getBoundingClientRect();
      if (pr.top < hr.top || pr.bottom > hr.bottom) {
        try { picker.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (e) { picker.scrollIntoView(true); }
      }
    });
  }

  function closeCustomDatePicker() {
    const picker = $("#dirCustomPicker");
    const trigger = $("#dirTimeTriggerBtn");
    if (!picker) return;
    const hadFocusInside = document.activeElement && picker.contains(document.activeElement);
    picker.hidden = true;
    trigger?.classList.remove("is-open");
    trigger?.setAttribute("aria-expanded", "false");
    if (hadFocusInside) trigger?.focus();
  }

  function toggleCustomDatePicker() {
    const picker = $("#dirCustomPicker");
    if (!picker) return;
    if (picker.hidden) openCustomDatePicker();
    else closeCustomDatePicker();
  }

  function renderCustomDatePicker() {
    const picker = $("#dirCustomPicker");
    if (!picker || picker.hidden) return;

    const today = wallNow();
    today.setHours(0, 0, 0, 0);
    const maxDate = new Date(today.getTime() + PLANNER_MAX_AHEAD_MS);
    const curDate = dirTimeValue ? new Date(dirTimeValue) : wallNow(15);

    if (calViewYear == null || calViewMonth == null) {
      calViewYear = curDate.getFullYear();
      calViewMonth = curDate.getMonth();
    }

    // Quick Date Presets
    const dow = today.getDay(); // 0 = Sun, 6 = Sat
    const daysUntilSat = (6 - dow + 7) % 7 || 7;
    const daysUntilSun = (7 - dow + 7) % 7 || 7;
    const daysUntilMon = (8 - dow + 7) % 7 || 7;

    // count calendar days, not 24-hour blocks: the day clocks fall back is 25 hours long
    const daysAhead = (n) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
    const presets = [
      { label: "Today", date: daysAhead(0) },
      { label: "Tomorrow", date: daysAhead(1) },
      { label: dow === 6 ? "This Sun" : "This Sat", date: daysAhead(dow === 6 ? 1 : daysUntilSat) },
      { label: "Next Mon", date: daysAhead(daysUntilMon) }
    ];

    let presetsHtml = '<div class="cal-presets" role="group" aria-label="Quick dates">';
    for (const p of presets) {
      const yyyy = p.date.getFullYear();
      const mm = String(p.date.getMonth() + 1).padStart(2, "0");
      const dd = String(p.date.getDate()).padStart(2, "0");
      const pStr = `${yyyy}-${mm}-${dd}`;
      const isActive = curDate.toDateString() === p.date.toDateString();
      presetsHtml += `<button type="button" class="cal-preset-chip ${isActive ? "is-active" : ""}" data-preset-date="${pStr}" aria-pressed="${isActive}">${p.label}</button>`;
    }
    presetsHtml += '</div>';

    // Month Navigation
    const minMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const maxMonth = new Date(maxDate.getFullYear(), maxDate.getMonth(), 1);
    const viewMonthDate = new Date(calViewYear, calViewMonth, 1);
    const canPrev = viewMonthDate > minMonth;
    const canNext = viewMonthDate < maxMonth;
    const monthTitle = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(viewMonthDate);

    const monthNavHtml = `
      <div class="cal-month-nav">
        <button type="button" class="cal-nav-btn" id="calPrevMonth" ${canPrev ? "" : "disabled"} aria-label="Previous month">‹</button>
        <span class="cal-month-title" aria-live="polite">${monthTitle}</span>
        <button type="button" class="cal-nav-btn" id="calNextMonth" ${canNext ? "" : "disabled"} aria-label="Next month">›</button>
      </div>
    `;

    // Weekdays
    const weekdaysHtml = `
      <div class="cal-weekdays" aria-hidden="true">
        <span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span>
      </div>
    `;

    // Days Grid
    const startDay = new Date(calViewYear, calViewMonth, 1).getDay();
    const daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();
    let gridHtml = `<div class="cal-grid" role="group" aria-label="${esc(monthTitle)}">`;
    for (let i = 0; i < startDay; i++) {
      gridHtml += '<span class="cal-empty-cell" aria-hidden="true"></span>';
    }
    const dayLabelFmt = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    for (let d = 1; d <= daysInMonth; d++) {
      const cellDate = new Date(calViewYear, calViewMonth, d, 0, 0, 0);
      const isPast = cellDate < today;
      const isTooFar = cellDate > maxDate;
      const disabled = isPast || isTooFar;
      const isToday = cellDate.toDateString() === today.toDateString();
      const isSelected = cellDate.toDateString() === curDate.toDateString();
      const isWeekend = cellDate.getDay() === 0 || cellDate.getDay() === 6;

      const classes = ["cal-day-cell"];
      if (isSelected) classes.push("is-selected");
      if (isToday) classes.push("is-today");
      if (isWeekend) classes.push("is-weekend");

      const yyyy = calViewYear;
      const mm = String(calViewMonth + 1).padStart(2, "0");
      const dd = String(d).padStart(2, "0");
      const dateVal = `${yyyy}-${mm}-${dd}`;
      const dateLabel = dayLabelFmt.format(cellDate);

      gridHtml += `<button type="button" class="${classes.join(" ")}" data-cal-date="${dateVal}" ${disabled ? "disabled" : ""} aria-label="${esc(dateLabel)}" aria-pressed="${isSelected}"${isToday ? ' aria-current="date"' : ""}>${d}</button>`;
    }
    gridHtml += '</div>';

    // Time Section
    const h24 = curDate.getHours();
    const m = curDate.getMinutes();
    const ampm = h24 >= 12 ? "PM" : "AM";
    let h12 = h24 % 12;
    if (h12 === 0) h12 = 12;
    let hourOptions = "";
    for (let h = 1; h <= 12; h++) {
      hourOptions += `<option value="${h}" ${h === h12 ? "selected" : ""}>${h}</option>`;
    }
    let minuteOptions = "";
    // five-minute steps, plus the time's own minute when it's between them: rounding 9:58 to the
    // nearest step gave ":00" under hour 9, and touching the hour then set 9:00
    const minutes = [...new Set([...Array(12).keys()].map((i) => i * 5).concat(m))].sort((x, y) => x - y);
    for (const min of minutes) {
      const minStr = String(min).padStart(2, "0");
      minuteOptions += `<option value="${min}" ${min === m ? "selected" : ""}>:${minStr}</option>`;
    }

    const timeSecHtml = `
      <div class="cal-time-sec">
        <div class="cal-time-row">
          <div class="cal-time-selectors">
            <select class="cal-select" id="calHourSelect" aria-label="Hour">${hourOptions}</select>
            <span class="cal-time-colon">:</span>
            <select class="cal-select" id="calMinuteSelect" aria-label="Minute">${minuteOptions}</select>
            <div class="cal-ampm-wrap" role="group" aria-label="AM or PM">
              <button type="button" class="cal-ampm-btn ${ampm === "AM" ? "is-active" : ""}" data-ampm="AM" aria-pressed="${ampm === "AM"}">AM</button>
              <button type="button" class="cal-ampm-btn ${ampm === "PM" ? "is-active" : ""}" data-ampm="PM" aria-pressed="${ampm === "PM"}">PM</button>
            </div>
          </div>
        </div>
        <div class="cal-quick-times" role="group" aria-label="Quick times">
          <button type="button" class="cal-qtime-btn" data-qtime="now">Now</button>
          <button type="button" class="cal-qtime-btn" data-qtime="8:00 AM">8:00 AM</button>
          <button type="button" class="cal-qtime-btn" data-qtime="12:00 PM">12:00 PM</button>
          <button type="button" class="cal-qtime-btn" data-qtime="5:30 PM">5:30 PM</button>
          <button type="button" class="cal-qtime-btn" data-qtime="9:00 PM">9:00 PM</button>
        </div>
      </div>
    `;

    // Footer
    const footerHtml = `
      <div class="cal-footer">
        <button type="button" class="cal-reset-btn" id="calResetNow">Reset to now</button>
        <button type="button" class="cal-done-btn press" id="calDoneBtn">Done</button>
      </div>
    `;

    const activeEl = document.activeElement;
    let refocusSel = null;
    if (activeEl && picker.contains(activeEl)) {
      if (activeEl.id) refocusSel = `#${CSS.escape(activeEl.id)}`;
      else if (activeEl.dataset.presetDate) refocusSel = `[data-preset-date="${CSS.escape(activeEl.dataset.presetDate)}"]`;
      else if (activeEl.dataset.calDate) refocusSel = `[data-cal-date="${CSS.escape(activeEl.dataset.calDate)}"]`;
      else if (activeEl.dataset.ampm) refocusSel = `[data-ampm="${CSS.escape(activeEl.dataset.ampm)}"]`;
      else if (activeEl.dataset.qtime) refocusSel = `[data-qtime="${CSS.escape(activeEl.dataset.qtime)}"]`;
    }
    picker.innerHTML = `${presetsHtml}${monthNavHtml}${weekdaysHtml}${gridHtml}${timeSecHtml}${footerHtml}`;
    if (refocusSel) {
      const nextEl = picker.querySelector(refocusSel);
      if (nextEl && !nextEl.disabled) nextEl.focus({ preventScroll: true });
      else picker.querySelector("#calNextMonth:not([disabled]), #calPrevMonth:not([disabled]), .cal-day-cell:not([disabled])")?.focus({ preventScroll: true });
    }
  }

  let _planTripDebounce = null;
  function scheduleTripPlan(delayMs = 0) {
    if (_planTripDebounce) {
      clearTimeout(_planTripDebounce);
      _planTripDebounce = null;
    }
    if (delayMs <= 0) {
      if (dirOrigin && dirDest) executeTripPlan();
      return;
    }
    _planTripDebounce = setTimeout(() => {
      _planTripDebounce = null;
      if (dirOrigin && dirDest) executeTripPlan();
    }, delayMs);
  }

  function handleCustomPickerClick(e) {
    const target = e.target.closest("button");
    if (!target) return;

    const curDate = dirTimeValue ? new Date(dirTimeValue) : wallNow(15);

    if (target.id === "calPrevMonth") {
      calViewMonth--;
      if (calViewMonth < 0) { calViewMonth = 11; calViewYear--; }
      renderCustomDatePicker();
      return;
    }

    if (target.id === "calNextMonth") {
      calViewMonth++;
      if (calViewMonth > 11) { calViewMonth = 0; calViewYear++; }
      renderCustomDatePicker();
      return;
    }

    if (target.dataset.presetDate) {
      const [y, m, d] = target.dataset.presetDate.split("-").map(Number);
      calViewYear = y;
      calViewMonth = m - 1;
      const newDate = new Date(y, m - 1, d, curDate.getHours(), curDate.getMinutes());
      dirTimeValue = localDateTimeValue(newDate);
      syncDirTimeControls();
      scheduleTripPlan(60);
      return;
    }

    if (target.dataset.calDate) {
      const [y, m, d] = target.dataset.calDate.split("-").map(Number);
      const newDate = new Date(y, m - 1, d, curDate.getHours(), curDate.getMinutes());
      dirTimeValue = localDateTimeValue(newDate);
      syncDirTimeControls();
      scheduleTripPlan(60);
      return;
    }

    if (target.dataset.ampm) {
      const targetAMPM = target.dataset.ampm;
      let h = curDate.getHours();
      if (targetAMPM === "PM" && h < 12) h += 12;
      if (targetAMPM === "AM" && h >= 12) h -= 12;
      const newDate = new Date(curDate.getFullYear(), curDate.getMonth(), curDate.getDate(), h, curDate.getMinutes());
      dirTimeValue = localDateTimeValue(newDate);
      syncDirTimeControls();
      scheduleTripPlan(60);
      return;
    }

    if (target.dataset.qtime) {
      const q = target.dataset.qtime;
      let newH = curDate.getHours(), newM = curDate.getMinutes();
      let onDate = curDate;
      if (q === "now") {
        // "Now" is today's date too: just before midnight the default time is already tomorrow's.
        // Minute 60 rolls over into the next hour, and the next day.
        onDate = wallNow();
        newH = onDate.getHours();
        newM = Math.ceil(onDate.getMinutes() / 5) * 5;
      } else if (q === "8:00 AM") { newH = 8; newM = 0; }
      else if (q === "12:00 PM") { newH = 12; newM = 0; }
      else if (q === "5:30 PM") { newH = 17; newM = 30; }
      else if (q === "9:00 PM") { newH = 21; newM = 0; }

      const newDate = new Date(onDate.getFullYear(), onDate.getMonth(), onDate.getDate(), newH, newM);
      if (q === "now") { calViewYear = newDate.getFullYear(); calViewMonth = newDate.getMonth(); }
      dirTimeValue = localDateTimeValue(newDate);
      syncDirTimeControls();
      scheduleTripPlan(60);
      return;
    }

    if (target.id === "calResetNow") {
      dirTimeValue = localDateTimeValue(wallNow(15));
      calViewYear = null;
      calViewMonth = null;
      syncDirTimeControls();
      scheduleTripPlan(0);
      return;
    }

    if (target.id === "calDoneBtn") {
      closeCustomDatePicker();
      scheduleTripPlan(0);
      return;
    }
  }

  function handleCustomPickerChange(e) {
    const curDate = dirTimeValue ? new Date(dirTimeValue) : wallNow(15);
    const hourSelect = $("#calHourSelect");
    const minuteSelect = $("#calMinuteSelect");
    if (!hourSelect || !minuteSelect) return;

    const h12 = parseInt(hourSelect.value, 10);
    const min = parseInt(minuteSelect.value, 10);
    const isPM = $("#dirCustomPicker .cal-ampm-btn[data-ampm='PM']")?.classList.contains("is-active");
    const h24 = (h12 % 12) + (isPM ? 12 : 0);

    const newDate = new Date(curDate.getFullYear(), curDate.getMonth(), curDate.getDate(), h24, min);
    dirTimeValue = localDateTimeValue(newDate);
    syncDirTimeControls();
    scheduleTripPlan(60);
  }

  function syncDirTimeControls() {
    const now = wallNow();
    const input = $("#dirTimeInput");
    const wrap = $("#dirTimeInputWrap");
    const label = $("#dirTimeLabel");
    const display = $("#dirTimeDisplay");
    if (!dirTimeValue && dirTimeMode !== "leave-now") dirTimeValue = localDateTimeValue(new Date(now.getTime() + 15 * 60000));
    if (input) {
      input.min = localDateTimeValue(now);
      input.max = localDateTimeValue(new Date(now.getTime() + PLANNER_MAX_AHEAD_MS));
      input.value = dirTimeValue || localDateTimeValue(new Date(now.getTime() + 15 * 60000));
    }
    if (wrap) wrap.hidden = dirTimeMode === "leave-now";
    if (label) label.textContent = dirTimeMode === "arrive-by" ? "Arrive by" : "Depart at";
    if (display) {
      const selectedDate = dirTimeValue ? new Date(dirTimeValue) : new Date(now.getTime() + 15 * 60000);
      display.textContent = formatDirTimeDisplay(selectedDate);
    }
    for (const button of document.querySelectorAll("[data-plan-time]")) {
      button.classList.toggle("is-active", button.dataset.planTime === dirTimeMode);
      button.setAttribute("aria-pressed", button.dataset.planTime === dirTimeMode ? "true" : "false");
    }
    renderCustomDatePicker();
  }

  function distMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function getPlannerStops() {
    if (plannerStopsCache) return plannerStopsCache;
    plannerStopsCache = [];
    const seen = new Set();
    for (const s of (STOPS?.stations || [])) {
      if (!seen.has(s.id)) { seen.add(s.id); plannerStopsCache.push({ ...s, isStation: true }); }
    }
    for (const s of (STOPS?.stops || [])) {
      if (!s.ext && !seen.has(s.id)) { seen.add(s.id); plannerStopsCache.push(s); }
    }
    return plannerStopsCache;
  }

  let stopToStationCache = null;
  function getStopToStation() {
    if (stopToStationCache) return stopToStationCache;
    stopToStationCache = new Map();
    for (const st of (STOPS?.stations || [])) {
      stopToStationCache.set(st.id, st);
      for (const sid of (st.stops || [])) stopToStationCache.set(sid, st);
    }
    return stopToStationCache;
  }

  let routeEdgesCache = null;
  function getEdgesForRoute(ridx) {
    if (!NET || !NET.edges) return [];
    if (!routeEdgesCache) {
      routeEdgesCache = new Map();
      for (let k = 0; k < NET.edges.length; k++) {
        const e = NET.edges[k];
        for (const r of (e.l || [])) {
          if (!routeEdgesCache.has(r)) routeEdgesCache.set(r, []);
          routeEdgesCache.get(r).push(e);
        }
      }
    }
    return routeEdgesCache.get(ridx) || [];
  }

  function findNearestEdgePt(edges, lon, lat) {
    let bestE = null, bestIdx = 0, bestD = Infinity;
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      for (let i = 0; i < e.c.length; i++) {
        const d = distMeters(lat, lon, e.c[i][1], e.c[i][0]);
        if (d < bestD) {
          bestD = d;
          bestE = e;
          bestIdx = i;
        }
      }
    }
    return { edge: bestE, idx: bestIdx, dist: bestD };
  }

  function getRouteSegmentGeometry(routeIdx, boardStop, alightStop, intermediateStopIds = []) {
    if (routeIdx == null || !boardStop || !alightStop) return [];

    const targetRoute = LINES[routeIdx];
    const isWaterRoute = targetRoute && (targetRoute.cat === "ferry" || targetRoute.cat === "watertaxi");
    const isRailRoute = targetRoute && (targetRoute.cat === "link" || targetRoute.cat === "sounder" || targetRoute.cat === "monorail" || targetRoute.cat === "amtrak");

    const isEdgeModalMatch = (e) => {
      if (!e || !e.l || !e.l.length) return !isWaterRoute;
      const hasWater = e.l.some((idx) => {
        const r = LINES[idx];
        return r && (r.cat === "ferry" || r.cat === "watertaxi");
      });
      if (isWaterRoute) return hasWater;
      if (hasWater) return false;

      if (isRailRoute) {
        return e.l.some((idx) => {
          const r = LINES[idx];
          return r && (r.cat === "link" || r.cat === "sounder" || r.cat === "monorail" || r.cat === "amtrak");
        });
      } else {
        // Road / surface bus cannot use dedicated heavy/light rail tracks
        const allRail = e.l.every((idx) => {
          const r = LINES[idx];
          return r && (r.cat === "link" || r.cat === "sounder" || r.cat === "monorail" || r.cat === "amtrak");
        });
        return !allRail;
      }
    };

    const polyLen = (pts) => {
      let len = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        len += distMeters(pts[i][1], pts[i][0], pts[i + 1][1], pts[i + 1][0]);
      }
      return len;
    };

    const qk = (c) => Math.round(c[0] * 100000) + "," + Math.round(c[1] * 100000);

    function solveDijkstra(graphEdges, bNear, aNear, bStop, aStop, costFn = null) {
      if (!graphEdges || !graphEdges.length || !bNear || !bNear.edge || !aNear || !aNear.edge) return null;
      const adj = new Map();
      function addEdge(u, v, cost, pts) {
        if (!adj.has(u)) adj.set(u, []);
        adj.get(u).push({ to: v, cost, pts });
      }

      for (const e of graphEdges) {
        if (!isEdgeModalMatch(e)) continue;
        const u = qk(e.c[0]), v = qk(e.c[e.c.length - 1]);
        const len = polyLen(e.c);
        const cost = costFn ? costFn(e, len) : len;
        addEdge(u, v, cost, e.c);
        addEdge(v, u, cost, [...e.c].reverse());
      }

      const sNode = "START", tNode = "END";
      const eB = bNear.edge, iB = bNear.idx;
      const eA = aNear.edge, iA = aNear.idx;

      const ptsTo0 = [...eB.c.slice(0, iB + 1)].reverse();
      const ptsToEnd = eB.c.slice(iB);
      addEdge(sNode, qk(eB.c[0]), polyLen(ptsTo0), ptsTo0);
      addEdge(sNode, qk(eB.c[eB.c.length - 1]), polyLen(ptsToEnd), ptsToEnd);

      const ptsFrom0 = eA.c.slice(0, iA + 1);
      const ptsFromEnd = [...eA.c.slice(iA)].reverse();
      addEdge(qk(eA.c[0]), tNode, polyLen(ptsFrom0), ptsFrom0);
      addEdge(qk(eA.c[eA.c.length - 1]), tNode, polyLen(ptsFromEnd), ptsFromEnd);

      if (eB === eA) {
        const directPts = iB <= iA ? eB.c.slice(iB, iA + 1) : [...eB.c.slice(iA, iB + 1)].reverse();
        addEdge(sNode, tNode, polyLen(directPts), directPts);
        addEdge(tNode, sNode, polyLen(directPts), [...directPts].reverse());
      }

      const dist = new Map(), prev = new Map();
      dist.set(sNode, 0);
      const pq = [[0, sNode]];
      while (pq.length) {
        pq.sort((a, b) => a[0] - b[0]);
        const [d, u] = pq.shift();
        if (u === tNode) break;
        if (d > dist.get(u)) continue;
        for (const edge of (adj.get(u) || [])) {
          const nd = d + edge.cost;
          if (!dist.has(edge.to) || nd < dist.get(edge.to)) {
            dist.set(edge.to, nd);
            prev.set(edge.to, { from: u, pts: edge.pts });
            pq.push([nd, edge.to]);
          }
        }
      }

      if (prev.has(tNode)) {
        let path = [];
        let cur = tNode;
        while (cur !== sNode) {
          const p = prev.get(cur);
          path = [...p.pts, ...(path.length ? path.slice(1) : [])];
          cur = p.from;
        }
        const raw = [[bStop.lon, bStop.lat], ...path, [aStop.lon, aStop.lat]];
        const out = [];
        for (let i = 0; i < raw.length; i++) {
          if (!i || Math.hypot(raw[i][0] - out[out.length - 1][0], raw[i][1] - out[out.length - 1][1]) > 1e-7) {
            out.push(raw[i]);
          }
        }
        return out;
      }
      return null;
    }

    // 1. First, search on the route's dedicated subgraph
    const routeEdges = getEdgesForRoute(routeIdx);
    let bNearRoute = routeEdges.length ? findNearestEdgePt(routeEdges, boardStop.lon, boardStop.lat) : null;
    let aNearRoute = routeEdges.length ? findNearestEdgePt(routeEdges, alightStop.lon, alightStop.lat) : null;

    if (bNearRoute && bNearRoute.edge && aNearRoute && aNearRoute.edge) {
      const path = solveDijkstra(routeEdges, bNearRoute, aNearRoute, boardStop, alightStop);
      if (path && path.length >= 2) return path;
    }

    // 2. If the route's edges have a gap, bridge across the shared transit network graph.
    // Strongly prioritize edges carrying this route, but allow bridging along existing transit street corridors.
    if (NET && NET.edges && NET.edges.length) {
      const compatibleEdges = NET.edges.filter(isEdgeModalMatch);
      const bNear = (bNearRoute && bNearRoute.edge) ? bNearRoute : findNearestEdgePt(compatibleEdges, boardStop.lon, boardStop.lat);
      const aNear = (aNearRoute && aNearRoute.edge) ? aNearRoute : findNearestEdgePt(compatibleEdges, alightStop.lon, alightStop.lat);

      if (bNear && bNear.edge && aNear && aNear.edge && bNear.dist < 3500 && aNear.dist < 3500) {
        const path = solveDijkstra(compatibleEdges, bNear, aNear, boardStop, alightStop, (e, len) => {
          const hasRoute = e.l && e.l.includes(routeIdx);
          return hasRoute ? len : (len * 5 + 50);
        });
        if (path && path.length >= 2) return path;
      }
    }

    // 2.5. Slice from GTFS timetable pattern geometry if available
    if (SCHED && SCHED.patterns) {
      const bMatches = (sid) => sid === boardStop.id || sid === boardStop.key || (boardStop.stops && boardStop.stops.includes(sid));
      const aMatches = (sid) => sid === alightStop.id || sid === alightStop.key || (alightStop.stops && alightStop.stops.includes(sid));
      for (const p of SCHED.patterns) {
        if (p.r === routeIdx && p.c && p.c.length >= 2 && p.s && p.f) {
          const iA = p.s.findIndex(bMatches);
          const iB = p.s.findIndex(aMatches);
          if (iA >= 0 && iB >= 0 && iA !== iB) {
            const from = Math.min(iA, iB), to = Math.max(iA, iB);
            const frac0 = p.f[from], frac1 = p.f[to];
            const startIdx = Math.max(0, Math.floor(frac0 * (p.c.length - 1)));
            const endIdx = Math.min(p.c.length, Math.ceil(frac1 * (p.c.length - 1)) + 1);
            let sliced = p.c.slice(startIdx, endIdx);
            if (iA > iB) sliced = [...sliced].reverse();
            if (sliced.length >= 2) {
              return [[boardStop.lon, boardStop.lat], ...sliced, [alightStop.lon, alightStop.lat]];
            }
          }
        }
      }
    }

    // 3. If intermediate stops exist, chain consecutive stop segments
    if (intermediateStopIds && intermediateStopIds.length) {
      const stopsSeq = [boardStop, ...intermediateStopIds.map((sid) => stopIndex[sid]).filter(Boolean), alightStop];
      let composite = [];
      for (let i = 0; i < stopsSeq.length - 1; i++) {
        const sA = stopsSeq[i], sB = stopsSeq[i + 1];
        const seg = getRouteSegmentGeometry(routeIdx, sA, sB, []);
        if (seg && seg.length >= 2) {
          composite = [...composite, ...(composite.length ? seg.slice(1) : seg)];
        } else {
          composite.push([sA.lon, sA.lat], [sB.lon, sB.lat]);
        }
      }
      if (composite.length >= 2) return composite;
    }

    // 4. Fallback to connecting known stops
    const coords = [[boardStop.lon, boardStop.lat]];
    for (const sid of (intermediateStopIds || [])) {
      const s = stopIndex[sid];
      if (s) coords.push([s.lon, s.lat]);
    }
    coords.push([alightStop.lon, alightStop.lat]);
    return coords;
  }

  function findNearbyStops(lat, lon, maxDist = 850, maxRailDist = 1500) {
    const stops = getPlannerStops();
    const res = [];
    for (const s of stops) {
      const isRail = s.isStation || (s.routes || []).some((rid) => {
        const r = RBY[rid];
        return r && (r.cat === "link" || r.cat === "sounder" || r.cat === "streetcar" || r.cat === "ferry");
      });
      const limit = isRail ? maxRailDist : maxDist;
      const d = distMeters(lat, lon, s.lat, s.lon);
      if (d <= limit) res.push({ stop: s, dist: d, isRail });
    }
    res.sort((a, b) => a.dist - b.dist);
    return res;
  }

  function getStopKeyArr(stop) {
    if (!stop) return [];
    if (stop._keyArr) return stop._keyArr;
    const s = new Set();
    if (stop.key) s.add(stop.key);
    if (stop.id) s.add(stop.id);
    for (const sid of (stop.stops || [])) {
      s.add(sid);
      const st = stopIndex[sid];
      if (st && st.key) s.add(st.key);
    }
    stop._keyArr = Array.from(s);
    stop._keySet = s;
    return stop._keyArr;
  }

  function getStopKeySet(stop) {
    if (stop && stop._keySet) return stop._keySet;
    getStopKeyArr(stop);
    return stop ? stop._keySet : new Set();
  }

  const _ttCache = new Map();
  // Look up actual timetable departure, arrival, and ride duration for a trip between boardStop and alightStop
  function timetableTripTimes(route, boardStop, alightStop, earliestSec, day, prevDay, planningTime = pacificNow()) {
    if (!SCHED || !DEP || !route || !boardStop || !alightStop) return null;
    const bk0 = boardStop.key || boardStop.id;
    const ak0 = alightStop.key || alightStop.id;
    const cKey = `${route.id}|${bk0}|${ak0}|${earliestSec}|${day}|${prevDay}|${planningTime.ymd || ""}`;
    const cached = _ttCache.get(cKey);
    if (cached !== undefined) return cached;

    const bKeys = getStopKeyArr(boardStop);
    const aKeys = getStopKeySet(alightStop);

    let best = null;
    for (const bk of bKeys) {
      for (const [pi, i] of DEP.get(bk) || []) {
        const p = SCHED.patterns[pi];
        if (!p || !p.f || i >= p.f.length - 1 || (p.nb && p.nb.includes(i))) continue;
        const pRoute = ROUTES[p.r];
        if (!pRoute || pRoute.id !== route.id) continue;

        let j = -1;
        for (let k = i + 1; k < p.s.length; k++) {
          const sid = p.s[k];
          const st = stopIndex[sid];
          if ((aKeys.has(sid) || (st && aKeys.has(st.key))) && !(p.na && p.na.includes(k))) {
            j = k;
            break;
          }
        }
        if (j <= i) continue; // Must visit alight stop after board stop!

        for (const [dayName, off] of [[day, 0], [prevDay, planningTime.prevSpan ?? 86400]]) {
          for (const [s0, du] of (SCHED.byPat[dayName] && SCHED.byPat[dayName].get(pi)) || []) {
            const depTimeSec = exactSchedSec(p, i, s0, du, off);
            if (depTimeSec >= earliestSec - 30) {
              const arrTimeSec = exactSchedSec(p, j, s0, du, off) - (p.w ? p.w[j] || 0 : 0);
              const rideSec = Math.max(60, arrTimeSec - depTimeSec);
              if (!best || depTimeSec < best.depSec) {
                best = {
                  pi,
                  pattern: p,
                  depSec: depTimeSec,
                  arrSec: arrTimeSec,
                  rideSec,
                  rideMin: Math.max(1, Math.round(rideSec / 60)),
                  waitMin: Math.max(0, Math.round((depTimeSec - earliestSec) / 60)),
                  clock: CLOCK.format(schedInstant(planningTime, depTimeSec)),
                };
              }
            }
          }
        }
      }
    }
    _ttCache.set(cKey, best);
    return best;
  }

  // ---------------------------------------------------------------- trip planning: RAPTOR
  // Round-based public transit routing (Delling, Pajor & Werneck, "Round-Based Public Transit
  // Routing", Transportation Science 2015): the algorithm OpenTripPlanner 2 and most current
  // journey planners use. Round k finds the earliest arrival at every stop using at most k
  // vehicles, so a single search returns the best trip for each number of transfers.
  // Every time comes from the agencies' published timetable (schedule.json). Nothing is
  // estimated: a trip the timetable doesn't run is never offered.
  const RAPTOR_MAX_RIDES = 4;          // up to three transfers (bus, ferry, island shuttle...)
  const WALK_MPM = 80;                  // 4.8 km/h, the pace used everywhere else on the site
  const MIN_TRANSFER_SEC = 120;         // to get off one vehicle and onto the next
  const TRANSFER_WALK_M = 360;          // a walk between stops
  const HUB_TRANSFER_WALK_M = 650;      // ...between a station or ferry terminal and a stop
  const WALK_ONLY_MAX_M = 2500;
  // streets are never a straight line: every straight-line walking distance is stretched by this
  // (the usual planner allowance), so a walk is not shown faster than the streets allow
  const WALK_CIRCUITY = 1.2;
  let raptorNet = null;
  const isHubRoute = (r) => r && (r.cat === "link" || r.cat === "sounder" || r.cat === "amtrak" || r.cat === "ferry" || r.cat === "watertaxi" || r.cat === "monorail");

  function raptorNetwork() {
    if (!SCHED) return null;
    if (raptorNet && raptorNet.sched === SCHED) return raptorNet;
    const P = SCHED.patterns;
    const stopId = [], stopIx = new Map(), lat = [], lon = [], hub = [], group = [];
    const ix = (sid) => {
      let i = stopIx.get(sid);
      if (i != null) return i;
      const st = stopIndex[sid];
      if (!st || !Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return -1;
      i = stopId.length;
      // a platform is where it is, not at the middle of its station (boats keep the terminal's place,
      // which the build moves to the dock the map draws)
      const at = st.kind !== "ferry" && st.at ? st.at[st.stops.indexOf(sid)] : null;
      stopIx.set(sid, i); stopId.push(sid); lat.push(at ? at[1] : st.lat); lon.push(at ? at[0] : st.lon);
      hub.push(st.kind === "ferry" || st.kind === "rail" || st.kind === "station" || !!st.isStation || !!(st.stops && st.stops.length > 1));
      group.push(st.key && st.key !== sid ? st.key : null);
      return i;
    };
    const pats = new Array(P.length).fill(null);
    const stopPatsTmp = [];
    for (let pi = 0; pi < P.length; pi++) {
      const p = P[pi], route = ROUTES[p.r];
      if (!route || LINEIDX[route.id] == null || !p.s || !p.f || p.s.length < 2) continue;
      const stops = new Int32Array(p.s.length);
      for (let i = 0; i < p.s.length; i++) {
        const s = stops[i] = ix(p.s[i]);
        if (s < 0) continue;
        (stopPatsTmp[s] || (stopPatsTmp[s] = [])).push(pi, i);
        if (isHubRoute(route)) hub[s] = true;
      }
      let nb = null, na = null;
      if (p.nb) { nb = new Uint8Array(p.s.length); for (const i of p.nb) nb[i] = 1; }
      if (p.na) { na = new Uint8Array(p.s.length); for (const i of p.na) na[i] = 1; }
      pats[pi] = { pi, route, stops, f: p.f, nb, na, w: p.w || null, ri: p.r };
    }
    const n = stopId.length;
    const stopPats = new Array(n);
    for (let s = 0; s < n; s++) stopPats[s] = Int32Array.from(stopPatsTmp[s] || []);
    // a coarse grid (about 450 m cells) for walking distances
    const CELL = 0.004, cellKey = (la, lo) => Math.floor(la / CELL) * 100000 + Math.floor(lo / (CELL * 1.5));
    const grid = new Map();
    for (let s = 0; s < n; s++) {
      const k = cellKey(lat[s], lon[s]);
      let a = grid.get(k);
      if (!a) grid.set(k, a = []);
      a.push(s);
    }
    const near = (la, lo, maxM, fn) => {
      const rLa = Math.ceil(maxM / 111000 / CELL), rLo = Math.ceil(maxM / (111000 * Math.cos(la * Math.PI / 180)) / (CELL * 1.5));
      const ca = Math.floor(la / CELL), co = Math.floor(lo / (CELL * 1.5));
      for (let a = ca - rLa; a <= ca + rLa; a++) for (let o = co - rLo; o <= co + rLo; o++) {
        const cell = grid.get(a * 100000 + o);
        if (!cell) continue;
        for (const s of cell) {
          const d = distMeters(la, lo, lat[s], lon[s]);
          if (d <= maxM) fn(s, d);
        }
      }
    };
    raptorNet = { sched: SCHED, stopId, stopIx, lat, lon, hub, group, pats, stopPats, n, near, foot: [[], []], trips: new Map(), patOf: new Map() };
    return raptorNet;
  }

  // walking transfers from a stop: [stop, seconds, metres, ...], cached
  function raptorFootpaths(net, s, maxWalkM) {
    const cache = net.foot[maxWalkM < TRANSFER_WALK_M ? 1 : 0];
    let out = cache[s];
    if (out) return out;
    const tmp = [];
    const seen = new Set([s]);
    // platforms of one station: a short walk inside the station
    if (net.group[s] != null) {
      const st = stopIndex[net.group[s]];
      for (const sid of (st && st.stops) || []) {
        const q = net.stopIx.get(sid);
        if (q != null && !seen.has(q)) { seen.add(q); tmp.push(q, 60, 50); }
      }
    }
    if (maxWalkM >= TRANSFER_WALK_M) {
      net.near(net.lat[s], net.lon[s], HUB_TRANSFER_WALK_M, (q, d) => {
        if (seen.has(q)) return;
        const limit = net.hub[s] || net.hub[q] ? HUB_TRANSFER_WALK_M : TRANSFER_WALK_M;
        if (d * WALK_CIRCUITY > limit) return; // the cap is on the walk along streets, not the straight line
        if (!walkable(net.lat[s], net.lon[s], net.lat[q], net.lon[q], d)) return; // not across a bay
        seen.add(q);
        tmp.push(q, Math.max(60, Math.round(d * WALK_CIRCUITY / WALK_MPM * 60)), Math.round(d * WALK_CIRCUITY));
      });
    }
    out = Int32Array.from(tmp);
    cache[s] = out;
    return out;
  }

  // The timetable for one service day, per pattern, sorted by departure: trips still running
  // after midnight from the day before, the day itself, and the next morning (for late searches).
  function raptorTrips(net, day, prev, next, from = 0, { prevSpan = 86400, nextSpan = 86400 } = {}) {
    // "from": the earliest second (on the planned day's clock, negative = the evening before) that
    // matters, so an Arrive-by search reaching back before midnight still has the previous day's
    // trips that ended before it
    from = Math.min(0, Math.floor(from / 3600) * 3600);
    const key = `${day}|${prev}|${next}|${from}|${prevSpan}|${nextSpan}`;
    let T = net.trips.get(key);
    if (T) return T;
    const lists = new Map();
    const add = (list, off, lateOnly) => {
      for (const [pi, s0, du] of list || []) {
        if (!net.pats[pi]) continue;
        if (lateOnly && s0 + du + off <= from) continue;
        let a = lists.get(pi);
        if (!a) lists.set(pi, a = []);
        a.push(s0 + off, du, s0);
      }
    };
    add(SCHED.days[prev], -prevSpan, true);
    add(SCHED.days[day], 0, false);
    if (next) add(SCHED.days[next], nextSpan, false);
    T = new Map();
    for (const [pi, a] of lists) {
      const order = [];
      for (let i = 0; i < a.length; i += 3) order.push(i);
      order.sort((x, y) => a[x] - a[y]);
      const s0 = new Float64Array(order.length), du = new Float64Array(order.length), raw = new Float64Array(order.length);
      order.forEach((i, j) => { s0[j] = a[i]; du[j] = a[i + 1]; raw[j] = a[i + 2]; });
      T.set(pi, { s0, du, raw, rawIx: null });
    }
    net.trips.set(key, T);
    return T;
  }

  // Filter whole runs before searching, so the same cancellation applies from every stop and
  // to stay-on-board connections. Keep the cached timetable independent of the current notices.
  function withoutCancelledRuns(T, net, planningTime) {
    if (!planningTime.ymd || !alerts.byRoute.size) return T;
    const today = pacificNow().ymd;
    const ymd = planningTime.ymd;
    const midnight = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6));
    const start = planningTime.prevSpan != null ? planningTime.date.getTime() - planningTime.secs * 1000 : null;
    const clockChange = (planningTime.prevSpan ?? 86400) !== 86400 || (planningTime.nextSpan ?? 86400) !== 86400;
    let filtered = T;
    const cut = new Map(); // route → suspended now, as its card says
    const suspended = (r) => { if (!cut.has(r.id)) cut.set(r.id, isRouteSuspended(r)); return cut.get(r.id); };
    for (const [pi, tt] of T) {
      const pat = net.pats[pi];
      const matches = [];
      for (const a of routeAlerts(pat.route.id)) {
        if (!tripCancellation(a)) continue;
        for (const x of a.scope.trips || []) {
          // With no named stop, only match a departure at the start of the run.
          SCHED.patterns[pi].s.forEach((sid, pos) => {
            const name = stopIndex[sid]?.name;
            if (x.from ? name && cancellationStopMatches(x.from, name) : pos === 0) {
              matches.push({ a, time: x.t, fraction: pat.f[pos] });
            }
          });
        }
      }
      const out = ymd === today && suspended(pat.route) ? routeAlerts(pat.route.id).filter((a) => takesRouteOut(a, pat.route)) : [];
      if (!matches.length && !out.length) continue;
      const at = (sec) => start != null ? start / 1000 + sec
        : wallToInstant(new Date(midnight + sec * 1000).toISOString()).getTime() / 1000 + (sec % 60 + 60) % 60;
      const kept = tt.s0.map((_, i) => i).filter((i) => !out.some((a) => [0, 0.25, 0.5, 0.75, 1].some((f) => alertActive(a, at(tt.s0[i] + f * tt.du[i])))) && !matches.some(({ a, time, fraction }) => {
        const sec = tt.s0[i] + fraction * tt.du[i];
        const wall = clockChange ? pacificAt(new Date(at(sec) * 1000)) : null;
        if (!cancellationTimeMatches(time, wall?.wallSecs ?? sec)) return false;
        if (!a.start && !a.end) return (wall?.ymd ?? new Date(midnight + sec * 1000).toISOString().slice(0, 10).replaceAll("-", "")) === today;
        return alertActive(a, at(sec));
      }));
      if (kept.length === tt.s0.length) continue;
      if (filtered === T) filtered = new Map(T);
      filtered.set(pi, {
        s0: kept.map((i) => tt.s0[i]), du: kept.map((i) => tt.du[i]),
        raw: kept.map((i) => tt.raw[i]), rawIx: null,
      });
    }
    return filtered;
  }

  // The run this vehicle continues as, if the timetable identifies one.
  function throughTrip(T, fpi, ft, ftt) {
    const cache = ((T.through ||= [])[fpi] ||= []);
    if (cache[ft] !== undefined) return cache[ft];
    const list = SCHED.thr?.get(fpi + "|" + ftt.raw[ft]);
    let out = null;
    if (list) for (const [bp, bs] of list) {
      const tt = T.get(bp);
      if (!tt) continue;
      // the same service day as the trip it follows (the lists hold yesterday's, today's and tomorrow's trips)
      const want = ftt.s0[ft] + (bs - ftt.raw[ft]);
      if (!tt.rawIx) {
        tt.rawIx = new Map();
        for (let i = 0; i < tt.s0.length; i++) {
          const key = tt.s0[i] + "|" + tt.raw[i];
          if (!tt.rawIx.has(key)) tt.rawIx.set(key, i);
        }
      }
      const j = tt.rawIx.get(want + "|" + bs);
      if (j == null) continue;
      // If runs start together and split later, we can't tell which one continues.
      if (out) return cache[ft] = null;
      out = [bp, j];
    }
    return cache[ft] = out;
  }

  // seconds a change at stop s from one pattern's route to another's takes: the planner's own two
  // minutes, or more where the agency's feed asks for more (transfers.txt)
  // The rules are indexed once a stop: this is asked for every stop of every route a search looks at.
  function minTransferSec(net, fromPat, pat, s) {
    const rules = SCHED.xferMap;
    if (!rules || !rules.size) return MIN_TRANSFER_SEC;
    const ra = fromPat.ri, rb = pat.ri, key = (a, b) => (a + 1) * 65536 + b + 1; // -1: any route
    if (net.xferRules !== rules) {
      net.xferRules = rules; net.xferStop = []; net.xferRoute = new Map();
      for (const [a, b, t] of rules.get("|") || []) {
        const k = key(a < 0 ? -1 : a, b < 0 ? -1 : b);
        if (t > (net.xferRoute.get(k) || MIN_TRANSFER_SEC)) net.xferRoute.set(k, t);
      }
    }
    const sid = net.stopId[s];
    const here = net.xferStop[s] ||= [sid + "|" + sid, "|" + sid, sid + "|"].flatMap((k) => rules.get(k) || []).filter((x) => x[2] > MIN_TRANSFER_SEC);
    if (!here.length && !net.xferRoute.size) return MIN_TRANSFER_SEC;
    let sec = MIN_TRANSFER_SEC;
    for (const [a, b, t] of here) if ((a < 0 || a === ra) && (b < 0 || b === rb) && t > sec) sec = t;
    if (net.xferRoute.size) for (const k of [key(ra, rb), key(ra, -1), key(-1, rb), key(-1, -1)]) sec = Math.max(sec, net.xferRoute.get(k) || 0);
    return sec;
  }

  // RAPTOR scans one trip at a time within a range. Split wherever the next trip
  // overtakes the previous one. Stop times interpolate between the trip's start and
  // end, so trips ordered at both endpoints keep that order at every stop.
  function raptorRangeEnds(tt, lastFraction) {
    const ends = [];
    for (let i = 1; i < tt.s0.length; i++) {
      if (tt.s0[i] + lastFraction * tt.du[i] < tt.s0[i - 1] + lastFraction * tt.du[i - 1]) ends.push(i);
    }
    ends.push(tt.s0.length);
    return ends;
  }

  // Earliest trip leaving this stop at or after t, in one non-overtaking range. Stop times are kept as
  // shares of the trip, a few hundredths of a second off: a change of exactly two minutes still counts.
  function raptorEarliest({ s0, du }, f, t, first, end) {
    t -= 0.5;
    if (first === end) return -1;
    if (s0[first] + f * du[first] >= t) return first;
    if (first + 1 === end || s0[end - 1] + f * du[end - 1] < t) return -1;
    let lo = first + 1, hi = end - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (s0[m] + f * du[m] < t) lo = m + 1; else hi = m; }
    return lo < end ? lo : -1;
  }

  // One RAPTOR search. access: [[stop, walkSec, metres]], egress: Map(stop -> [walkSec, metres]).
  function raptorSearch(net, T, access, egress, t0, { maxRides = RAPTOR_MAX_RIDES, maxWalkM = TRANSFER_WALK_M, banned = null, scratch = {} } = {}) {
    const n = net.n, R = maxRides;
    const alloc = (rows, k, Type) => rows[k] ||= new Type(n);
    const { arr, kind, setIn, pPat, pTrip, pBoard, pAlight, pFrom, pDist, pWalk } = scratch.rows ||= {
      arr: [], kind: [], setIn: [], pPat: [], pTrip: [], pBoard: [], pAlight: [], pFrom: [], pDist: [], pWalk: [],
    };
    alloc(arr, 0, Float64Array).fill(Infinity);
    alloc(kind, 0, Int8Array).fill(0);
    alloc(setIn, 0, Int8Array).fill(-1);
    let marked = [];
    for (const [s, w] of access) {
      const a = t0 + w;
      if (a < arr[0][s]) { arr[0][s] = a; kind[0][s] = 3; setIn[0][s] = 0; marked.push(s); }
    }
    const results = [];
    let target = Infinity;
    const qpos = (scratch.qpos ||= new Int32Array(net.pats.length)).fill(-1);
    const isMarked = scratch.isMarked ||= new Uint8Array(n);
    const timetable = T.byPattern ||= Array.from({ length: net.pats.length }, (_, pi) => T.get(pi));
    const foot = net.foot[maxWalkM < TRANSFER_WALK_M ? 1 : 0];
    const egressEnds = scratch.egressEnds ||= new Map();
    let lastEgress = egressEnds.get(egress);
    if (!lastEgress) {
      lastEgress = new Int32Array(net.pats.length).fill(-1);
      for (const s of egress.keys()) {
        const sp = net.stopPats[s];
        for (let j = 0; j < sp.length; j += 2) lastEgress[sp[j]] = Math.max(lastEgress[sp[j]], sp[j + 1]);
      }
      egressEnds.set(egress, lastEgress);
    }
    // vehicles a rider reached the end of the line on that go on as another route: pattern -> [{ trip, from }].
    // Kept apart from the stop's best arrival: another line getting there seconds earlier doesn't
    // put the rider off the vehicle (Dec 24: the 24 goes on as the 124, but the D Line was 3 s ahead)
    let stays = new Map();
    const pStay = [];
    for (let k = 1; k <= R && (marked.length || stays.size); k++) {
      // On the last ride only stops that can reach the destination matter.
      const lastRound = k + 1 > R;
      const staying = stays;
      stays = new Map();
      const prevArr = arr[(k - 1) % 2], prevKind = kind[k - 1], prevSet = setIn[k - 1];
      const cur = alloc(arr, k % 2, Float64Array), kd = alloc(kind, k, Int8Array), si = alloc(setIn, k, Int8Array);
      cur.set(prevArr); kd.set(prevKind); si.set(prevSet);
      alloc(pPat, k, Int32Array).fill(0); alloc(pTrip, k, Int32Array).fill(0);
      alloc(pBoard, k, Int16Array).fill(0); alloc(pAlight, k, Int16Array).fill(0);
      alloc(pFrom, k, Int32Array).fill(0); alloc(pDist, k, Int32Array).fill(0); alloc(pWalk, k, Int32Array).fill(0);
      pStay[k] = [];
      const qlist = [];
      for (const s of marked) {
        const sp = net.stopPats[s];
        for (let j = 0; j < sp.length; j += 2) {
          const pi = sp[j], pos = sp[j + 1];
          if (qpos[pi] < 0) { qlist.push(pi); qpos[pi] = pos; } else if (pos < qpos[pi]) qpos[pi] = pos;
        }
      }
      for (const pi of staying.keys()) { if (qpos[pi] < 0) qlist.push(pi); qpos[pi] = 0; }
      const rideMarked = [];
      isMarked.fill(0);
      for (const pi of qlist) {
        const start = qpos[pi]; qpos[pi] = -1;
        if (lastRound && start >= lastEgress[pi]) continue;
        const pat = net.pats[pi], tt = timetable[pi];
        if (!pat || !tt || (banned && banned.has(pat.route.id))) continue;
        const st = pat.stops, f = pat.f, len = st.length, nbArr = pat.nb, naArr = pat.na, dwell = pat.w;
        const stopAt = lastRound ? lastEgress[pi] + 1 : len;
        const { s0, du } = tt;
        const continuing = staying.get(pi);
        const ends = tt.rangeEnds ||= raptorRangeEnds(tt, f[len - 1]);
        for (let range = 0; range < ends.length; range++) {
          const first = range === 0 ? 0 : ends[range - 1], end = ends[range];
          let trip = -1, boardPos = -1, aboard = null;
          for (let pos = start; pos < stopAt; pos++) {
            const s = st[pos];
            if (s < 0) continue;
            const fraction = f[pos], dep = trip < 0 ? Infinity : s0[trip] + fraction * du[trip];
            if (trip >= 0) {
              // in when the vehicle arrives, not when it leaves (it may wait at the stop)
              const a = dep - (dwell ? dwell[pos] || 0 : 0);
              if (a < cur[s] && a < target && !(naArr && naArr[pos]) && (!lastRound || egress.has(s))) {
                cur[s] = a; kd[s] = 1; si[s] = k;
                pPat[k][s] = pi; pTrip[k][s] = trip; pBoard[k][s] = boardPos; pAlight[k][s] = pos;
                pStay[k][s] = aboard;
                if (!isMarked[s]) { isMarked[s] = 1; rideMarked.push(s); }
              }
              if (!lastRound && pos === len - 1 && a < target) {
                const onward = throughTrip(T, pi, trip, tt);
                if (onward) {
                  const [to, next] = onward;
                  if (!stays.has(to)) stays.set(to, []);
                  stays.get(to).push({ trip: next, from: { pi, trip, b: boardPos, a: pos, aboard } });
                }
              }
            }
            if (pos === 0 && continuing) {
              for (const o of continuing) {
                if (o.trip >= first && o.trip < end && (trip < 0 || s0[o.trip] < s0[trip])) { trip = o.trip; boardPos = 0; aboard = o.from; }
              }
            }
            const pa = prevArr[s];
            if (trip === first || pa === Infinity || pos === len - 1 || (nbArr && nbArr[pos])) continue;
            const currentDep = pos === 0 && continuing && trip >= 0 ? s0[trip] + fraction * du[trip] : dep;
            // Only an earlier trip in this range can replace the one we're on.
            const last = (trip < 0 ? end : trip) - 1;
            const lastDep = s0[last] + fraction * du[last];
            if (pa - 0.5 > lastDep) continue;
            // the way we got here decides the buffer: none from the street, two minutes (or the
            // agency's own longer minimum) for a change; a rider staying aboard was put on above
            let buffer = 0;
            const how = prevKind[s];
            if (how === 1 || how === 2) {
              buffer = MIN_TRANSFER_SEC;
              if (pa + buffer - 0.5 > lastDep) continue;
              const r0 = prevSet[s];
              const viaStop = how === 1 ? s : pFrom[r0]?.[s];
              const fromPat = viaStop >= 0 ? net.pats[pPat[r0][viaStop]] : null;
              if (fromPat) buffer = minTransferSec(net, fromPat, pat, s);
            }
            const need = pa + buffer;
            if (need - 0.5 > lastDep) continue;
            const t2 = last === first ? first : raptorEarliest(tt, fraction, need, first, last + 1);
            if (t2 >= 0 && (trip < 0 || s0[t2] + fraction * du[t2] < currentDep)) { trip = t2; boardPos = pos; aboard = null; }
          }
        }
      }
      // walking transfers from every stop a vehicle just reached (from the ride arrivals as
      // they stood before any walk, so a walk never starts from another walk)
      const walkMarked = [], rideArr = rideMarked.map((s) => cur[s]);
      if (!lastRound) for (let i = 0; i < rideMarked.length; i++) {
        const s = rideMarked[i], fp = foot[s] || raptorFootpaths(net, s, maxWalkM);
        for (let j = 0; j < fp.length; j += 3) {
          const q = fp[j], a = rideArr[i] + fp[j + 1];
          if (a < cur[q] && a < target) {
            cur[q] = a; kd[q] = 2; si[q] = k; pFrom[k][q] = s; pDist[k][q] = fp[j + 2]; pWalk[k][q] = fp[j + 1];
            if (!isMarked[q]) { isMarked[q] = 1; walkMarked.push(q); }
          }
        }
      }
      // the destination: walk there from a stop a vehicle reached in this round
      let bestStop = -1;
      for (let i = 0; i < rideMarked.length; i++) {
        const s = rideMarked[i], e = egress.get(s);
        if (!e) continue;
        const a = rideArr[i] + e[0];
        if (a < target) { target = a; bestStop = s; }
      }
      if (bestStop >= 0) results.push({ k, stop: bestStop, arrival: target });
      marked = rideMarked.concat(walkMarked);
    }
    // trace each result back through the rounds
    return results.map(({ k, stop, arrival }) => {
      const legs = [];
      let r = k, s = stop, accessStop = -1;
      for (let guard = 0; guard < 4 * R + 4; guard++) {
        const r0 = setIn[r][s], how = kind[r][s];
        if (how === 3 || r0 <= 0) { accessStop = s; break; }
        if (how === 2 && guard > 0) {
          // a walk, and before it the ride (same round) that reached the stop it starts from
          const from = pFrom[r0][s];
          legs.unshift({ walk: true, from, to: s, metres: pDist[r0][s], sec: pWalk[r0][s] });
          s = from;
        }
        const pi = pPat[r0][s], trip = pTrip[r0][s], b = pBoard[r0][s], a = pAlight[r0][s];
        let leg = { pi, trip, b, a };
        legs.unshift(leg);
        r = r0 - 1;
        // back through the vehicles this one was before, to the stop the rider got on at
        for (let from = pStay[r0][s]; from; from = from.aboard) { legs.unshift(leg = { pi: from.pi, trip: from.trip, b: from.b, a: from.a }); r--; }
        s = net.pats[leg.pi].stops[leg.b];
      }
      return { k, arrival, accessStop, egressStop: stop, legs };
    });
  }

  // the route's own pattern (for its headsign) that matches a timetable pattern's stops
  function raptorRoutePattern(net, pi) {
    if (net.patOf.has(pi)) return net.patOf.get(pi);
    const p = SCHED.patterns[pi], route = ROUTES[p.r];
    let best = null, bestScore = -1;
    for (const rp of (route && route.patterns) || []) {
      const set = new Set(rp.stops || []);
      let score = 0;
      for (const sid of p.s) if (set.has(sid)) score++;
      if (rp.stops && rp.stops[rp.stops.length - 1] === p.s[p.s.length - 1]) score += 2;
      if (score > bestScore) { bestScore = score; best = rp; }
    }
    // the headsign is the one on this timetable pattern's own trips (the short and long runs of one
    // route end at different places), not that of whichever route pattern overlaps it most
    const headsign = patternDest(p) || best?.headsign || "";
    const out = { ...(best || {}), stops: p.s, headsign };
    net.patOf.set(pi, out);
    return out;
  }

  function planNextDay(planningTime) {
    if (typeof pacificAt !== "function" || !(planningTime && planningTime.date instanceof Date)) return planningTime && planningTime.day;
    // noon tomorrow: 24 h on from just after midnight is still today on the day the clocks go back
    const noon = (planningTime.nextSpan ?? 86400) + 43200;
    return pacificAt(new Date(planningTime.date.getTime() + (noon - (planningTime.secs || 0)) * 1000)).day;
  }

  // Turn a RAPTOR journey into the itinerary shapes the panel draws (direct, transfer, multi).
  // minutes between two times as the card's clocks show them (each clock drops its seconds)
  function clockSpanMin(planningTime, aSec, bSec, least = 1) {
    const base = planningTime && planningTime.date instanceof Date ? planningTime.date.getTime() : Date.now(), now = planningTime ? planningTime.secs : 0;
    const m = (sec) => Math.floor((base + (sec - now) * 1000) / 60000);
    return Math.max(least, m(bSec) - m(aSec));
  }
  function raptorItinerary(net, T, j, access, egressMap, t0, planningTime) {
    const nowSecs = planningTime.secs;
    const acc = access.find((a) => a[0] === j.accessStop);
    const egr = egressMap.get(j.egressStop);
    if (!acc || !egr) return null;
    const walk1Dist = acc[2], walk1Time = Math.round(walk1Dist / WALK_MPM);
    const walk2Dist = egr[1], walk2Time = Math.round(walk2Dist / WALK_MPM);
    const clockAt = (sec) => CLOCK.format(new Date((planningTime.date instanceof Date ? planningTime.date.getTime() : Date.now()) + (sec - nowSecs) * 1000));
    const legs = [];
    let pendingWalk = null, prevArrSec = t0 + acc[1], prevL = null;
    for (const L of j.legs) {
      if (L.walk) { pendingWalk = L; continue; }
      const pat = net.pats[L.pi], tt = T.get(L.pi), sp = SCHED.patterns[L.pi];
      const depSec = tt.s0[L.trip] + pat.f[L.b] * tt.du[L.trip];
      const arrSec = tt.s0[L.trip] + pat.f[L.a] * tt.du[L.trip] - (pat.w ? pat.w[L.a] || 0 : 0);
      const onward = prevL && L.b === 0 && prevL.a === net.pats[prevL.pi].stops.length - 1
        ? throughTrip(T, prevL.pi, prevL.trip, T.get(prevL.pi)) : null;
      const stayOn = !!onward && onward[0] === L.pi && onward[1] === L.trip;
      if (stayOn) pendingWalk = null;
      prevL = L;
      const boardStop = stopIndex[sp.s[L.b]], alightStop = stopIndex[sp.s[L.a]];
      const walkSec = pendingWalk ? pendingWalk.sec : 0;
      const readyAt = prevArrSec + walkSec;
      const rideSec = Math.max(60, arrSec - depSec);
      const schedTrip = {
        pi: L.pi, pattern: sp, depSec, arrSec, rideSec, rideMin: Math.max(1, Math.round(rideSec / 60)),
        waitMin: Math.max(0, Math.round((depSec - readyAt) / 60)), clock: clockAt(depSec),
      };
      legs.push({
        route: pat.route, pattern: raptorRoutePattern(net, L.pi), boardStop, alightStop,
        intermediateStopIds: sp.s.slice(L.b + 1, L.a), numStops: L.a - L.b,
        rideTime: schedTrip.rideMin, waitTime: legs.length ? Math.max(0, Math.round((depSec - readyAt) / 60)) : schedTrip.waitMin,
        schedTrip, stayOn, transferWalkDist: pendingWalk ? pendingWalk.metres : 0,
        transferWalkTime: pendingWalk ? Math.max(1, Math.round(pendingWalk.metres / WALK_MPM)) : 0,
        depSec, arrSec,
      });
      pendingWalk = null;
      prevArrSec = arrSec;
    }
    if (!legs.length) return null;
    const first = legs[0], last = legs[legs.length - 1];
    const departSec = first.depSec - walk1Time * 60;
    const arrivalSec = last.arrSec + walk2Time * 60;
    const walkTotal = walk1Dist + walk2Dist + legs.reduce((t, l) => t + l.transferWalkDist, 0);
    // door to door: from leaving (walk to the first stop) to arriving, as the two clock times read
    const totalDuration = clockSpanMin(planningTime, departSec, arrivalSec);
    const base = {
      planningTime, departSec, arrivalSec, totalDuration, walkTotal, rides: legs.length,
      walk1Dist, walk1Time, walk2Dist, walk2Time, schedVerified: true, boardStop: first.boardStop, alightStop: last.alightStop,
      sig: legs.map((l) => `${l.route.id}@${l.boardStop?.id}>${l.alightStop?.id}`).join("|") + `#${Math.round(first.depSec)}`,
    };
    if (legs.length === 1) {
      return { ...base, type: "direct", route: first.route, pattern: first.pattern, intermediateStopIds: first.intermediateStopIds,
        numStops: first.numStops, rideTime: first.rideTime, waitTime: first.waitTime, schedTrip: first.schedTrip,
        transitDist: distMeters(first.boardStop.lat, first.boardStop.lon, first.alightStop.lat, first.alightStop.lon) };
    }
    if (legs.length === 2) {
      const second = legs[1];
      return { ...base, type: "transfer", r1: first.route, r2: second.route, p1: first.pattern, p2: second.pattern,
        transferStop: first.alightStop, transferStop1: first.alightStop, transferStop2: second.boardStop,
        transferWalkDist: second.transferWalkDist, transferWalkTime: second.transferWalkTime,
        intermediateStops1: first.intermediateStopIds, intermediateStops2: second.intermediateStopIds,
        numStops1: first.numStops, numStops2: second.numStops, ride1: first.rideTime, ride2: second.rideTime,
        stayOn: !!second.stayOn, wait1: first.waitTime, wait2: Math.max(0, second.waitTime), schedTrip: first.schedTrip, schedTrip1: first.schedTrip, schedTrip2: second.schedTrip,
        score: totalDuration };
    }
    return { ...base, type: "multi", legs, schedTrip: first.schedTrip };
  }

  // Stops within walking distance of a point: [[stop, seconds, metres]] (widening if none).
  function raptorEnds(net, pt, radii) {
    for (const R of radii) {
      const out = [];
      net.near(pt.lat, pt.lon, R, (s, d) => { if (net.stopPats[s].length && walkable(pt.lat, pt.lon, net.lat[s], net.lon[s], d)) out.push([s, Math.round(d * WALK_CIRCUITY / WALK_MPM * 60), Math.round(d * WALK_CIRCUITY)]); });
      if (out.length) return out;
    }
    return [];
  }

  function planTransitTrip(orig, dest, planningTime = pacificNow(), { quick = false, shared = {} } = {}) {
    if (!orig || !dest) return null;
    // a point with no real coordinates (Infinity sent the stop search into an endless loop)
    if (![orig.lat, orig.lon, dest.lat, dest.lon].every(Number.isFinite) || !Number.isFinite(planningTime && planningTime.secs)) return null;
    const directWalkDist = shared.walkDist ??= distMeters(orig.lat, orig.lon, dest.lat, dest.lon) * WALK_CIRCUITY;
    const directWalkTime = Math.round(directWalkDist / WALK_MPM);
    const nowSecs = planningTime.secs;
    const canWalk = shared.canWalk ??= directWalkDist <= WALK_ONLY_MAX_M && walkable(orig.lat, orig.lon, dest.lat, dest.lon);
    const directWalk = canWalk ? {
      type: "walk", dist: directWalkDist, totalDuration: directWalkTime, walkTotal: directWalkDist, rides: 0,
      planningTime, departSec: nowSecs, arrivalSec: nowSecs + directWalkTime * 60, tags: [],
    } : null;
    const net = raptorNetwork();
    if (!net) return { direct: [], transfer: [], multi: [], directWalk, options: [], pending: true };
    const { day, prev } = planningTime;
    const T = withoutCancelledRuns(raptorTrips(net, day, prev, planNextDay(planningTime), nowSecs - 3600, planningTime), net, planningTime);
    const t0 = nowSecs;

    const ends = (radii) => ({
      access: raptorEnds(net, orig, radii),
      egressMap: new Map(raptorEnds(net, dest, radii).map(([s, w, m]) => [s, [w, m]])),
    });
    const wide = shared.wide ||= ends([1000, 1800, 3500]);
    // Later departures in different plans can start at the same time on the same timetable.
    const searches = shared.searches ||= new Map();
    const scratch = shared.scratch ||= {};
    let byTime = searches.get(T);
    if (!byTime) searches.set(T, byTime = new Map());
    const search = (t) => {
      let res = byTime.get(t);
      if (!res) byTime.set(t, res = raptorSearch(net, T, wide.access, wide.egressMap, t, { scratch }));
      return res;
    };
    const seen = new Map();
    const run = ({ access, egressMap }, opts) => {
      if (!access.length || !egressMap.size) return [];
      const res = opts ? raptorSearch(net, T, access, egressMap, t0, { ...opts, scratch }) : search(t0);
      const its = res.map((j) => raptorItinerary(net, T, j, access, egressMap, t0, planningTime)).filter(Boolean);
      for (const it of its) {
        // never suggest riding a few hundred metres when walking is quicker
        if (directWalk && it.arrivalSec >= directWalk.arrivalSec && it.walkTotal >= directWalk.dist * 0.6) continue;
        const old = seen.get(it.sig);
        if (!old || it.arrivalSec < old.arrivalSec) seen.set(it.sig, it);
      }
      return its;
    };
    // 1. the full search: every trip, any reasonable walk
    const main = run(wide);
    // 2. least walking: only stops close by, no walking between stops
    if (!quick) run(shared.narrow ||= ends([450, 800, 1500]), { maxWalkM: 0 });
    // 3. another way: leave out the route the fastest trip rides longest
    const fastest = main.slice().sort((a, b) => a.arrivalSec - b.arrivalSec)[0];
    if (fastest && !quick) {
      const legs = fastest.type === "direct" ? [{ route: fastest.route, rideTime: fastest.rideTime }]
        : fastest.type === "transfer" ? [{ route: fastest.r1, rideTime: fastest.ride1 }, { route: fastest.r2, rideTime: fastest.ride2 }] : fastest.legs;
      const longest = legs.slice().sort((a, b) => b.rideTime - a.rideTime)[0];
      if (longest) run(wide, { banned: new Set([longest.route.id]) });
    }

    // 4. Later departures (a light range search): from just after the fastest trip leaves, again.
    // A later bus that still makes the same connection replaces the earlier one (no point
    // leaving early), and the next couple of departures are offered too.
    const first = [...seen.values()].sort((a, b) => a.arrivalSec - b.arrivalSec)[0];
    if (first && !quick && first.departSec - nowSecs < 3 * 3600) {
      const { access, egressMap } = wide;
      let from = first, later = 0;
      for (let i = 0; i < 7 && from && later < 2; i++) {
        const res = search(from.schedTrip.depSec - from.walk1Time * 60 + 60);
        const its = res.map((j) => raptorItinerary(net, T, j, access, egressMap, t0, planningTime)).filter(Boolean)
          .sort((a, b) => a.arrivalSec - b.arrivalSec);
        const next = its.find((it) => it.departSec > from.departSec);
        if (!next) break;
        if (next.arrivalSec > first.arrivalSec + 60) { next.later = true; later++; }
        if (!seen.has(next.sig)) seen.set(next.sig, next);
        from = next;
      }
    }

    // no stop within reach of one end: say which, rather than blame the time of day
    const noStopsAt = !wide.access.length ? "origin" : !wide.egressMap.size ? "destination" : null;
    let options = [...seen.values()];
    // Keep only trips not beaten on every count by another (arrivals a minute apart count as
    // the same; leaving later for the same arrival is better).
    const ARR = 60, WALK = 50;
    const beats = (b, a) => b.arrivalSec <= a.arrivalSec + ARR && b.rides <= a.rides && b.walkTotal <= a.walkTotal + WALK && b.departSec >= a.departSec
      && (b.arrivalSec < a.arrivalSec - ARR || b.rides < a.rides || b.walkTotal + WALK < a.walkTotal || b.departSec > a.departSec + 30);
    options = options.filter((a) => !options.some((b) => b !== a && beats(b, a)));
    const byArrival = (a, b) => Math.round(a.arrivalSec / 60) - Math.round(b.arrivalSec / 60) || a.rides - b.rides || a.walkTotal - b.walkTotal;
    options.sort(byArrival);
    // Alternatives have to be worth taking: nothing that gets there far later than the fastest
    // (half an hour, or half the trip's length on long trips), except the next departures.
    if (options.length) {
      const best = options[0], slack = Math.max(30 * 60, best.totalDuration * 30);
      options = options.filter((o) => o.later || o.arrivalSec <= best.arrivalSec + slack);
    }
    // ...and one card per way of going, unless a later run of it leaves at least 8 minutes later
    const bySeq = new Map();
    options = options.filter((o) => {
      const seq = o.sig.split("#")[0].replace(/@[^|]*/g, "");
      const runs = bySeq.get(seq) || [];
      if (runs.some((x) => Math.abs(x.departSec - o.departSec) < 8 * 60)) return false;
      runs.push(o); bySeq.set(seq, runs);
      return true;
    });
    const pick = (cmp) => options.slice().sort(cmp)[0];
    const tag = (it, t) => { if (it) (it.tags || (it.tags = [])).includes(t) || it.tags.push(t); };
    tag(pick(byArrival), "Fastest");
    tag(pick((a, b) => a.rides - b.rides || byArrival(a, b)), "Fewest transfers");
    tag(pick((a, b) => a.walkTotal - b.walkTotal || byArrival(a, b)), "Least walking");
    // the labelled options first, then the rest, up to six in all
    const labelled = options.filter((o) => o.tags && o.tags.length), rest = options.filter((o) => !o.tags || !o.tags.length);
    options = labelled.concat(rest).slice(0, 6);
    for (const o of options) if (!o.tags) o.tags = [];
    return {
      direct: options.filter((o) => o.type === "direct"),
      transfer: options.filter((o) => o.type === "transfer"),
      multi: options.filter((o) => o.type === "multi"),
      directWalk, options, noStopsAt,
    };
  }

  // Arrive by a time. The earliest arrival only grows with the departure time, so a binary
  // search on the departure finds the latest one that still gets there in time (to the minute).
  // Plans from there and from a little earlier give each way of going at its latest departure.
  function planArriveBy(orig, dest, requested) {
    const deadline = requested.secs;
    // "now" on the requested day's clock: nothing may ask a rider to have left already
    const nowSec = requested.date instanceof Date ? requested.secs + (Date.now() - requested.date.getTime()) / 1000 : -Infinity;
    const at = (secs) => ({ ...requested, secs, date: requested.date instanceof Date ? new Date(requested.date.getTime() + (secs - requested.secs) * 1000) : requested.date });
    let walk = null;
    const shared = {};
    const firstArrival = (t) => {
      const plan = planTransitTrip(orig, dest, at(t), { quick: true, shared });
      if (plan && plan.directWalk && !walk && deadline - plan.directWalk.totalDuration * 60 >= nowSec - 30) walk = { ...plan.directWalk, departSec: deadline - plan.directWalk.totalDuration * 60, arrivalSec: deadline };
      const opts = (plan && plan.options) || [];
      return opts.length ? Math.min(...opts.map((o) => o.arrivalSec)) : Infinity;
    };
    let lo = Math.max(deadline - 3 * 3600, nowSec);
    // the deadline is already behind us, or too close for any trip to make it from now
    if (!(firstArrival(lo) <= deadline + 30)) {
      lo = Math.max(deadline - 10 * 3600, nowSec); // long trips, sparse service, early-morning deadlines
      if (!(firstArrival(lo) <= deadline + 30)) return { options: [], directWalk: walk, tooSoon: nowSec > deadline - 60 || lo === nowSec };
    }
    let hi = deadline;
    while (hi - lo > 60) {
      const mid = Math.floor((lo + hi) / 2);
      if (firstArrival(mid) <= deadline + 30) lo = mid; else hi = mid;
    }
    const keep = new Map();
    for (const back of [0, 20 * 60, 50 * 60]) {
      const plan = planTransitTrip(orig, dest, at(Math.max(lo - back, nowSec)), { shared });
      for (const o of (plan && plan.options) || []) {
        if (o.arrivalSec > deadline + 30) continue;
        const key = o.sig.split("#")[0].replace(/@[^|]*/g, ""), old = keep.get(key);
        if (!old || o.departSec > old.departSec) keep.set(key, o);
      }
    }
    // nothing that leaves earlier without saving a ride or real walking
    let options = [...keep.values()];
    const beats = (b, a) => b.departSec >= a.departSec - 60 && b.rides <= a.rides && b.walkTotal <= a.walkTotal + 50
      && (b.departSec > a.departSec + 60 || b.rides < a.rides || b.walkTotal + 50 < a.walkTotal);
    options = options.filter((a) => !options.some((b) => b !== a && beats(b, a)));
    options = options.sort((a, b) => b.departSec - a.departSec || a.rides - b.rides).slice(0, 6);
    options = options.filter((o) => o.departSec >= nowSec - 60);
    if (!options.length) return { options, directWalk: walk, tooSoon: true };
    for (const o of options) { o.tags = []; o.totalDuration = clockSpanMin(o.planningTime, o.departSec, o.arrivalSec); }
    if (options[0]) options[0].tags.push("Leave latest");
    const fewest = options.slice().sort((a, b) => a.rides - b.rides || b.departSec - a.departSec)[0];
    if (fewest && fewest.rides < options[0].rides) fewest.tags.push("Fewest transfers");
    const leastWalk = options.slice().sort((a, b) => a.walkTotal - b.walkTotal || b.departSec - a.departSec)[0];
    if (leastWalk && leastWalk.walkTotal + 50 < options[0].walkTotal) leastWalk.tags.push("Least walking");
    return { options, directWalk: walk };
  }

  function clearTripMap() {
    if (!map) return;
    const empty = { type: "FeatureCollection", features: [] };
    if (map.getSource("tripline")) map.getSource("tripline").setData(empty);
    if (map.getSource("tripwalk")) map.getSource("tripwalk").setData(empty);
    if (map.getSource("trippts")) map.getSource("trippts").setData(empty);
    setNetDim(1);
    focusOff();
    if (!(selected && selected.type === "route" && RBY[selected.id]?.cat === "dart")) {
      highlightDartArea(null);
    }
  }

  function currentVehWord(catOrRoute) {
    const cat = typeof catOrRoute === "string" ? catOrRoute : (catOrRoute && catOrRoute.cat) || "";
    if (cat === "walk") return "walk";
    if (cat === "link" || cat === "sounder" || cat === "amtrak" || cat === "monorail") return "train";
    if (cat === "ferry" || cat === "watertaxi") return "ferry";
    if (cat === "streetcar") return "streetcar";
    return "bus";
  }

  function modeIcon(catOrRoute) {
    const cat = typeof catOrRoute === "string" ? catOrRoute : (catOrRoute && catOrRoute.cat) || "";
    if (cat === "walk") return poiIconSVG("walk", 16);
    if (cat === "link" || cat === "sounder" || cat === "amtrak" || cat === "monorail") return poiIconSVG("train", 16);
    if (cat === "ferry" || cat === "watertaxi") return poiIconSVG("ferry", 16);
    if (cat === "streetcar") return poiIconSVG("streetcar", 16);
    return poiIconSVG("bus", 16);
  }

  const soonestClock = (s) => (s.clock ? s.clock + (s.late ? `, ${s.late} min late` : "") : "");
  const stepSoonestHTML = (s) => `${poiIconSVG(s.isLive ? "live" : "clock", 12)} ${s.isLive ? "Live departure:" : s.type === "cancelled" ? "Departure:" : "Departs:"} <b>${esc(s.text)}</b>${s.clock ? ` (${esc(soonestClock(s))})` : ""}`;
  function getSoonestBus(it) {
    if (it && it.type === "walk" && it.arriveBy && it.planningTime && it.planningTime.date instanceof Date) {
      const leave = CLOCK.format(new Date(it.planningTime.date.getTime() + (it.departSec - it.planningTime.secs) * 1000));
      return { type: "walk", vehWord: "walk", text: "Leave by", clock: leave, isLive: false, desc: `Walk, leaving by ${leave}` };
    }
    if (!it || it.type === "walk") {
      return {
        type: "walk",
        vehWord: "walk",
        text: "Walk anytime",
        clock: "Now",
        isLive: false,
        desc: "Direct pedestrian path"
      };
    }

    const route = it.type === "direct" ? it.route : it.type === "multi" ? it.legs?.[0]?.route : it.r1;
    const stop = it.boardStop;
    if (!route || !stop) return null;

    const planningTime = it.planningTime || pacificNow();
    const isFuturePlan = planningTime.date && planningTime.date.getTime() > Date.now() + 90 * 1000;
    const sIds = stopIdsOf(stop);
    const vehWord = currentVehWord(route);
    const walk1Min = it.walk1Time || 0;
    const minEarliestSec = planningTime.secs + walk1Min * 60;

    // the timetable trip this itinerary was built on; a live bus counts only if it is headed where
    // that trip is, so a branch that never reaches the rider's stop isn't shown as "soonest"
    const plannedTrip = it.schedTrip || (it.type === "transfer" && it.schedTrip1) || (it.type === "multi" && it.legs?.[0]?.schedTrip) || timetableTripTimes(route, it.boardStop, it.type === "direct" ? it.alightStop : (it.transferStop1 || it.transferStop), minEarliestSec, planningTime.day, planningTime.prev, planningTime);
    const normPlace = (x) => String(x || "").toLowerCase().replace(/\b(to|via|station|bay|stop)\b/g, "").replace(/[^a-z0-9]+/g, "");
    // Which headsigns of this route reach the rider's stop after the boarding stop, and which don't.
    // A live bus is skipped only when its headsign belongs to a branch known NOT to get there; an
    // unknown headsign is accepted (agencies word them differently from stop names).
    const servesHeads = [], otherHeads = [];
    try {
      const alightTarget = it.type === "direct" ? it.alightStop : (it.transferStop1 || it.transferStop);
      const aIds = alightTarget ? stopIdsOf(alightTarget) : [];
      if (aIds.length) {
        for (const pt of route.patterns || []) {
          if (!pt.stops || !pt.headsign) continue;
          const bi = pt.stops.findIndex((x) => sIds.includes(x));
          const ai = pt.stops.findLastIndex((x) => aIds.includes(x));
          (bi >= 0 && ai > bi ? servesHeads : otherHeads).push(normPlace(pt.headsign));
        }
      }
    } catch (e) { /* no branch information: accept every live bus of the route */ }
    const headMatch = (n, list) => list.some((h) => h && (n.includes(h) || h.includes(n)));
    const sameDest = (d) => {
      const n = normPlace(d.toName);
      if (!n || !servesHeads.length) return true;
      if (headMatch(n, servesHeads)) return true;
      return !headMatch(n, otherHeads);
    };

    // 1. Live departures check from agency
    const live = isFuturePlan ? [] : liveDepartures(sIds, 30);
    if (live && (live.length || live.gone?.length)) {
      // The agency's prediction for the trip this card rides, not just the route's next bus (Dec 11:
      // three cards for the 9:28, 9:58 and 10:28 PM buses all said "in 4 min · 8:58 PM", a bus the
      // rider couldn't walk to in time). The timetable time names the trip; with none, the
      // prediction has to sit within three minutes of the planned departure.
      const nowWall = planningTime.date instanceof Date ? planningTime.date.getTime() : Date.now();
      const sinceNow = (Date.now() - nowWall) / 1000;
      const plannedDep = plannedTrip && Number.isFinite(plannedTrip.depSec) ? plannedTrip.depSec : null;
      const gap = (d) => plannedDep == null ? 0 : Math.abs(planningTime.secs + sinceNow + (d.s ?? d.t) - plannedDep);
      const sameTrip = (d) => gap(d) <= (d.s != null ? 90 : 180);
      const matchesRun = (d) => d.r && (d.r.id === route.id || d.r === route) && sameDest(d) && sameTrip(d);
      const cancelled = plannedDep != null && live.find((d) => d.cancelled && matchesRun(d));
      if (cancelled) {
        return { type: "cancelled", vehWord, isLive: false, text: "Cancelled", clock: plannedTrip.clock,
          routeLabel: route.short || route.label, desc: `The ${vehWord} was cancelled` };
      }
      // An early departure can leave before the walk ends. Keep its prediction so the card can
      // warn the rider. Only a prediction with a matching timetable time can move the walk.
      const earlyBy = (d) => d.live && !d.reverted && d.s != null && plannedDep != null ? Math.max(0, d.s - d.t) : 0;
      const match = [...live, ...(live.gone || []).filter((d) => earlyBy(d) > 0)]
        .filter((d) => !d.cancelled && (earlyBy(d) > 0 || d.t >= walk1Min * 60 - 60) && matchesRun(d))
        .sort((a, b) => Number(a.s == null) - Number(b.s == null) || gap(a) - gap(b))[0];
      if (match) {
        const early = earlyBy(match);
        const waitMin = minsUntil(match.t);
        const clockTime = new Date(match.atMs || Date.now() + (early ? match.t : Math.max(0, match.t)) * 1000);
        const clockStr = CLOCK.format(clockTime);
        const text = match.t < 0 && early ? "Already left" : match.t < 60 ? "Due now" : `in ${waitMin} min`;
        const tag = match.live ? (match.noBus ? "Live" : "Live GPS") : "Scheduled"; // no bus, no GPS
        return {
          type: "live",
          vehWord,
          isLive: !!match.live,
          mins: waitMin,
          text,
          clock: clockStr,
          earlyBy: early,
          late: match.live && match.s != null && match.t - match.s >= 120 ? Math.round((match.t - match.s) / 60) : 0,
          routeLabel: route.short || route.label,
          desc: text === "Already left" ? `The ${vehWord} already left (${tag} · ${clockStr})`
            : match.t < 60 ? `${vehWord.charAt(0).toUpperCase() + vehWord.slice(1)} due now (${tag} · ${clockStr})` : `The ${vehWord} leaves in ${waitMin} min (${tag} · ${clockStr})`
        };
      }
    }

    // 2. Timetable schedule departures check
    const schedTrip = plannedTrip;
    if (schedTrip) {
      // minutes from now until it leaves the stop (not the wait left after walking there)
      const waitMin = Number.isFinite(schedTrip.depSec) ? clockSpanMin(planningTime, planningTime.secs, schedTrip.depSec, 0) : schedTrip.waitMin;
      const clockStr = schedTrip.clock;
      const text = isFuturePlan ? "Departs" : (waitMin === 0 ? "Due now" : `in ${waitMin} min`);
      return {
        type: "sched",
        vehWord,
        isLive: false,
        mins: waitMin,
        text,
        clock: clockStr,
        routeLabel: route.short || route.label,
        desc: isFuturePlan ? `Scheduled ${vehWord} departure at ${clockStr}` : (waitMin === 0 ? `Scheduled ${vehWord} now (${clockStr})` : `The ${vehWord} leaves in ${waitMin} min (${clockStr})`)
      };
    }

    // 3. Fallback based on published route frequency
    const ds = depTimeSummary(route, planningTime);
    const headway = route.midHeadway || (ds?.active && ds.mid) || (route.sched?.weekday?.mid) || (route.cat === "link" ? 8 : 15);
    const waitMin = Math.round(Math.min(headway / 2, 12));
    const clockTime = new Date(Date.now() + (walk1Min + waitMin) * 60000);
    const clockStr = CLOCK.format(clockTime);
    return {
      type: "approx",
      vehWord,
      isLive: false,
      mins: waitMin,
      text: `~${waitMin} min wait`,
      clock: clockStr,
      routeLabel: route.short || route.label,
      desc: `Every ~${headway} min (estimated next ~${clockStr})`
    };
  }

  function renderTripOnMap(it, { fit = false, isHover = false } = {}) {
    if (!map || !it || !dirOrigin || !dirDest) return;
    const walkFeatures = [];
    const lineFeatures = [];
    const ptFeatures = [];

    const origPt = [dirOrigin.lon, dirOrigin.lat];
    const destPt = [dirDest.lon, dirDest.lat];

    const origBadge = dirOrigin.isLocation ? MY_LOCATION_BADGE : (dirOrigin.badge || getPlaceBadge(dirOrigin));
    const destBadge = dirDest.badge || getPlaceBadge(dirDest);

    ptFeatures.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: origPt },
      properties: { role: "orig", color: origBadge.bg || "#10b981", label: origBadge.label || "Start" }
    });

    ptFeatures.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: destPt },
      properties: { role: "dest", color: destBadge.bg || "#ef4444", label: destBadge.label || "Destination" }
    });

    const allCoords = [origPt, destPt];

    if (it.type === "walk") {
      walkFeatures.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [origPt, destPt] },
        properties: { type: "walk" }
      });
      focusOff();
    } else if (it.type === "direct") {
      const boardPt = [it.boardStop.lon, it.boardStop.lat];
      const alightPt = [it.alightStop.lon, it.alightStop.lat];
      allCoords.push(boardPt, alightPt);

      walkFeatures.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [origPt, boardPt] },
        properties: { type: "walk1" }
      });
      walkFeatures.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [alightPt, destPt] },
        properties: { type: "walk2" }
      });

      ptFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: boardPt },
        properties: { role: "board", color: tagColor(it.route), label: it.route.short || it.route.label }
      });
      ptFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: alightPt },
        properties: { role: "alight", color: tagColor(it.route), label: "Exit" }
      });

      // ONLY the used transit segment glows along its actual street path
      const routeIdx = LINEIDX[it.route.id];
      const segCoords = getRouteSegmentGeometry(routeIdx, it.boardStop, it.alightStop, it.intermediateStopIds || []);
      if (segCoords.length >= 2) {
        lineFeatures.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: segCoords },
          properties: {
            color: tagColor(it.route),
            isRail: it.route.cat === "link" || it.route.cat === "sounder" ? 1 : 0
          }
        });
        for (const pt of segCoords) allCoords.push(pt);
      }
      focusOff();
    } else if (it.type === "transfer") {
      const boardPt = [it.boardStop.lon, it.boardStop.lat];
      const t1Pt = [it.transferStop1.lon, it.transferStop1.lat];
      const t2Pt = [it.transferStop2.lon, it.transferStop2.lat];
      const alightPt = [it.alightStop.lon, it.alightStop.lat];
      allCoords.push(boardPt, t1Pt, t2Pt, alightPt);

      walkFeatures.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [origPt, boardPt] },
        properties: { type: "walk1" }
      });

      if (it.transferWalkDist > 5) {
        walkFeatures.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: [t1Pt, t2Pt] },
          properties: { type: "transferWalk" }
        });
      }

      walkFeatures.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [alightPt, destPt] },
        properties: { type: "walk2" }
      });

      ptFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: boardPt },
        properties: { role: "board", color: tagColor(it.r1), label: it.r1.short || it.r1.label }
      });
      ptFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: t1Pt },
        properties: { role: "transfer", color: "#8b5cf6", label: "Transfer" }
      });
      if (it.transferWalkDist > 5 && (t1Pt[0] !== t2Pt[0] || t1Pt[1] !== t2Pt[1])) {
        ptFeatures.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: t2Pt },
          properties: { role: "transfer2", color: tagColor(it.r2), label: it.r2.short || it.r2.label }
        });
      }
      ptFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: alightPt },
        properties: { role: "alight", color: tagColor(it.r2), label: "Exit" }
      });

      // ONLY the used transit segments glow along their actual street paths
      const r1Idx = LINEIDX[it.r1.id];
      const seg1Coords = getRouteSegmentGeometry(r1Idx, it.boardStop, it.transferStop1, it.intermediateStops1 || []);
      if (seg1Coords.length >= 2) {
        lineFeatures.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: seg1Coords },
          properties: {
            color: tagColor(it.r1),
            isRail: it.r1.cat === "link" || it.r1.cat === "sounder" ? 1 : 0
          }
        });
        for (const pt of seg1Coords) allCoords.push(pt);
      }

      const r2Idx = LINEIDX[it.r2.id];
      const seg2Coords = getRouteSegmentGeometry(r2Idx, it.transferStop2, it.alightStop, it.intermediateStops2 || []);
      if (seg2Coords.length >= 2) {
        lineFeatures.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: seg2Coords },
          properties: {
            color: tagColor(it.r2),
            isRail: it.r2.cat === "link" || it.r2.cat === "sounder" ? 1 : 0
          }
        });
        for (const pt of seg2Coords) allCoords.push(pt);
      }
      focusOff();
    } else if (it.type === "multi") {
      const legs = it.legs || [];
      if (!legs.length) return;
      const firstBoard = [legs[0].boardStop.lon, legs[0].boardStop.lat];
      const finalAlight = [legs[legs.length - 1].alightStop.lon, legs[legs.length - 1].alightStop.lat];
      allCoords.push(firstBoard, finalAlight);
      walkFeatures.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [origPt, firstBoard] },
        properties: { type: "walk1" }
      });
      walkFeatures.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [finalAlight, destPt] },
        properties: { type: "walk2" }
      });

      legs.forEach((leg, index) => {
        const boardPt = [leg.boardStop.lon, leg.boardStop.lat];
        const alightPt = [leg.alightStop.lon, leg.alightStop.lat];
        allCoords.push(boardPt, alightPt);
        if (index === 0) {
          ptFeatures.push({
            type: "Feature", geometry: { type: "Point", coordinates: boardPt },
            properties: { role: "board", color: tagColor(leg.route), label: leg.route.short || leg.route.label }
          });
        } else {
          const prior = legs[index - 1];
          const priorPt = [prior.alightStop.lon, prior.alightStop.lat];
          if (leg.transferWalkDist > 5) {
            walkFeatures.push({
              type: "Feature", geometry: { type: "LineString", coordinates: [priorPt, boardPt] },
              properties: { type: "transferWalk" }
            });
          }
          ptFeatures.push({
            type: "Feature", geometry: { type: "Point", coordinates: priorPt },
            properties: { role: "transfer", color: "#8b5cf6", label: "Transfer" }
          });
          if (leg.transferWalkDist > 5 && (priorPt[0] !== boardPt[0] || priorPt[1] !== boardPt[1])) {
            ptFeatures.push({
              type: "Feature", geometry: { type: "Point", coordinates: boardPt },
              properties: { role: "transfer2", color: tagColor(leg.route), label: leg.route.short || leg.route.label }
            });
          }
        }
        const routeIdx = LINEIDX[leg.route.id];
        const segment = getRouteSegmentGeometry(routeIdx, leg.boardStop, leg.alightStop, leg.intermediateStopIds || []);
        if (segment.length >= 2) {
          lineFeatures.push({
            type: "Feature", geometry: { type: "LineString", coordinates: segment },
            properties: { color: tagColor(leg.route), isRail: leg.route.cat === "link" || leg.route.cat === "sounder" ? 1 : 0 }
          });
          for (const point of segment) allCoords.push(point);
        }
      });
      ptFeatures.push({
        type: "Feature", geometry: { type: "Point", coordinates: finalAlight },
        properties: { role: "alight", color: tagColor(legs[legs.length - 1].route), label: "Exit" }
      });
      focusOff();
    }

    const dartTripRoute = [it.r, it.r1, it.r2, ...((it.legs || []).map((leg) => leg.route))].find((r) => r && r.cat === "dart");
    if (dartTripRoute) highlightDartArea(dartTripRoute.id);
    else if (!(selected && selected.type === "route" && RBY[selected.id]?.cat === "dart")) highlightDartArea(null);

    if (map.getSource("tripline")) {
      map.getSource("tripline").setData({ type: "FeatureCollection", features: lineFeatures });
    }
    if (map.getSource("tripwalk")) {
      map.getSource("tripwalk").setData({ type: "FeatureCollection", features: walkFeatures });
    }
    if (map.getSource("trippts")) {
      map.getSource("trippts").setData({ type: "FeatureCollection", features: ptFeatures });
    }

    setNetDim(0.24);

    if (fit) {
      const lons = allCoords.map((c) => c[0]), lats = allCoords.map((c) => c[1]);
      const bbox = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
      map.fitBounds(bbox, { padding: padLeft(fitPadding()), maxZoom: 15.2, duration: 900 });
    }
  }

  let lastPlanNoStops = null;
  let lastPlanTooSoon = false;
  // a clock time ("10:42 AM") for elapsed seconds on the plan's service-day timeline
  function tripClock(planningTime, sec) {
    return CLOCK.format(schedInstant(planningTime || pacificNow(), sec));
  }
  // the start and the destination are (practically) the same spot: there is no trip to plan
  function samePlace() { return !!(dirOrigin && dirDest) && distMeters(dirOrigin.lat, dirOrigin.lon, dirDest.lat, dirDest.lon) < 60; }

  function executeTripPlan() {
    if (!dirOrigin || !dirDest) return;
    if (samePlace()) {
      currentItineraries = [];
      selectedItinerary = null;
      panelView = "directions";
      clearTripMap();
      renderTripPlanView();
      return;
    }
    if (!SCHED) {
      // the timetable is still on its way: say so, and plan as soon as it lands
      setView(`<div class="home-view"><div class="planner-summary-card" aria-live="polite"><div class="planner-summary-title"><span>${poiIconSVG("clock", 17)} Loading timetables…</span></div><p class="planner-sub">Trips are planned from every agency's published schedule. This takes a moment the first time.</p></div></div>`);
      setPanelShell("directions", "Trip planner", closeTripPlanner);
      const showSchedError = () => {
        if (!SCHED && $(".planner-summary-title")) {
          $(".planner-summary-title").innerHTML = `<span>${poiIconSVG("alert", 17)} Couldn't load the timetables</span>`;
          const sub = $(".planner-sub");
          if (sub) {
            sub.innerHTML = `Check your connection. <button type="button" class="press" id="retrySched">Try again</button>`;
            $("#retrySched")?.addEventListener("click", () => { loadSchedule(true); executeTripPlan(); });
          }
        }
      };
      loadSchedule().then(() => {
        if (SCHED && dirOrigin && dirDest) { executeTripPlan(); return; }
        showSchedError();
      }).catch(showSchedError);
      return;
    }
    const sug = $("#dirSuggestions");
    if (sug) sug.hidden = true;
    $("#panelBody") && ($("#panelBody").style.visibility = "");
    dirActiveField = null;
    $("#dirOrig")?.blur();
    $("#dirDest")?.blur();
    const requestedTime = getDirPlanningTime();
    // Depart at: the RAPTOR search from that time (fastest, fewest transfers, least walking,
    // another route, the next departure). Arrive by: each way of going at its latest departure.
    let allItins;
    lastPlanNoStops = null;
    lastPlanTooSoon = false;
    if (requestedTime.mode === "arrive-by") {
      const plan = planArriveBy(dirOrigin, dirDest, requestedTime);
      lastPlanTooSoon = !!plan.tooSoon;
      allItins = plan.options.slice();
      if (plan.directWalk) allItins.push(plan.directWalk);
      for (const it of allItins) {
        it.planningTime = requestedTime;
        it.arriveBy = true;
        it.requestedArrivalSec = requestedTime.secs;
      }
    } else {
      const plan = planTransitTrip(dirOrigin, dirDest, requestedTime);
      lastPlanNoStops = (plan && plan.noStopsAt) || null;
      allItins = plan ? plan.options.slice() : [];
      if (plan && plan.directWalk) {
        // the walk sits where its arrival time puts it among the rides
        const w = plan.directWalk, at = allItins.findIndex((it) => it.arrivalSec > w.arrivalSec);
        if (!allItins.some((it) => it.tags && it.tags.includes("Fastest") && it.arrivalSec <= w.arrivalSec)) w.tags = ["Fastest"];
        allItins.splice(at < 0 ? allItins.length : at, 0, w);
        if (w.tags && w.tags.length) for (const it of allItins) if (it !== w && it.tags) it.tags = it.tags.filter((t) => t !== "Fastest");
      }
      allItins.sort((a, b) => (a.arrivalSec ?? 0) - (b.arrivalSec ?? 0) || (a.rides ?? 0) - (b.rides ?? 0));
    }
    currentItineraries = groupTripRuns(allItins);
    selectedItinerary = currentItineraries[0] || null;
    panelView = "directions";
    renderTripPlanView({ chooseRun: true });
    if (selectedItinerary) {
      renderTripOnMap(selectedItinerary, { fit: true });
      announce(`${nWord(currentItineraries.length, "trip option")} found.`);
    } else {
      clearTripMap();
      announce("No transit routes found.");
    }
  }

  // Later departures of the same ride (same routes, boarding and getting off at the same stops) are
  // one card with its departure times on it, not a card each (Dec 11: three identical 255 cards).
  // The card stands for its first run in the list; .runs holds every run in departure order.
  function groupTripRuns(list) {
    const byKey = new Map(), out = [];
    for (const it of list) {
      const key = it.type === "walk" || !it.sig ? null : it.sig.split("#")[0];
      const head = key != null ? byKey.get(key) : null;
      if (head) {
        head.runs.push(it);
        for (const t of it.tags || []) if (!head.tags.includes(t)) head.tags.push(t);
        continue;
      }
      it.runs = [it];
      it.tags = it.tags || [];
      if (key != null) byKey.set(key, it);
      out.push(it);
    }
    for (const it of out) it.runs.sort((a, b) => a.departSec - b.departSec);
    return out;
  }
  // the run a card shows: the chosen one when the card is chosen, else its first
  const runOf = (grp) => (grp && grp.runs && grp.runs.includes(selectedItinerary) ? selectedItinerary : grp);

  function renderTripPlanView({ refreshLive = true, chooseRun = false } = {}) {
    setPanelShell("directions", "Trip planner", closeTripPlanner);
    if (dirOrigin && dirDest) {
      hideDirSuggestionsBox();
    }
    if (!dirOrigin || !dirDest) {
      const html = `<div class="home-view">
        <div class="planner-summary-card">
          <div class="planner-summary-title">
            <span>${poiIconSVG("map", 17)} Plan a transit trip</span>
          </div>
          ${dirOrigin ? `<p class="planner-sub" style="margin-bottom:6px"><strong>From:</strong> ${esc(dirOrigin.isLocation ? "Your location" : dirOrigin.name)}</p>` : ""}
          ${dirDest ? `<p class="planner-sub" style="margin-bottom:6px"><strong>To:</strong> ${esc(dirDest.isLocation ? "Your location" : dirDest.name)}</p>` : ""}
          <p class="planner-sub">${!dirOrigin ? "Choose a starting point in From above, or pick any spot on the map." : "Choose a destination in To above, or pick any spot on the map."}</p>
        </div>
      </div>`;
      setView(html);
      return;
    }

    if (samePlace()) {
      setView(`<div class="home-view">
        <div class="planner-summary-card" role="status">
          <div class="planner-summary-title">
            <span>${poiIconSVG("map", 17)} You're already there</span>
          </div>
          <p class="planner-sub">The start and the destination are the same place. Choose a different destination to plan a trip.</p>
        </div>
      </div>`);
      return;
    }

    if (!currentItineraries.length) {
      const html = `<div class="home-view">
        <div class="planner-summary-card" role="status">
          <div class="planner-summary-title">
            <span>No transit routes found</span>
            <button class="planner-reverse-btn press" id="planEditBtn" type="button">Edit trip</button>
          </div>
          <p class="planner-sub">${lastPlanTooSoon && !lastPlanNoStops
            ? "No trip can get there by that time from now. Choose a later arrival time, or leave now to see the next trips."
            : lastPlanNoStops
            ? `There is no transit stop within 3.5 km of your ${lastPlanNoStops === "origin" ? "starting point" : "destination"}, so this map can't plan that trip. Try a place closer to a bus, train or ferry stop.`
            : "No published trip connects these points at the selected time. Try another departure time, or a start or end point closer to a frequent route."}</p>
        </div>
      </div>`;
      setView(html);
      $("#planEditBtn")?.addEventListener("click", () => {
        const dp = $("#dirPanel");
        if (dp) { dp.classList.remove("is-collapsed"); }
        $("#dirOrig")?.focus();
      }, viewOpts());
      return;
    }

    const now = Date.now();
    const times = new Map();
    const timesOf = (it) => {
      if (!times.has(it)) {
        const soonest = getSoonestBus(it), early = soonest?.earlyBy || 0;
        const departSec = it.departSec - early, pt = it.planningTime;
        const leaveMs = early ? schedInstant(pt, departSec).getTime() : null;
        times.set(it, { soonest, early, departSec, leaveMs, missed: early > 0 && leaveMs <= now - 60000, // a few seconds are within the walk's own guess
          duration: early ? clockSpanMin(pt, departSec, it.arrivalSec) : it.totalDuration });
      }
      return times.get(it);
    };
    if (chooseRun && selectedItinerary && timesOf(selectedItinerary).missed) {
      const runs = currentItineraries.concat(currentItineraries.flatMap((it) => (it.runs || []).filter((r) => r !== it)));
      selectedItinerary = runs.find((it) => !timesOf(it).missed) || selectedItinerary;
    }
    const cur = selectedItinerary || currentItineraries[0];
    const curTimes = timesOf(cur), curSoonest = curTimes.soonest;
    const missedText = "You can't reach the stop in time.";
    const walkStart = curTimes.early ? `${curTimes.missed ? "Needed to leave at" : "Leave at"} ${esc(tripClock(cur.planningTime, curTimes.departSec))} · ` : "";
    const origTitle = dirOrigin.isLocation ? "Your location" : dirOrigin.name;
    const destTitle = dirDest.isLocation ? "Your location" : dirDest.name;

    const cardsHtml = currentItineraries.map((grp, idx) => {
      const runs = grp.runs || [grp];
      const isAct = runs.includes(cur);
      const it = runOf(grp);
      const { soonest, departSec, duration, missed } = timesOf(it);
      let badgeHtml = "";
      let descHtml = "";
      if (it.type === "walk") {
        badgeHtml = `<span class="trip-walk-pill">${poiIconSVG("walk", 14)} Walk only</span>`;
        descHtml = Number.isFinite(it.dist) ? `Direct walk · ${(it.dist / 1609.34).toFixed(1)} miles` : "Direct walk";
      } else if (it.type === "direct") {
        badgeHtml = `<span class="trip-leg-badge" data-plan-route="${esc(it.route.id)}">${badgeHTML(it.route)}</span>`;
        descHtml = `Board at <b>${esc(it.boardStop.name)}</b> → ${nWord(it.numStops, "stop")} → Get off at <b>${esc(it.alightStop.name)}</b>`;
      } else if (it.type === "transfer") {
        badgeHtml = `<span class="trip-leg-badge" data-plan-route="${esc(it.r1.id)}">${badgeHTML(it.r1)}</span> <span class="trip-arrow" aria-hidden="true">➔</span> <span class="trip-leg-badge" data-plan-route="${esc(it.r2.id)}">${badgeHTML(it.r2)}</span>`;
        const t1 = it.transferStop1 || it.transferStop;
        const t2 = it.transferStop2 || it.transferStop;
        const tName = (t1 && t2 && t1.id !== t2.id && t1.name !== t2.name) ? `${esc(t1.name)} / ${esc(t2.name)}` : esc((t1 || t2 || {}).name || "");
        const isThrough = !!it.stayOn;
        descHtml = isThrough
          ? `<span class="tr-stay-on-pill">${poiIconSVG("transfer", 13)} Stay on board</span> at <b>${tName}</b> · continues as Route ${esc(it.r2.short || it.r2.label)} · ${it.numStops1 + it.numStops2} total stops`
          : `Transfer at <b>${tName}</b> · ${it.numStops1 + it.numStops2} total stops`;
      } else if (it.type === "multi") {
        badgeHtml = it.legs.map((leg) => `<span class="trip-leg-badge" data-plan-route="${esc(leg.route.id)}">${badgeHTML(leg.route)}</span>`).join(' <span class="trip-arrow" aria-hidden="true">➔</span> ');
        const modes = [...new Set(it.legs.map((leg) => currentVehWord(leg.route)))];
        const stops = it.legs.reduce((total, leg) => total + leg.numStops, 0);
        descHtml = `${it.legs.length - 1} transfer${it.legs.length > 2 ? "s" : ""} · ${stops} total stops · ${modes.join(" + ")}`;
      }

      const soonestPillHtml = soonest ? `<span class="trip-soonest-pill${soonest.isLive ? " is-live" : ""}">
        <span class="soonest-dot" aria-hidden="true"></span>
        <span class="soonest-text">${esc(soonest.text)}${soonest.clock ? ` · ${esc(soonestClock(soonest))}` : ""}</span>
      </span>` : "";

      const vw = soonest && soonest.vehWord ? soonest.vehWord.charAt(0).toUpperCase() + soonest.vehWord.slice(1) : "It";
      const footLabel = it.type === "walk"
        ? "Walking departure:"
        : `${esc(vw)}${(it.type === "transfer" || it.type === "multi") && soonest && soonest.routeLabel ? ` (${esc(soonest.routeLabel)})` : ""} ${soonest?.type === "cancelled" || soonest?.text === "Already left" ? "departure" : "leaves"}:`;
      const footVal = it.type === "walk"
        ? (soonest && soonest.text === "Leave by" ? `<b>Leave by ${esc(soonest.clock)}</b>` : `<b>Walk anytime</b>`)
        : (soonest ? `<b>${esc(soonest.text)}</b>${soonest.clock ? ` (${esc(soonestClock(soonest))})` : ""}` : "");
      const soonestFootHtml = soonest ? `<div class="trip-soonest-foot">
        <span class="soonest-icon" aria-hidden="true">${poiIconSVG(soonest.isLive ? "live" : soonest.type === "walk" ? "walk" : "clock", 14)}</span>
        <span class="soonest-foot-label">${footLabel}</span>
        <span class="soonest-foot-val">${footVal}</span>
      </div>` : "";

      const cardTitle = it.type === "walk" ? "Walk only" : (it.type === "direct" ? it.route.label : it.type === "multi" ? it.legs.map((leg) => leg.route.label).join(" to ") : `${it.r1.label} to ${it.r2.label}`);
      // "Leaving now": the card's big number is the trip itself (leave to arrive), so say so, and say
      // how long from now until you're there (a train 2 min away with a 3 min ride is there in 5)
      const nowMode = it.planningTime && it.planningTime.mode === "leave-now" && it.type !== "walk" && it.arrivalSec != null;
      const thereIn = nowMode && !missed ? clockSpanMin(it.planningTime, it.planningTime.secs, it.arrivalSec) : null;
      // the same ride at other times: one button each, "Leave in 29 min · 9:23 PM" when leaving now
      const runsHtml = runs.length > 1 ? `<div class="trip-runs" role="group" aria-label="Other times for this trip">
        <span class="trip-runs-label">${nowMode ? "Leave in" : "Leave at"}</span>
        ${runs.map((r, k) => {
          const run = timesOf(r);
          const clock = tripClock(r.planningTime, run.departSec);
          const mins = !nowMode ? null : run.early ? minsUntil((run.leaveMs - Date.now()) / 1000)
            : clockSpanMin(r.planningTime, r.planningTime.secs, run.departSec, 0);
          const on = r === it;
          const label = run.missed ? `${missedText} Needed to leave at ${clock}.`
            : `Leave ${mins != null ? (mins <= 0 ? "now" : `in ${nWord(mins, "minute")}`) + ", at " : "at "}${clock}, arrive ${tripClock(r.planningTime, r.arrivalSec)}`;
          return `<button type="button" class="trip-run press${on ? " is-on" : ""}" data-run-idx="${k}" aria-pressed="${on}" aria-label="${esc(label)}">${run.missed ? `<b>Too late</b><span class="trip-run-clock">${esc(clock)}</span>` : mins != null ? `<b>${mins <= 0 ? "Now" : `${mins} min`}</b><span class="trip-run-clock">${esc(clock)}</span>` : `<b>${esc(clock)}</b>`}</button>`;
        }).join("")}
      </div>` : "";
      const cardAria = `Option ${idx + 1}: ${cardTitle}, a ${duration} minute trip${it.arrivalSec != null && it.type !== "walk" ? `, arriving ${tripClock(it.planningTime, it.arrivalSec)}` : ""}${thereIn != null ? `, ${nWord(thereIn, "minute")} from now` : ""}. ${missed ? missedText + " " : ""}${soonest ? soonest.desc : ""}`;

      return `<div class="trip-card${isAct ? " active" : ""}" data-plan-idx="${idx}">
        <button type="button" class="trip-card-main" aria-label="${esc(cardAria)}"${isAct ? ' aria-current="true"' : ""}>
        <div class="trip-card-head">
          <div class="trip-card-headline">
            <span class="trip-time" title="From leaving to arriving">${duration} min<span class="trip-time-unit"> trip</span></span>
            ${it.arrivalSec != null && it.type !== "walk" ? `<span class="trip-arrive">${esc(tripClock(it.planningTime, departSec))} → ${esc(tripClock(it.planningTime, it.arrivalSec))}${thereIn != null ? ` · there in ${thereIn} min` : ""}</span>` : ""}
            ${soonestPillHtml}
          </div>
          ${!missed && !timesOf(grp).missed && (grp.tags || []).length ? `<span class="trip-tags">${(grp.tags.length >= 3 ? ["Best"] : grp.tags).map((t) => `<span class="trip-tag"${t === "Best" ? ' title="Fastest, fewest transfers and least walking"' : ""}>${esc(t)}</span>`).join("")}</span>` : ""}
        </div>
        <div class="trip-ribbon">${badgeHtml}</div>
        ${missed ? `<div class="trip-desc"><b>${missedText}</b></div>` : ""}
        <div class="trip-desc">${descHtml}</div>
        </button>
        ${runsHtml}
        ${soonestFootHtml}
      </div>`;
    }).join("");

    const origBadge = dirOrigin.isLocation ? MY_LOCATION_BADGE : (dirOrigin.badge || getPlaceBadge(dirOrigin));
    const destBadge = dirDest.badge || getPlaceBadge(dirDest);
    const origIconHtml = `<span class="step-icon" style="background:${origBadge.bg};color:#fff;font-size:14px">${poiIconSVG(origBadge.iconKind || poiKindFromBadge(origBadge), 15)}</span>`;
    const destIconHtml = `<span class="step-icon" style="background:${destBadge.bg};color:#fff;font-size:14px">${poiIconSVG(destBadge.iconKind || poiKindFromBadge(destBadge), 15)}</span>`;

    let stepsHtml = "";
    if (cur.type === "walk") {
      stepsHtml = `<div class="trip-steps">
        <div class="step-row">
          <span class="step-line"></span>
          ${origIconHtml}
          <div class="step-content">
            <div class="step-main">Start at ${esc(origTitle)}</div>
          </div>
        </div>
        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon">${poiIconSVG("walk", 16)}</span>
          <div class="step-content">
            <div class="step-main">Walk ${(cur.dist / 1609.34).toFixed(1)} mi to destination</div>
            <div class="step-meta">About ${nWord(cur.totalDuration, "minute")}</div>
          </div>
        </div>
        <div class="step-row">
          ${destIconHtml}
          <div class="step-content">
            <div class="step-main">Arrive at ${esc(destTitle)}</div>
          </div>
        </div>
      </div>`;
    } else if (cur.type === "direct") {
      stepsHtml = `<div class="trip-steps">
        <div class="step-row">
          <span class="step-line"></span>
          ${origIconHtml}
          <div class="step-content">
            <div class="step-main">Start at ${esc(origTitle)}</div>
          </div>
        </div>
        ${(cur.walk1Dist ?? 0) >= 25 ? `        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon">${poiIconSVG("walk", 16)}</span>
          <div class="step-content">
            <div class="step-main">Walk to ${esc(cur.boardStop.name)}</div>
            <div class="step-meta">${walkStart}${cur.walk1Time} min walk · ${Math.round(cur.walk1Dist)} m</div>
          </div>
        </div>` : ""}
        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon transit">${modeIcon(cur.route)}</span>
          <div class="step-content">
            <div class="step-main">Board ${badgeHTML(cur.route)} towards ${esc(String(cur.pattern.headsign || "Destination").replace(/^to\s+/i, ""))}</div>
            <div class="step-meta">${curSoonest ? `<span class="step-soonest${curSoonest.isLive ? " is-live" : ""}">${stepSoonestHTML(curSoonest)}</span> · ` : ""}${cur.rideTime} min ride · ${cur.numStops} stop${cur.numStops > 1 ? "s" : ""}</div>
          </div>
        </div>
        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon">${poiIconSVG("walk", 16)}</span>
          <div class="step-content">
            <div class="step-main">Get off at ${esc(cur.alightStop.name)}</div>
            <div class="step-meta">${(cur.walk2Dist ?? 0) >= 25 ? `Walk ${cur.walk2Time} min · ${Math.round(cur.walk2Dist)} m to destination` : "Your destination is at the stop"}</div>
          </div>
        </div>
        <div class="step-row">
          ${destIconHtml}
          <div class="step-content">
            <div class="step-main">Arrive at ${esc(destTitle)}</div>
          </div>
        </div>
      </div>`;
    } else if (cur.type === "transfer") {
      stepsHtml = `<div class="trip-steps">
        <div class="step-row">
          <span class="step-line"></span>
          ${origIconHtml}
          <div class="step-content">
            <div class="step-main">Start at ${esc(origTitle)}</div>
          </div>
        </div>
        ${(cur.walk1Dist ?? 0) >= 25 ? `        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon">${poiIconSVG("walk", 16)}</span>
          <div class="step-content">
            <div class="step-main">Walk to ${esc(cur.boardStop.name)}</div>
            <div class="step-meta">${walkStart}${cur.walk1Time} min walk</div>
          </div>
        </div>` : ""}
        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon transit">${modeIcon(cur.r1)}</span>
          <div class="step-content">
            <div class="step-main">Board ${badgeHTML(cur.r1)} towards ${esc(String(cur.p1.headsign || "Transfer").replace(/^to\s+/i, ""))}</div>
            <div class="step-meta">${curSoonest ? `<span class="step-soonest${curSoonest.isLive ? " is-live" : ""}">${stepSoonestHTML(curSoonest)}</span> · ` : ""}${cur.ride1} min · ${nWord(cur.numStops1, "stop")}</div>
          </div>
        </div>
        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon">${poiIconSVG("transfer", 16)}</span>
          <div class="step-content">
            <div class="step-main">${cur.stayOn ? `<span class="stay-on-word">Stay on board:</span> the same bus continues as ${esc(routeTitle(cur.r2))}` : cur.transferStop1 && cur.transferStop2 && cur.transferStop1.id !== cur.transferStop2.id && cur.transferStop1.name !== cur.transferStop2.name ? `Transfer: Walk ${cur.transferWalkTime || 1} min from ${esc(cur.transferStop1.name)} to ${esc(cur.transferStop2.name)}` : `Transfer at ${esc((cur.transferStop1 || cur.transferStop).name)}`}</div>
            <div class="step-meta">${cur.stayOn ? "Stay on board · No transfer needed" : `Wait about ${cur.wait2} min`}</div>
          </div>
        </div>
        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon transit">${modeIcon(cur.r2)}</span>
          <div class="step-content">
            <div class="step-main">${cur.stayOn ? `Continue on ${badgeHTML(cur.r2)} towards ${esc(String(cur.p2.headsign || "Destination").replace(/^to\s+/i, ""))}` : `Board ${badgeHTML(cur.r2)} towards ${esc(String(cur.p2.headsign || "Destination").replace(/^to\s+/i, ""))}`}</div>
            <div class="step-meta">${cur.ride2} min · ${nWord(cur.numStops2, "stop")}</div>
          </div>
        </div>
        <div class="step-row">
          <span class="step-line"></span>
          <span class="step-icon">${poiIconSVG("walk", 16)}</span>
          <div class="step-content">
            <div class="step-main">Get off at ${esc(cur.alightStop.name)}</div>
            <div class="step-meta">${(cur.walk2Dist ?? 0) >= 25 ? `Walk ${cur.walk2Time} min to destination` : "Your destination is at the stop"}</div>
          </div>
        </div>
        <div class="step-row">
          ${destIconHtml}
          <div class="step-content">
            <div class="step-main">Arrive at ${esc(destTitle)}</div>
          </div>
        </div>
      </div>`;
    } else if (cur.type === "multi") {
      const rows = [];
      rows.push(`<div class="step-row"><span class="step-line"></span>${origIconHtml}<div class="step-content"><div class="step-main">Start at ${esc(origTitle)}</div></div></div>`);
      if ((cur.walk1Dist ?? 0) >= 25) rows.push(`<div class="step-row"><span class="step-line"></span><span class="step-icon">${poiIconSVG("walk", 16)}</span><div class="step-content"><div class="step-main">Walk to ${esc(cur.legs[0].boardStop.name)}</div><div class="step-meta">${walkStart}${cur.walk1Time} min walk · ${Math.round(cur.walk1Dist)} m</div></div></div>`);
      cur.legs.forEach((leg, index) => {
        const firstDeparture = index === 0 && curSoonest ? `<span class="step-soonest${curSoonest.isLive ? " is-live" : ""}">${stepSoonestHTML(curSoonest)}</span> · ` : "";
        rows.push(`<div class="step-row"><span class="step-line"></span><span class="step-icon transit">${modeIcon(leg.route)}</span><div class="step-content"><div class="step-main">Board ${badgeHTML(leg.route)} towards ${esc(String(leg.pattern.headsign || "Destination").replace(/^to\s+/i, ""))}</div><div class="step-meta">${firstDeparture}${leg.rideTime} min · ${leg.numStops} stop${leg.numStops === 1 ? "" : "s"}</div></div></div>`);
        if (index < cur.legs.length - 1) {
          const next = cur.legs[index + 1];
          const isThrough = !!next.stayOn;
          const transferName = isThrough
            ? `<span class="stay-on-word">Stay on board:</span> the same bus continues as ${esc(routeTitle(next.route))}`
            : leg.alightStop.id !== next.boardStop.id && leg.alightStop.name !== next.boardStop.name
              ? `Walk ${next.transferWalkTime} min from ${esc(leg.alightStop.name)} to ${esc(next.boardStop.name)}`
              : `Transfer at ${esc(leg.alightStop.name)}`;
          const bufferText = isThrough ? "Stay on board · No transfer needed" : `Wait about ${next.waitTime} min`;
          rows.push(`<div class="step-row"><span class="step-line"></span><span class="step-icon">${poiIconSVG("transfer", 16)}</span><div class="step-content"><div class="step-main">${transferName}</div><div class="step-meta">${bufferText}</div></div></div>`);
        }
      });
      rows.push(`<div class="step-row"><span class="step-line"></span><span class="step-icon">${poiIconSVG("walk", 16)}</span><div class="step-content"><div class="step-main">Get off at ${esc(cur.alightStop.name)}</div><div class="step-meta">${(cur.walk2Dist ?? 0) >= 25 ? `Walk ${cur.walk2Time} min · ${Math.round(cur.walk2Dist)} m to destination` : "Your destination is at the stop"}</div></div></div>`);
      rows.push(`<div class="step-row">${destIconHtml}<div class="step-content"><div class="step-main">Arrive at ${esc(destTitle)}</div></div></div>`);
      stepsHtml = `<div class="trip-steps">${rows.join("")}</div>`;
    }

    const appleUrl = `https://maps.apple.com/?saddr=${dirOrigin.lat},${dirOrigin.lon}&daddr=${dirDest.lat},${dirDest.lon}&dirflg=r`;
    const googleUrl = `https://www.google.com/maps/dir/?api=1&origin=${dirOrigin.lat},${dirOrigin.lon}&destination=${dirDest.lat},${dirDest.lon}&travelmode=transit`;

    const isSaved = isFavTrip(dirOrigin, dirDest);
    const html = `
    <div class="home-view">
      <div class="planner-summary-card">
        <div class="planner-summary-title">
          <span class="num">${curTimes.duration} min · ${currentItineraries.length} option${currentItineraries.length > 1 ? "s" : ""}</span>
          <div style="display:flex; gap:6px; align-items:center;">
            <button class="planner-reverse-btn press" id="planEditBtn" type="button">Edit trip</button>
            <button class="planner-fav-btn press${isSaved ? " is-fav" : ""}" id="planFavBtn" type="button" aria-pressed="${isSaved}">${poiIconSVG("star", 13)} ${isSaved ? "Saved" : "Save trip"}</button>
          </div>
        </div>
        <p class="planner-sub">From ${esc(origTitle)} to ${esc(destTitle)} · ${esc(plannerTimeLabel(cur.planningTime))} (Seattle time)</p>
      </div>
      <h3 class="section">Trip options</h3>
      ${cardsHtml}
      <h3 class="section" style="margin-top:16px">Step-by-step</h3>
      <div class="planner-summary-card">
        ${curTimes.missed ? `<p class="planner-sub"><strong>${missedText}</strong></p>` : ""}
        ${stepsHtml}
      </div>
      <div class="dir-actions" style="margin-top:14px">
        <span class="dir-label" style="font-size:var(--fs-caption2)">Open in maps app</span>
        <div class="dir-btns">
          <a class="dir-btn apple press" href="${appleUrl}" target="_blank" rel="noopener">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M11.182.008C11.148-.03 9.923.023 8.857 1.18c-1.066 1.156-.902 2.482-.878 2.516s1.52.087 2.475-1.258.762-2.391.728-2.43m3.314 11.733c-.048-.096-2.325-1.234-2.113-3.422s1.675-2.789 1.698-2.854-.597-.79-1.254-1.157a3.7 3.7 0 0 0-1.563-.434c-.108-.003-.483-.095-1.254.116-.508.139-1.653.589-1.968.607-.316.018-1.256-.522-2.267-.665-.647-.125-1.333.131-1.824.328-.49.196-1.422.754-2.074 2.237-.652 1.482-.311 3.83-.067 4.56s.625 1.924 1.273 2.796c.576.984 1.34 1.667 1.659 1.899s1.219.386 1.843.067c.502-.308 1.408-.485 1.766-.472.357.013 1.061.154 1.782.539.571.197 1.111.115 1.652-.105.541-.221 1.324-1.059 2.238-2.758q.52-1.185.473-1.282"/></svg>
            <span>Apple Maps</span>
          </a>
          <a class="dir-btn google press" href="${googleUrl}" target="_blank" rel="noopener">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>
            <span>Google Maps</span>
          </a>
        </div>
      </div>
    </div>`;

    setView(html);
    setPanelShell("directions", "Trip planner", closeTripPlanner);
    $("#planEditBtn")?.addEventListener("click", () => {
      syncDirTimeControls();
      updateDirInputs();
      openSheet("full");
      const target = $("#dirOrig") || $("#dirDest");
      target?.focus();
    });
    $("#planFavBtn")?.addEventListener("click", () => {
      const hadFocus = document.activeElement?.id === "planFavBtn";
      toggleFavTrip(dirOrigin, dirDest, cur);
      renderTripPlanView();
      if (hadFocus) $("#planFavBtn")?.focus();
    });
    let tripHoverTimer = null;
    for (const b of body().querySelectorAll(".trip-card[data-plan-idx]")) {
      b.addEventListener("mouseenter", () => {
        clearTimeout(tripHoverTimer);
        const idx = +b.dataset.planIdx;
        const it = runOf(currentItineraries[idx]);
        if (it) {
          b.classList.add("is-hovered");
          renderTripOnMap(it, { fit: false, isHover: true });
        }
      });
      b.addEventListener("mouseleave", () => {
        b.classList.remove("is-hovered");
        clearTimeout(tripHoverTimer);
        tripHoverTimer = setTimeout(() => {
          if (panelView === "directions" && selectedItinerary) {
            renderTripOnMap(selectedItinerary, { fit: false, isHover: false });
          }
        }, 70);
      });
      b.addEventListener("click", (e) => {
        clearTimeout(tripHoverTimer);
        const grp = currentItineraries[+b.dataset.planIdx];
        if (!grp) return;
        const chip = e.target.closest && e.target.closest("[data-run-idx]");
        const focusCardBtn = !chip && document.activeElement?.closest(".trip-card-main") && b.contains(document.activeElement);
        const pick = chip ? (grp.runs || [grp])[+chip.dataset.runIdx] : runOf(grp);
        if (!pick) return;
        selectedItinerary = pick;
        renderTripPlanView();
        renderTripOnMap(selectedItinerary, { fit: false });
        // a departure time was chosen: keep the keyboard where it was
        if (chip) body().querySelector(`.trip-card[data-plan-idx="${b.dataset.planIdx}"] [data-run-idx="${chip.dataset.runIdx}"]`)?.focus();
        else if (focusCardBtn) body().querySelector(`.trip-card[data-plan-idx="${b.dataset.planIdx}"] .trip-card-main`)?.focus();
      });
      // pointing at another time shows that run on the map; leaving the card puts the chosen one back
      for (const chip of b.querySelectorAll("[data-run-idx]")) {
        chip.addEventListener("mouseenter", () => {
          const r = (currentItineraries[+b.dataset.planIdx]?.runs || [])[+chip.dataset.runIdx];
          if (r) renderTripOnMap(r, { fit: false, isHover: true });
        });
      }
    }

    body().querySelectorAll("[data-plan-route]").forEach((badge) => {
      badge.addEventListener("mouseenter", (e) => {
        e.stopPropagation();
        const r = RBY[badge.dataset.planRoute];
        if (r) {
          setNetDim(0.18);
          focusRoutes([r], false, { glow: true, widthScale: 1.85 });
        }
      });
      badge.addEventListener("mouseleave", (e) => {
        e.stopPropagation();
        if (panelView === "directions" && selectedItinerary) {
          setNetDim(1);
          renderTripOnMap(selectedItinerary, { fit: false, isHover: false });
        }
      });
    });

    if (!refreshLive) return;
    // Redraw together: a prediction can change the pill, the walk and every leave time.
    const allBoardStops = [...new Set(currentItineraries.flatMap((it) => it.boardStop ? stopIdsOf(it.boardStop) : []))];
    if (allBoardStops.length) {
      const signal = viewSignal();
      ensureDepartures(allBoardStops, () => {
        if (panelView !== "directions" || signal?.aborted) return;
        const b = body(), scroll = b.scrollTop;
        const focused = [...b.querySelectorAll("button, a")].indexOf(document.activeElement);
        renderTripPlanView({ refreshLive: false, chooseRun });
        if (cur !== selectedItinerary && selectedItinerary) renderTripOnMap(selectedItinerary, { fit: false });
        if (focused >= 0) b.querySelectorAll("button, a")[focused]?.focus({ preventScroll: true });
        b.scrollTop = scroll;
      });
    }
  }

  function updateDirInputs() {
    const oInput = $("#dirOrig"), dInput = $("#dirDest");
    const oClr = $("#dirOrigClear"), dClr = $("#dirDestClear");
    if (oInput) {
      oInput.value = dirOrigin ? (dirOrigin.isLocation ? "Your location" : dirOrigin.name) : "";
      if (oClr) oClr.hidden = !dirOrigin;
    }
    if (dInput) {
      dInput.value = dirDest ? (dirDest.isLocation ? "Your location" : dirDest.name) : "";
      if (dClr) dClr.hidden = !dirDest;
    }
  }

  function swapDirections() {
    const wasSwapFocus = document.activeElement?.id === "dirSwap";
    hideDirSuggestionsBox();
    dirActiveField = null;
    $("#dirOrig")?.blur();
    $("#dirDest")?.blur();
    const temp = dirOrigin;
    dirOrigin = dirDest;
    dirDest = temp;
    updateDirInputs();
    showToast("Directions reversed ⇄");
    if (dirOrigin && dirDest) {
      executeTripPlan();
    } else {
      renderTripPlanView();
    }
    if (wasSwapFocus) $("#dirSwap")?.focus();
  }

  let mapPickField = null;
  function startMapPick(field) {
    const f = field === "dest" ? "dest" : "orig";
    mapPickField = f;
    dirActiveField = f;
    hideDirSuggestionsBox();
    const banner = $("#dirPickBanner"), txt = $("#dirPickText");
    const msg = f === "orig" ? "Tap anywhere on the map to set From (starting point)" : "Tap anywhere on the map to set To (destination)";
    if (txt) txt.textContent = msg;
    announce(msg);
    if (banner) banner.hidden = false;
    $("#dirOrigPick")?.classList.toggle("is-active", f === "orig");
    $("#dirDestPick")?.classList.toggle("is-active", f === "dest");
    $("#dirOrigPick")?.setAttribute("aria-pressed", String(f === "orig"));
    $("#dirDestPick")?.setAttribute("aria-pressed", String(f === "dest"));
    try { map.getCanvas().style.cursor = "crosshair"; } catch {}
    if (isNarrow()) openSheet("peek");
  }
  function cancelMapPick(silent = false) {
    const was = mapPickField;
    mapPickField = null;
    const banner = $("#dirPickBanner");
    const hadFocusInside = !!(banner && document.activeElement && banner.contains(document.activeElement));
    if (banner) banner.hidden = true;
    $("#dirOrigPick")?.classList.remove("is-active");
    $("#dirDestPick")?.classList.remove("is-active");
    $("#dirOrigPick")?.setAttribute("aria-pressed", "false");
    $("#dirDestPick")?.setAttribute("aria-pressed", "false");
    try { map.getCanvas().style.cursor = ""; } catch {}
    if (!silent && was && isNarrow() && panelView === "directions") openSheet("half");
    if (hadFocusInside && was) (was === "dest" ? $("#dirDestPick") : $("#dirOrigPick"))?.focus();
  }

  function openTripPlanner({ orig = null, dest = null }) {
    if (!SCHED) loadSchedule();
    cancelMapPick(true);
    panelView = "directions";
    setPanelShell("directions", "Trip planner", closeTripPlanner);
    if (orig || dest) tripSerial++; // new ends make a new trip, even if one of them is still empty
    if (orig) dirOrigin = orig;
    if (dest) dirDest = dest;
    syncDirTimeControls();
    updateDirInputs();
    openSheet("half");
    if (dirOrigin && dirDest) {
      executeTripPlan();
    } else if (!dirOrigin) {
      focusDirField("orig");
      renderTripPlanView();
    } else if (!dirDest) {
      focusDirField("dest");
      renderTripPlanView();
    }
  }

  function planTripTo({ lat, lon, name }) {
    const pt = { lat: Number(lat), lon: Number(lon), name: name || "Destination" };
    dirDest = pt;
    if (userCoords) {
      dirOrigin = { lat: userCoords.lat, lon: userCoords.lng, name: "Your location", isLocation: true };
      openTripPlanner({ orig: dirOrigin, dest: dirDest });
      return;
    }
    openTripPlanner({ orig: null, dest: dirDest });
    if (navigator.geolocation) {
      showToast("Finding your location…");
      // a late reply only applies to the trip that asked for it, with its start still untouched
      const origin = dirOrigin;
      const stale = () => panelView !== "directions" || dirDest !== pt || dirOrigin !== origin;
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          if (stale()) return;
          dirOrigin = { lat: pos.coords.latitude, lon: pos.coords.longitude, name: "Your location", isLocation: true };
          updateDirInputs();
          executeTripPlan();
        },
        () => {
          if (stale()) return;
          showToast("Enter starting location above");
          focusDirField("orig");
        },
        { enableHighAccuracy: true, timeout: 6000 }
      );
    } else {
      focusDirField("orig");
    }
  }

  function planTripFrom({ lat, lon, name }) {
    const pt = { lat: Number(lat), lon: Number(lon), name: name || "Start location" };
    dirOrigin = pt;
    dirDest = null;
    openTripPlanner({ orig: dirOrigin, dest: null });
    focusDirField("dest");
  }

  let tripSerial = 0; // bumped on close or new ends, so replies asked for by an earlier trip are dropped
  function closeTripPlanner() {
    tripSerial++;
    cancelMapPick(true);
    closeCustomDatePicker();
    hideDirSuggestionsBox();
    dirOrigin = null;
    dirDest = null;
    currentItineraries = [];
    selectedItinerary = null;
    dirActiveField = null;
    clearTripMap();
    if (typeof clearPlaceMarker === "function") clearPlaceMarker();
    focusOff();
    setPanelShell("home", "");
    showHome();
  }

  // "Your current location" fills whichever end of the trip is being edited (the start by default)
  function setOriginToCurrentLocation(field) {
    const end = field === "dest" ? "dest" : "orig";
    const place = (lat, lon) => {
      const pt = { lat, lon, name: "Your location", isLocation: true };
      if (end === "dest") dirDest = pt; else dirOrigin = pt;
      updateDirInputs();
      if (dirOrigin && dirDest) executeTripPlan();
      else focusDirField(dirOrigin ? "dest" : "orig");
    };
    if (userCoords) { place(userCoords.lat, userCoords.lng); return; }
    if (!navigator.geolocation) {
      showToast("Location services not available");
      return;
    }
    showToast("Finding your location…");
    // a late reply only applies to the trip that asked for it, with that end still untouched
    const snapshot = () => [tripSerial, end === "dest" ? dirDest : dirOrigin, $(end === "dest" ? "#dirDest" : "#dirOrig")?.value];
    const asked = snapshot();
    const stale = () => panelView !== "directions" || snapshot().some((v, i) => v !== asked[i]);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        userCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (stale()) return;
        place(pos.coords.latitude, pos.coords.longitude);
      },
      (err) => {
        if (stale()) return;
        showToast(err && err.code === 1 ? "Location permission denied" : "Could not determine location");
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  function focusDirField(field) {
    dirActiveField = field;
    const input = field === "orig" ? $("#dirOrig") : $("#dirDest");
    if (input) {
      input.focus();
      renderDirSuggestions(input.value);
    }
  }

  function handleMapClickForDirections(lngLat) {
    const pt = {
      lat: lngLat.lat,
      lon: lngLat.lng,
      name: `Map location (${lngLat.lat.toFixed(4)}, ${lngLat.lng.toFixed(4)})`,
    };
    const target = mapPickField || dirActiveField;
    if (target === "orig" || (!dirOrigin && dirDest)) {
      dirOrigin = pt;
      showToast("From set from map");
    } else {
      dirDest = pt;
      showToast("To set from map");
    }
    cancelMapPick(true);
    dirActiveField = null;
    hideDirSuggestionsBox();
    updateDirInputs();
    if (isNarrow()) openSheet("half");
    if (dirOrigin && dirDest) {
      executeTripPlan();
    } else {
      renderTripPlanView();
    }
  }

  const geoCache = new Map();
  let geoAbort = null;

  async function searchAddressesAndPois(query) {
    searchAddressesAndPois.lastFailed = false;
    if (!query || query.trim().length < 3) return [];
    const q = query.trim();
    const cacheKey = q.toLowerCase();
    if (geoCache.has(cacheKey)) return geoCache.get(cacheKey);

    if (geoAbort) {
      try { geoAbort.abort(); } catch {}
    }
    geoAbort = new AbortController();

    try {
      // only places on this map (Olympia to Bellingham): Photon's bbox keeps its six answers in the region
      const R = (META && META.region) || { west: -123.5, south: 46.8, east: -121.6, north: 48.85 };
      const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=47.6062&lon=-122.3321&limit=6&bbox=${R.west},${R.south},${R.east},${R.north}`;
      const geoSig = typeof AbortSignal.timeout === "function" && typeof AbortSignal.any === "function"
        ? AbortSignal.any([geoAbort.signal, AbortSignal.timeout(6000)]) : geoAbort.signal;
      const res = await fetch(url, { signal: geoSig });
      if (!res.ok) {
        searchAddressesAndPois.lastFailed = true;
        return [];
      }
      const json = await res.json();
      const raw = [];
      for (const f of (json.features || [])) {
        const p = f.properties || {};
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const lon = Number(coords[0]), lat = Number(coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < R.south || lat > R.north || lon < R.west || lon > R.east) continue;

        const addr = [p.housenumber, p.street].filter(Boolean).join(" ");
        let title = p.name || addr || p.city || q;
        if (p.name && addr && !p.name.toLowerCase().includes(addr.toLowerCase())) {
          title = `${p.name} (${addr})`;
        }
        const locality = p.locality || p.district || p.county || "";
        const baseDesc = [locality, p.city, p.state || "WA", p.postcode].filter(Boolean).join(", ");
        raw.push({
          kind: "poi",
          name: title,
          desc: baseDesc || "Puget Sound, WA",
          locality,
          city: p.city || "",
          postcode: p.postcode || "",
          lat, lon,
          osm_key: p.osm_key,
          osm_value: p.osm_value,
          osm_type: p.osm_type,
          type: p.type
        });
      }
      // Collapse duplicate titles with identical descriptions or coordinates within 40 m
      const results = [];
      for (const item of raw) {
        const kName = item.name.toLowerCase();
        const dup = results.some((prev) =>
          prev.name.toLowerCase() === kName && (prev.desc === item.desc || distMeters(prev.lat, prev.lon, item.lat, item.lon) < 40)
        );
        if (!dup) results.push(item);
      }
      // Disambiguate distinct distant places that still share the exact same title
      const counts = new Map();
      for (const r of results) counts.set(r.name.toLowerCase(), (counts.get(r.name.toLowerCase()) || 0) + 1);
      for (const r of results) {
        if ((counts.get(r.name.toLowerCase()) || 0) > 1) {
          const tag = r.postcode || r.locality || r.city || `${r.lat.toFixed(3)}, ${r.lon.toFixed(3)}`;
          if (tag && !r.desc.includes(tag)) r.desc = `${r.desc} (${tag})`;
        }
      }
      geoCache.set(cacheKey, results);
      return results;
    } catch (e) {
      if (e.name === "AbortError") return [];
      searchAddressesAndPois.lastFailed = true;
    }
    return [];
  }

  function searchLocalStopsAndPois(q) {
    q = asNamed(q);
    if (!q) return [];
    const items = search(q);
    const results = [];
    for (const it of items) {
      if (it.kind === "station") {
        const isFerry = it.s.kind === "ferry" || it.s.id.includes("wsf") || it.s.id.includes("ferry") || /ferry|water taxi|dock|pier 50|pier 52/i.test(it.s.name);
        const isTc = /transit center|transfer/i.test(it.s.name);
        const desc = isFerry ? "Ferry terminal" : isTc ? "Transit center" : "Light rail / rail station";
        results.push({ kind: "station", name: it.s.name, desc, lat: it.s.lat, lon: it.s.lon, isFerry, isTc });
      } else if (it.kind === "stop") {
        const isTc = /transit center|transfer center/i.test(it.s.name);
        const desc = isTc ? "Transit center bay" : `Bus stop ${it.s.code ? "#" + it.s.code : ""}`;
        results.push({ kind: "stop", name: it.s.name, desc, lat: it.s.lat, lon: it.s.lon, isTc });
      } else if (it.kind === "pr") {
        results.push({ kind: "pr", name: it.pr.name, desc: `Park & Ride (${nWord(it.pr.stalls, "stall")})`, lat: it.pr.lat, lon: it.pr.lon });
      } else if (it.kind === "dest") {
        results.push({ kind: "poi", name: it.d.name, desc: poiKindTitle(it.d.kind), lat: it.d.coords[1], lon: it.d.coords[0], badge: { iconKind: it.d.kind, bg: poiColor(it.d.kind), label: poiKindTitle(it.d.kind) } });
      } else if (it.kind === "trail") {
        const coords = [];
        const getC = (c) => { if (typeof c[0] === "number") coords.push(c); else c.forEach(getC); };
        getC(it.f.geometry.coordinates);
        if (coords.length) {
          const mid = coords[Math.floor(coords.length / 2)];
          results.push({ kind: "trail", name: it.f.properties.name, desc: "Trail corridor", lat: mid[1], lon: mid[0] });
        }
      }
    }
    // the name you typed first: exact, then starts with it, then a word that starts with it
    const bare = q.replace(/\s+(station|stn|sta|terminal|stop)$/, "").trim() || q;
    const rank = (r) => {
      const n = (r.name || "").toLowerCase(), k = r.kind === "station" ? bare : q;
      // "SeaTac Airport" is the station "SeaTac/Airport", before the bus bays that start with it
      return n === k || (r.kind === "station" && [n, plainStation(n)].some((x) => x === k || x.replace(/\//g, " ") === k)) ? 0 : n.startsWith(k) ? 1 : (" " + n.replace(/[&/()-]/g, " ")).includes(" " + k) ? 2 : n.includes(k) ? 3 : 4;
    };
    return results.map((r, i) => [rank(r), i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]).slice(0, 5);
  }

  let currentDirSuggestions = [];
  let activeDirSugIdx = -1;

  function showDirSuggestionsBox() {
    const box = $("#dirSuggestions");
    if (box) box.hidden = false;
    const body = $("#panelBody");
    if (body) body.style.visibility = "hidden";
  }

  function hideDirSuggestionsBox() {
    const box = $("#dirSuggestions");
    if (box) {
      const inBox = document.activeElement && box.contains(document.activeElement);
      box.hidden = true;
      if (inBox) (dirActiveField === "dest" ? $("#dirDest") : $("#dirOrig"))?.focus();
    }
    const body = $("#panelBody");
    if (body) body.style.visibility = "";
  }

  function paintDirSuggestions(box, items) {
    if (!items.length) {
      activeDirSugIdx = -1;
      box.innerHTML = `<div class="empty" role="status" aria-live="polite" style="padding:10px;font-size:var(--fs-footnote);color:var(--muted)">Type an address, landmark, or stop name…</div>`;
      return;
    }
    activeDirSugIdx = Math.max(0, Math.min(activeDirSugIdx, items.length - 1));
    box.innerHTML = items.map((it, idx) => {
      const isAct = idx === activeDirSugIdx;
      let glyph = poiIconSVG("place", 18);
      let cls = "is-accent";
      let tileStyle = "";
      if (it.kind === "favtrip") { glyph = poiIconSVG("star", 18); cls = "is-fav"; }
      else if (it.kind === "currloc") { glyph = poiIconSVG("place", 18); cls = "is-accent"; }
      else if (it.kind === "mapchoice") { glyph = poiIconSVG("map", 18); cls = "is-accent"; }
      else if (it.kind === "station") {
        const isFerry = it.isFerry || it.desc === "Ferry terminal";
        const isTc = it.isTc || it.desc === "Transit center";
        glyph = poiIconSVG(isFerry ? "ferry_terminal" : isTc ? "transit_center" : "station", 18);
        cls = isFerry ? "is-ferry" : isTc ? "is-tc" : "is-rail";
      }
      else if (it.kind === "stop") {
        if (it.isTc || /transit center/i.test(it.name || "")) {
          glyph = poiIconSVG("transit_center", 18);
          cls = "is-tc";
        } else {
          glyph = poiIconSVG("bus", 18);
          cls = "is-accent";
        }
      }
      else if (it.kind === "pr") { glyph = poiIconSVG("pr", 18); cls = "is-pr"; }
      else if (it.kind === "trail") { glyph = poiIconSVG("bike", 18); cls = "is-bike"; }
      else {
        const badge = it.badge || getPlaceBadge(it);
        const iconKind = badge.iconKind || poiKindFromBadge(badge);
        glyph = poiIconSVG(iconKind, 18);
        cls = iconKind === "ferry_terminal" ? "is-ferry" : iconKind === "transit_center" ? "is-tc" : iconKind === "station" ? "is-rail" : iconKind === "pr" ? "is-pr" : "";
        if (!cls) tileStyle = ` style="--tile-c:${poiColor(iconKind)}"`;
      }
      return `<button type="button" class="result${isAct ? " active" : ""}" data-sug-idx="${idx}"${isAct ? ' aria-current="true"' : ""}>
        <span class="trail-glyph${it.kind === "poi" ? " poi-search-glyph" : ""}${cls ? ` ${cls}` : ""}" aria-hidden="true"${tileStyle}>${glyph}</span>
        <span class="txt"><span class="name">${esc(it.name)}</span><span class="desc">${esc(it.desc)}</span></span>
      </button>`;
    }).join("") + `<div class="dir-provider-note" style="padding:6px 12px;font-size:var(--fs-caption2);color:var(--muted);border-top:1px solid var(--hairline);text-align:center">Address suggestions via Photon · OpenStreetMap data</div>`;
  }

  let dirEnterFor = null; // the words Enter was pressed on while their address lookup was still out
  function renderDirSuggestions(query) {
    dirEnterFor = null;
    const box = $("#dirSuggestions");
    if (!box) return;
    const q = (query || "").trim();

    const items = [];

    if (q.length < 2) {
      items.push({
        kind: "currloc",
        name: "Your current location",
        desc: userCoords ? "Where you are now" : "Asks for your location once",
        action: () => {
          const field = dirActiveField;
          hideDirSuggestionsBox();
          setOriginToCurrentLocation(field);
        }
      });
      items.push({
        kind: "mapchoice",
        name: "Choose on map",
        desc: "Tap anywhere on the map to set point",
        action: () => startMapPick(dirActiveField || "orig")
      });
      const fTrips = getFavs().trips || [];
      for (const t of fTrips) {
        items.push({
          kind: "favtrip",
          name: t.name,
          desc: `Saved trip · ${t.duration ? `${t.duration} min · ` : ""}${t.summary || ""}`,
          action: () => {
            hideDirSuggestionsBox();
            openSavedTrip(t);
          }
        });
      }
    } else {
      const locals = searchLocalStopsAndPois(q);
      for (const loc of locals) {
        const badge = getPlaceBadge(loc);
        items.push({
          kind: loc.kind,
          name: loc.name,
          // a stop, station, Park & Ride or trail already says what it is
          desc: ["stop", "station", "pr", "trail"].includes(loc.kind) || String(loc.desc).toLowerCase() === badge.label.toLowerCase() ? loc.desc : `${loc.desc} · ${badge.label}`,
          badge,
          action: () => {
            const pt = { lat: loc.lat, lon: loc.lon, name: loc.name, badge };
            if (dirActiveField === "orig") dirOrigin = pt; else dirDest = pt;
            dirActiveField = null;
            hideDirSuggestionsBox();
            updateDirInputs();
            if (dirOrigin && dirDest) {
              executeTripPlan();
            } else if (!dirOrigin) {
              focusDirField("orig");
              renderTripPlanView();
            } else if (!dirDest) {
              focusDirField("dest");
              renderTripPlanView();
            }
          }
        });
      }
    }

    currentDirSuggestions = items;
    activeDirSugIdx = items.length ? 0 : -1;
    paintDirSuggestions(box, currentDirSuggestions);
    showDirSuggestionsBox();

    if (q.length >= 3) {
      clearTimeout(dirDebounceTimer);
      dirDebounceTimer = setTimeout(async () => {
        const pois = await searchAddressesAndPois(q);
        const currentInputVal = (dirActiveField === "orig" ? $("#dirOrig")?.value : $("#dirDest")?.value) || "";
        if (currentInputVal.trim() !== q || box.hidden) return;

        const poiItems = pois.map((p) => {
          const badge = getPlaceBadge(p);
          return {
            kind: "poi",
            name: p.name,
            desc: String(p.desc).toLowerCase() === badge.label.toLowerCase() ? p.desc : `${p.desc} · ${badge.label}`,
            lat: p.lat,
            lon: p.lon,
            osm_key: p.osm_key,
            osm_value: p.osm_value,
            type: p.type,
            class: p.class,
            badge,
            action: () => {
              const pt = { lat: p.lat, lon: p.lon, name: p.name, desc: p.desc, badge };
              if (dirActiveField === "orig") dirOrigin = pt; else dirDest = pt;
              dirActiveField = null;
              hideDirSuggestionsBox();
              updateDirInputs();
              if (dirOrigin && dirDest) {
                executeTripPlan();
              } else if (!dirOrigin) {
                focusDirField("orig");
                renderTripPlanView();
              } else if (!dirDest) {
                focusDirField("dest");
                renderTripPlanView();
              }
            }
          };
        });

        currentDirSuggestions = [...items, ...poiItems];
        if (!pois.length && searchAddressesAndPois.lastFailed && !items.length) {
          currentDirSuggestions.push({
            kind: "mapchoice",
            name: "Address lookup unavailable right now",
            desc: "Choose a Puget Sound stop above or tap Choose on map",
            action: () => startMapPick(dirActiveField || "orig")
          });
          announce("Address lookup unavailable right now.");
        } else if (q.length >= 2 && currentDirSuggestions.length === 0) {
          currentDirSuggestions.push({
            kind: "mapchoice",
            name: `No places match “${q.length > 40 ? q.slice(0, 40) + "…" : q}”`,
            desc: "Choose on map instead: tap anywhere to set the point",
            action: () => startMapPick(dirActiveField || "orig")
          });
          announce("No matching places found.");
        }
        paintDirSuggestions(box, currentDirSuggestions);
        if (dirEnterFor === q) {
          dirEnterFor = null;
          if (poiItems.length) poiItems[0].action();
          else showToast(currentDirSuggestions[0]?.name || "No matching address found");
        }
      }, 220);
    }
  }

  function setupTripPlanner() {
    $("#planTripBtn")?.addEventListener("click", () => {
      openTripPlanner({});
    });
    $("#dirClose")?.addEventListener("click", closeTripPlanner);
    $("#dirSwap")?.addEventListener("click", swapDirections);
    $("#dirOrigLoc")?.addEventListener("click", () => setOriginToCurrentLocation("orig"));
    $("#dirOrigPick")?.addEventListener("click", () => {
      if (mapPickField === "orig") cancelMapPick();
      else startMapPick("orig");
    });
    $("#dirDestPick")?.addEventListener("click", () => {
      if (mapPickField === "dest") cancelMapPick();
      else startMapPick("dest");
    });
    $("#dirPickCancel")?.addEventListener("click", () => cancelMapPick());
    for (const button of document.querySelectorAll("[data-plan-time]")) {
      button.addEventListener("click", () => {
        hideDirSuggestionsBox();
        dirTimeMode = button.dataset.planTime;
        if (dirTimeMode !== "leave-now") {
          if (!dirTimeValue) {
            dirTimeValue = localDateTimeValue(wallNow(15));
          }
          openCustomDatePicker();
        } else {
          closeCustomDatePicker();
        }
        syncDirTimeControls();
        scheduleTripPlan(dirTimeMode === "leave-now" ? 0 : 50);
      });
    }

    $("#dirTimeTriggerBtn")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleCustomDatePicker();
    });

    $("#dirCustomPicker")?.addEventListener("click", (e) => {
      e.stopPropagation();
      handleCustomPickerClick(e);
    });

    $("#dirCustomPicker")?.addEventListener("change", (e) => {
      e.stopPropagation();
      handleCustomPickerChange(e);
    });

    document.addEventListener("click", (e) => {
      const wrap = $("#dirTimeInputWrap"), picker = $("#dirCustomPicker");
      if ((!wrap || !wrap.contains(e.target)) && (!picker || !picker.contains(e.target))) {
        closeCustomDatePicker();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("#dirCustomPicker")?.hidden) {
        closeCustomDatePicker();
        $("#dirTimeTriggerBtn")?.focus();
        e.preventDefault(); // this Escape only closes the picker
      }
    });

    $("#dirTimeInput")?.addEventListener("change", (event) => {
      dirTimeValue = event.target.value;
      syncDirTimeControls();
      scheduleTripPlan(50);
    });
    const clearDirStopLink = (place) => {
      if (!place) return;
      const link = /^#(?:stop|station)-([^@]+)/.exec(location.hash);
      const stop = link && stopIndex[link[1]];
      if (stop && stop.lat === place.lat && stop.lon === place.lon) setHash("");
    };
    $("#dirOrigClear")?.addEventListener("click", () => {
      clearDirStopLink(dirOrigin);
      dirOrigin = null;
      clearTripMap();
      updateDirInputs();
      focusDirField("orig");
      renderTripPlanView();
    });
    $("#dirDestClear")?.addEventListener("click", () => {
      clearDirStopLink(dirDest);
      dirDest = null;
      clearTripMap();
      updateDirInputs();
      focusDirField("dest");
      renderTripPlanView();
    });

    const bindDirFieldInput = (input, field, clearSelector) => {
      if (!input) return;
      input.addEventListener("focus", () => {
        dirActiveField = field;
        openSheet("full");
        renderDirSuggestions(input.value);
      });
      input.addEventListener("blur", () => {
        setTimeout(() => {
          if (!document.activeElement?.closest(".dir-field, #dirSuggestions")) {
            hideDirSuggestionsBox();
          }
        }, 180);
      });
      input.addEventListener("input", () => {
        const clr = $(clearSelector);
        const empty = !input.value.trim();
        const place = field === "orig" ? dirOrigin : dirDest;
        if (clr) clr.hidden = empty;
        // Editing a chosen end invalidates the trip just like clearing the field.
        if (empty || (place && input.value !== (place.isLocation ? "Your location" : place.name))) {
          clearDirStopLink(place);
          if (field === "orig") dirOrigin = null;
          else dirDest = null;
          currentItineraries = [];
          selectedItinerary = null;
          clearTripMap();
          renderTripPlanView();
        }
        renderDirSuggestions(input.value);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          if (!currentDirSuggestions.length) return;
          e.preventDefault();
          const base = activeDirSugIdx < 0 ? 0 : activeDirSugIdx;
          activeDirSugIdx = (base + (e.key === "ArrowDown" ? 1 : currentDirSuggestions.length - 1)) % currentDirSuggestions.length;
          $("#dirSuggestions")?.querySelectorAll(".result[data-sug-idx]").forEach((el, i) => {
            const on = i === activeDirSugIdx;
            el.classList.toggle("active", on);
            if (on) {
              el.setAttribute("aria-current", "true");
              el.scrollIntoView({ block: "nearest" });
            } else {
              el.removeAttribute("aria-current");
            }
          });
        } else if (e.key === "Enter") {
          e.preventDefault();
          const pick = currentDirSuggestions[Math.max(0, activeDirSugIdx)] || currentDirSuggestions[0];
          if (pick) pick.action();
          else if (input.value.trim().length >= 3) { dirEnterFor = input.value.trim(); showToast("Locating address…"); } // its lookup is still out
          else if (input.value.trim()) showToast(`No places match “${input.value.trim().slice(0, 40)}”`);
        }
      });
    };
    bindDirFieldInput($("#dirOrig"), "orig", "#dirOrigClear");
    bindDirFieldInput($("#dirDest"), "dest", "#dirDestClear");

    const dirSugBox = $("#dirSuggestions");
    dirSugBox?.addEventListener("click", (e) => {
      const b = e.target.closest("[data-sug-idx]");
      if (!b) return;
      const idx = +b.dataset.sugIdx;
      if (currentDirSuggestions[idx]?.action) {
        currentDirSuggestions[idx].action();
      }
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".dir-field") && !e.target.closest(".dir-time") && !e.target.closest("#dirSuggestions") && !e.target.closest("#planTripBtn")) {
        hideDirSuggestionsBox();
      }
    });

    // Delegated click handler for "Plan Trip Here" and "Trip from Here" across all cards & popups
    document.addEventListener("click", (e) => {
      const destBtn = e.target.closest(".dir-inapp-btn.dest, [data-dir-dest-lat]");
      if (destBtn) {
        e.preventDefault();
        e.stopPropagation();
        const lat = parseFloat(destBtn.dataset.dirDestLat || destBtn.dataset.lat);
        const lon = parseFloat(destBtn.dataset.dirDestLon || destBtn.dataset.lon);
        const name = destBtn.dataset.dirDestName || destBtn.dataset.name || "Destination";
        planTripTo({ lat, lon, name });
        return;
      }
      const origBtn = e.target.closest(".dir-inapp-btn.orig, [data-dir-orig-lat]");
      if (origBtn) {
        e.preventDefault();
        e.stopPropagation();
        const lat = parseFloat(origBtn.dataset.dirOrigLat || origBtn.dataset.lat);
        const lon = parseFloat(origBtn.dataset.dirOrigLon || origBtn.dataset.lon);
        const name = origBtn.dataset.dirOrigName || origBtn.dataset.name || "Start location";
        planTripFrom({ lat, lon, name });
        return;
      }
    });
  }

  // ---------------------------------------------------------------- DART area highlighting
  let activeDartHlKey = null;
  function highlightDartArea(slugOrRoute) {
    if (!map || !map.getSource("darthl")) return;
    if (specialFilter === "snow" || !slugOrRoute || !enabled.has("dart")) {
      if (activeDartHlKey !== null) {
        activeDartHlKey = null;
        map.getSource("darthl").setData(EMPTY_FC);
      }
      return;
    }
    const raw = String(slugOrRoute).trim();
    const cleanNum = raw.replace(/^metro-/, "");
    const slug = raw.startsWith("metro-") ? raw : ("metro-" + raw);
    const key = slug;
    if (activeDartHlKey === key) return;
    activeDartHlKey = key;
    const feats = (AREAS && AREAS.dart && AREAS.dart.features) || [];
    const matched = feats.filter((f) => {
      const p = f.properties || {};
      return p.slug === slug || p.route === cleanNum || p.slug === raw || p.route === raw;
    });
    map.getSource("darthl").setData({
      type: "FeatureCollection",
      features: matched
    });
  }

  // ---------------------------------------------------------------- layer toggles
  // the key's filter: one kind ("pbl") or a family ("fam:paint"), or null for all (BIKE_FILTERS)
  let bikeFacilityFilter = null;
  const TRAIL_CAT_LAYERS = Object.fromEntries(Object.entries(BIKE_FILTERS).map(([key, ks]) => [key, [...ks.map(bikeLayerOf), "trail-labels"]]));
  const BIKE_HL_LAYERS = ["bike-hl-glow", "bike-hl-case", "bike-hl"];
  function applyLayerToggles() {
    if (!map) return;
    const dartOn = enabled.has("dart") && specialFilter !== "snow";
    ["dart-fill", "dart-line", "dart-hl-fill", "dart-hl-casing", "dart-hl-line"].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", dartOn ? "visible" : "none");
    });
    if (!dartOn) highlightDartArea(null);
    const vis = (key, ids) => ids.forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", enabled.has(key) ? "visible" : "none"));
    vis("access", ["access-fill", "access-line"]);
    vis("flex", ["flex", "flex-fill", "flex-line"]);
    const trailLayers = [...TRAIL_LINE_LAYERS, "trail-labels", ...BIKE_HL_LAYERS];
    const on = enabled.has("trails");
    const allowed = bikeFacilityFilter ? new Set([...(TRAIL_CAT_LAYERS[bikeFacilityFilter] || []), "trail-case", ...BIKE_HL_LAYERS]) : null;
    trailLayers.forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", on && (!allowed || allowed.has(id)) ? "visible" : "none"));
    // the casing and the labels are one layer for every kind: filtered with them
    const only = bikeFacilityFilter && BIKE_FILTERS[bikeFacilityFilter] ? ["in", ["get", "k"], ["literal", BIKE_FILTERS[bikeFacilityFilter]]] : null;
    for (const id of ["trail-case", "trail-labels"]) if (map.getLayer(id)) map.setFilter(id, only);
    if (!on) { setBikeHover(null); setTrailSelection(null); }
    vis("stops", ["stops", "stop-name"]);
    vis("pois", DESTINATION_LAYER_IDS);
    vis("live", ["veh-dir", "veh-icon", "veh-label"]);
    if (enabled.has("live")) startLive(); else stopLive();
    if (map.getSource("stations")) refreshStations();
    renderFilterBar();
    rebuild();
  }

  // Bike highlighting. The bike network is made of routes (data/bikes.json `routes`, joined from
  // the pieces SDOT and the counties publish street by street, pipeline/clean_bikes.py): pointing
  // at a bike line lights its whole route, solid and bold on a white casing (a lit greenway kept its
  // dashes and was as hard to follow as an unlit one), and fades the rest of the map, buses
  // included, further than a bus hover does; tapping it chooses it (the rest fades like a route
  // selection). Pointing at a row of the bike key lights every line of that kind the same way.
  const TRAIL_LINE_LAYERS = ["trail-case", ...BIKE_KINDS.map((d) => bikeLayerOf(d.k))];
  const trailBasePaint = {};
  function trailBase(id, prop) {
    const key = id + ":" + prop;
    if (!(key in trailBasePaint)) trailBasePaint[key] = map.getPaintProperty(id, prop);
    return trailBasePaint[key];
  }
  // The facility type a bike line belongs to, matching the layer it is drawn on (TRAIL_CAT_LAYERS).
  function trailCatOf(p) {
    if (!p) return null;
    if (p.k) return p.k;
    if (p.surface === "unpaved") return "unpaved";
    return BIKE_BY[p.facility] ? p.facility : "trail";
  }
  let trailHoverCat = null, trailHlCat = null, bikeHoverB = null;
  const BIKE_DIM = new Set(["__bike"]), BIKE_KIND_DIM = new Set(["__bikes"]); // hover-dim ids: no route stays bright
  function bikeHlFilter() {
    const ids = [...new Set([bikeHoverB, trailHlCat].filter((x) => x != null))];
    const lit = ["any", ["in", ["get", "b"], ["literal", ids]], ["in", ["get", "k"], ["literal", trailHoverCat ? BIKE_FILTERS[trailHoverCat] || BIKE_KINDS.map((d) => d.k) : []]]];
    for (const id of BIKE_HL_LAYERS) if (map.getLayer(id)) map.setFilter(id, lit);
  }
  function refreshTrailPaint() {
    if (!map || !map.getLayer("trail-trail")) return;
    // a chosen bike route: the rest fade; otherwise the lines follow the map's own fade (setNetDim)
    const f = trailHlCat != null ? 0.3 : netDim;
    for (const id of TRAIL_LINE_LAYERS) if (map.getLayer(id)) map.setPaintProperty(id, "line-opacity", trailBase(id, "line-opacity") * f);
    if (map.getLayer("trail-labels")) map.setPaintProperty("trail-labels", "text-opacity", trailBase("trail-labels", "text-opacity") * f);
    bikeHlFilter();
  }
  // Pointing at a bike line (the pointer handler asks on every move; the last answer of a move
  // wins, so passing from one part of the handler to another never flashes the highlight).
  let bikeWant = null, bikeFlush = false;
  function setBikeHover(b) {
    bikeWant = b == null ? null : b;
    if (bikeFlush) return;
    bikeFlush = true;
    queueMicrotask(() => {
      bikeFlush = false;
      if (!map || !map.getLayer("bike-hl")) return;
      const b2 = bikeWant;
      if (b2 !== bikeHoverB) { bikeHoverB = b2; bikeHlFilter(); }
      if (b2 != null) { if (hovDim.ids !== BIKE_DIM) { clearTimeout(hoverTimer); setHoverDim(BIKE_DIM); } }
      else if (hovDim.ids === BIKE_DIM) setHoverDim(null);
    });
  }
  const setTrailHoverName = () => setBikeHover(null); // (older callers: the pointer left the map)
  // Pointing at a kind in the bike key ("all": the whole network) lights its lines the way a bike line
  // under the pointer lights, and everything else on the map fades by the same amount.
  function setBikeLegendHover(cat) {
    if (!map || !map.getLayer("trail-trail")) return;
    if (cat && (!enabled.has("trails") || matchMedia("(hover: none)").matches)) cat = null; // a finger only taps
    if (trailHoverCat === cat) return;
    trailHoverCat = cat;
    bikeHlFilter();
    if (cat) { clearTimeout(hoverTimer); setHoverDim(BIKE_KIND_DIM); }
    else if (hovDim.ids === BIKE_KIND_DIM) setHoverDim(null);
  }
  // Choose a bike route (its id in data/bikes.json), or none. Clears any route/stop selection first
  // so only one kind of line is ever focused at a time.
  function setTrailSelection(b) {
    if (b === undefined) b = null;
    if (!map || !map.getLayer("trail-trail") || trailHlCat === b) return;
    if (b != null && selected) clearSelection();
    trailHlCat = b;
    setNetDim(b != null ? 0.38 : 1);
    refreshTrailPaint();
  }

  // The bike line under the pointer (nearest of those within 7 px), with its route and source props.
  function bikeAt(pt, r = 7) {
    if (!enabled.has("trails") || !map.getLayer("trail-trail")) return null;
    const layers = TRAIL_LINE_LAYERS.slice(1).filter((l) => map.getLayer(l) && map.getLayoutProperty(l, "visibility") !== "none");
    const hits = map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers });
    if (!hits.length) return null;
    const ll = map.unproject(pt), p = toM(ll.lng, ll.lat);
    let best = null, bd = Infinity;
    for (const f of hits) { const d = distTo(f, p) - (f.properties.wm * f.properties.zu * MPP0) / 2; if (d < bd) { bd = d; best = f; } }
    const b = best.properties.b, route = BIKES && BIKES.routes[b];
    // out: pixels outside the line's stroke (0 on it)
    return { b, k: best.properties.k, route, np: best.properties.np || 1, p: (BIKES && BIKES.props[best.properties.p]) || {}, out: Math.max(0, bd) / (MPP0 / 2 ** map.getZoom()) };
  }
  // a kind's name and readable foreground color for the active theme
  const BIKE_KIND = Object.fromEntries(BIKE_KINDS.map((d) => [d.k, [d.name, d.k === "sharrow" ? "#a16207" : d.c[0]]]));
  const bikeTextCol = (k, th = theme) => th === "dark" ? bikeCol(k, "dark") : (k === "sharrow" ? "#a16207" : bikeCol(k, "light"));
  const bikeKindName = (k, p) => (p && k === "trail" && p.cat_name && p.cat_name !== "Multi-Use Trail" ? p.cat_name : (BIKE_KIND[k] || BIKE_KIND.trail)[0]);
  // the little picture on a bike card: a shield for a lane kept apart from traffic, a park for a
  // greenway, a bike for the rest
  const bikeIcon = (k, size) => poiIconSVG(k === "greenway" ? "park" : k === "pbl" ? "shield" : "bike", size);
  const bikeMiles = (route) => (route && route.km ? `${(route.km / 1.609).toFixed(route.km < 16 ? 1 : 0)} mi` : "");
  function bikeTip(bk) {
    const k = bk.k, col = bikeTextCol(k);
    const icon = bikeIcon(k, 16);
    // (a line along several streets carries the details of its longest one: name it only when it is the one street)
    const name = bikeTitle(bk.b, bk.p) || bk.p.name || "Bike route", net = bikeNetLine(bk.b, name, false);
    const street = net ? `<br><span class="tt-more">${net}${bikeMiles(bk.route) ? `, ${bikeMiles(bk.route)}` : ""}</span>`
      : bk.np === 1 && bk.p.name && bk.p.name !== name ? `<br><span class="tt-more">Here: ${esc(bk.p.name)}</span>` : "";
    return `<span class="tt-trail">${icon} <b>${esc(name)}</b>${!net && bikeMiles(bk.route) ? ` · ${bikeMiles(bk.route)}` : ""}<br><span style="color:${col};font-weight:700">${esc(bikeKindName(k, bk.p))}</span>${k === "unpaved" ? " · Gravel" : ""} · Tap for details${street}</span>`;
  }

  // ---------------------------------------------------------------- interaction
  const LINE_LAYERS = GROUPS.flatMap((g) => [`line-${g}`, `dash-${g}`]).concat(["sel-line", "sel-dash"]);
  hitIx = null;
  function lineFeaturesAt(point, radius) {
    if (!ribbons) return qrf([[point.x - radius, point.y - radius], [point.x + radius, point.y + radius]], { layers: LINE_LAYERS.filter((l) => map.getLayer(l)) });
    if (!hitIx) {
      const feats = lastFeats.concat(lastSelFeats);
      hitIx = segIndex(feats);
      hitIx.features = new Map(feats.map((f) => [f.properties, f]));
      let maxHalf = 0;
      for (const f of feats) {
        const h = (f.properties.ws || f.properties.wm * f.properties.zu * MPP0) / 2;
        if (h > maxHalf) maxHalf = h;
      }
      hitIx.half = maxHalf;
    }
    const ll = map.unproject(point), p = toM(ll.lng, ll.lat), mpp = MPP0 / 2 ** map.getZoom();
    const reach = hitIx.half + radius * mpp, cell = hitIx.cell;
    const found = new Map(), seen = new Set();
    for (let x = Math.floor((p[0] - reach) / cell); x <= Math.floor((p[0] + reach) / cell); x++) {
      for (let y = Math.floor((p[1] - reach) / cell); y <= Math.floor((p[1] + reach) / cell); y++) {
        for (const n of hitIx.grid.get(x + "," + y) || []) {
          if (seen.has(n)) continue; seen.add(n);
          const [a, b, pr] = hitIx.segs[n], dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
          const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
          const d = Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
          const half = (pr.ws || pr.wm * pr.zu * MPP0) / 2;
          if (d > half + radius * mpp || (found.has(pr) && found.get(pr)._distance <= d)) continue;
          found.set(pr, { ...hitIx.features.get(pr), _distance: d });
        }
      }
    }
    return [...found.values()];
  }
  function streetRoutes(f) {
    const p = f.properties, E = EDGES[p.e];
    if (p.r >= 0) return [p.r];
    if (!E) return [];
    return (E.layer === "s" ? E.l : E.byKey.get(p.cat) || []).filter((i) => {
      if (lastParams && !lastParams.keyOn[dkey(LINES[i])]) return false;
      if (lastParams?.routeFilter && !lastParams.routeFilter.includes(i)) return false;
      return true;
    });
  }
  // Include all visible services sharing a street, so a narrow parallel band is easy to find too.
  function routesAt(point, r = 6) {
    const feats = lineFeaturesAt(point, r);
    const sel = selected && selected.type === "route" ? LINEIDX[selected.id] : -1;
    const set = new Set();
    for (const f of feats) {
      const p = f.properties;
      if (p.r >= 0) { set.add(p.r); continue; }
      for (const i of streetRoutes(f)) set.add(i);
    }
    let idx = [...set];
    if (sel >= 0 && idx.includes(sel) && feats.some((f) => f.properties.r === sel)) idx = [sel];
    return idx.map((i) => LINES[i]).sort(tagOrder);
  }
  let popup = null, popupOpener = null;
  function closePopup(restoreFocus = false) {
    const opener = popupOpener;
    const hadFocus = !!(popup && document.activeElement && popup.getElement()?.contains(document.activeElement));
    if (popup) { popup.remove(); popup = null; }
    popupOpener = null;
    if (restoreFocus && hadFocus && opener && opener.isConnected && opener !== document.body) opener.focus();
  }
  // pointing at a route in a list shows it on the map
  function previewOnHover(b) {
    const preview = () => {
      const r = RBY[b.dataset.route];
      if (!r) return;
      focusRoute(r);
    };
    const revert = () => {
      if (panelView === "corridor" && corridorRoutes.length) {
        setNetDim(1);
        focusRoutes(corridorRoutes.map((id) => RBY[id]), false, { glow: true, widthScale: 1.65 });
      } else if (selected && selected.type === "route") {
        setNetDim(0.38);
        focusOff();
      } else {
        setNetDim(1);
        focusOff();
      }
    };
    const opts = body().contains(b) ? viewOpts() : undefined;
    b.addEventListener("mouseenter", preview, opts); b.addEventListener("focus", preview, opts);
    b.addEventListener("mouseleave", revert, opts); b.addEventListener("blur", revert, opts);
  }
  function openPopup(lngLat, html, maxWidth = "300px") {
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    closePopup();
    popupOpener = opener;
    popup = new maplibregl.Popup({ maxWidth, className: "glass-pop" }).setLngLat(lngLat).setHTML(html).addTo(map);
    popup.getElement().querySelectorAll("[data-route]").forEach((b) => {
      b.addEventListener("click", () => { closePopup(); selectRoute(b.dataset.route, { fit: true }); focusPanelHeading(); });
      previewOnHover(b);
    });
    popup.getElement().querySelectorAll("[data-dest-details]").forEach((b) => {
      b.addEventListener("click", () => {
        const d = KEY_DESTINATIONS.find((item) => item.id === b.dataset.destDetails);
        if (d) { showDestination(d); focusPanelHeading(); }
      });
    });
  }
  function setupInteraction() {
    const hitLayers = () => ["sel-stops", "hov-stops", "stations", "stops", "flex"].filter((l) => map.getLayer(l) && map.getLayoutProperty(l, "visibility") !== "none");
    const vehAt = (pt, rad) => (map.getLayer("veh-icon") && map.getLayoutProperty("veh-icon", "visibility") !== "none"
      ? qrf([[pt.x - rad, pt.y - rad], [pt.x + rad, pt.y + rad]], { layers: ["veh-icon"] }) : []);
    // What the pointer is on: one target at a time, and a little sticky, so a pointer resting
    // near a stop, a bus and a line doesn't flicker between them. A new target takes over only
    // when the pointer is well onto it; the current one holds until the pointer is well off it.
    let cur = null; // { kind, id }
    const nearest = (feats, pt) => {
      let best = null;
      for (const f of feats) {
        const c = map.project(f.geometry.coordinates), d = Math.hypot(c.x - pt.x, c.y - pt.y);
        if (!best || d < best.d) best = { f, d };
      }
      return best;
    };
    const pickVehicle = (pt) => {
      const h = nearest(vehAt(pt, 12), pt);
      if (!h) return null;
      const held = cur && cur.kind === "veh" && cur.id === h.f.properties.id;
      return h.d <= (held ? 12 : 7) ? h.f : null;
    };
    const mapPoiFromFeature = (feature, fallbackLngLat = null) => {
      const p = feature?.properties || {};
      const c = feature?.geometry?.type === "Point" ? feature.geometry.coordinates : fallbackLngLat ? [fallbackLngLat.lng, fallbackLngLat.lat] : null;
      if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !p.name) return null;
      return {
        id: `base-poi:${p.name}:${c[0].toFixed(5)}:${c[1].toFixed(5)}`,
        name: p.name,
        lat: c[1], lon: c[0],
        osm_key: p.class,
        osm_value: p.subclass || p.class,
        type: p.subclass || p.class,
      };
    };
    const pickStop = (pt) => {
      const h = nearest(qrf([[pt.x - 11, pt.y - 11], [pt.x + 11, pt.y + 11]], { layers: hitLayers() }), pt);
      if (!h) return null;
      const held = cur && cur.kind === "stop" && cur.id === h.f.properties.id;
      // a stop that popped out along the line in focus needs a deliberate move onto it
      const enter = h.f.layer.id === "hov-stops" && cur && cur.kind === "line" ? 3.5 : 5.5;
      return h.d <= (held ? 8 : enter) ? h.f : null;
    };
    // the route strand under the pointer: every route is its own strand of the street line, so
    // the strand the pointer is most inside of is the route
    // The pointer moved from a route line onto something else (a stop, place, vehicle, trail or
    // DART area): the route's highlight and the dim of everything else let go, so the map never
    // stays faded with no line under the pointer.
    const offLine = () => { if (cur && cur.kind === "line" && !tipLive) setHover(null); };
    // Is the pointer still on a route that is lit right now? Then a stop or a place label under the
    // pointer doesn't take the route away: tracing a route along its stops used to drop the route's
    // highlight at every stop (the whole map brightened, its stops vanished) and bring it back a
    // few pixels later, which read as the route flashing on and off (Nov 27).
    const onFocusLine = (pt) => {
      if (!hoverRoutes.length) return false;
      const ids = new Set(hoverRoutes.map((r) => LINEIDX[r.id]));
      const ll = map.unproject(pt), p = toM(ll.lng, ll.lat), mpp = MPP0 / 2 ** map.getZoom();
      for (const f of lineFeaturesAt(pt, 5)) {
        if (!streetRoutes(f).some((i) => ids.has(i))) continue;
        const d = f._distance != null ? f._distance : distTo(f, p);
        const half = (f.properties.ws || f.properties.wm * f.properties.zu * MPP0 || 0) / 2;
        if (isFinite(d) && Math.max(0, d - half) / mpp <= 2.5) return true;
      }
      return false;
    };
    // Which route's strand of a band (one line per service type on a street, its routes side by
    // side inside it) the point p (metres) is on: the band carries each strand's offset ("so").
    // Hovering a band used to treat it as one shared street: it lit only that block, or every
    // route on it, while the card named one route (route 72 on Ravenna, 128 in Burien; Nov 27).
    const strandsOf = (f) => (f.properties.so ? f.properties.so.split(",").map((x) => x.split(":").map(Number)) : null);
    const offsetStrandDist = (coords, p, o) => {
      let best = Infinity;
      for (let k = 0; k < coords.length - 1; k++) {
        const a = toM(coords[k][0], coords[k][1]), b = toM(coords[k + 1][0], coords[k + 1][1]);
        const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
        if (L < 1e-6) continue;
        const ax = a[0] + (dy / L) * o, ay = a[1] - (dx / L) * o, L2 = L * L;
        const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2));
        const d = Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy);
        if (d < best) best = d;
      }
      return best;
    };
    const pickLine = (pt) => {
      const rad = 5;
      const feats = lineFeaturesAt(pt, rad);
      if (!feats.length) return null;
      const ll = map.unproject(pt), p = toM(ll.lng, ll.lat), mpp = MPP0 / 2 ** map.getZoom();
      const sel = selected && selected.type === "route" ? LINEIDX[selected.id] : -1;
      let best = null, held = null;
      // coming off a stop of the lit route, that route still holds (it never let go)
      const litIds = cur && cur.kind === "stop" && hoverRoutes.length ? new Set(hoverRoutes.map((r) => LINEIDX[r.id])) : null;
      // one route being followed: a route's own line, or its number on a tag just passed over
      const curOne = cur && ((cur.kind === "line" && cur.single) || (cur.kind === "tag" && typeof cur.id === "number")) ? cur.id
        : litIds && litIds.size === 1 ? [...litIds][0] : -1;
      for (const f of feats) {
        const d = f._distance != null ? f._distance : distTo(f, p);
        if (!isFinite(d)) continue;
        const half = (f.properties.ws || f.properties.wm * f.properties.zu * MPP0 || 0) / 2;
        const out = Math.max(0, d - half) / mpp; // pixels outside the bundle
        const strands = f.properties.r < 0 && f.properties.g !== "water" ? strandsOf(f) : null;
        let pickStrand = null, bestSdDist = Infinity;
        if (strands && strands.length) {
          for (const sd of strands) {
            const sdDist = offsetStrandDist(f.geometry.coordinates, p, sd[1]);
            if (sdDist < bestSdDist) { bestSdDist = sdDist; pickStrand = sd; }
          }
        }
        const shalf = strands && strands.length ? half / strands.length : half;
        const targetD = pickStrand ? bestSdDist : d;
        const score = out + (shalf ? targetD / shalf : 1) * 0.01 - (f.properties.r === sel && sel >= 0 ? 2 : 0);
        const h = { f, out, score, strands, pickStrand, half };
        if (!best || score < best.score) best = h;
        const bandHas = (i) => (strands ? strands.some(([j]) => j === i) : streetRoutes(f).includes(i));
        const isHeld = curOne >= 0 ? (f.properties.r >= 0 ? f.properties.r === curOne : bandHas(curOne))
          : cur && cur.kind === "line" ? (f.properties.r >= 0 ? f.properties.r === cur.id : f.properties.cat === cur.cat)
          : litIds ? [...litIds].some(bandHas) : false;
        if (isHeld && (!held || out < held.out)) held = h;
      }
      // The route in focus holds while the pointer is still on its strand or within 1.5 px of it,
      // and until another strand is clearly (a pixel) closer, so a pointer resting between two
      // lanes doesn't swap routes back and forth.
      // (never against a line the pointer is squarely on: that one is what's pointed at)
      if (held && (held.out === 0 || (best.out > 0 && (held.out <= 1.5 || held.out <= best.out + 1)))) best = held;
      if (!best || best.out > (cur && (cur.kind === "line" || litIds || curOne >= 0) ? 6 : 4)) return null;
      const f = best.f, pr = f.properties;
      // boats: every route of the crossing (they share one line)
      const all = streetRoutes(f);
      // Tracing one route onto a street it shares (drawn there as one band): it stays that route,
      // instead of switching to "every route on this street" at each shared block.
      const one = best === held && pr.r < 0 ? curOne : -1;
      const strands = best.strands;
      if (strands && strands.length) {
        // the compiled offset strand under the pointer; the route being followed keeps it while
        // the pointer is within its strand or just beside it, so resting on a lane edge doesn't flicker
        const shalf = (pr.ws || (pr.zu ? pr.wm * pr.zu * MPP0 : 0) || 0) / 2 / strands.length;
        const mine = strands.find(([i]) => i === one);
        const pick = mine && offsetStrandDist(f.geometry.coordinates, p, mine[1]) <= shalf + 0.75 * mpp ? mine : best.pickStrand;
        return { f, r: pick[0], routes: [LINES[pick[0]]].filter(Boolean), n: strands.length, one: true, all: strands.map(([i]) => LINES[i]).filter(Boolean), out: best.out };
      }
      if (one >= 0 && all.includes(one)) return { f, r: one, routes: [LINES[one]].filter(Boolean), n: pr.n || 1, one: true, out: best.out };
      return { f, r: pr.r < 0 ? all[0] : pr.r, routes: all.map((i) => LINES[i]).filter(Boolean).sort(tagOrder), n: pr.n || 1, out: best.out };
    };
    // A bike line runs flush beside the bus band on its street, so a pointer on the bike line is
    // within a few pixels of the band too: the line squarely under the pointer is the one pointed
    // at. (The band won every time, so a bike lane beside a bus street could not be hovered.)
    const pickLineOrBike = (pt) => {
      const ln = pickLine(pt);
      if (!ln || !ln.out) return { ln, bk: ln ? null : bikeAt(pt) };
      const bk = bikeAt(pt);
      return bk && bk.out < ln.out ? { ln: null, bk } : { ln, bk: null };
    };
    // for tests: the route a pointer at pt (canvas pixels) would light, as hovering decides it
    // for tests: what the pointer is on now, and whether a stop at pt would take the pointer
    window.__atlasCur = () => (cur ? { ...cur } : null);
    window.__atlasStopAt = (pt) => !!pickStop(pt);
    window.__atlasPick = (pt) => { const ln = pickLineOrBike(pt).ln; return ln ? { r: ln.r >= 0 ? LINES[ln.r]?.id : null, routes: ln.routes.map((x) => x.id), one: !!ln.one, stop: !!pickStop(pt) } : null; };
    const ev = (e, dy = 0) => ({ clientX: e.originalEvent.clientX, clientY: e.originalEvent.clientY + dy, ax: e.originalEvent.clientX, ay: e.originalEvent.clientY });
    function routeServiceDesc(r) {
      if (!r) return "";
      if (isRouteSuspended(r)) {
        return `<div class="tt-service-info"><span class="tt-sched suspended">${poiIconSVG("alert", 13)} Service suspended · Temporarily closed</span></div>`;
      }
      let catText = "";
      const at = pacificNow(), w = depTimeSummary(r, at);
      if (w?.ended) return `<div class="tt-service-info"><span class="tt-cat">${esc(CAT_NAME[r.cat] || "Transit route")}</span><span class="tt-run-pill part-time">${esc(noTimetableText(w.ended))}</span></div>`;
      const midMin = w && w.active && w.mid_n >= 3 ? w.mid : null;
      if (r.cat === "frequent" || r.cat === "rapidride" || r.cat === "swift") {
        const name = r.cat === "frequent" ? "Frequent bus" : r.cat === "rapidride" ? "RapidRide" : "Swift";
        const trips = routeDayTrips(r, at.day);
        const headway = !midMin ? "" : regularHeadway(trips, midMin, 6, 22) ? `Every ${midMin} min all day`
          : regularHeadway(trips, midMin, 9, 15) ? `Every ${midMin} min midday` : `About every ${midMin} min midday`;
        catText = headway ? `${name} · ${headway}` : r.cat === "frequent" ? name : `${name} · Frequent arterial service`;
      } else if (r.cat === "peak") {
        const peak = rushOnly(routeDayTrips(r, w?.dayKey === "weekday" ? at.day : "weekday"));
        catText = peak ? "Peak commute only · Weekday rush hours (dashed line)"
          : w?.trips === 1 ? "1 trip a day (dashed line)" : "Limited bus service (dashed line)";
      } else if (r.cat === "dart") {
        catText = "Dial-a-Ride (DART) · Flexible on-demand zone (dashed line)";
      } else if (r.cat === "local") {
        catText = midMin ? `All-day bus · Every ${midMin} min midday` : "All-day bus · Regular 20–60 min service";
      } else if (r.cat === "link") {
        catText = "Link light rail · Frequent rapid transit";
      } else if (r.cat === "sounder") {
        catText = "Sounder commuter train · Peak regional rail";
      } else if (r.cat === "streetcar") {
        catText = "Seattle Streetcar · Neighborhood connector";
      } else if (r.cat === "monorail") {
        catText = "Seattle Center Monorail · Direct express";
      } else if (r.cat === "ferry" || r.cat === "watertaxi") {
        catText = "Ferry · Cross-sound water connection (dashed line)";
      } else {
        catText = `${CAT_NAME[r.cat] || "Transit route"}`;
      }

      const runText = runDays(r)?.full;

      return `<div class="tt-service-info"><span class="tt-cat">${esc(catText)}</span>${runText ? `<span class="tt-run-pill ${isEveryday(r) ? "everyday" : "part-time"}">${esc(runText)}</span>` : ""}</div>`;
    }
    let moveRaf = 0, lastMoveEvent = null;
    // is anything the pointer can hover (a bus, a tag, a stop, a route, a bike route) at pt?
    const hoverableAt = (pt) => { if (pickVehicle(pt) || tagAt(pt) || pickStop(pt)) return true; const p = pickLineOrBike(pt); return !!(p.ln || p.bk); };
    // which card a line under pt gets: "r:<route>" for one route's strand, "band:<routes>" for a
    // street several routes share (the same choice the hover below makes)
    const lineCardAt = (pt) => {
      const { ln } = pickLineOrBike(pt);
      if (!ln) return null;
      const shared = !!(ln.f && ln.f.properties.r < 0 && ln.routes && ln.routes.length > 1 && !ln.one);
      if (shared) return "band:" + ln.routes.map((x) => x.id).join(",");
      const r = ln.r >= 0 ? LINES[ln.r] : (ln.routes && ln.routes[0]);
      return "r:" + (r ? r.id : "");
    };
    const box = (pt, d) => [[pt.x - d, pt.y - d], [pt.x + d, pt.y + d]];
    // where on the map a waiting card's pointer left the thing it describes (screen point at)
    const anchorLL = (at, fallback) => {
      if (!at) return fallback;
      const rc = map.getCanvas().getBoundingClientRect();
      return map.unproject([at.x - rc.left, at.y - rc.top]);
    };
    const routeReach = (r, restore) => ({ on: (pt) => lineCardAt(pt) === "r:" + r.id, click: () => selectRoute(r.id, { fit: true }), restore });
    // what tapping a bus, a bike route or a DART / Flex / Access area opens (the tap and its card's click)
    function openVehicleFeature(f) {
      const v = live.vehicles.get(f.properties.id), r = RBY[f.properties.r];
      if (f.properties.est && r) {
        openPopup(f.geometry.coordinates, `<div class="pop"><h3>${esc(routeTitle(r))}</h3><p>${esc(r.name)}</p><p>Estimated position from the timetable${LIVE ? "" : " (live positions show on the website)"}.</p>${routeRows([r])}</div>`, "280px");
        return true;
      }
      if (v && r) { openVehiclePopup(v, r, f.geometry.coordinates); return true; }
      return false;
    }
    function openBikeCard(bk, ll) {
      setTrailSelection(bk.b);
      openPopup(ll, bikeCard(bk.b, { ...bk.p, one: bk.np === 1 }, [ll.lng, ll.lat]), "300px");
    }
    function openAreaPopup(f, ll) {
      if (f.layer.id === "dart-fill") highlightDartArea(f.properties.slug || f.properties.route);
      const html = f.layer.id === "flex-fill" ? flexHTML(f.properties) : f.layer.id === "dart-fill"
        ? `<div class="pop"><h3>Dial-a-Ride area · route ${esc(f.properties.route)}</h3><p>Inside this area the DART bus can leave its regular path to pick you up or drop you off. Ask King County Metro to arrange an off-route trip.</p>${f.properties.slug && RBY[f.properties.slug] ? routeRows([RBY[f.properties.slug]]) : ""}</div>`
        : `<div class="pop"><h3>Access paratransit (approximate)</h3><p>Access serves riders with disabilities who can't use fixed-route buses, within ¾ mile of Metro's regular routes while they run. Riders apply for eligibility and book trips ahead. This shading uses the ¾-mile rule around all-day routes.</p></div>`;
      openPopup(ll, html, "290px");
    }
    map.on("mousemove", (e) => {
      lastMoveEvent = e;
      if (moveRaf || map.isMoving()) return;
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0;
        if (!lastMoveEvent || map.isMoving()) return;
        hoverAt(lastMoveEvent);
      });
    });
    // what the pointer at e is on: light it and show its card. rest: the pointer stopped on the way
    // to a card that waits for it (the card's bridge doesn't hold it any more).
    let hoverPrev = null;
    const TIP_REST = 200; // ms the pointer rests on something else before a waiting card lets it go
    // is the pointer, coming from prev, moving toward the card (within 60 degrees of it)?
    const headingToTip = (prev, px, py) => {
      if (!prev) return false;
      const vx = px - prev.x, vy = py - prev.y, v = Math.hypot(vx, vy);
      if (v < 0.5) return false;
      const r = $("#tip").getBoundingClientRect();
      const wx = Math.min(Math.max(px, r.left), r.right) - px, wy = Math.min(Math.max(py, r.top), r.bottom) - py, w = Math.hypot(wx, wy);
      return w < 1 || (vx * wx + vy * wy) > 0.5 * v * w;
    };
    function hoverAt(e, rest = false) {
        const px = e.originalEvent.clientX, py = e.originalEvent.clientY;
        const prev = hoverPrev;
        if (!rest) hoverPrev = { x: px, y: py };
        if (!rest && tipReach && !tipEntered && !$("#tip").hidden) {
          const onIt = tipReach.on(e.point);
          if (tipLive && onIt) tipThaw();
          // off it toward the card, into a gap or (still heading for the card) onto a bike lane
          // alongside: the card waits. Onto the next route of a band, a stop, a tag or a bus, or onto
          // a bike lane the pointer isn't crossing toward the card: that takes the pointer at once.
          else if (!tipLive && !onIt && inBridgeOf(tipReach.anchor, px, py) && !(pickVehicle(e.point) || tagAt(e.point) || pickStop(e.point))) {
            const pl = pickLineOrBike(e.point);
            if (!pl.ln && (!pl.bk || headingToTip(prev, px, py))) tipFreeze();
          }
        }
        const rTip = tipLive && !tipEntered && tipAnchor && !$("#tip").hidden ? $("#tip").getBoundingClientRect() : null;
        // within 8 px counts as on the card: moving off a stop sideways passes just over its card's
        // top edge, which reads as heading away, and a line or bike lane there would take the pointer
        const inTipCard = rTip && px >= Math.min(rTip.left, tipPos.tx) - 8 && px <= Math.max(rTip.right, tipPos.tx + $("#tip").offsetWidth) + 8
          && py >= Math.min(rTip.top, tipPos.ty) - 8 && py <= Math.max(rTip.bottom, tipPos.ty + $("#tip").offsetHeight) + 8;
        const pastLiveCard = rTip && !tipReach && !inTipCard && prev && !headingToTip(prev, px, py)
          && !(tipLiveFeat ? pickStop(e.point)?.properties?.id === tipLiveFeat.properties.id : tagAt(e.point)?.item?.more);
        if (!rest && !pastLiveCard && inTipBridge(px, py)) {
          clearTimeout(tipOut);
          $("#tip").classList.remove("tip-leaving");
          // stopped over something else on the way to a route's card: after a moment that thing
          // takes the pointer (moving on toward the card keeps the card)
          clearTimeout(tipRest);
          if (tipReach) tipRest = setTimeout(() => {
            if (!tipReach || !tipLive || tipEntered || $("#tip").hidden || lastMoveEvent !== e || tipReach.on(e.point) || !hoverableAt(e.point)) return;
            tipThaw(); tipReach = null;
            hoverAt(e, true);
          }, TIP_REST);
          return;
        }
        // a bike route lights only while the pointer is on it and on nothing else (set below)
        setBikeHover(null);
        if (cur && cur.kind === "dart" && !(selected && selected.type === "route" && RBY[selected.id]?.cat === "dart")) {
          const stillDart = map.queryRenderedFeatures(e.point, { layers: ["dart-fill"] });
          if (!stillDart.length) highlightDartArea(null);
        }
        // a pointer squarely on a tag number means that route, even with a bus icon beside it
        const vh = (tagAt(e.point) || {}).inside ? null : pickVehicle(e.point);
        if (vh) {
          const r = RBY[vh.properties.r];
          offLine(); cur = { kind: "veh", id: vh.properties.id };
          showLens(null);
          map.getCanvas().style.cursor = "pointer";
          highlightStop(null);
          tipShow("veh:" + vh.properties.id, `${badgeHTML(r)}<span class="tt"><b>${esc(routeTitle(r))}</b>${vesselLine(vh.properties.id)}<span class="vs-row">${vehicleLines(vh.properties.id, vh.properties.est, true)}</span></span>`, "", ev(e),
            { on: (pt) => { const v = pickVehicle(pt); return !!v && v.properties.id === vh.properties.id; }, click: () => openVehicleFeature(vh) });
          return;
        }
        // a number on a route tag
        const tg = tagAt(e.point);
        showLens(tg);
        if (tg) {
          map.getCanvas().style.cursor = "pointer";
          highlightStop(null);
          if (tg.item.r != null) {
            const r = LINES[tg.item.r];
            cur = { kind: "tag", id: tg.item.r };
            focusRoute(r);
            if (panelView === "corridor") {
              document.querySelectorAll(".route-row.is-hovered").forEach((el) => {
                if (el.dataset.route !== r.id) el.classList.remove("is-hovered");
              });
              const row = document.querySelector(`.corridor-picker .route-row[data-route="${CSS.escape(String(r.id))}"]`);
              if (row && !row.classList.contains("is-hovered")) row.classList.add("is-hovered");
            }
            const schedInfo = routeServiceDesc(r);
            const tr = getThroughRouteInfo(r);
            const trInfo = tr && tr.partners.length
              ? `<span class="tt-tr">${poiIconSVG("transfer", 14)} Stay on board: continues as ${tr.partners.map((p) => routeTitle(p)).join("/")} through Downtown</span>`
              : "";
            const tagR = tg.item.r;
            tipShow("tag:" + tg.item.r, `${badgeHTML(r)}<span class="tt"><b>${esc(routeTitle(r))}</b><br>${esc(r.name)}${schedInfo}${trInfo}</span>`, "", ev(e, 14),
              { on: (pt) => { const t = tagAt(pt); return !!t && t.item.r === tagR; }, click: () => selectRoute(r.id, { fit: true }), restore: () => focusRoute(r) });
          } else {
            cur = { kind: "tag", id: "more" };
            const allRoutes = (tg.item.more || []).map((i) => LINES[i]).filter(Boolean);
            const overflowRoutes = ((tg.item.overflow && tg.item.overflow.length) ? tg.item.overflow : tg.item.more || []).map((i) => LINES[i]).filter(Boolean);
            const groupList = allRoutes.slice().sort(tagOrder);
            if (groupList.length) {
              focusRoutes(groupList, false, { glow: true, widthScale: 1.65 });
            } else {
              setHover(null);
            }
            const badgeList = overflowRoutes.slice(0, 12).map((r) => `<span class="tip-r" data-route="${esc(r.id)}" role="button" tabindex="0" aria-label="Show ${esc(routeTitle(r))} on the map" title="Show ${esc(routeTitle(r))} on the map">${badgeHTML(r)}</span>`).join("");
            tipShow(
              "more:" + (tg.item.more || []).join("."),
              `<div class="tip-more"><div class="tip-badges">${badgeList}</div>`
              + `<span class="tt-more">${allRoutes.length} routes share this street · Click to view all</span></div>`,
              "tip-live",
              ev(e, 10)
            );
            tipLiveFeat = null; tipGroup = groupList;
            tipClick = () => { showCorridor(groupList); focusRoutes(groupList, false, { glow: true, widthScale: 1.65 }); };
          }
          return;
        }
        const keepRoute = onFocusLine(e.point);
        if (enabled.has("pois") && !keepRoute) {
          const destHits = map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], {
            layers: DESTINATION_LAYER_IDS.filter((l) => map.getLayer(l))
          });
          if (destHits.length) {
            const dp = destHits[0].properties;
            offLine(); cur = { kind: "dest", id: dp.id };
            showLens(null);
            map.getCanvas().style.cursor = "pointer";
            highlightStop(null);
            const dObj = KEY_DESTINATIONS.find((k) => k.id === dp.id);
            const icon = poiIconSVG(dObj ? dObj.kind : "place", 15);
            const kindText = dObj ? poiKindTitle(dObj.kind) : "Point of interest";
            tipShow("dest:" + dp.id, `<div class="tt-dest"><span class="tt-dest-name poi-tooltip-name">${icon} ${esc(dp.name || dp.short)}</span><span class="tt-dest-kind">${esc(kindText)}</span>${dp.transit ? `<span class="tt-dest-tr">${poiIconSVG("bus", 13)} ${esc(dp.transit)}</span>` : ""}<span class="tt-more">Tap for navigation and details</span></div>`, "", ev(e),
              { on: (pt) => map.queryRenderedFeatures(box(pt, 8), { layers: DESTINATION_LAYER_IDS.filter((l) => map.getLayer(l)) }).some((h) => h.properties.id === dp.id), click: () => { if (dObj) showDestinationPopup(dObj); } });
            return;
          }
          const basePoiHits = map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], {
            layers: BASE_POI_LAYER_IDS.filter((l) => map.getLayer(l))
          });
          const basePoi = mapPoiFromFeature(basePoiHits.find((f) => f.properties?.name), e.lngLat);
          if (basePoi) {
            const badge = getPlaceBadge(basePoi);
            offLine(); cur = { kind: "poi", id: basePoi.id };
            showLens(null);
            map.getCanvas().style.cursor = "pointer";
            highlightStop(null);
            tipShow("poi:" + basePoi.id, `<div class="tt-dest"><span class="tt-dest-name poi-tooltip-name">${poiIconSVG(badge.iconKind, 15)} ${esc(basePoi.name)}</span><span class="tt-dest-kind">${esc(badge.label)}</span><span class="tt-more">Tap for navigation and details</span></div>`, "", ev(e),
              { on: (pt) => { const h = map.queryRenderedFeatures(box(pt, 8), { layers: BASE_POI_LAYER_IDS.filter((l) => map.getLayer(l)) }); const b = mapPoiFromFeature(h.find((f) => f.properties?.name), map.unproject([pt.x, pt.y])); return !!b && b.id === basePoi.id; }, click: () => showMapPoiPopup(basePoi) });
            return;
          }
        }
        const st = pickStop(e.point);
        if (st) {
          const p = st.properties, lid = st.layer.id;
          // a stop of the route that is lit keeps the route lit (see onFocusLine)
          const serves = hoverRoutes.length && (stopIndex[p.id]?.routes || []).some((rid) => hoverRoutes.some((r) => r && r.id === rid));
          if (lid !== "hov-stops" && !keepRoute && !serves) offLine();
          cur = { kind: "stop", id: p.id };
          map.getCanvas().style.cursor = "pointer";
          if (lid === "flex") {
            highlightStop(null);
            tipShow("flex:" + p.name, `<span class="tt">${esc("Metro Flex · " + p.name)}</span>`, "", ev(e),
              { on: (pt) => { const s2 = pickStop(pt); return !!s2 && s2.layer.id === "flex" && s2.properties.name === p.name; }, click: () => openPopup(st.geometry.coordinates, flexHTML(p), "290px") });
          } else {
            highlightStop(st);
            const end = lid === "sel-stops" || lid === "hov-stops" ? p.end : 0;
            const keepHover = (lid === "hov-stops" || keepRoute) && hoverRoutes.length ? hoverRoutes.slice() : null;
            tipShow(`stop:${p.id}:${end}`, stopCard(p.id, end, p.ids), "tip-card tip-live", ev(e));
            tipLiveFeat = st; tipGroup = null; tipBaseRoutes = keepHover; tipClick = () => selectStop(p.id, { fly: false });
          }
          return;
        }
        if (!tipLive) highlightStop(null);
        const { ln, bk: bkNear } = pickLineOrBike(e.point);
        if (ln) {
          // a band shared by several routes belongs to none of them: it highlights the street and a tap offers the choice
          const sharedBand = !!(ln.f && ln.f.properties.r < 0 && ln.routes && ln.routes.length > 1 && !ln.one);
          const strandRoute = sharedBand ? null : (ln.r >= 0 ? LINES[ln.r] : (ln.routes && ln.routes[0]));
          if (selected && selected.type === "route") {
            // When a route is actively selected and displaying its info,
            // hovering other routes must NOT highlight them or pop up other route tooltips.
            if (!strandRoute || strandRoute.id !== selected.id) {
              setHover(null);
            } else {
              cur = { kind: "line", id: ln.r, cat: ln.f.properties.cat };
              map.getCanvas().style.cursor = "pointer";
              const rs = ln.routes, r = strandRoute || rs[0];
              const nal = r ? routeAlerts(r.id) : [];
              const more = (ln.n > 1 ? `<span class="tt-more">${ln.n} routes share this street</span>` : "")
                + (nal.length ? `<span class="tt-alert al-${LEVEL[nal[0].level][0]}">${alertIcon(nal[0].level)}${nal.length === 1 ? esc(LEVEL[nal[0].level][1]) : `${nal.length} alerts`}</span>` : "");
              const schedInfo = routeServiceDesc(r);
              const tr = getThroughRouteInfo(r);
              const trInfo = tr && tr.partners.length
                ? `<span class="tt-tr">${poiIconSVG("transfer", 14)} Stay on board: continues as ${tr.partners.map((p) => routeTitle(p)).join("/")} through Downtown</span>`
                : "";
              tipShow("line:" + (r ? r.id : ""), `${badgeHTML(r)}<span class="tt"><b>${esc(routeTitle(r))}</b><br>${esc(r.name)}${schedInfo}${trInfo}${more}</span>`, "", ev(e), r ? routeReach(r) : null);
              return;
            }
          } else {
            cur = { kind: "line", id: ln.r, cat: ln.f.properties.cat, single: !sharedBand };
            map.getCanvas().style.cursor = "pointer";
            if (strandRoute) {
              focusRoute(strandRoute);
              if (panelView === "corridor") {
                document.querySelectorAll(".route-row.is-hovered").forEach((el) => {
                  if (el.dataset.route !== strandRoute.id) el.classList.remove("is-hovered");
                });
                const row = document.querySelector(`.corridor-picker .route-row[data-route="${CSS.escape(String(strandRoute.id))}"]`);
                if (row && !row.classList.contains("is-hovered")) row.classList.add("is-hovered");
              }
            } else if (ln.routes.length && ln.routes.length <= 6) {
              // a street a few routes share lights every one of them, whole, not just the street:
              // lighting only the street (and naming one route) made the same route light end to
              // end on its own stretch and only a block or two where it shared one (Nov 27)
              focusRoutes(ln.routes);
            } else if (ln.f) {
              focusCorridor(ln.f);
            }
            const rs = ln.routes, r = strandRoute || rs[0];
            if (sharedBand) {
              const shown = rs.slice(0, 8);
              const bandKey = "band:" + rs.map((x) => x.id).join(",");
              tipShow(bandKey, `<div class="tip-more"><div class="tip-badges">${shown.map((x) => badgeHTML(x)).join("")}${rs.length > shown.length ? `<span class="badge lens-more">+${rs.length - shown.length}</span>` : ""}</div>`
                + `<span class="tt-more">${rs.length} routes share this street · Tap to choose one</span></div>`, "", ev(e),
                { on: (pt) => lineCardAt(pt) === bandKey, click: () => { showCorridor(rs); focusRoutes(rs); } });
              return;
            }
            const nal = r ? routeAlerts(r.id) : [];
            const more = (ln.n > 1 ? `<span class="tt-more">${ln.n} routes share this street · Hovering ${esc(routeTitle(r))}</span>` : "")
              + (nal.length ? `<span class="tt-alert al-${LEVEL[nal[0].level][0]}">${alertIcon(nal[0].level)}${nal.length === 1 ? esc(LEVEL[nal[0].level][1]) : `${nal.length} alerts`}</span>` : "");
            const schedInfo = routeServiceDesc(r);
            const tr = getThroughRouteInfo(r);
            const trInfo = tr && tr.partners.length
              ? `<span class="tt-tr">${poiIconSVG("transfer", 14)} Stay on board: continues as ${tr.partners.map((p) => routeTitle(p)).join("/")} through Downtown</span>`
              : "";
            tipShow("line:" + (r ? r.id : "") + ":" + rs.map((x) => x.id).join(","), `${badgeHTML(r)}<span class="tt"><b>${esc(routeTitle(r))}</b><br>${esc(r.name)}${schedInfo}${trInfo}${more}</span>`, "", ev(e),
              r ? routeReach(r, strandRoute ? () => focusRoute(strandRoute) : null) : null);
            return;
          }
        }
        const bk = bkNear || (ln ? bikeAt(e.point) : null);
        if (bk) {
          offLine(); cur = { kind: "trail", b: bk.b };
          map.getCanvas().style.cursor = "pointer";
          setBikeHover(bk.b);
          tipShow("bike:" + bk.b, bikeTip(bk), "", ev(e),
            { on: (pt) => { const p = pickLineOrBike(pt); return !!p.bk && p.bk.b === bk.b; }, click: (at) => openBikeCard(bk, anchorLL(at, e.lngLat)), restore: () => setBikeHover(bk.b) });
          return;
        }
        if (enabled.has("dart") && specialFilter !== "snow") {
          const dartHits = map.queryRenderedFeatures(e.point, { layers: ["dart-fill"] });
          if (dartHits.length) {
            const df = dartHits[0];
            const dp = df.properties || {};
            const rSlug = dp.slug || (dp.route ? ("metro-" + dp.route) : null);
            if (selected && selected.type === "route" && selected.id !== (rSlug || dp.route)) {
              // Skip hovering other routes' DART areas when a route is selected
            } else {
              const r = rSlug ? RBY[rSlug] : null;
              offLine(); cur = { kind: "dart", id: rSlug || dp.route };
              map.getCanvas().style.cursor = "pointer";
              highlightDartArea(rSlug || dp.route);
              if (r && !(selected && selected.type === "route")) {
                focusRoute(r);
              }
              tipShow(
                "dart:" + (rSlug || dp.route),
                (r ? badgeHTML(r) : "") +
                `<span class="tt"><b>Dial-a-Ride (DART) area · route ${esc(dp.route)}</b>${r ? `<br>${esc(r.name)}` : ""}<br><span style="color:var(--accent);font-weight:600">Flexible on-demand service area · Tap to explore</span></span>`,
                "",
                ev(e),
                { on: (pt) => map.queryRenderedFeatures(pt, { layers: ["dart-fill"] }).some((f) => (f.properties.slug || f.properties.route) === (rSlug || dp.route)), click: (at) => openAreaPopup(df, anchorLL(at, e.lngLat)) }
              );
              return;
            }
          }
        }
        cur = null;
        map.getCanvas().style.cursor = "";
        tipHide();
        if (!tipLive) setHover(null);
    }
    map.getCanvas().addEventListener("mouseleave", (e) => {
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      // onto the card that's open: keep everything as it is, the card takes over
      if (tipLive && e.relatedTarget && $("#tip").contains(e.relatedTarget)) { lastMoveEvent = null; return; }
      cur = null; tipHide(true); setHover(null); highlightStop(null); showLens(null);
      setTrailHoverName(null);
      // onto a map button or off the map: the hover fade ends too (a planned trip keeps its own)
      if (panelView !== "directions") focusOff();
      if (!(selected && selected.type === "route" && RBY[selected.id]?.cat === "dart")) {
        highlightDartArea(null);
      }
    });
    map.on("movestart", () => {
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      cur = null; queuedRoute = null; showLens(null); tipHide(true); if (panelView !== "directions" && !(snowHover && panelView === "home")) focusOff(); highlightStop(null); // (a snow label moves the map itself)
      setTrailHoverName(null);
    });
    // The map can turn under us: by the user's hand, or a route fitted to the screen (north-up). In
    // compass mode the heading has the last word, put back before the frame is drawn; follow mode
    // leaves the map as turned, and the cone turns with it.
    map.on("move", () => {
      if (locateMode === "compass" && currentHeading != null) map.transform.bearing = currentHeading;
      pointCone();
    });
    glassWhileMoving();
    map.on("dragstart", () => {
      if (locateMode !== "idle") {
        locateMode = "idle";
        stopLocating();
        const btn = $("#locateBtn");
        if (btn) {
          btn.classList.remove("active", "compass", "locating");
          btn.setAttribute("aria-pressed", "false");
          btn.setAttribute("aria-label", "Find my location");
          btn.title = "Find my location";
        }
      }
    });
    // what pressed last: a mouse (it has been hovering, so a click does what the hover shows) or a finger
    let byMouse = false;
    map.getCanvasContainer().addEventListener("pointerdown", (ev) => { byMouse = ev.pointerType === "mouse"; }, { passive: true, capture: true });
    map.on("click", (e) => {
      tipHide(true);
      closePopup(); showLens(null);
      if (mapPickField || dirActiveField) {
        handleMapClickForDirections(e.lngLat);
        return;
      }
      // A tap takes a stop or station a little way off (a finger is wide). With a mouse, though, a
      // click does what the pointer shows: a stop it isn't squarely on doesn't take the click from the
      // bike lane or route the pointer is on, lit or about to be (Nov 28: a click on a lit bike lane on
      // Broadway opened the streetcar stop 10 px away).
      const litElse = byMouse && !pickStop(e.point) && ((cur && cur.kind !== "stop") || (() => { const p = pickLineOrBike(e.point); return !!(p.ln || p.bk); })());
      // a tap right on a station's circle opens the station, even with a train, bus or place label beside it
      const onStation = !litElse && map.getLayer("stations") && map.getLayoutProperty("stations", "visibility") !== "none"
        ? map.queryRenderedFeatures([[e.point.x - 4, e.point.y - 4], [e.point.x + 4, e.point.y + 4]], { layers: ["stations"] }) : [];
      // A vehicle under the tap comes before a place label, as it does for hover (pickVehicle first):
      // a bus drawn over a theatre's name opened the theatre (Dec 17). A nearby badge must not steal
      // a tap meant for the shared route band, and a station's circle still comes first.
      const vehicle = nearest(vehAt(e.point, isNarrow() ? 12 : 8), e.point);
      const vehicleRadius = isNarrow() ? (selected?.type === "route" ? 22 : 14) : 10;
      const vh = !onStation.length && vehicle && vehicle.d <= vehicleRadius && !(tagAt(e.point) || {}).inside ? [vehicle.f] : [];
      if (vh.length && openVehicleFeature(vh[0])) return;
      // a number on a route tag opens that route; "+3" lists the rest. Before place labels, as in hover:
      // a tag drawn over a place's name lit its route and then opened the place.
      const tg = !onStation.length && tagAt(e.point);
      if (tg) {
        showLens(null);
        if (tg.item.r != null) {
          selectRoute(LINES[tg.item.r].id, { fit: true });
        } else {
          const corridorList = (tg.item.more || []).map((i) => LINES[i]).filter(Boolean).sort(tagOrder);
          showCorridor(corridorList);
          focusRoutes(corridorList, false, { glow: true, widthScale: 1.65 });
        }
        return;
      }
      // places too: a finger takes one 10 px off; a mouse only where hovering shows it (8 px, and not
      // while the pointer is on a lit route)
      const pr = byMouse ? 8 : 10;
      if (enabled.has("pois") && !onStation.length && !(byMouse && onFocusLine(e.point))) {
        const destHits = map.queryRenderedFeatures([[e.point.x - pr, e.point.y - pr], [e.point.x + pr, e.point.y + pr]], {
          layers: DESTINATION_LAYER_IDS.filter((l) => map.getLayer(l))
        });
        if (destHits.length) {
          const dObj = KEY_DESTINATIONS.find((k) => k.id === destHits[0].properties.id);
          if (dObj) {
            showDestinationPopup(dObj);
            return;
          }
        }
        const basePoiHits = map.queryRenderedFeatures([[e.point.x - pr, e.point.y - pr], [e.point.x + pr, e.point.y + pr]], {
          layers: BASE_POI_LAYER_IDS.filter((l) => map.getLayer(l))
        });
        const basePoi = mapPoiFromFeature(basePoiHits.find((f) => f.properties?.name), e.lngLat);
        if (basePoi) {
          showMapPoiPopup(basePoi);
          return;
        }
      }
      if (onStation.length) {
        if (selected && selected.type === "route" && typeof handleRouteStopClick === "function" && handleRouteStopClick(onStation[0].properties.id)) return;
        selectStop(onStation[0].properties.id, { fly: false });
        return;
      }
      const hit = litElse ? [] : map.queryRenderedFeatures([[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]], { layers: hitLayers() });
      if (hit.length) {
        const f = hit.find((h) => h.layer.id === "stations") || hit[0];
        if (f.layer.id === "flex") {
          openPopup(f.geometry.coordinates, flexHTML(f.properties), "290px");
          return;
        }
        if (selected && selected.type === "route" && typeof handleRouteStopClick === "function" && handleRouteStopClick(f.properties.id)) {
          return;
        }
        selectStop(f.properties.id, { fly: false });
        return;
      }
      // a bike line squarely under the pointer (or the one lit by hovering) is what's tapped, even
      // beside a bus band
      const pick = pickLineOrBike(e.point);
      const bkTap = pick.bk || (cur && cur.kind === "trail" && !pick.ln ? bikeAt(e.point) : null);
      if (bkTap) { openBikeCard(bkTap, e.lngLat); return; }
      const rs = routesAt(e.point, isNarrow() ? 10 : 6);
      const hoveredRoute = (cur && cur.kind === "line" && cur.id >= 0) ? LINES[cur.id] : null;
      const ln = pick.ln;
      // on a phone a finger can't pick one strand of a band: it offers every route on it
      if (ln && ln.one && ln.all && ln.all.length > 1 && isNarrow() && !hoveredRoute) ln.routes = ln.all, ln.one = false;
      const sharedBand = !!(ln && ln.f && ln.f.properties.r < 0 && ln.routes && ln.routes.length > 1 && !ln.one);
      const strandRoute = (hoveredRoute && rs.some((r) => r.id === hoveredRoute.id))
        ? hoveredRoute
        : (ln ? (sharedBand ? null : (ln.r >= 0 ? LINES[ln.r] : (ln.routes && ln.routes[0]))) : (rs.length === 1 ? rs[0] : null));

      if (strandRoute) {
        selectRoute(strandRoute.id, { fit: true });
        return;
      }
      if (rs.length > 1 || sharedBand) {
        const choices = rs.length > 1 ? rs : ln.routes;
        showCorridor(choices);
        focusRoutes(choices);
        return;
      }
      if (selected) {
        clearSelection();
        return;
      }
      if (panelView === "corridor") {
        panelView = "home";
        corridorRoutes = [];
        focusOff();
        setNetDim(1);
        showHome();
        openSheet("peek");
        return;
      }
      const area = map.queryRenderedFeatures(e.point, { layers: ["flex-fill", "dart-fill", "access-fill"].filter((l) => map.getLayer(l) && map.getLayoutProperty(l, "visibility") !== "none") });
      if (area.length) {
        openAreaPopup(area.find((a) => a.layer.id === "flex-fill") || area.find((a) => a.layer.id === "dart-fill") || area[0], e.lngLat);
        return;
      }
      if (panelView === "directions") {
        if (popup) closePopup(true);
        return;
      }
      clearSelection();
    });
    map.on("zoom", onZoom);
    map.on("moveend", onMoveEnd);
    map.on("moveend", refreshStops);
    map.on("moveend", () => { if (window.__offlineRemember) window.__offlineRemember(); }); // keep this place's street detail for offline
    // tags are placed afresh after a move: re-take the hovered route's tags once they settle
    map.on("moveend", () => { if (hovDim.ids) map.once("idle", () => { if (hovDim.ids) { hovDim.key = hovDim.key || " "; hoverTags(); } }); });
    // anything drawn as a button but not built as one (role="button") opens with Enter and Space, as it does with a click
    document.addEventListener("keydown", (e) => {
      if ((e.key !== "Enter" && e.key !== " ") || e.defaultPrevented || e.repeat) return;
      const el = e.target;
      if (!(el instanceof Element) || !el.matches('[role="button"]') || el.matches("button, a, input, select, textarea, summary")) return;
      e.preventDefault();
      el.click();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (!$("#dirCustomPicker")?.hidden) { closeCustomDatePicker(); e.preventDefault(); return; }
      if (mapPickField) { cancelMapPick(); e.preventDefault(); return; }
      const rBox = $("#results");
      if (rBox && !rBox.hidden) { rBox.hidden = true; $("#q")?.focus(); e.preventDefault(); return; }
      const dsBox = $("#dirSuggestions");
      if (dsBox && !dsBox.hidden) { hideDirSuggestionsBox(); e.preventDefault(); return; }
      if (e.target.closest("input, textarea, select")) return;
      if (!$("#tip").hidden && tipLive) { tipHide(true); focusOff(); return; }
      if (popup) closePopup(true);
      else if (selected) clearSelection();
      else if (trailHlCat != null) setTrailSelection(null);
      // the trip planner closes as a whole: fields, trip line and pins with it
      else if (!$("#dirPanel").hidden) closeTripPlanner();
      else if (panelView !== "home") closeAllToHome();
    });
  }
  // Hover. A line carrying one route: that route's whole path, drawn bold on top, with its stops.
  // A line carrying several: the stretch of street they share, bold, with the stops along it.
  // Nothing else on the map changes. Stops pop in once per line, not on every mouse move.
  let hoverKey = "", hoverTimer = 0, hoverRoutes = [], lastCorridorFeat = null;
  const withColor = (feats) => feats.map((f) => ({
    ...f,
    properties: {
      ...f.properties,
      c: (f.properties.r >= 0 && LINES[f.properties.r]) ? tagColor(LINES[f.properties.r]) : keyColor(f.properties.cat)
    }
  }));
  // each hover slot eases between hidden (0) and shown (1); shown lines are a little bolder
  // than their lines, and swell to that from their own width as they appear
  let hSlot = 0;
  const hAnim = HOVER_SLOTS.map(() => ({ v: 0, from: 0, to: 0, t0: 0, dur: 1, raf: 0 }));
  function hoverPaint(i) {
    if (ribbons) { map.triggerRepaint(); return; }
    const sl = HOVER_SLOTS[i], v = hAnim[i].v;
    if (!map.getLayer(`${sl}-line`)) return;
    if (map.getLayer(`${sl}-glow`)) map.setPaintProperty(`${sl}-glow`, "line-opacity", v * 0.45);
    map.setPaintProperty(`${sl}-case`, "line-opacity", v);
    map.setPaintProperty(`${sl}-line`, "line-opacity", Math.min(1, v * 1.4));
    map.setPaintProperty(`${sl}-dash`, "line-opacity", Math.min(1, v * 1.4));
    map.setPaintProperty(`${sl}-arrows`, "icon-opacity", v);
  }
  function hoverFade(i, to, dur) {
    const A = hAnim[i];
    cancelAnimationFrame(A.raf);
    if (calm()) dur = 1;
    if (ribbons) map.setPaintProperty(`${HOVER_SLOTS[i]}-arrows`, "icon-opacity", to);
    Object.assign(A, { from: A.v, to, t0: performance.now(), dur });
    const frame = (now) => {
      const t = Math.max(0, Math.min(1, (now - A.t0) / A.dur));
      A.v = A.from + (A.to - A.from) * (1 - Math.pow(1 - t, 3));
      hoverPaint(i);
      if (t < 1) A.raf = requestAnimationFrame(frame);
      else if (A.to === 0 && map.getSource(HOVER_SLOTS[i])) { map.getSource(HOVER_SLOTS[i]).setData(fc([])); ribbons?.update(HOVER_SLOTS[i], []); }
    };
    A.raf = requestAnimationFrame(frame);
  }
  function focusOff() {
    clearTimeout(hoverTimer);
    hoverKey = "";
    hoverRoutes = [];
    lastCorridorFeat = null;
    hovStopsKey = "";
    document.querySelectorAll(".route-row.is-hovered").forEach((el) => el.classList.remove("is-hovered"));
    if (!map || !map.getSource("hover")) return;
    hoverFade(hSlot, 0, 150);
    setHoverDim(null);
    popOut("hov", () => { if (!hoverKey) map.getSource("hoverstops").setData(fc([])); });
    if (selected && selected.type === "route") {
      setNetDim(0.38);
      if (RBY[selected.id]?.cat === "dart") highlightDartArea(selected.id);
      else highlightDartArea(null);
    } else if (panelView === "corridor" && corridorRoutes.length) {
      setNetDim(0.38);
      focusRoutes(corridorRoutes.map((id) => RBY[id]), false, { glow: false, widthScale: 1.35 });
    } else {
      setNetDim(1);
      highlightDartArea(null);
    }
  }
  // Hovering shows whole routes, never just a piece: the route whose strand is under the
  // pointer (or every boat on a crossing). It's drawn bold in its own lane, right over its line,
  // with its stops when there are only a few routes.
  function focusCorridor(f, again = false) {
    const key = `c:${f.properties.cat}:${f.properties.e}`;
    clearTimeout(hoverTimer);
    if (hoverKey === key && !again) return;
    hoverKey = key; hoverRoutes = []; lastCorridorFeat = f; queuedRoute = null; hovStopsKey = "";
    if (!(selected && selected.type === "route" && RBY[selected.id]?.cat === "dart")) {
      highlightDartArea(null);
    }
    const line = { type: "Feature", properties: { ...f.properties, c: keyColor(f.properties.cat) }, geometry: f.geometry };
    const slot = again ? hSlot : 1 - hSlot;
    map.getSource(HOVER_SLOTS[slot]).setData(fc([line]));
    if (ribbons) ribbons.update(HOVER_SLOTS[slot], KCTMRibbons.compile([line], { hover: true, widthScale: 1.12, zoom: map.getZoom() }));
    if (!again) { hoverFade(hSlot, 0, 140); hoverFade(slot, 1, 180); hSlot = slot; }
    map.getSource("hoverstops").setData(fc([]));
    setHoverDim(new Set(streetRoutes(f).map((i) => LINES[i] && LINES[i].id).filter(Boolean)));
  }
  function focusRoutes(routes, again = false, { glow = true, widthScale = 1.85 } = {}) {
    routes = (routes || []).filter((r) => r && LINEIDX[r.id] != null);
    if (!routes.length) return;
    lastCorridorFeat = null;
    const dartR = routes.find((r) => r.cat === "dart");
    if (dartR) {
      highlightDartArea(dartR.id);
    } else if (!(selected && selected.type === "route" && RBY[selected.id]?.cat === "dart")) {
      highlightDartArea(null);
    }
    clearTimeout(hoverTimer);
    const key = "r:" + routes.map((r) => r.id).join(",") + (glow ? ":g" : "");
    if (key === hoverKey && !again) return;
    hoverKey = key;
    hoverRoutes = routes;
    if (!again) {
      // the route that was lit lets go now, not when the new one's path arrives from the worker
      hoverFade(hSlot, 0, 140);
      if (glow) setHoverDim(new Set(routes.map((r) => r.id)));
    }
    requestRoutePaths(routes.map((r) => LINEIDX[r.id]), false, (feats, mesh) => {
      if (hoverKey !== key) return;
      const lines = withColor(feats);
      const drawing = (ribbons ? KCTMRibbons.compile(lines, { hover: true, glow, widthScale, zoom: map.getZoom() }) : null) || mesh;
      if (again) { map.getSource(HOVER_SLOTS[hSlot]).setData(fc(lines)); if (ribbons) ribbons.update(HOVER_SLOTS[hSlot], drawing); }
      else {
        const next = 1 - hSlot;
        map.getSource(HOVER_SLOTS[next]).setData(fc(lines));
        if (ribbons) ribbons.update(HOVER_SLOTS[next], drawing);
        hoverFade(hSlot, 0, 140);
        hoverFade(next, 1, 160);
        hSlot = next;
      }
      if (glow) setHoverDim(new Set(routes.map((r) => r.id)));
      if (routes.length <= 4) {
        // stops of each route snap onto that route's own drawn line
        const all = [];
        for (const r of routes) {
          const own = lines.filter((f) => f.properties.r === LINEIDX[r.id]);
          all.push(...snapStops(stopFeatures([r], routes.length === 1), own, "route"));
        }
        map.getSource("hoverstops").setData(fc(mergeStops(all, lines)));
        if (hovStopsKey !== key) popIn("hov");
      } else map.getSource("hoverstops").setData(fc([]));
      hovStopsKey = key;
    });
  }
  const focusRoute = (r) => focusRoutes([r]);
  // Pointer off every line: the highlight lets go at once (the line picker already holds the
  // current line until the pointer is clearly off it). The rest of the map brightens back after
  // a short grace, so crossing the hairline gap to the next line doesn't flash the whole network.
  const HOVER_GRACE = 60;
  function setHover(feat) {
    if (feat) return;
    clearTimeout(hoverTimer);
    if (!hoverKey) {
      // The route already let go, but the fade of the rest of the map or its stops may still be on:
      // passing over the tooltip on the way out cancels the pending release (tip mouseover clears
      // hoverTimer), and nothing released it again, so a route stayed lit with its stops (Nov 27).
      if (hovDim.ids || hovStopsKey) hoverTimer = setTimeout(focusOff, HOVER_GRACE);
      return;
    }
    hoverKey = ""; hoverRoutes = []; queuedRoute = null;
    hoverFade(hSlot, 0, 140);
    hoverTimer = setTimeout(focusOff, HOVER_GRACE);
  }

  // ---------------------------------------------------------------- route tags you can point at
  // Each number on a tag is its own target: hovering it lifts that number (the lens) and shows
  // that route's whole line and stops; clicking it opens the route.
  const BADGE_LAYOUT = new Map();
  // map lookups during pointer moves can briefly fail while a source is being replaced
  const qrf = (geom, opts) => { try { return map.queryRenderedFeatures(geom, opts); } catch (e) { return []; } };
  function tagAt(pt) {
    if (!map.getLayer("badges") || map.getLayoutProperty("badges", "visibility") === "none") return null;
    if (selected && selected.type === "route") return null; // other routes' tags are faded out then
    const hits = qrf([[pt.x - 1, pt.y - 1], [pt.x + 1, pt.y + 1]], { layers: ["badges"] });
    for (const f of hits) {
      const L = BADGE_LAYOUT.get("b:" + f.properties.k);
      if (!L) continue;
      const c = map.project(f.geometry.coordinates), left = c.x - L.w / 2, top = c.y - L.h / 2, dx = pt.x - left, dy = pt.y - top;
      if (dx < 0 || dx > L.w || dy < 0 || dy > L.h) continue;
      // In a gap between cells, take the nearest cell, never the "+N" cell by default
      // (that sent a pointer between 987 and its neighbour to the shared-street card).
      const inside = L.axis === "y"
        ? L.items.find((it) => dx >= it.x0 && dx < it.x1 && dy >= it.y0 && dy < it.y1)
        : L.items.find((it) => dx >= it.x0 && dx < it.x1);
      let item = inside;
      if (!item) {
        let best = Infinity;
        for (const it of L.items) {
          const ex = Math.max(it.x0 - dx, 0, dx - it.x1);
          const ey = L.axis === "y" ? Math.max(it.y0 - dy, 0, dy - it.y1) : 0;
          const d = ex * ex + ey * ey + (it.r == null ? 0.5 : 0);
          if (d < best) { best = d; item = it; }
        }
      }
      return { item, inside: !!inside, left, top, L, coords: f.geometry.coordinates };
    }
    return null;
  }
  let lensKey = "";
  function showLens(hit) {
    const lens = $("#lens");
    if (!hit) { if (lensKey) { lens.hidden = true; lensKey = ""; } return; }
    // which item, not just which column: tags stacked in a column share x0
    const key = [hit.left.toFixed(0), hit.top.toFixed(0), hit.item.x0, hit.item.y0, hit.item.r, hit.item.extra || (hit.item.more && hit.item.more.length) || 0].join(",");
    const rect = map.getCanvas().getBoundingClientRect();
    lens.style.left = rect.left + hit.left + (hit.item.x0 + hit.item.x1) / 2 + "px";
    lens.style.top = rect.top + hit.top + (hit.L.axis === "y" ? (hit.item.y0 + hit.item.y1) / 2 : hit.L.h / 2) + "px";
    if (key === lensKey) return;
    lensKey = key;
    const it = hit.item;
    lens.innerHTML = it.r != null ? `<span class="lens-in">${badgeHTML(LINES[it.r])}</span>`
      : `<span class="lens-in"><span class="badge lens-more">+${it.extra || it.more.length}</span></span>`;
    lens.hidden = false;
  }

  // The pointer's tooltip. It glides after the pointer, changes shape smoothly from one card to
  // the next (a route, a stop's departures, a bus), and fades in and out instead of popping.
  let tipKey = "", tipOut = 0, tipRAF = 0, tipMorph = 0;
  // A "live" card (a stop's, or the list of routes sharing a street) can be reached with the
  // pointer: it stays where it appeared instead of following, waits a moment before closing,
  // and its route numbers light their route on the map when pointed at. tipLiveFeat is the stop
  // kept lit while the card is open; tipGroup the routes kept lit for a "+N" card.
  let tipLive = false, tipLiveFeat = null, tipGroup = null, tipBaseRoutes = null, tipClick = null, tipLock = false, tipInside = false, tipEntered = false, tipChip = null, tipAnchor = null, tipRestore = 0, tipWired = false;
  // A card that follows the pointer along what it describes (a route, a tag, a bus, a bike route,
  // a place) can be reached too: { key, on(pt): still on it, click(), anchor }. While the pointer
  // is on the thing the card glides after it; once it leaves toward the card, the card stops and
  // waits (it becomes "live" as above), and clicking it does what clicking the thing does. It used
  // to fade 60 ms after the pointer left the line, so it could never be reached (Nov 28).
  let tipReach = null, tipRest = 0;
  const tipPos = { x: 0, y: 0, tx: 0, ty: 0, on: false };
  const calm = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function clearTipLive() {
    clearTimeout(tipRestore); clearTimeout(tipRest);
    tipLive = false; tipLiveFeat = null; tipGroup = null; tipBaseRoutes = null; tipClick = null;
    tipLock = false; tipInside = false; tipEntered = false; tipChip = null; tipAnchor = null;
    tipReach = null;
  }
  // the pointer left what a following card describes, heading for the card: the card stops there
  // and can be pointed at and clicked
  function tipFreeze() {
    const tip = $("#tip");
    tipLive = true; tipLock = true; tipEntered = false; tipInside = false; tipChip = null;
    tipAnchor = tipReach.anchor; tipClick = tipReach.click; tipGroup = null; tipLiveFeat = null; tipBaseRoutes = null;
    clearTimeout(tipOut);
    tip.classList.remove("tip-leaving");
    tip.classList.add("tip-live", "tip-reach");
  }
  // back on the thing itself: the card follows the pointer again
  function tipThaw() {
    const tip = $("#tip");
    clearTimeout(tipRest);
    tipLive = false; tipLock = false; tipEntered = false; tipInside = false; tipChip = null; tipAnchor = null; tipClick = null;
    tip.classList.remove("tip-live", "tip-reach");
  }
  function inTipBridge(px, py) {
    if (!tipLive || tipEntered || !tipAnchor) return false;
    return inBridgeOf(tipAnchor, px, py);
  }
  // Is (px, py) on the way from the anchor (where the pointer left the thing) to the card: the
  // card itself (where it is and where it is going), a margin round it, or the wedge between?
  function inBridgeOf(anchor, px, py) {
    const tip = $("#tip");
    if (tip.hidden || !anchor) return false;
    const r = tip.getBoundingClientRect();
    const pad = 12;
    const x0 = Math.min(r.left, tipPos.tx) - pad;
    const y0 = Math.min(r.top, tipPos.ty) - pad;
    const x1 = Math.max(r.right, tipPos.tx + tip.offsetWidth) + pad;
    const y1 = Math.max(r.bottom, tipPos.ty + tip.offsetHeight) + pad;
    if (px >= x0 && px <= x1 && py >= y0 && py <= y1) return true;
    const ax = anchor.x, ay = anchor.y;
    if (Math.hypot(px - ax, py - ay) <= 10) return true;
    const inTri = (xA, yA, xB, yB, xC, yC) => {
      const d1 = (px - xB) * (yA - yB) - (xA - xB) * (py - yB);
      const d2 = (px - xC) * (yB - yC) - (xB - xC) * (py - yC);
      const d3 = (px - xA) * (yC - yA) - (xC - xA) * (py - yA);
      return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
    };
    return inTri(ax, ay, x0, y0, x1, y0)
      || inTri(ax, ay, x1, y0, x1, y1)
      || inTri(ax, ay, x1, y1, x0, y1)
      || inTri(ax, ay, x0, y1, x0, y0);
  }
  function tipAim(ev, off = 16) {
    const tip = $("#tip");
    if (tipLock) return;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    tipPos.tx = ev.clientX + off + w <= vw - 8 ? ev.clientX + off
      : ev.clientX - off - w >= 8 ? ev.clientX - off - w
      : Math.max(8, vw - w - 8);
    tipPos.ty = ev.clientY + off + h <= vh - 8 ? ev.clientY + off
      : ev.clientY - off - h >= 8 ? ev.clientY - off - h
      : Math.max(8, vh - h - 8);
    // a new card is placed now, before it is first drawn: left to the next frame, it spent that frame
    // where the last card had been, sometimes on top of the pointer
    if (!tipPos.on || calm()) { tipPos.x = tipPos.tx; tipPos.y = tipPos.ty; tipPlace(); }
    tipPos.on = true;
    if (!tipRAF) tipRAF = requestAnimationFrame(tipStep);
  }
  // the card changed size where it stands (live departures are taller than the timetable they
  // replace): move it up or left as far as it takes to stay on screen, even while it waits to be
  // clicked
  function tipFit() {
    const tip = $("#tip");
    if (tip.hidden) return;
    const x = Math.max(8, Math.min(tipPos.tx, window.innerWidth - tip.offsetWidth - 8));
    const y = Math.max(8, Math.min(tipPos.ty, window.innerHeight - tip.offsetHeight - 8));
    if (x === tipPos.tx && y === tipPos.ty) return;
    tipPos.tx = x; tipPos.ty = y;
    if (calm()) { tipPos.x = x; tipPos.y = y; }
    if (!tipRAF) tipRAF = requestAnimationFrame(tipStep);
  }
  // `translate`, never `transform`: CSS applies `scale` (.tip-enter, .tip-leaving) on top of
  // `transform`, so it scaled the position too and the card swooped in from the upper left
  function tipPlace() {
    $("#tip").style.translate = `${tipPos.x.toFixed(1)}px ${tipPos.y.toFixed(1)}px`;
  }
  function tipStep() {
    tipPos.x += (tipPos.tx - tipPos.x) * 0.38;
    tipPos.y += (tipPos.ty - tipPos.y) * 0.38;
    tipPlace();
    tipRAF = Math.abs(tipPos.tx - tipPos.x) + Math.abs(tipPos.ty - tipPos.y) > 0.3 ? requestAnimationFrame(tipStep) : 0;
  }
  // route numbers on a live card: pointing at one shows that route on the map, leaving them
  // brings back what the card was showing; clicking opens the route (or the stop, or the list)
  function tipWire() {
    if (tipWired) return;
    tipWired = true;
    const tip = $("#tip");
    const chipOf = (t) => (t && t.closest ? t.closest("[data-route]") : null);
    const focusChip = (el) => {
      const r = el && RBY[el.dataset.route];
      if (r && LINEIDX[r.id] != null) focusRoutes([r], false, { glow: true, widthScale: 1.85 });
    };
    const activateTip = (t) => {
      if (!tipLive) return;
      const el = chipOf(t);
      const id = el && el.dataset.route;
      if (id && RBY[id]) { tipHide(true); focusOff(); selectRoute(id, { fit: true }); return; }
      const go = tipClick, at = tipAnchor;
      if (go) { tipHide(true); go(at); }
    };
    tip.addEventListener("mouseenter", () => {
      if (!tipLive) return;
      tipInside = true; tipEntered = true;
      showLens(null);
      clearTimeout(tipOut); clearTimeout(hoverTimer); clearTimeout(tipRestore);
      tip.classList.remove("tip-leaving");
      if (tipLiveFeat) highlightStop(tipLiveFeat);
      if (tipGroup) focusRoutes(tipGroup, false, { glow: true, widthScale: 1.65 });
    });
    tip.addEventListener("mouseover", (e) => {
      if (!tipLive) return;
      const el = chipOf(e.target);
      if (el === tipChip) return;
      tipChip = el;
      clearTimeout(tipRestore); clearTimeout(hoverTimer);
      if (el) { focusChip(el); return; }
      // off the numbers: back to the whole group (or nothing, for a stop)
      tipRestore = setTimeout(() => { if (tipGroup) focusRoutes(tipGroup, false, { glow: true, widthScale: 1.65 }); else if (tipReach) { if (tipReach.restore) tipReach.restore(); } else if (tipBaseRoutes) focusRoutes(tipBaseRoutes, false); else if (hoverKey) setHover(null); }, 90);
    });
    tip.addEventListener("mouseleave", (e) => {
      tipInside = false; tipChip = null;
      if (!tipLive) return;
      clearTimeout(tipRestore);
      tipHide();
      if (!e.relatedTarget || !map.getCanvas().contains(e.relatedTarget)) setHover(null);
    });
    tip.addEventListener("click", (e) => activateTip(e.target));
    tip.addEventListener("keydown", (e) => {
      if (!tipLive) return;
      if (e.key === "Enter" || e.key === " ") {
        const el = chipOf(e.target);
        if (el) { e.preventDefault(); activateTip(el); }
      }
    });
    // the card sits over the map: let the wheel still zoom it
    tip.addEventListener("wheel", (e) => {
      if (!tipLive) return;
      e.preventDefault();
      map.getCanvas().dispatchEvent(new WheelEvent("wheel", e));
    }, { passive: false });
  }
  function tipShow(key, html, cls, ev, reach) {
    const tip = $("#tip");
    tipWire();
    clearTimeout(tipOut);
    tip.classList.remove("tip-leaving");
    // for tests that walk the pointer along a line: every card only follows the pointer, so none
    // takes it or holds the hover in its bridge (a reachable card lies over the line being walked)
    if (window.__atlasPlainCards) { cls = (cls || "").replace(/\btip-live\b/, ""); reach = null; }
    const live = /\btip-live\b/.test(cls || "");
    const at = { x: ev.ax ?? ev.clientX, y: ev.ay ?? ev.clientY };
    if (key === tipKey && !tip.hidden) {
      if (tipReach && tipReach.key === key && !tipLive) tipReach.anchor = at;
      tipAim(ev, live ? 8 : 16); return;
    }
    clearTimeout(tipRestore);
    if (tipLive && !live) { clearTipLive(); highlightStop(null); }
    tipReach = !live && reach ? { ...reach, key, anchor: at } : null;
    tipLive = live; tipChip = null; tipEntered = false; tipBaseRoutes = null;
    tipAnchor = live ? { x: ev.ax ?? ev.clientX, y: ev.ay ?? ev.clientY } : null;
    tipLock = false;
    const aimNew = () => { tipAim(ev, live ? 8 : 16); tipLock = live; };
    const was = !tip.hidden && tipKey;
    tipKey = key;
    if (!was) {
      tip.className = "tip glass" + (cls ? " " + cls : "");
      tip.innerHTML = `<div class="tip-in">${html}</div>`;
      tip.hidden = false;
      tipPos.on = false;
      aimNew();
      tip.classList.remove("tip-enter"); void tip.offsetWidth; tip.classList.add("tip-enter");
      return;
    }
    // one card to the next: keep the old size, swap the contents in with a soft fade, and let
    // the glass grow or shrink to the new size
    const r0 = tip.getBoundingClientRect();
    tip.style.width = tip.style.height = "";
    tip.className = "tip glass" + (cls ? " " + cls : "");
    tip.innerHTML = `<div class="tip-in tip-swap">${html}</div>`;
    const r1 = tip.getBoundingClientRect();
    aimNew();
    if (calm() || (Math.abs(r1.width - r0.width) < 2 && Math.abs(r1.height - r0.height) < 2)) return;
    clearTimeout(tipMorph);
    tip.classList.add("tip-morph");
    tip.style.width = r0.width + "px"; tip.style.height = r0.height + "px";
    void tip.offsetWidth;
    tip.style.width = r1.width + "px"; tip.style.height = r1.height + "px";
    // while it morphs its size is held, so content that arrived meanwhile is measured afterwards
    tipMorph = setTimeout(() => { tip.classList.remove("tip-morph"); tip.style.width = tip.style.height = ""; tipFit(); }, 280);
  }
  function tipHide(now) {
    const tip = $("#tip");
    clearTimeout(tipOut);
    if (tip.hidden) return;
    const gone = () => {
      const tipHadFocus = document.activeElement && tip.contains(document.activeElement);
      tip.hidden = true; tipKey = ""; tip.classList.remove("tip-leaving");
      if (tipHadFocus) (document.querySelector("#map .maplibregl-canvas") || $("#q"))?.focus();
      if (tipLive) { const bike = tipReach && /^bike:/.test(tipReach.key); clearTipLive(); highlightStop(null); setHover(null); showLens(null); if (bike) setBikeHover(null); }
    };
    if (now) { gone(); return; }
    if (tipInside) return; // the pointer is on the card
    // a short grace, so crossing the gap between two lines doesn't blink the card; a card you can
    // reach waits longer so there's time to get to it
    tipOut = setTimeout(() => {
      if (tipInside) return;
      tip.classList.add("tip-leaving");
      tipOut = setTimeout(gone, 170);
    }, tipLive ? (tipReach ? 240 : 480) : HOVER_GRACE);
  }

  // ---------------------------------------------------------------- phone sheet (peek / half / full)
  const isSideDock = () => window.innerWidth > 720 || (window.innerHeight <= 500 && window.innerWidth >= 560);
  const isNarrow = () => !isSideDock();
  const DETENTS = ["peek", "half", "full"];
  let sheetState = "peek";
  function setSheet(state) {
    sheetState = state;
    const p = $("#panel");
    DETENTS.forEach((d) => p.classList.toggle(`at-${d}`, d === state));
    const g = $("#grabber");
    g.setAttribute("aria-expanded", String(state !== "peek"));
    g.setAttribute("aria-label", state === "full" ? "Shrink panel" : "Expand panel");
  }
  function openSheet(state = "full") {
    if (!isNarrow()) return;
    // "peek" always collapses (going back home must uncover the map) and "half" always applies (a chosen
    // route or stop leaves the map in view, even from a full sheet); "full" only ever raises it
    if (state === "peek" || DETENTS.indexOf(state) > DETENTS.indexOf(sheetState) || state === "half") setSheet(state);
  }
  function setupSheet() {
    setSheet(isNarrow() ? "peek" : "full");
    $("#grabber").addEventListener("click", () => setSheet(sheetState === "full" ? "peek" : DETENTS[DETENTS.indexOf(sheetState) + 1]));
    let y0 = null, t0 = 0, pid = null;
    $("#sheetHead").addEventListener("pointerdown", (e) => { if (!isNarrow() || e.target.closest("input,button:not(.grabber)")) return; y0 = e.clientY; t0 = performance.now(); pid = e.pointerId; });
    // the browser took the touch over (a scroll, a system gesture): forget the drag
    window.addEventListener("pointercancel", (e) => { if (pid === e.pointerId) { y0 = null; pid = null; } });
    window.addEventListener("pointerup", (e) => {
      if (y0 == null || e.pointerId !== pid) return;
      pid = null;
      const dy = e.clientY - y0, fast = performance.now() - t0 < 400, i = DETENTS.indexOf(sheetState);
      if ((dy < -30 || (fast && dy < -10)) && i < 2) setSheet(DETENTS[i + 1]);
      else if ((dy > 30 || (fast && dy > 10)) && i > 0) setSheet(DETENTS[i - 1]);
      y0 = null;
    });
    let wasNarrow = isNarrow();
    window.addEventListener("resize", () => {
      const nowNarrow = isNarrow();
      if (nowNarrow !== wasNarrow) {
        wasNarrow = nowNarrow;
        setSheet(nowNarrow ? "peek" : "full");
      }
    });
  }

  // ---------------------------------------------------------------- hash routing
  function applyStopHash(h) {
    const [key] = h.split("@", 1);
    const id = key.replace(/^(stop|station)-/, "");
    const s = Object.hasOwn(stopIndex, id) ? stopIndex[id] : null;
    const at = h === key ? new URLSearchParams(location.search).get("at") : h;
    // An older page can change the hash and leave another stop's place in the query.
    const coords = at?.startsWith(key + "@") && /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(at.slice(key.length + 1));
    const lat = coords ? +coords[1] : NaN, lon = coords ? +coords[2] : NaN;
    const hasPlace = Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    if (s && (!hasPlace || distMeters(lat, lon, s.lat, s.lon) <= 250)) selectStop(id, { push: false });
    else if (hasPlace) {
      const next = findFavStop([null, lat, lon], id);
      if (next) selectStop(next.id, { push: false });
      else {
        if (selected || panelView !== "home") closeAllToHome();
        setHash(`loc=${lat},${lon}`);
        map?.jumpTo({ center: [lon, lat], zoom: 14.5 });
        showToast("That stop is no longer in the timetable");
      }
    } else {
      if (selected || panelView !== "home") clearSelection({ push: false });
      showToast("That stop isn't on this map");
    }
  }
  function applyHash(fromPop = false) {
    let h;
    try { h = decodeURIComponent((location.hash || "").slice(1)); } catch { return; }
    if (h.startsWith("route-") && Object.hasOwn(RBY, h.slice(6))) selectRoute(h.slice(6), { push: false });
    else if (/^(stop|station)-/.test(h)) applyStopHash(h);
    else if (h === "layers") { showLayers(); openSheet("half"); }
    else if (h === "alerts") { showAlerts(); openSheet("half"); }
    else if (h === "legend") { showLegendGuide(); openSheet("half"); }
    else if (h === "about") { showAbout(); openSheet("half"); }
    else if (h.startsWith("route-")) {
      // Leave the previous view when a route link can't be opened.
      if (selected || panelView !== "home") clearSelection({ push: false });
      showToast("That route isn't on this map");
    }
    else if (h.startsWith("loc=")) {
      const parts = h.slice(4).replace("z", "").split(",");
      const R = META && META.region;
      if (parts.length >= 2 && map) {
        const lat = parseFloat(parts[0]), lon = parseFloat(parts[1]), z = parseFloat(parts[2]);
        // only places on this map: a far-off point left the map drawn for the wrong zoom
        const inside = Number.isFinite(lat) && Number.isFinite(lon) && (!R || (lat >= R.south - 0.3 && lat <= R.north + 0.3 && lon >= R.west - 0.4 && lon <= R.east + 0.4));
        if (inside) {
          if (selected || panelView !== "home") closeAllToHome({ hash: h });
          map.jumpTo({ center: [lon, lat], zoom: Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), Number.isFinite(z) ? z : 14.5)) });
        }
        else showToast("That map link points outside the area this map covers");
      }
    }
    else if (!h && (selected || panelView !== "home")) {
      if (!$("#dirPanel")?.hidden) closeTripPlanner();
      else if (selected) clearSelection({ push: false });
      else closeAllToHome();
    }
  }

  // When the timetables were built (routes.json meta.built, written by process_gtfs on every
  // data refresh), so the date on the page moves on by itself when the weekly job publishes.
  const STALE_DAYS = 14;
  function dataBuilt() {
    const b = META && META.built;
    if (!b || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
    const [y, m, d] = b.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12));
  }
  const builtText = (opts = { month: "short", day: "numeric", year: "numeric" }) => {
    const d = dataBuilt();
    return d ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", ...opts }).format(d) : "";
  };
  // whole Seattle calendar days since the build (time since noon UTC read a day short before 4-5 AM)
  const dataAgeDays = () => {
    const d = dataBuilt(); if (!d) return null;
    const t = pacificNow().ymd, today = Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6), 12);
    return Math.round((today - d.getTime()) / 86400000);
  };
  function updateSubtitle() {
    const el = document.getElementById("mapSubtitle");
    if (!el) return;
    const age = dataAgeDays();
    if (age == null) { el.textContent = "Every route and stop"; return; }
    const stale = age > STALE_DAYS;
    el.classList.toggle("stale", stale);
    el.textContent = stale ? `Timetables from ${builtText({ month: "short", day: "numeric" })} · may be out of date` : `Every route and stop`;
    el.title = `Timetables built ${builtText()} from the agencies' published schedules`;
  }

  // keyboard focus in a sideways-scrolling row of chips: bring the chip into view, clear of the fades
  document.addEventListener("focusin", (e) => {
    const chip = e.target.closest && e.target.closest(".filter-bar > *, .bike-filter-pills > *, .cal-presets > *, .cal-quick-times > *");
    if (chip && chip.matches(":focus-visible")) chip.scrollIntoView({ block: "nearest", inline: "nearest", behavior: calm() ? "auto" : "smooth" });
  });

  function setupOfflineNotice() {
    const refreshActiveView = () => {
      if (panelView === "home" && !selected) showHome(true);
      else if (selected?.type === "route" && activeRouteObj && typeof refreshRouteDeparturesCard === "function") {
        refreshRouteDeparturesCard(activeRouteObj, true);
      } else if (selected?.type === "stop" && stopIndex[selected.id]) {
        const s = stopIndex[selected.id];
        const box = $("#stopPanelDeps");
        if (box) {
          const keys = [...new Set([s.key, ...((s.stops || []).map((sid) => stopIndex[sid] && stopIndex[sid].key).filter(Boolean))])];
          const stopIds = stopIdsOf(s);
          box.innerHTML = stopPanelDepsHTML(s, keys, stopIds) || box.innerHTML;
        }
      }
    };
    window.addEventListener("online", () => {
      showToast("Online: live updates resumed");
      updateLiveUI();
      if (selected?.type === "stop" && stopIndex[selected.id]) {
        ensureDepartures(stopIdsOf(stopIndex[selected.id]), refreshActiveView);
      } else {
        refreshActiveView();
      }
    });
    window.addEventListener("offline", () => {
      showToast("Offline mode: cached map & timetable available");
      refreshActiveView();
    });
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    registerProtocols();
    const getJSON = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); })
      .catch((e) => { throw new StartupError("data", `${u}: ${e.message}`); });
    const [routes, net, stops, areas, manifest, live, bikes] = await Promise.all([
      getJSON("data/routes.json"), getJSON("data/network.json"), getJSON("data/stops.json"), getJSON("data/areas.json?v=20261106_sdot"),
      getJSON("tiles/manifest.json").catch(() => null), liveTiles(),
      // the bike network, placed against this network (pipeline/build_bikes.py); the map works without it
      getJSON("data/bikes.json").catch(() => null),
    ]);
    BIKES = bikes && bikes.pieces ? bikes : null;
    MANIFEST = manifest;
    META = routes.meta; ROUTES = routes.routes; STOPNAMES = routes.stopNames; NET = net; STOPS = stops; AREAS = areas;
    updateSubtitle();
    ROUTES.forEach((r, i) => {
      r._rank = i; RBY[r.id] = r;
      for (const p of r.patterns || []) if (p.headsign) p.headsign = tidyHeadsign(p.headsign);
    });
    LINES = NET.lines.map((id) => RBY[id]);
    LINES.forEach((r, i) => { LINEIDX[r.id] = i; });
    RTMAP = new Map(ROUTES.flatMap((r) => (r.rt || []).map((k) => [k, r])));
    for (const [own, live] of Object.entries(STOPS.live || {})) { LIVESTOP.live.set(own, live); LIVESTOP.own.set(live, own); }
    prepNetwork();
    startEngine(); // lays out the network in the background while the map loads
    for (const s of STOPS.stops) {
      stopIndex[s.id] = { ...s, kind: "stop", key: s.id };
      for (const a of s.alias || []) stopIndex[a] = stopIndex[s.id];
    }
    for (const s of STOPS.stations) {
      stopIndex[s.id] = { ...s, key: s.id };
      for (const sid of s.stops) if (!stopIndex[sid]) stopIndex[sid] = { ...s, key: s.id };
    }

    const P = BASE[theme];
    const baseSource = live
      ? { type: "vector", tiles: live.tiles, minzoom: 0, maxzoom: 14, attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }
      : { type: "vector", tiles: ["atlas://{z}/{x}/{y}"], minzoom: 0, maxzoom: manifest ? manifest.maxzoom : 14, attribution: "OpenFreeMap © OpenMapTiles © OpenStreetMap contributors" };
    const R = META.region;
    const narrow = isNarrow();
    const empty = { type: "FeatureCollection", features: [] };
    map = new maplibregl.Map({
      container: "map",
      style: {
        version: 8,
        glyphs: live ? "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf" : "atlasfont://{fontstack}/{range}",
        sources: {
          base: baseSource,
          net: { type: "geojson", data: empty, tolerance: 0.2, buffer: 96, attribution: "Transit data: Puget Sound GTFS, King County GIS" },
          sel: { type: "geojson", data: empty, tolerance: 0.2 },
          selstops: { type: "geojson", data: empty },
          hoverstops: { type: "geojson", data: empty },
          stophl: { type: "geojson", data: empty },
          hover: { type: "geojson", data: empty, tolerance: 0.2 },
          hover2: { type: "geojson", data: empty, tolerance: 0.2 },
          netlabels: { type: "geojson", data: empty, tolerance: 0.5 },
          hovlabels0: { type: "geojson", data: empty },
          hovlabels1: { type: "geojson", data: empty },
          sellabels: { type: "geojson", data: empty, tolerance: 0.5 },
          snow: { type: "geojson", data: empty, tolerance: 0.3, attribution: "Snow routes: King County GIS" },
          stations: { type: "geojson", data: empty },
          stops: { type: "geojson", data: empty },
          // bike lines are native lines: tiled to the map's deepest zoom with little simplification, or
          // the gentle arcs their curves are drawn with fold back into corners (0.3 px at the default
          // z18 tiles dropped every arc point under ~0.2 m off the chord)
          trails: { type: "geojson", data: empty, tolerance: 0.08, maxzoom: 19 },
          dart: { type: "geojson", data: AREAS.dart },
          darthl: { type: "geojson", data: empty },
          access: { type: "geojson", data: AREAS.access },
          flex: { type: "geojson", data: AREAS.flex },
          flexlabels: { type: "geojson", data: AREAS.flexLabels || empty },
          vehicles: { type: "geojson", data: empty },
          tripline: { type: "geojson", data: empty },
          tripwalk: { type: "geojson", data: empty },
          trippts: { type: "geojson", data: empty },
          destinations: { type: "geojson", data: destinationsGeoJSON() },
          mask: { type: "geojson", data: maskGeoJSON() },
        },
        layers: [...baseLayers(P), ...areaLayers(P), ...transitLayers(P), ...poiLayers(P), ...destLayers(P), ...stopLayers(P), ...tripLayers(P), ...liveLayers(P), ...topLabelLayers(P)],
      },
      bounds: narrow ? [[-122.42, 47.54], [-122.17, 47.72]] : [[-122.44, 47.50], [-122.10, 47.77]],
      fitBoundsOptions: { padding: narrow ? { top: 20, bottom: 150, left: 10, right: 10 } : { top: 30, bottom: 30, left: 420, right: 80 } },
      maxBounds: [[R.west - 0.4, R.south - 0.3], [R.east + 0.4, R.north + 0.3]],
      minZoom: 9, maxZoom: 18.5, dragRotate: false, pitchWithRotate: false, touchPitch: false,
      attributionControl: false,
    });
    window.__map = map; // handy for debugging from the console
    window.__atlas = {
      rebuild, timeRebuild: () => { const t = performance.now(); rebuild(); return performance.now() - t; },
      inWorker: () => !!worker, lastBuildMs: () => lastBuildMs, engineInit, lastParams: () => lastParams, lastFeats: () => lastFeats, liveState: () => liveState(), alerts: () => alerts, wsfState: () => wsfState(),
      drawStats: () => ({ ...drawStats, renderer: ribbons ? "mesh" : "native", pending: !!(inFlight || queued || needsRebuild), ...(ribbons?.stats() || {}) }), routesAt, lineId: (i) => LINES[i]?.id,
      vehicleLines, vehicleOccupancy, occCode,
      obaStop, readDeparture, liveDepartures, depRowsHTML, depCache: () => depCache, stopCard, ensureDepartures,
      onLine, routeById: (id) => RBY[id], showCorridor, streetRoutes: (f) => streetRoutes(f), pollLive: () => pollLive(), routePathsFor: (ids) => new Promise((res) => requestRoutePaths(ids.map((id) => LINEIDX[id]), false, (feats) => res(feats))), lineIdx: (id) => LINEIDX[id],
      // screen positions of the "+N" items on the route tags placed right now (for tests)
      moreTags: () => {
        const rect = map.getCanvas().getBoundingClientRect(), out = [];
        for (const f of qrf(undefined, { layers: ["badges"] })) {
          const L = BADGE_LAYOUT.get("b:" + f.properties.k);
          if (!L) continue;
          const c = map.project(f.geometry.coordinates);
          for (const it of L.items) if (it.r == null) out.push({ x: rect.left + c.x - L.w / 2 + (it.x0 + it.x1) / 2,
            y: rect.top + c.y - L.h / 2 + (L.axis === "y" ? (it.y0 + it.y1) / 2 : L.h / 2), n: (it.more || []).length });
        }
        return out;
      },
      // every number on the route tags placed right now: screen centre, route (null for "+N"), tag id
      tagCells: () => {
        const rect = map.getCanvas().getBoundingClientRect(), out = [];
        for (const f of qrf(undefined, { layers: ["badges"] })) {
          const L = BADGE_LAYOUT.get("b:" + f.properties.k);
          if (!L) continue;
          const c = map.project(f.geometry.coordinates), left = rect.left + c.x - L.w / 2, top = rect.top + c.y - L.h / 2;
          for (const it of L.items) out.push({ k: f.properties.k, axis: L.axis, r: it.r != null ? LINES[it.r]?.id : null, n: (it.more || []).length,
            x: left + (it.x0 + it.x1) / 2, y: top + (L.axis === "y" ? (it.y0 + it.y1) / 2 : L.h / 2), x0: left + it.x0, x1: left + it.x1,
            y0: top + (L.axis === "y" ? it.y0 : 0), y1: top + (L.axis === "y" ? it.y1 : L.h) });
        }
        return out;
      },
      hoverDim: () => ({ v: hovDim.v, to: hovDim.to, ids: hovDim.ids ? [...hovDim.ids] : null }), netDim: () => netDim,
      // the bike lines this view draws, the bike route hovered and chosen, and the map's fade
      lastBikes: () => lastBikes, bikeState: () => ({ hover: bikeHoverB, sel: trailHlCat, netDim }), bikeAt: (pt) => bikeAt(pt),
      // the hover highlight right now: which target, and each cross-fading slot's strength
      hoverState: () => ({ key: hoverKey, slot: hSlot, v: hAnim.map((a) => +a.v.toFixed(3)), to: hAnim.map((a) => a.to) }),
      // test fixtures: run notices through the real alert code and read back what the page would style
      alertTools: { readAlerts, wsfAlerts, isRouteSuspended, stopIsSuspended, stopState, alertScope, cancelledAt, alertActive, load: indexAlerts, refresh: onAlerts },
      snowState: () => ({ routes: [...snow.routes].sort(), all: snow.all, esn: snow.esn, filter: specialFilter, drawn: snow.drawn,
        segments: snow.drawn.reduce((n, id) => n + snow.paths.get(id).length, 0) }),
      isNightOwl, nightTrips, walkable, routeTripsToday, resolveSavedEnd, showNearbyDepartures, routeDeparturesFor: getRouteDeparturesForStop,
      routeDeparturesCardHTML, scheduleTable, renderFavTripRow, stopIndex: (id) => stopIndex[id], routeBox: (id) => RBY[id] && RBY[id].bbox,
      planner: { timetableTripTimes, planTransitTrip, planArriveBy, currentVehWord, modeIcon, getSoonestBus },
      timetableTripTimes, planTransitTrip, planArriveBy, pacificAt, currentVehWord, sched: () => SCHED,
      idle: () => new Promise((res) => { if (!inFlight && !queued && !needsRebuild) res(); else idleWaiters.push(res); }),
    };
    map.on("style.load", () => { for (const id of Object.keys(map.getStyle().sources)) skipWhenEmpty(map.getSource(id)); });
    map.touchZoomRotate.disableRotation();
    // A detail block that isn't there is expected (see TileGap): the base map stands in for it.
    // Every other map error still reaches the console, as it would with no listener.
    map.on("error", (e) => {
      const err = e && e.error;
      if (err && (err.name === "TileGap" || /^tile-gap:/.test(err.message || ""))) return;
      console.error(err || e);
    });
    // Back online after drawing from the saved base map: ask again for the detail that was missing.
    if (!live) window.addEventListener("online", () => {
      const src = map.getSource("base");
      if (src && src.setTiles) src.setTiles(["atlas://{z}/{x}/{y}"]);
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    map.on("styleimagemissing", (e) => {
      if (e.id.startsWith("veh:") || e.id.startsWith("vdir:") || e.id.startsWith("vglyph:")) drawVehicle(e.id);
      else if (e.id.startsWith("poi:")) drawPoiIcon(e.id);
      else if (e.id.startsWith("shield:")) drawShield(e.id);
      else if (e.id.startsWith("b:")) drawBadge(e.id);
      else if (e.id.startsWith("arr:")) drawArrow(e.id);
    });
    map.on("load", () => {
      // Native line layers remain as a fallback for a GPU/driver that rejects the shader.
      // The mesh needs no tile rebuilds for camera motion and uses a handful of draw calls.
      if (typeof KCTMRibbons !== "undefined" && !/[?&]noribbons\b/.test(location.search)) {
        const layer = KCTMRibbons.createLayer(() => ({ ...BASE[theme], dim: netDim * hovDim.v, wide: ribbonWide(), hole: shownHole(), under: underZu && map.getZoom() <= UNDER_MAX_Z ? ribbonWide(underZu) : 0, selected: !!(selected && selected.type === "route"), hover: hAnim.map((a) => a.v) }));
        try {
          map.addLayer(layer, transitLayers(BASE[theme])[0].id); ribbons = layer;
          for (const L of transitLayers(BASE[theme])) if (L.type === "line" && L.source !== "snow") map.setLayoutProperty(L.id, "visibility", "none");
        } catch (err) { if (map.getLayer(layer.id)) map.removeLayer(layer.id); }
      }
      let glLostHover = null;
      map.on("webglcontextlost", () => {
        glLostHover = hoverKey ? { routes: hoverRoutes.slice(), corridor: lastCorridorFeat } : null;
      });
      map.on("webglcontextrestored", () => {
        ribbons?.restore();
        for (const sl of HOVER_SLOTS) {
          const src = map.getSource(sl);
          if (src && src._data) src.setData(src._data);
          if (ribbons && src?._data?.features?.length) ribbons.update(sl, KCTMRibbons.compile(src._data.features, { hover: true, zoom: map.getZoom() }));
        }
        if (hoverKey) {
          if (hoverRoutes.length) focusRoutes(hoverRoutes, true);
          else if (lastCorridorFeat) focusCorridor(lastCorridorFeat, true);
        } else if (glLostHover) {
          if (glLostHover.routes.length) focusRoutes(glLostHover.routes, false);
          else if (glLostHover.corridor) focusCorridor(glLostHover.corridor, false);
        }
        glLostHover = null;
        rebuild();
      });
      refreshStations();
      refreshDynamicHubTransit();
      map.getSource("stops").setData(stopsGeoJSON());
      if (map.getSource("destinations")) map.getSource("destinations").setData(destinationsGeoJSON());
      applyLayerToggles();
      applyTheme();
      const attrib = document.querySelector(".maplibregl-ctrl-attrib");
      if (attrib) attrib.classList.remove("maplibregl-compact-show");
      $("#loading").classList.add("done");
      setTimeout(() => { $("#loading").hidden = true; }, 450);
      buildSearch();
      setupSearch();
      setupInteraction();
      showHome();
      applyHash();
      loadSchedule().then(() => {
        if (selected?.type === "stop" && stopIndex[selected.id]) showStop(stopIndex[selected.id]);
        if (typeof warmOfflineCache === "function") warmOfflineCache();
      });
      pollAlerts();
      setupOfflineNotice();
    });
  }

  // ---------------------------------------------------------------- liquid glass behavior
  // A soft highlight follows the pointer across glass surfaces, and tapped controls
  // squash and spring back like jelly.
  function setupGlass() {
    let raf = 0, last = null;
    document.addEventListener("pointermove", (e) => {
      last = e;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = last.target.closest && last.target.closest(".glass");
        if (!el) return;
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) return;
        el.style.setProperty("--mx", `${((last.clientX - b.left) / b.width * 100).toFixed(1)}%`);
        el.style.setProperty("--my", `${((last.clientY - b.top) / b.height * 100).toFixed(1)}%`);
      });
    }, { passive: true });
    document.addEventListener("pointerdown", (e) => {
      const el = e.target.closest && e.target.closest(".ctl, .back, .link-out, .chip, .result, .route-row, .grabber");
      if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      el.classList.remove("squish"); void el.offsetWidth; el.classList.add("squish");
    }, { passive: true });
    document.addEventListener("animationend", (e) => { if (e.animationName === "squish") e.target.classList.remove("squish"); });
  }

  // ---------------------------------------------------------------- page chrome
  // ---------------------------------------------------------------- nearby departures & live hud
  function showNearbyDepartures(lng, lat) {
    panelView = "nearby";
    if (!STOPS) return;
    const allStops = [...(STOPS.stations || []), ...(STOPS.stops || []).filter((s) => !s.ext)];
    if (!allStops.length) return;
    const cosLat = Math.cos(lat * Math.PI / 180);
    const candidateStops = allStops.map((raw) => {
      // the indexed copy carries the timetable key and platforms the departure lookups need
      const s = stopIndex[raw.id] || raw;
      const dx = (s.lon - lng) * 111320 * cosLat;
      const dy = (s.lat - lat) * 110540;
      const dist = Math.hypot(dx, dy);
      return { s, dist };
    }).filter((x) => x.dist <= 1200).sort((a, b) => a.dist - b.dist);

    const topStops = candidateStops.slice(0, 6);
    if (!topStops.length) {
      setPanelShell("nearby", "Departures near you", () => { closeAllToHome(); openSheet("peek"); });
      setView(`<div class="hero"><span class="stop-glyph big" aria-hidden="true"></span><div><h2>Departures near you</h2><p>No stops within 1.2 km</p></div></div>
        <p class="hint">You may be outside the Seattle regional transit network. Pan to Seattle, Bellevue, Tacoma, or Everett to view routes.</p>`);
      openSheet("half");
      return;
    }

    const stopIds = topStops.flatMap((x) => stopIdsOf(x.s));
    ensureDepartures(stopIds, () => {
      if (panelView === "nearby") renderNearbyDepartures(topStops, true);
    });
    renderNearbyDepartures(topStops);
    openSheet("half");
  }

  let lastNearbyStops = null;
  function renderNearbyDepartures(topStops, quiet = false) {
    lastNearbyStops = topStops;
    const cards = topStops.map(({ s, dist }) => {
      const m = Math.round(dist);
      const walkMin = Math.max(1, Math.round(m / 75));
      const rs = (s.routes || []).map((id) => RBY[id]).filter(Boolean).sort(tagOrder);
      const keys = [s.key, ...((s.stops || []).map((sid) => stopIndex[sid] && stopIndex[sid].key).filter(Boolean))];
      const sIds = stopIdsOf(s);
      const closedPlatforms = closedPlatformsOf(s);
      const live = liveDepartures(sIds.filter((id) => !closedPlatforms.has(id)), 3);
      const sched = nextDepartures(keys, 3, undefined, undefined, closedPlatforms);
      const list = (live && live.length) ? live : (sched && sched.length) ? sched : [];

      const bayMatch = s.name.match(/\bBay\s+([A-Z0-9]+)\b/i);
      const bayBadge = bayMatch ? `<span class="bay-pill">Bay ${esc(bayMatch[1])}</span>` : "";
      const cleanName = s.name.replace(/\s*-\s*Bay\s+[A-Z0-9]+/i, "").trim();

      let depsHTML = "";
      // no bus stops at a closed stop, whatever the timetable or the live feed lists for it
      // (a station counts as closed only when every platform is; one closed platform drops out above)
      if (stopState(s) === "closed") {
        depsHTML = `<div class="sc-closed-note">Stop temporarily closed — check alerts before boarding.</div>`;
      } else if (list.length) {
        depsHTML = `<div class="nearby-deps">${list.map((d) => {
          const to = d.live ? d.toName : d.toName || placeName(d.to);
          const dot = d.live ? `<span class="sc-live" aria-hidden="true"></span>` : "";
          // a trip the agency has cancelled, by its live feed or by a notice, gets no countdown
          const secsDay = d.secsOfDay != null ? d.secsOfDay : d.atMs ? Math.round(pacificAt(new Date(d.atMs)).wallSecs / 60) * 60 : null;
          const cancelled = !!d.cancelled || (!d.live && !!cancelledAt(d.r, s.name, secsDay, d.atMs));
          const tText = cancelled ? "Cancelled" : d.t < 60 ? "Due now" : `${minsUntil(d.t)} min`;
          return `<div class="nearby-dep-row press" data-route="${esc(d.r.id)}" role="button" tabindex="0" aria-label="${esc(routeTitle(d.r))}${to ? ` to ${esc(to)}` : ""}, ${esc(tText)}" title="Highlight route ${esc(shortLabel(d.r))}">
            ${badgeHTML(d.r)}
            <span class="nearby-headsign">${esc(to)}</span>
            <span class="nearby-time${d.live && !cancelled ? " live" : ""}">${cancelled ? "" : dot}${esc(tText)}</span>
          </div>`;
        }).join("")}</div>`;
      } else {
        depsHTML = `<div class="sc-badges">${rs.slice(0, 6).map((r) => `<span class="press" data-route="${esc(r.id)}" style="cursor:pointer" role="button" tabindex="0" aria-label="Show ${esc(routeTitle(r))} on the map" title="Highlight ${esc(shortLabel(r))}">${badgeHTML(r)}</span>`).join("")}</div>`;
      }

      return `<div class="nearby-card">
        <div class="nearby-card-head">
          <span class="nearby-stop-name press" data-stop="${esc(s.id)}" role="button" tabindex="0" aria-label="${esc(cleanName)}${bayBadge ? ` Bay ${esc(bayMatch[1])}` : ""} — show departures" title="Highlight stop on map">${esc(cleanName)}${bayBadge}</span>
          <span class="nearby-dist">${poiIconSVG("walk", 13)} ${walkMin} min · ${m} m</span>
        </div>
        ${depsHTML}
      </div>`;
    }).join("");

    const ae = quiet && body().contains(document.activeElement) ? document.activeElement : null;
    const focusSel = ae?.dataset?.stop ? `[data-stop="${CSS.escape(ae.dataset.stop)}"]`
      : ae?.dataset?.route ? `[data-route="${CSS.escape(ae.dataset.route)}"]` : null;
    setPanelShell("nearby", "Departures near you", () => { closeAllToHome(); openSheet("peek"); });
    const html = `<div class="hero">
        <span class="stop-glyph big" aria-hidden="true"></span>
        <div><h2>Departures near you</h2><p>Closest transit stops</p></div>
      </div>
      <div class="nearby-list">${cards}</div>
      <p class="foot">Live countdowns update automatically from agency tracking when available.</p>`;

    setView(html);
    if (focusSel) body().querySelector(focusSel)?.focus({ preventScroll: true });
    for (const el of body().querySelectorAll("[data-stop]")) {
      el.addEventListener("click", () => selectStop(el.dataset.stop));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); } });
      previewStopOnHover(el);
    }
    for (const el of body().querySelectorAll("[data-route]")) {
      el.addEventListener("click", () => selectRoute(el.dataset.route));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); } });
      previewOnHover(el);
    }
  }

  function setupLiveHud() {
    const hud = $("#liveHud"), wrap = $("#liveHudWrap") || hud, pop = $("#liveHudPop"), toggle = $("#hudLiveToggle");
    if (!hud || !pop) return;
    hud.addEventListener("click", () => {
      pop.hidden = !pop.hidden;
      hud.setAttribute("aria-expanded", String(!pop.hidden));
      updateLiveHudStats();
    });
    if (toggle) {
      toggle.checked = enabled.has("live");
      toggle.addEventListener("change", () => {
        if (toggle.checked) enabled.add("live"); else enabled.delete("live");
        store.set("layers4", [...enabled]);
        applyLayerToggles();
        updateLiveHud();
      });
    }
    document.addEventListener("click", (e) => {
      if (!wrap.contains(e.target)) {
        pop.hidden = true;
        hud.setAttribute("aria-expanded", "false");
      }
    });
    // Escape closes the panel and gives focus back to the button that opened it
    wrap.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || pop.hidden) return;
      pop.hidden = true;
      hud.setAttribute("aria-expanded", "false");
      e.preventDefault();
      e.stopPropagation();
      hud.focus();
    });
  }

  function updateLiveHudStats() {
    let onTime = 0, delayed = 0, late = 0;
    if (live && live.status) {
      const cutoff = Date.now() - 10 * 60000;
      for (const [key, st] of live.status) {
        if (st.got < cutoff) { live.status.delete(key); continue; } // a vehicle that stopped reporting
        if (st.dev != null && st.predicted) {
          if (st.dev < 180) onTime++;
          else if (st.dev < 420) delayed++;
          else late++;
        }
      }
    }
    const statOn = $("#statOnTime"), statDl = $("#statDelayed"), statLt = $("#statLate");
    if (statOn) statOn.textContent = onTime ? `${onTime} on schedule (< 3 min)` : "Fleet active (< 3 min)";
    if (statDl) statDl.textContent = delayed ? `${delayed} delayed (3–7 min)` : "0 delayed (3–7 min)";
    if (statLt) statLt.textContent = late ? `${late} late (> 7 min)` : "0 major delay (> 7 min)";
  }

  function updateLiveHud() {
    const txt = $("#liveHudText");
    if (!txt) return;
    if (!enabled.has("live")) {
      txt.textContent = "Vehicles off";
      $("#liveHud")?.classList.add("off");
      $("#liveHud")?.classList.remove("est");
      return;
    }
    $("#liveHud")?.classList.remove("off");
    const mode = vehMode();
    const liveCount = live.liveCount || 0;
    const estCount = live.estCount || 0;
    const count = live.count || 0;
    $("#liveHud")?.classList.toggle("est", mode === "est" || (liveCount === 0 && estCount > 0));

    if (mode === "est" || (liveCount === 0 && estCount > 0)) {
      txt.textContent = count ? `${count} on timetable` : "Vehicles from timetable";
    } else if (liveCount > 0 && estCount > 0) {
      txt.textContent = `${liveCount} live · ${estCount} estimated`;
    } else if (liveCount > 0) {
      txt.textContent = `${nWord(liveCount, "vehicle")} live`;
    } else {
      txt.textContent = "Live vehicles";
    }
    updateLiveHudStats();
  }

  let locateMode = "idle"; // "idle" | "follow" | "compass"
  let watchId = null;
  let userCoords = null;
  let userMarker = null;
  let currentHeading = null;
  let coneAngle = null; // the cone's rotation as last set, not wrapped to 0-360
  let orientationListening = false;

  // The location dot stays upright on screen, so its cone turns by the heading less the map's
  // bearing. The angle carries on from the last one by the shorter way (359 to 1 is +2, not -358),
  // or the CSS transition would swing the cone round the whole circle.
  function pointCone() {
    if (!userMarker || currentHeading == null) return;
    const el = userMarker.getElement();
    el.classList.add("has-heading");
    const target = currentHeading - map.getBearing();
    coneAngle = coneAngle == null ? target : coneAngle + ((((target - coneAngle) % 360) + 540) % 360 - 180);
    el.querySelector(".user-heading-cone").style.transform = `rotate(${coneAngle}deg)`;
  }

  // Compass mode writes the bearing to the transform itself. Every public camera call, setBearing
  // included, begins with map.stop(): that ends the pan following the position, a zoom or a flight,
  // and resets the gesture under the user's fingers, many times a second (Dec 23: the map stayed put
  // as the position moved, and could not be pinched or dragged). Written here, the bearing rides
  // along with whatever else is moving the map. No movestart is sent, as the user hasn't moved it,
  // so hover cards and lit routes stay. map.transform is internal to MapLibre (web/page.html pins
  // the version); tools/test_compass_follow.js fails if an upgrade takes this away.
  function turnMap() {
    map.transform.bearing = currentHeading;
    map.fire("move"); // markers, popups and tiles follow at once
    if (!map.isMoving()) map.fire("moveend"); // labels and layout settle, unless something is still moving the map
  }

  function updateHeadingCone(heading) {
    if (heading == null || isNaN(heading)) return;
    currentHeading = heading;
    if (locateMode === "compass" && map) turnMap();
    pointCone();
  }

  // Only a compass-referenced reading is a heading: Safari's webkitCompassHeading, or an alpha
  // marked absolute. A plain alpha counts from wherever the phone happened to start.
  function handleOrientation(e) {
    if (e.webkitCompassHeading != null) updateHeadingCone(e.webkitCompassHeading);
    else if (e.absolute && e.alpha != null) updateHeadingCone((360 - e.alpha) % 360);
  }

  function startOrientation() {
    if (orientationListening) return;
    orientationListening = true;
    // Chromium sends the compass-referenced alpha only on the "absolute" event; Safari has no such
    // event and adds webkitCompassHeading to the plain one
    const listen = () => {
      window.addEventListener("deviceorientationabsolute", handleOrientation, true);
      window.addEventListener("deviceorientation", handleOrientation, true);
    };
    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      // iOS asks only from a tap: a refusal (or a call outside one) leaves the next tap free to ask again.
      // true asks for the magnetometer too: without it Chromium never sends the absolute event
      DeviceOrientationEvent.requestPermission(true).then((res) => {
        if (res === "granted" && orientationListening) listen();
        else orientationListening = false;
      }).catch(() => { orientationListening = false; });
    } else {
      listen();
    }
  }

  // stop the GPS watch and the compass listeners (idle UI must mean idle hardware: battery)
  function stopLocating() {
    if (watchId != null) { try { navigator.geolocation.clearWatch(watchId); } catch (e) { /* ignore */ } watchId = null; }
    window.removeEventListener("deviceorientation", handleOrientation, true);
    window.removeEventListener("deviceorientationabsolute", handleOrientation, true);
    orientationListening = false;
    userCoords = null;
    currentHeading = null;
    coneAngle = null;
    if (userMarker) { userMarker.remove(); userMarker = null; }
  }

  function updateUserPosition(pos, isInitial = false) {
    const { longitude: lng, latitude: lat, heading } = pos.coords;
    userCoords = { lng, lat };
    if (heading != null && !isNaN(heading)) updateHeadingCone(heading);

    if (!userMarker) {
      const el = document.createElement("div");
      el.className = "user-marker";
      el.innerHTML = '<div class="user-heading-cone"></div><div class="user-marker-pulse"></div><div class="user-marker-dot"></div>';
      userMarker = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map);
      pointCone(); // the compass may have answered before the first fix
    } else {
      userMarker.setLngLat([lng, lat]);
    }

    if (locateMode === "follow" || locateMode === "compass") {
      if (map) {
        if (isInitial) {
          map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 15.5), duration: 900, essential: true });
        } else {
          map.easeTo({ center: [lng, lat], duration: 500, essential: true });
        }
      }
    }

    if (isInitial && panelView !== "nearby") {
      showNearbyDepartures(lng, lat);
    }
  }

  function setupLocate() {
    const btn = $("#locateBtn");
    if (!btn) return;
    if (!navigator.geolocation) {
      btn.style.display = "none";
      return;
    }

    btn.addEventListener("click", () => {
      if (locateMode === "idle") {
        locateMode = "follow";
        btn.classList.add("locating");
        btn.classList.add("active");
        btn.classList.remove("compass");
        btn.setAttribute("aria-pressed", "true");
        btn.setAttribute("aria-label", "Location: following. Tap for compass heading");
        btn.title = "Location: following";

        startOrientation();

        if (watchId == null) {
          watchId = navigator.geolocation.watchPosition(
            (pos) => {
              btn.classList.remove("locating");
              // no marker yet means this is the watch's first fix (only updateUserPosition creates it,
              // stopLocating removes it); userCoords may already be set by a saved trip or the planner
              updateUserPosition(pos, !userMarker);
            },
            (err) => {
              btn.classList.remove("locating", "active", "compass");
              btn.setAttribute("aria-pressed", "false");
              btn.setAttribute("aria-label", "Find my location");
              btn.title = "Find my location";
              locateMode = "idle";
              stopLocating();
              const msg = err.code === 1 ? "Location permission denied" : "Could not determine location";
              showToast(msg);
            },
            { enableHighAccuracy: true, maximumAge: 4000, timeout: 12000 }
          );
        } else if (userCoords && map) {
          btn.classList.remove("locating");
          map.flyTo({ center: [userCoords.lng, userCoords.lat], zoom: Math.max(map.getZoom(), 15.5), duration: 800, essential: true });
          showNearbyDepartures(userCoords.lng, userCoords.lat);
        }
      } else if (locateMode === "follow") {
        locateMode = "compass";
        btn.classList.add("compass");
        btn.setAttribute("aria-label", "Location: compass lock. Tap to stop tracking");
        btn.title = "Location: compass lock";
        startOrientation();
        if (currentHeading != null && map) {
          turnMap();
        }
      } else if (locateMode === "compass") {
        locateMode = "idle";
        stopLocating();
        btn.classList.remove("active", "compass", "locating");
        btn.setAttribute("aria-pressed", "false");
        btn.setAttribute("aria-label", "Find my location");
        btn.title = "Find my location";
        if (map && map.getBearing() !== 0) {
          map.rotateTo(0, { duration: 400 });
        }
      }
    });
  }

  function setupChrome() {
    setupGlass();
    setupSheet();
    $("#back")?.addEventListener("click", () => { if (onTaskBack) onTaskBack(); });
    $("#taskHomeBtn")?.addEventListener("click", closeAllToHome);
    for (const btn of document.querySelectorAll("#panelToolsBar [data-tool]")) {
      btn.addEventListener("click", () => {
        const t = btn.dataset.tool;
        // Clear the previous link so reloading won't reopen that page.
        if (location.hash) setHash("", false);
        if (t === "layers") { showLayers(); openSheet("half"); }
        else if (t === "alerts") { showAlerts(); openSheet("half"); }
        else if (t === "legend") { showLegendGuide(); openSheet("half"); }
        else if (t === "about") { showAbout(); openSheet("half"); }
      });
    }
    $("#zoomIn").addEventListener("click", () => map && map.zoomIn({ duration: 350 }));
    $("#zoomOut").addEventListener("click", () => map && map.zoomOut({ duration: 350 }));
    setupLocate();
    setupLiveHud();
    setupTripPlanner();
    const tb = $("#themeBtn");
    const label = () => {
      const t = document.documentElement.getAttribute("data-theme") || "";
      tb.setAttribute("aria-label", t ? `Appearance: ${t}. Change appearance` : "Appearance: automatic. Change appearance");
      tb.title = t ? `Appearance: ${t}` : "Appearance: automatic";
    };
    const saved = store.get("theme", "");
    if (saved && !document.documentElement.getAttribute("data-theme")) document.documentElement.setAttribute("data-theme", saved);
    label();
    tb.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "";
      let next;
      if (!cur) {
        next = mq.matches ? "light" : "dark";
      } else if (cur === (mq.matches ? "light" : "dark")) {
        next = mq.matches ? "dark" : "light";
      } else {
        next = "";
      }
      if (next) document.documentElement.setAttribute("data-theme", next); else document.documentElement.removeAttribute("data-theme");
      store.set("theme", next);
      label();
    });
    mq.addEventListener("change", () => { label(); applyTheme(); });
    new MutationObserver(() => { label(); applyTheme(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("hashchange", applyHash);
    window.addEventListener("popstate", () => { if (appPushes > 0) appPushes--; applyHash(true); });
    let warmPromise = null;
    // What a visit leaves behind for the next one without a network (the service worker serves it):
    // - the data, as one complete set named by window.ATLAS_DATA (build_site.py). The set is
    //   written whole and only then replaces the previous one, so an offline visit never mixes
    //   one release's network with another's timetable or stops.
    // - the base map (tiles/base.txt, about 13 MB over the wire, zooms 0-12 for the whole region)
    //   and the label glyphs. A normal visit draws OpenFreeMap's live tiles and never opened the
    //   bundled base map, so without this an offline reload had transit lines on a blank page.
    //   Skipped when the browser asks to save data.
    // - the street-level detail blocks of the places looked at closely, newest first, up to
    //   OFFLINE_DETAIL_MB (rememberDetail below). Elsewhere the base map stands in, enlarged.
    const DATA_PREFIX = "seattle-transit-data-";
    const OFFLINE_DATA_URLS = ["data/routes.json", "data/network.json", "data/stops.json", "data/areas.json?v=20261106_sdot",
      "data/bikes.json", "data/water.json", "data/schedule.json", "tiles/manifest.json"];
    const OFFLINE_DETAIL_MB = 24;
    const saveData = () => Boolean(navigator.connection && navigator.connection.saveData);
    async function saveDataSet() {
      const ver = window.ATLAS_DATA || (META && META.built) || "dev";
      const name = DATA_PREFIX + ver;
      const c = await caches.open(name);
      if (!(await c.match("offline-set-complete"))) {
        for (const u of OFFLINE_DATA_URLS) {
          if (await c.match(u)) continue;
          const r = await fetch(u, { cache: "force-cache" }); // mostly from the HTTP cache this visit filled
          if (!r.ok) throw new Error(`${u}: ${r.status}`);
          await c.put(u, r);
        }
        await c.put("offline-set-complete", new Response(ver));
      }
      // only once the new set is whole: the older sets (and the pre-Dec 2026 "-v1" cache) go
      for (const k of await caches.keys()) if (k.startsWith(DATA_PREFIX) && k !== name) await caches.delete(k);
    }
    async function saveTiles(names) {
      if (!MANIFEST) return;
      const tc = await caches.open(TILE_CACHE);
      const want = new Set(names.filter((n) => MANIFEST.archives[n]).map(archiveURL));
      for (const u of [...want, "fonts/glyphs.json"]) {
        if (await tc.match(u)) continue;
        // a service worker that controls the page keeps what it fetches, but says nothing when that
        // fails: the page looks, and keeps it itself when it isn't there
        const r = await fetch(u);
        if (!r.ok) continue;
        const file = await r.arrayBuffer(), type = r.headers.get("Content-Type") || "text/plain";
        if (!(await tc.match(u))) await tc.put(u, new Response(file, { headers: { "Content-Type": type } }));
      }
      // drop archives of another tile build, and detail blocks no longer remembered
      // (asked again for each one: a place remembered while this ran was saved, then thrown away here)
      const kept = (rel) => detailList().some((n) => archiveURL(n) === rel);
      for (const req of await tc.keys()) {
        const u = new URL(req.url), path = u.pathname.replace(/^.*\/tiles\//, "");
        if (!/\.txt$/.test(path)) continue;
        const name = path.replace(/\.txt$/, ""), rel = archiveURL(name);
        const stale = u.searchParams.get("v") !== (MANIFEST.version || null);
        if (stale || (name !== "base" && !want.has(rel) && !kept(rel))) await tc.delete(req);
      }
    }
    // the detail blocks of the places looked at closely, newest first, as many as fit OFFLINE_DETAIL_MB
    const detailList = () => { try { return JSON.parse(localStorage.getItem("offlineDetail") || "[]"); } catch { return []; } };
    let detailTimer = 0;
    function rememberDetail() {
      clearTimeout(detailTimer);
      detailTimer = setTimeout(() => {
        const B = MANIFEST && MANIFEST.blocks;
        if (!B || !map || map.getZoom() < B.fromZoom - 0.5 || saveData() || !navigator.onLine) return;
        const b = map.getBounds(), n = 1 << 14;
        const tx = (lon) => Math.floor((lon + 180) / 360 * n);
        const ty = (lat) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
        const seen = [];
        for (let bx = tx(b.getWest()) >> B.shift; bx <= tx(b.getEast()) >> B.shift; bx++)
          for (let by = ty(b.getNorth()) >> B.shift; by <= ty(b.getSouth()) >> B.shift; by++) {
            const name = `d-${bx}-${by}`;
            if (MANIFEST.archives[name]) seen.push(name);
          }
        if (!seen.length || seen.length > 6) return; // a close look, not a sweep across the region
        let list = [...seen, ...detailList().filter((x) => !seen.includes(x))], mb = 0;
        list = list.filter((x) => (mb += (MANIFEST.archives[x] ? MANIFEST.archives[x].bytes : 0) / 1e6) <= OFFLINE_DETAIL_MB || x === list[0]);
        try { localStorage.setItem("offlineDetail", JSON.stringify(list)); } catch { /* private mode */ }
        if ("caches" in window) saveTiles(seen).catch((e) => { window.__offlineSaveError = String(e && e.message || e); });
      }, 4000);
    }
    window.__offlineRemember = rememberDetail;
    window.warmOfflineCache = async function warmOfflineCache() {
      if (!("caches" in window) || !navigator.onLine) return;
      if (warmPromise) return warmPromise;
      warmPromise = (async () => {
        const done = { data: false, tiles: false };
        try { await saveDataSet(); done.data = true; } catch (e) { /* storage full or a file missing: the previous set stays */ }
        try { await saveTiles(saveData() ? [] : ["base"]); done.tiles = true; } catch (e) { /* storage full */ }
        return done;
      })().finally(() => { warmPromise = null; });
      return warmPromise;
    };
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.addEventListener("controllerchange", () => { if (typeof warmOfflineCache === "function") warmOfflineCache(); });
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
          if (typeof warmOfflineCache === "function") warmOfflineCache();
        }).catch(() => {});
      });
    }
    theme = themeName();
    document.documentElement.setAttribute("data-dark", theme === "dark" ? "1" : "0");
  }

  // Start-up failures each get their own message: a browser with WebGL turned off (Zen and
  // some privacy setups do this) used to be told "the map data didn't load".
  class StartupError extends Error { constructor(kind, msg) { super(msg); this.kind = kind; } }
  function webglAvailable() {
    try {
      const c = document.createElement("canvas");
      return !!(c.getContext("webgl2") || c.getContext("webgl"));
    } catch (e) { return false; }
  }
  const STARTUP_MESSAGES = {
    webgl: "This map needs WebGL, which this browser has turned off. Turn on hardware acceleration in the browser's settings and restart it. In Firefox-based browsers like Zen, about:support (Graphics, WebGL) says why; setting webgl.force-enabled to true in about:config and restarting usually fixes it.",
    maplibre: "The map library didn't load. A content blocker or network filter may be blocking it. Allow cdnjs.cloudflare.com or cdn.jsdelivr.net, then reload.",
    data: "The map data didn't load. Check your connection and reload the page to try again.",
    other: "Something went wrong while starting the map. Reload the page to try again.",
  };
  function showStartupError(err) {
    console.error(err);
    const l = $("#loading");
    l.hidden = false;
    l.classList.remove("done");
    l.classList.add("failed");
    const kind = err && err.kind ? err.kind : /webgl/i.test(String(err && err.message)) ? "webgl" : "other";
    const pill = l.querySelector(".pill");
    pill.setAttribute("role", "alert");
    pill.textContent = STARTUP_MESSAGES[kind] || STARTUP_MESSAGES.other;
    l.dataset.error = kind;
  }
  setupChrome();
  if (typeof maplibregl === "undefined") showStartupError(new StartupError("maplibre", "maplibregl is not defined"));
  else if (!webglAvailable()) showStartupError(new StartupError("webgl", "WebGL is unavailable"));
  else boot().catch(showStartupError);
})();
