// Reads what the agencies send: vehicle positions and notices (GTFS-realtime, a compact binary format) and OneBusAway's JSON.
// Pure functions: bytes or JSON in, plain objects out.
const plain = (x) => String(x || '').replace(/^\d+_/, '');
const OCC = { EMPTY: 0, MANY_SEATS_AVAILABLE: 1, FEW_SEATS_AVAILABLE: 2, STANDING_ROOM_ONLY: 3, CRUSHED_STANDING_ROOM_ONLY: 4, FULL: 5, NOT_ACCEPTING_PASSENGERS: 6 };
/** How full, 0 to 6, or null. "No data" and "can't board" tell a rider nothing. */
export const full = (x) => { if (x == null || x === '') return null; const n = typeof x === 'number' ? x : OCC[String(x).toUpperCase()]; return n >= 0 && n <= 6 ? n : null; };
/** The number painted on a bus. Other ids (a train's internal key, a block number, a stand-in) are never shown. */
export const busNumber = (id) => (/^\d{1,5}$/.test(id || '') ? String(id) : '');
/** OneBusAway names a vehicle for a trip even with no bus on it: such a name isn't a bus. */
export const standIn = (id, tracked) => !!id && (/schedBasedVehicle$/i.test(id) || (!busNumber(id) && !tracked));
const compass = (o) => (o != null && Number.isFinite(o) ? ((90 - o) % 360 + 360) % 360 : null);     // OneBusAway counts from east, against the clock

function reader(u8) {
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), text = new TextDecoder(); let p = 0;
  const int = () => { let x = 0, m = 1, b, n = 0; do { if (p >= u8.length || n++ >= 10) throw new Error('cut off'); b = u8[p++]; x += (b & 127) * m; m *= 128; } while (b & 128); return x; };
  const skip = (w) => { if (w === 0) int(); else if (w === 1) p += 8; else if (w === 2) { const n = int(); p += n; } else if (w === 5) p += 4; else throw new Error('not this format'); if (p > u8.length) throw new Error('cut off'); };
  const body = (end, on) => { while (p < end) { const tag = int(), f = Math.floor(tag / 8), w = tag & 7, before = p; const read = on[f]; if (!read) { skip(w); continue; } const v = read(w); if (v === undefined && p === before) skip(w); } };
  return { int: (w) => (w === 0 ? int() : undefined), str: (w) => { if (w !== 2) return undefined; const n = int(), t = text.decode(u8.subarray(p, p + n)); p += n; return t; }, float: (w) => { if (w !== 5) return undefined; const x = view.getFloat32(p, true); p += 4; return x; },
    msg: (w, on) => { if (w !== 2) return undefined; const n = int(), end = p + n; if (end > u8.length) throw new Error('cut off'); body(end, on); p = end; return true; }, all: (on) => body(u8.length, on) };
}
const into = (o, k, f) => (w) => { const v = f(w); if (v !== undefined) o[k] = v; return v; };

/** [{id, label, route, trip, lat, lon, bearing, time (s), stop, full}] */
export function vehicles(u8) {
  const r = reader(u8), out = [];
  r.all({ 2: (w) => { const v = {}; const ok = r.msg(w, { 4: (w2) => r.msg(w2, {
    1: (w3) => r.msg(w3, { 1: into(v, 'trip', r.str), 5: into(v, 'route', r.str) }), 2: (w3) => r.msg(w3, { 1: into(v, 'lat', r.float), 2: into(v, 'lon', r.float), 3: into(v, 'bearing', r.float) }),
    5: into(v, 'time', r.int), 7: into(v, 'stop', r.str), 8: (w3) => r.msg(w3, { 1: into(v, 'id', r.str), 2: into(v, 'label', r.str) }), 9: into(v, 'full', r.int) }) }); if (v.lat && v.lon) out.push({ ...v, full: full(v.full), bearing: v.bearing > 0 ? v.bearing : null }); return ok; } });
  return out;                                                                             // a bearing of exactly 0 is how many feeds say "unknown"
}
/** [{id, title, text, url, effect, periods: [[from, to]], about: [{agency, route, stop, trip, dir}]}] */
export function notices(u8) {
  const r = reader(u8), out = [];
  const words = (o, k) => (w) => r.msg(w, { 1: (w2) => { let t = '', lang = ''; const ok = r.msg(w2, { 1: (w3) => { const v = r.str(w3); if (v !== undefined) t = v; return v; }, 2: (w3) => { const v = r.str(w3); if (v !== undefined) lang = v; return v; } }); if (t && (!o[k] || /^en/i.test(lang))) o[k] = t; return ok; } });
  r.all({ 2: (w) => { const a = { periods: [], about: [] }; const ok = r.msg(w, { 1: into(a, 'id', r.str), 5: (w2) => { a.is = true; return r.msg(w2, {
    1: (w3) => { const q = {}, k = r.msg(w3, { 1: into(q, 's', r.int), 2: into(q, 'e', r.int) }); a.periods.push([q.s || 0, q.e || 0]); return k; },
    5: (w3) => { const e = {}, k = r.msg(w3, { 1: into(e, 'agency', r.str), 2: into(e, 'route', r.str), 5: into(e, 'stop', r.str), 6: into(e, 'dir', r.int), 4: (w4) => { e.onTrip = true; return r.msg(w4, { 1: into(e, 'trip', r.str), 5: into(e, 'tripRoute', r.str), 6: into(e, 'dir', r.int) }); } }); a.about.push(e); return k; },
    7: into(a, 'effect', r.int), 8: words(a, 'url'), 10: words(a, 'title'), 11: words(a, 'text') }); } }); if (a.is) out.push(a); return ok; } });
  return out;
}
/** OneBusAway's status of an agency's vehicles: [{id, trip, late (s) or null, heading, stop, full, people, seats, time (ms), and where it is}] */
export function status(json) {
  if (json?.code !== 200 || !Array.isArray(json.data?.list)) return null; const trips = new Map((json.data.references?.trips || []).map((t) => [t.id, t]));
  return json.data.list.filter((x) => x?.tripStatus && !standIn(plain(x.vehicleId), x.location || x.tripStatus.lastKnownLocation)).map((x) => { const s = x.tripStatus, at = x.location || s.position, t = trips.get(x.tripId);
    return { id: plain(x.vehicleId), trip: plain(s.activeTripId || x.tripId), late: s.predicted ? s.scheduleDeviation : null, heading: compass(s.orientation), stop: s.nextStop || s.closestStop || '', full: full(s.occupancyStatus ?? x.occupancyStatus), people: s.occupancyCount > 0 ? s.occupancyCount : null, seats: s.occupancyCapacity > 0 ? s.occupancyCapacity : null, time: x.lastUpdateTime || 0, route: plain(t?.routeId), to: t?.tripHeadsign || '', lat: Number(at?.lat), lon: Number(at?.lon) }; });
}
/** What an agency expects at one stop: [{route, planned, at, live, vehicle, cancelled, full, to}] */
export function arrivals(json) {
  const list = json?.code === 200 && json.data?.entry?.arrivalsAndDepartures; if (!Array.isArray(list)) return null;
  return list.filter((x) => x.scheduledDepartureTime > 0).map((x) => { const id = plain(x.vehicleId), t = x.tripStatus || {}, nobody = standIn(id, t.lastKnownLocation || t.lastLocationUpdateTime > 0), moved = x.predicted && x.predictedDepartureTime > 0 && !(nobody && (/schedBased/i.test(id) || x.predictedDepartureTime === x.scheduledDepartureTime));
    return { route: x.routeId, planned: x.scheduledDepartureTime, at: moved ? x.predictedDepartureTime : x.scheduledDepartureTime, live: !!moved, vehicle: nobody ? '' : id, cancelled: /^CANCEL/i.test(x.status || ''), full: full(x.occupancyStatus ?? x.predictedOccupancy), ends: x.departureEnabled === false, on: !t.activeTripId || !x.tripId ? null : t.activeTripId === x.tripId, to: x.tripHeadsign || '' }; });
}
