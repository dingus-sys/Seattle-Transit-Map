// What an agency's notice really takes away: a trip, a stop, a detour, part of a line, or all of it. The rules come from today's
// site unchanged, because each was learned from a real notice that was once shown wrongly (tests/notices.test.mjs).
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
const EFFECT = { NO_SERVICE: 1, REDUCED: 2, DELAYS: 3, DETOUR: 4, MODIFIED: 6, STOP_MOVED: 9 };
export function alertLevel(text, effect, scope) {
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
function lostStops(title, desc, ents) {
  const ids = (t) => [...String(t || "").matchAll(/\bstops?\s*#?\s*(\d{3,})/gi)].map((m) => m[1]);
  const inTitle = new Set(ids(title));
  if (inTitle.size) return inTitle.size;
  const lost = String(desc || "").replace(/\b(?:get|board|exit)\b[^\n:]{0,60}\bat\s*:[\s\S]*?(?=\n\s*(?:affected|closed|skipped)\b[^\n:]*:|$)/gi, "\n");
  const named = new Set(ids(lost));
  const fed = new Set((ents || []).filter((e) => e.stop).map((e) => String(e.stop).replace(/^\d+_/, "")));
  return Math.max(named.size, fed.size);
}
const FACILITY = [
  [/\belevators?\b/i, "Elevator out", "Elevator notice"], [/\bescalators?\b/i, "Escalator out", "Escalator notice"],
  [/\b(parking|park(?:ed)? cars?|garages?)\b/i, "Parking", "Parking"], [/\b(bike|bicycle) (cages?|lockers?|parking|racks?)\b/i, "Bike parking", "Bike parking"],
  [/\b(restrooms?|ticket (vending )?machines?|pedestrian bridge)\b/i, "Station notice", "Station notice"],
];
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
export function alertScope(ents, effect, title, desc) {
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

/** An agency's notices as the page needs them. find: {line(agency, route), stop(agency, stop)} -> our numbers. Only those that hold now or within the hour. */
export function sort(list, agency, find, now) {
  const s = now / 1000, out = [];
  for (const a of list) {
    if (a.periods.length && !a.periods.some(([from, to]) => (!from || from <= s + 3600) && (!to || to >= s))) continue;
    const ents = a.about.map((e) => ({ agency: e.agency, route: e.route || e.tripRoute, stop: e.stop, dir: e.dir == null ? undefined : e.dir + 1, trip: e.onTrip, tripId: e.trip })), of = (e) => (e.agency && e.agency !== '0' ? e.agency : agency);
    let title = (a.title || '').trim(), text = (a.text || '').trim(); const nl = title.indexOf('\n'); if (nl > 0) { text = (title.slice(nl + 1).trim() + (text ? '\n\n' + text : '')).trim(); title = title.slice(0, nl).trim(); } if (!title) continue;          // some agencies put the whole notice in its title
    const scope = alertScope(ents, a.effect || 0, title, text), lines = new Set(), stops = new Set(); for (const e of ents) { if (e.route) { const l = find.line(of(e), e.route); if (l != null) lines.add(l); } if (e.stop) { const x = find.stop(of(e), e.stop); if (x != null) stops.add(x); } }
    if (!stops.size && /^(moved|stops)$/.test(scope.kind)) for (const [, code] of title.matchAll(/\bstop #(\d{2,6})\b/gi)) { const x = find.stop(agency, code); if (x != null) stops.add(x); }          // King County names the stop only in the words
    out.push({ id: `${agency}:${a.id || title}`, kind: scope.kind, label: scope.label || 'Notice', level: alertLevel(title + ' ' + text, a.effect || 0, scope), title, text, url: /^https?:/i.test(a.url || '') ? a.url : '', until: Math.max(0, ...a.periods.map((q) => q[1] || 0)) * 1000, lines: [...lines], stops: [...stops], trips: scope.trips || [] });
  }
  const seen = new Map(); for (const n of out) { const k = n.title + '|' + n.lines, o = seen.get(k); if (o) o.stops = [...new Set([...o.stops, ...n.stops])]; else seen.set(k, n); }      // the same notice sent twice is one notice
  return [...seen.values()].sort((a, b) => b.level - a.level);
}
