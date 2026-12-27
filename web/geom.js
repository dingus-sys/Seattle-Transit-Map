/* King County Transit Map — line geometry engine.
 *
 * Turns the street network (site/data/network.json) into what the map draws for one view:
 * one continuous path per corridor with rounded corners and lanes kept through junctions,
 * the selected route on top, and the route-number tags. It is pure computation (no map, no
 * page), so the page runs it in a background worker and the map stays smooth while it works;
 * where workers aren't allowed the page runs the same code itself.
 *
 *   KCTMGeom.createEngine({ edges, lines, cat, gap }) -> { build(params) }
 *     edges  network.json edges: { c: [[lon, lat]...], l: [line index...] }
 *     lines  per line index: { cat, rank }
 *     cat    the corridor table (width, tier, priority, inner style per service type)
 *     gap    space between side-by-side corridors, in line units
 */
const KCTMGeom = (() => {
  "use strict";

  // Local flat coordinates in meters around Seattle (plenty accurate at city scale)
  const LAT0 = 47.61, LON0 = -122.33;
  const KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110574;
  // meters per pixel at zoom 0 (MapLibre's world is 512 pixels wide at zoom 0)
  const MPP0 = 78271.51696 * Math.cos(LAT0 * Math.PI / 180);
  const toM = (lon, lat) => [(lon - LON0) * KX, (lat - LAT0) * KY];
  const toLL = (p) => [Math.round((LON0 + p[0] / KX) * 1e6) / 1e6, Math.round((LAT0 + p[1] / KY) * 1e6) / 1e6];
  const VKEY = (cat) => (cat === "amtrak" ? "sounder" : cat); // Amtrak shares Sounder's tracks and line
  const SWIFT_CODE = { Orange: "OR", Blue: "BL", Green: "GN" };
  const swiftCode = (r) => SWIFT_CODE[String(r.label || r.short || "").replace(/^Swift\s+/i, "")] || "";
  const dkey = (r) => (r.cat === "link" ? (r.label === "1" ? "link1" : r.label === "T" ? "linkT" : "link2")
    : r.cat === "swift" && swiftCode(r) ? "swift" + swiftCode(r) : r.cat === "ferry" && r.agencyShort === "WSF" ? "wsf" : VKEY(r.cat));

  function simplify(pts, tol, keepLoop = false) {
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]], t2 = tol * tol;
    while (stack.length) {
      const [i, j] = stack.pop();
      const [x1, y1] = pts[i], [x2, y2] = pts[j];
      const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy;
      let maxd = -1, idx = -1;
      for (let m = i + 1; m < j; m++) {
        const [x, y] = pts[m];
        let t = L2 ? ((x - x1) * dx + (y - y1) * dy) / L2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = (x1 + t * dx - x) ** 2 + (y1 + t * dy - y) ** 2;
        if (d > maxd) { maxd = d; idx = m; }
      }
      if (maxd > t2) { keep[idx] = 1; stack.push([i, idx], [idx, j]); }
    }
    const out = pts.filter((_, i) => keep[i]);
    return keepLoop && out.length === 2 ? pts : out; // a loop still needs its turnaround
  }
  function cumLen(p) {
    const c = [0];
    for (let i = 1; i < p.length; i++) c.push(c[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
    return c;
  }
  function pointAt(p, c, d) {
    const L = c[c.length - 1];
    if (d <= 0) return p[0];
    if (d >= L) return p[p.length - 1];
    let i = 1;
    while (c[i] < d) i++;
    const t = (d - c[i - 1]) / ((c[i] - c[i - 1]) || 1);
    return [p[i - 1][0] + t * (p[i][0] - p[i - 1][0]), p[i - 1][1] + t * (p[i][1] - p[i - 1][1])];
  }
  function miters(p) {
    const n = p.length, segN = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) {
      const dx = p[i + 1][0] - p[i][0], dy = p[i + 1][1] - p[i][1], L = Math.hypot(dx, dy) || 1;
      segN.push([dy / L, -dx / L]); // right-hand normal
    }
    for (let i = 0; i < n; i++) {
      if (i === 0) { m[i] = segN[0]; continue; }
      if (i === n - 1) { m[i] = segN[n - 2]; continue; }
      const a = segN[i - 1], b = segN[i];
      let x = a[0] + b[0], y = a[1] + b[1];
      const L = Math.hypot(x, y);
      if (L < 1e-6) { m[i] = b; continue; }
      x /= L; y /= L;
      const sc = 1 / Math.max(x * b[0] + y * b[1], 0.55);
      m[i] = [x * sc, y * sc];
    }
    return m;
  }
  const unitVec = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1; return [dx / L, dy / L]; };

  // Continuous paths through a set of segments: at each junction the segments that line up best
  // are joined. One route (`through`) always carries on where it has just two segments at a
  // junction, however sharp the turn: it does pass through there.
  function chainsFor(edges, through = false) {
    const dirAt = (E, end) => {
      const p = E.pts, n = p.length, c = E.cum || (E.cum = cumLen(p)), L = c[n - 1];
      const look = Math.min(L * 0.5, 30);
      return end === "a" ? unitVec(p[0], pointAt(p, c, look)) : unitVec(p[n - 1], pointAt(p, c, L - look));
    };
    const at = new Map();
    for (const E of edges) {
      for (const end of ["a", "b"]) {
        if (!at.has(E[end])) at.set(E[end], []);
        at.get(E[end]).push({ E, end });
      }
    }
    const link = new Map();
    const key = (x) => `${x.E.k}${x.end}`;
    for (const list of at.values()) {
      if (list.length < 2) continue;
      const dirs = list.map((x) => dirAt(x.E, x.end));
      const cand = [];
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          if (list[i].E !== list[j].E) cand.push([dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1], i, j]);
        }
      }
      cand.sort((a, b) => a[0] - b[0]);
      const used = new Set();
      for (const [d, i, j] of cand) {
        if (used.has(i) || used.has(j)) continue;
        if (!(through && list.length === 2) && (d > 0.8 || (list.length > 2 && d > 0.3))) continue;
        used.add(i); used.add(j);
        link.set(key(list[i]), list[j]);
        link.set(key(list[j]), list[i]);
      }
    }
    const seen = new Set(), chains = [];
    const walk = (E, from) => {
      const steps = [];
      while (E && !seen.has(E.k)) {
        seen.add(E.k);
        const fwd = from === "a";
        steps.push({ E, fwd });
        const nxt = link.get(`${E.k}${fwd ? "b" : "a"}`);
        if (!nxt) break;
        E = nxt.E; from = nxt.end;
      }
      return steps;
    };
    for (const E of edges) for (const end of ["a", "b"]) if (!seen.has(E.k) && !link.has(`${E.k}${end}`)) chains.push(walk(E, end));
    for (const E of edges) if (!seen.has(E.k)) chains.push(walk(E, "a"));
    return chains.filter((c) => c.length);
  }

  // Sample a polyline (with cumulative lengths c) at sorted distances ds, in one pass.
  function sampleAt(p, c, ds) {
    const out = [];
    let i = 1;
    for (const d of ds) {
      while (i < p.length - 1 && c[i] < d) i++;
      const t = Math.max(0, Math.min(1, (d - c[i - 1]) / ((c[i] - c[i - 1]) || 1)));
      out.push([p[i - 1][0] + t * (p[i][0] - p[i - 1][0]), p[i - 1][1] + t * (p[i][1] - p[i - 1][1])]);
    }
    return out;
  }

  // Offsetting a tight bend can make a strand curl back across itself. Clip only
  // small, proper crossings; keep endpoints and genuine loops/long detours intact.
  function clipSmallLoops(points, limit) {
    const out = [], dist = [];
    for (const p of points) {
      if (out.length > 2) {
        const a = out[out.length - 1], vx = p[0] - a[0], vy = p[1] - a[1];
        for (let j = out.length - 3; j >= 0 && dist[dist.length - 1] - dist[j] <= limit; j--) {
          const b = out[j], c = out[j + 1], wx = c[0] - b[0], wy = c[1] - b[1];
          const den = vx * wy - vy * wx;
          if (Math.abs(den) < 1e-9) continue;
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const t = (dx * wy - dy * wx) / den, u = (dx * vy - dy * vx) / den;
          if (t <= 1e-6 || t >= 1 - 1e-6 || u <= 1e-6 || u >= 1 - 1e-6) continue;
          const q = [a[0] + t * vx, a[1] + t * vy];
          if (dist[dist.length - 1] - dist[j] + t * Math.hypot(vx, vy) > limit) continue;
          out.length = dist.length = j + 1;
          dist.push(dist[j] + Math.hypot(q[0] - b[0], q[1] - b[1])); out.push(q);
          break;
        }
      }
      const a = out[out.length - 1];
      dist.push(a ? dist[dist.length - 1] + Math.hypot(p[0] - a[0], p[1] - a[1]) : 0);
      out.push(p);
    }
    return out;
  }

  // One continuous path along `steps`, in the lane laneOf(Lo, step) = [center, half width, rigid]
  // (line units, before shifting) of each segment; `rigid` is the part of the centre's offset that
  // a tight corner doesn't squeeze (see below; a bike line's own half width beside a bundle). Corners are rounded to suit the bundle width; lane
  // changes are eased steps that may overlap, so a line crossing a busy street glides across
  // instead of jogging. With `fit`, where a corridor gets wider or narrower (routes joining or
  // leaving) the narrower piece starts right inside the wider one with no slant, so a thick line
  // splits cleanly into its routes. Calls emit(stepIndex, coords).
  // Drop the points a line runs straight on through (under ~0.7 degrees of turn, and within tol of
  // the chord) and points bunched closer than a fraction of a line width, keeping every point where
  // it bends, however gently.
  function thin(pts, tol, gap = 0) {
    if (pts.length < 3) return pts.slice();
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = out[out.length - 1], p = pts[i], b = pts[i + 1];
      const ax = p[0] - a[0], ay = p[1] - a[1], bx = b[0] - p[0], by = b[1] - p[1];
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      // closer to the last point kept than a fraction of a line width: a sampling wiggle, not a bend
      if (la < Math.max(gap, 0.6 * tol, 0.35)) continue;
      if (lb < 1e-6) { out.push(p); continue; }
      const sin = Math.abs(ax * by - ay * bx) / (la * lb), dot = ax * bx + ay * by;
      const cx = b[0] - a[0], cy = b[1] - a[1], L = Math.hypot(cx, cy) || 1;
      const dev = Math.abs(cx * (a[1] - p[1]) - (a[0] - p[0]) * cy) / L;
      if (dot > 0 && sin < 0.02 && dev < tol) continue;
      out.push(p);
    }
    out.push(pts[pts.length - 1]);
    return out;
  }
  // Curves are smoothed from the zoom where their corners can be seen. Further out a corner is under a
  // pixel or two, and the arcs would only make the view heavier (a third more to draw at zoom 13-15).
  const CURVE_Z = 15.75;
  let smooth = false; // set for each layout, from its zoom
  const CURVE_DEV = 5; // metres: how far a smoothed bend may pass inside its corner point
  // how much of a bend is a curve to smooth (1) rather than a corner to keep tight (0): under ~34
  // degrees a curve, over ~55 an intersection
  const gentleOf = (turn) => (!smooth ? 0 : turn <= 0.6 ? 1 : turn >= 0.95 ? 0 : (0.95 - turn) / 0.35);
  // A curved street or path is many short straight pieces, each a few degrees off the last, and
  // the arc drawPath gives a corner is sized for a bundle turning at an intersection: on a bend
  // that gentle it is tiny, so once zoomed in every point of a curve showed as a little corner.
  // Here each gentle bend becomes an arc taking up to half of each side (each side on its own, so
  // a short piece beside a long one doesn't leave a corner), never straying more than CURVE_DEV
  // inside its point; the pieces join into one smooth curve. Ends stay put. It runs on a street's
  // whole shape before anything is cut from it, so a bike line beside a band and the band itself
  // curve exactly alike.
  function curve(pts, S) {
    if (!smooth || pts.length < 3) return pts;
    const out = [pts[0]];
    for (let v = 1; v < pts.length - 1; v++) {
      const A = pts[v - 1], P = pts[v], B = pts[v + 1];
      const la = Math.hypot(P[0] - A[0], P[1] - A[1]), lb = Math.hypot(B[0] - P[0], B[1] - P[1]);
      if (la < 1e-6 || lb < 1e-6) { out.push(P); continue; }
      const dIn = [(P[0] - A[0]) / la, (P[1] - A[1]) / la], dOut = [(B[0] - P[0]) / lb, (B[1] - P[1]) / lb];
      const turn = Math.acos(Math.max(-1, Math.min(1, dIn[0] * dOut[0] + dIn[1] * dOut[1])));
      const g = gentleOf(turn);
      if (turn < 0.02 || g < 1) { out.push(P); continue; }
      const want = (4 * CURVE_DEV) / turn, tIn = Math.min(0.48 * la, want), tOut = Math.min(0.48 * lb, want);
      // an arc too small to see at this zoom (S: metres per line unit, a pixel or two) stays a point
      if (Math.max(tIn, tOut) < Math.max(0.3, 1.5 * S)) { out.push(P); continue; }
      const kk = (4 / 3) * Math.tan(turn / 4) / Math.tan(turn / 2);
      const p0 = [P[0] - dIn[0] * tIn, P[1] - dIn[1] * tIn], p3 = [P[0] + dOut[0] * tOut, P[1] + dOut[1] * tOut];
      const p1 = [p0[0] + dIn[0] * kk * tIn, p0[1] + dIn[1] * kk * tIn], p2 = [p3[0] - dOut[0] * kk * tOut, p3[1] - dOut[1] * kk * tOut];
      const N = Math.max(2, Math.min(12, Math.ceil(turn / 0.07), Math.ceil((tIn + tOut) / (1.5 * S)))); // every 4 degrees or so, never under a pixel or two apart
      for (let q = 0; q <= N; q++) {
        const s = q / N, m = 1 - s, a = m * m * m, b = 3 * m * m * s, c3 = 3 * m * s * s, d = s * s * s;
        out.push([a * p0[0] + b * p1[0] + c3 * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c3 * p2[1] + d * p3[1]]);
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  }
  function drawPath(laneOf, steps, lay, S, emit, water = false, fit = false, easeAt = null) {
    const pts = [], seg = [], joints = [];
    for (let k = 0; k < steps.length; k++) {
      const { E, fwd } = steps[k], Lo = lay[E.k];
      const hwk = (Lo.T / 2 + Math.abs(Lo.shift)) * S;
      let g = fwd ? Lo.simp : Lo.simp.slice().reverse();
      // Simplify to the scale of this corridor's corners before rounding them. A corner is an arc
      // that may use up to half of each neighbouring segment, and a street's outline keeps points
      // a metre or two apart around every intersection (a chamfer, a kerb): points that close to the
      // line can't show as a corner at the radius a corner here gets, but they leave the arc no room,
      // so it collapses into a sharp elbow. Ends stay put, so junctions and lanes still line up.
      // (A bike line's own geometry is already a smooth curve: keep every point of it.)
      if (g.length > 2 && !water && !Lo.keep) g = curve(simplify(g, Math.min(0.25 * (1.25 * hwk + 6), 12), E.a === E.b), S);
      if (k > 0) { joints.push(pts.length - 1); g = g.slice(1); }
      for (const q of g) pts.push(q);
      const [c, h, r = 0] = laneOf(Lo, steps[k]);
      seg.push({ o: (fwd ? 1 : -1) * (c + Lo.shift) * S, r: (fwd ? 1 : -1) * r * S, h: h * S, hw: hwk });
    }
    if (pts.length < 2) return;

    const line = [pts[0]], jointAt = [];
    let jk = 0;
    for (let v = 1; v < pts.length - 1; v++) {
      const P = pts[v], A = pts[v - 1], B = pts[v + 1];
      const isJ = joints[jk] === v;
      const dIn = unitVec(A, P), dOut = unitVec(P, B);
      const cos = dIn[0] * dOut[0] + dIn[1] * dOut[1];
      const hw = isJ ? Math.max(seg[jk].hw, seg[jk + 1].hw) : seg[jk].hw;
      // A corner is a circular arc. A bundle's inner strands run on arcs of radius (R - their
      // offset), so R has to stay clear of the bundle's half-width or those strands fold over
      // themselves and end in a sharp point. (A quadratic curve's tightest radius is only
      // t*cos(turn/2)/tan(turn/2), which collapses on sharp turns: a 120 degree turn got half of
      // what a 90 degree one did.) `want` is the radius a bundle this wide needs; where the
      // neighbouring points are too close for it, the arc takes what fits (up to ~half of each side).
      const turn = Math.acos(Math.max(-1, Math.min(1, cos))), half = Math.tan(turn / 2);
      const la = Math.hypot(P[0] - A[0], P[1] - A[1]), lb = Math.hypot(B[0] - P[0], B[1] - P[1]);
      const room = 0.48 * Math.min(la, lb);
      let t = Math.min((1.25 * hw + 6) * half, room); // how far back from the corner the arc starts
      // Keep near reversals close to the corner, with room for wide bundles when zoomed out.
      if (cos < -0.94) t = Math.min(t, Math.max(CURVE_DEV, 2 * S, hw) / Math.tan(turn / 4));
      // a gentle bend where two streets meet takes as much arc as fits, like one inside a street
      // (see curve(): this is the same rounding for the one point it can't see)
      let tIn = t, tOut = t;
      const gentle = isJ ? gentleOf(turn) : 0;
      if (gentle > 0) {
        const want = (4 * CURVE_DEV) / Math.max(turn, 1e-3);
        tIn = t + Math.max(0, Math.min(0.48 * la, want) - t) * gentle;
        tOut = t + Math.max(0, Math.min(0.48 * lb, want) - t) * gentle;
      }
      if (cos > 0.9995 || Math.max(tIn, tOut) < 0.4) {
        line.push(P);
        if (isJ) { jointAt.push(line.length - 1); jk++; }
        continue;
      }
      const kk = (4 / 3) * Math.tan(turn / 4) / half; // handles of a cubic that follows a circular arc, per metre of t
      const p0 = [P[0] - dIn[0] * tIn, P[1] - dIn[1] * tIn], p3 = [P[0] + dOut[0] * tOut, P[1] + dOut[1] * tOut];
      const p1 = [p0[0] + dIn[0] * kk * tIn, p0[1] + dIn[1] * kk * tIn], p2 = [p3[0] - dOut[0] * kk * tOut, p3[1] - dOut[1] * kk * tOut];
      const N = Math.max(3, Math.min(18, Math.ceil(turn * 18 / Math.PI))); // about every 10 degrees
      for (let q = 0; q <= N; q++) {
        const s = q / N, m = 1 - s, a = m * m * m, b = 3 * m * m * s, c3 = 3 * m * s * s, d = s * s * s;
        line.push([a * p0[0] + b * p1[0] + c3 * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c3 * p2[1] + d * p3[1]]);
        if (isJ && q === (N >> 1)) jointAt.push(line.length - 1);
      }
      if (isJ) jk++;
    }
    line.push(pts[pts.length - 1]);

    const c = cumLen(line), total = c[c.length - 1];
    const D = jointAt.map((j) => c[j]);
    // a width change: the part of the step that keeps the narrower piece inside the wider one
    // happens right at the joint
    const jumps = D.map((d, k) => {
      if (!fit) return 0;
      const a = seg[k], b = seg[k + 1], room = Math.abs(a.h - b.h);
      return Math.max(-room, Math.min(room, b.o - a.o));
    });
    const moves = D.map((d, k) => {
      const delta = seg[k + 1].o - seg[k].o - jumps[k], dr = seg[k + 1].r - seg[k].r;
      // on the water, where ferry routes fan out from a dock, ease across slowly: a quick step
      // reads as a kink in a long straight crossing
      let L = water ? Math.max(220, 40 * Math.abs(delta), 30 * S) : Math.max(14, 3.4 * Math.abs(delta), 6 * S);
      // strands passing the same junction ease over the same length, so they stay side by side
      if (easeAt) L = Math.max(L, easeAt(steps[k].E.k, steps[k + 1].E.k));
      // a bike line moving in (a narrower bundle next, or leaving it for its own path) eases in
      // after the joint, and one moving out has eased out before it: never across a bundle's edge
      if (lay[steps[k].E.k].keep && lay[steps[k + 1].E.k].keep && seg[k].o * seg[k + 1].o >= 0) {
        const oa = Math.abs(seg[k].o), ob = Math.abs(seg[k + 1].o);
        if (Math.abs(ob - oa) > 0.02) { L /= 2; d += ob < oa ? L : -L; } // (the whole ease, L long, on one side)
      }
      return { d, delta, dr, L };
    }).filter((m) => Math.abs(m.delta) > 0.02 || Math.abs(m.dr) > 0.02);
    // Where a corner is tighter than the corridor is wide, its inner strands would run on a circle
    // smaller than their own offset and fold over themselves (ending in a sharp point). So the whole
    // corridor draws a little narrower through such a corner and widens again after it: every strand's
    // offset is scaled together, keeping their order and spacing, and the scale eases in and out over
    // about the corridor's half-width. It depends only on the centerline, so all strands of one
    // corridor narrow in step. Widths don't scale, so a line drawn against a bundle's edge scales
    // only the part of its offset that is the bundle's outer strand (`rigid` stays), and stays flush.
    let k = 0;
    const widths = c.map((d) => { // distances are sorted, so one pass finds each point's bundle
      while (k < D.length && d > D[k]) k++;
      let h = seg[Math.min(k, seg.length - 1)].hw;
      if (k > 0 && d - D[k - 1] < 25) h = Math.max(h, seg[k - 1].hw);
      if (k < D.length && D[k] - d < 25) h = Math.max(h, seg[k + 1].hw);
      return h;
    });
    const nL = line.length, tight = new Float64Array(nL).fill(1), narrow = new Float64Array(nL).fill(1);
    for (let i = 1; i < nL - 1; i++) {
      const ax = line[i][0] - line[i - 1][0], ay = line[i][1] - line[i - 1][1], bx = line[i + 1][0] - line[i][0], by = line[i + 1][1] - line[i][1];
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (la < 0.5 || lb < 0.5) continue; // closer than the line is accurate: no corner to judge
      const need = widths[i] * Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) / ((la + lb) / 2); // offset / radius
      if (need > 0.75) tight[i] = Math.max(0.25, 0.75 / need);
    }
    for (let i = 0; i < nL; i++) { // each point takes the tightest squeeze within a half-width either way
      const W = Math.max(widths[i], 4);
      let m = tight[i];
      for (let j = i - 1; j >= 0 && c[i] - c[j] <= W; j--) if (tight[j] < m) m = tight[j];
      for (let j = i + 1; j < nL && c[j] - c[i] <= W; j++) if (tight[j] < m) m = tight[j];
      narrow[i] = m;
    }
    const fine = new Float64Array(nL);
    for (let i = 0; i < nL; i++) { // ease the scale in and out: a moving average over half the reach
      const W = Math.max(widths[i], 4) / 2;
      let sum = narrow[i], n = 1;
      for (let j = i - 1; j >= 0 && c[i] - c[j] <= W; j--) { sum += narrow[j]; n++; }
      for (let j = i + 1; j < nL && c[j] - c[i] <= W; j++) { sum += narrow[j]; n++; }
      fine[i] = sum / n;
    }
    // and back to full width within that reach: the scale used to run on to the next point of the
    // line, so after a squeezed corner followed by a long straight stretch it widened again only at
    // the stretch's far end, and the strands slanted across the whole block.
    const reach = (i) => Math.max(widths[i], 4);
    const scaleAt = (d, i) => {
      const span = c[i + 1] - c[i], Ra = reach(i), Rb = reach(i + 1);
      if (span <= Ra + Rb) return fine[i] + (fine[i + 1] - fine[i]) * (span > 1e-9 ? Math.min(1, Math.max(0, (d - c[i]) / span)) : 0);
      const a = fine[i] + (1 - fine[i]) * Math.min(1, Math.max(0, d - c[i]) / Ra);
      const b = fine[i + 1] + (1 - fine[i + 1]) * Math.min(1, Math.max(0, c[i + 1] - d) / Rb);
      return Math.min(a, b);
    };
    const ds = c.slice();
    for (const m of moves) for (let j = -8; j <= 8; j++) ds.push(m.d + (m.L * j) / 8);
    for (const d of D) ds.push(d);
    for (let i = 0; i < nL; i++) if (fine[i] < 0.999) ds.push(c[i] - reach(i), c[i] + reach(i)); // where a squeeze ends
    ds.sort((a, b) => a - b);
    const dd = [];
    for (const d of ds) if (d >= 0 && d <= total && (!dd.length || d - dd[dd.length - 1] > 0.02)) dd.push(d);
    if (dd.length < 2 || total < 0.5) return; // nothing left to draw (a tiny loop, simplified away)
    const P = sampleAt(line, c, dd);
    const mt = miters(P);

    let pi = 0;
    const Fd = dd.map((d) => {
      while (pi < nL - 2 && c[pi + 1] < d) pi++;
      return scaleAt(d, pi);
    });

    const off = (d) => {
      let o = seg[0].o;
      for (const m of moves) {
        const t = (d - (m.d - m.L)) / (2 * m.L);
        if (t >= 1) o += m.delta;
        else if (t > 0) o += m.delta * t * t * (3 - 2 * t);
      }
      for (let k = 0; k < D.length; k++) if (jumps[k] && d > D[k] + 0.01) o += jumps[k];
      return o;
    };
    const rig = (d) => {
      let r = seg[0].r;
      for (const m of moves) {
        if (!m.dr) continue;
        const t = (d - (m.d - m.L)) / (2 * m.L);
        if (t >= 1) r += m.dr;
        else if (t > 0) r += m.dr * t * t * (3 - 2 * t);
      }
      return r;
    };
    const squeeze = (d, F) => { const r = rig(d); return (off(d) - r) * F + r; };
    const Q = dd.map((d, j) => { const o = squeeze(d, Fd[j]); return [P[j][0] + mt[j][0] * o, P[j][1] + mt[j][1] * o]; });

    let from = 0;
    const cuts = D.map((d) => { let b = from; while (b < dd.length - 1 && dd[b] < d - 0.01) b++; from = b; return b; });
    cuts.push(dd.length - 1);
    let start = 0;
    cuts.forEach((end, s) => {
      const isLoop = steps[s].E.a === steps[s].E.b;
      // a piece after a width change starts already inside its new lane
      let q0 = Q[start];
      if (s > 0 && jumps[s - 1]) { const o = squeeze(dd[start], Fd[start]) + jumps[s - 1] * Fd[start]; q0 = [P[start][0] + mt[start][0] * o, P[start][1] + mt[start][1] * o]; }
      const piece = [q0];
      let folded = false;
      for (let j = start + 1; j <= end; j++) {
        const a = piece[piece.length - 1];
        const fwd = (Q[j][0] - a[0]) * (P[j][0] - P[j - 1][0]) + (Q[j][1] - a[1]) * (P[j][1] - P[j - 1][1]);
        if (fwd > 0) {
          // After a fold (the inside of a corner tighter than the offset, e.g. a 3 m jog where a
          // street meets a junction), the points that ran backwards are gone: rejoin this segment's
          // own offset line a short glide past where the line got to, rather than slanting from
          // there all the way to this point, which can be a whole block away (a bike lane beside
          // N 45th St ran onto the 44's band for 300 m).
          if (folded) {
            const sx = Q[j][0] - Q[j - 1][0], sy = Q[j][1] - Q[j - 1][1], S2 = sx * sx + sy * sy;
            if (S2 > 1e-6) {
              const u = ((a[0] - Q[j - 1][0]) * sx + (a[1] - Q[j - 1][1]) * sy) / S2;
              const ab = [Q[j - 1][0] + sx * u, Q[j - 1][1] + sy * u], gap = Math.hypot(ab[0] - a[0], ab[1] - a[1]);
              const w = u + (3 * gap) / Math.sqrt(S2);
              if (gap > 0.05 && u > -0.01 && w < 0.98) piece.push([Q[j - 1][0] + sx * w, Q[j - 1][1] + sy * w]);
            }
          }
          piece.push(Q[j]);
          folded = false;
          continue;
        }
        folded = true;
        if (j === end && piece.length > 0) {
          const next = steps[s + 1]?.E;
          const loopCut = next && (isLoop || next.a === next.b);
          const dir = [P[j][0] - P[j - 1][0], P[j][1] - P[j - 1][1]];
          const L = Math.hypot(dir[0], dir[1]) || 1;
          const u = [dir[0] / L, dir[1] / L];
          const dot = (Q[j][0] - a[0]) * u[0] + (Q[j][1] - a[1]) * u[1];
          if (loopCut || dot > 0) piece.push(Q[j]);
          else if (piece.length < 2) piece.push([a[0] + u[0] * 0.05, a[1] + u[1] * 0.05]);
        }
      }
      if (isLoop && steps.length === 1 && piece.length >= 3) piece.push(piece[0]); // keep shared cuts on joined loops
      let clean = water || isLoop ? piece : clipSmallLoops(piece, Math.max(12, Math.min(160, 4 * seg[s].hw)));
      if (!water) {
        if (!isLoop) clean = pruneBikeSpikes(clean, 140, Math.max(42, 4 * seg[s].hw));
        else if (clean.length >= 5) clean = pruneBikeSpikes(clean, 140, Math.max(25, Math.min(40, 3 * seg[s].hw)));
      }
      // Offset easing adds many points along straight stretches: those go, but every point where
      // the line turns stays. (Douglas-Peucker at 0.1 line widths kept the line within a pixel of
      // itself but dropped the gentle arcs of a curve, which bend by less than that, and left
      // their corners: a curve drew as a chain of straight pieces.)
      let simped = smooth ? thin(clean, 0.1 * S, 1.2 * S) : simplify(clean, 0.1 * S);
      if (!water && !isLoop) simped = pruneBikeSpikes(simped, 140, Math.max(30, 3 * seg[s].hw));
      else if (!water && isLoop && simped.length >= 5) simped = pruneBikeSpikes(simped, 140, 25);
      emit(s, simped);
      start = end;
    });
  }

  function pruneBikeSpikes(pts, maxAngDeg = 135, maxArmM = 45) {
    if (pts.length < 3) return pts;
    const minCos = Math.cos((maxAngDeg * Math.PI) / 180);
    let cur = pts.slice();
    for (let pass = 0; pass < 4 && cur.length >= 3; pass++) {
      let changed = false;
      const kept = [cur[0]];
      for (let i = 1; i < cur.length - 1; i++) {
        const a = kept[kept.length - 1], p = cur[i], b = cur[i + 1];
        const ax = p[0] - a[0], ay = p[1] - a[1], bx = b[0] - p[0], by = b[1] - p[1];
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la < 0.25 || lb < 0.25) { changed = true; continue; }
        const cos = (ax * bx + ay * by) / (la * lb);
        if (cos < minCos && Math.min(la, lb) < maxArmM) { changed = true; continue; }
        kept.push(p);
      }
      kept.push(cur[cur.length - 1]);
      cur = kept;
      if (!changed) break;
    }
    return cur;
  }

  // Push bike vertices smoothly outside any parallel transit/rail corridor envelope in view space
  // using a merged 1D corridor-envelope union so flush bikes stay flush while colliding lanes escape cleanly.
  function clearParallelCorridors(rawCoords, bwHalfM, tGrid, tSegs, cell, S) {
    let pts = pruneBikeSpikes(rawCoords, 135, 70);
    if (!tSegs.length || pts.length < 2) return pts;
    const dense = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > 20) {
        const x0 = Math.floor((Math.min(a[0], b[0]) - 60) / cell), x1 = Math.floor((Math.max(a[0], b[0]) + 60) / cell);
        const y0 = Math.floor((Math.min(a[1], b[1]) - 60) / cell), y1 = Math.floor((Math.max(a[1], b[1]) + 60) / cell);
        let near = false;
        for (let cx = x0; cx <= x1 && !near; cx++) for (let cy = y0; cy <= y1; cy++) if (tGrid.has(`${cx},${cy}`)) { near = true; break; }
        if (near) {
          const steps = Math.ceil(len / 14);
          for (let k = 1; k < steps; k++) dense.push([a[0] + (b[0] - a[0]) * (k / steps), a[1] + (b[1] - a[1]) * (k / steps)]);
        }
      }
      dense.push(b);
    }
    pts = dense;
    const n = pts.length, cum = cumLen(pts);
    const reqDx = new Float64Array(n), reqDy = new Float64Array(n), reqMag = new Float64Array(n);
    const seen = new Int32Array(tSegs.length).fill(-1);
    const mergeGap = 2 * bwHalfM + 0.5;
    let stamp = 0;
    const calcShift = (x, y, tx, ty, prevSide) => {
      const mark = ++stamp;
      const rnx = ty, rny = -tx;
      const cx0 = Math.floor(x / cell), cy0 = Math.floor(y / cell);
      const ivs = [];
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
        const bkt = tGrid.get(`${cx0 + ox},${cy0 + oy}`);
        if (!bkt) continue;
        for (const si of bkt) {
          if (seen[si] === mark) continue;
          seen[si] = mark;
          const s = tSegs[si];
          if (Math.abs(tx * s.ux + ty * s.uy) < 0.88) continue;
          const uRaw = ((x - s.ax) * (s.bx - s.ax) + (y - s.ay) * (s.by - s.ay)) / (s.len * s.len);
          const t = Math.max(0, Math.min(1, uRaw));
          if (t !== uRaw && Math.abs((uRaw - t) * s.len) > Math.max(4, s.halfM * 0.85)) continue;
          const qx = s.ax + t * (s.bx - s.ax), qy = s.ay + t * (s.by - s.ay);
          const vx = qx - x, vy = qy - y;
          if (vx * vx + vy * vy > 4225) continue;
          const proj = vx * rnx + vy * rny;
          ivs.push([proj - s.halfM, proj + s.halfM]);
        }
      }
      if (!ivs.length) return 0;
      ivs.sort((a, b) => a[0] - b[0]);
      const merged = [ivs[0].slice()];
      for (let k = 1; k < ivs.length; k++) {
        const last = merged[merged.length - 1];
        if (ivs[k][0] <= last[1] + mergeGap) last[1] = Math.max(last[1], ivs[k][1]);
        else merged.push(ivs[k].slice());
      }
      let hit = null;
      for (const iv of merged) {
        if (iv[0] - bwHalfM + 0.35 < 0 && 0 < iv[1] + bwHalfM - 0.35) { hit = iv; break; }
      }
      if (!hit) return 0;
      const optL = hit[0] - bwHalfM, optR = hit[1] + bwHalfM;
      const scoreL = Math.abs(optL) - (prevSide < 0 ? 12 : 0);
      const scoreR = Math.abs(optR) - (prevSide > 0 ? 12 : 0);
      return scoreL <= scoreR ? optL : optR;
    };
    let prevSign = 0, anyPush = false;
    for (let i = 0; i < n; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(n - 1, i + 1)];
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dl = Math.hypot(dx, dy);
      if (dl < 0.1) continue;
      const tx = dx / dl, ty = dy / dl;
      const shift = calcShift(pts[i][0], pts[i][1], tx, ty, prevSign);
      if (!shift) { prevSign = 0; continue; }
      prevSign = shift < 0 ? -1 : 1;
      anyPush = true;
      reqDx[i] = ty * shift;
      reqDy[i] = -tx * shift;
      reqMag[i] = Math.abs(shift);
    }
    // Check segment midpoints before tapering so short chords along curves/ramps push endpoints out cleanly.
    let midSign = 0;
    for (let i = 0; i < n - 1; i++) {
      const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], dl = Math.hypot(dx, dy);
      if (dl < 3) continue;
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, tx = dx / dl, ty = dy / dl;
      const sh = calcShift(mx, my, tx, ty, midSign);
      if (!sh) { midSign = 0; continue; }
      midSign = sh < 0 ? -1 : 1;
      anyPush = true;
      const sx = ty * sh, sy = -tx * sh, mag = Math.abs(sh);
      for (const k of [i, i + 1]) {
        if (mag > reqMag[k] && (reqMag[k] === 0 || reqDx[k] * sx + reqDy[k] * sy >= 0)) {
          reqDx[k] = sx; reqDy[k] = sy; reqMag[k] = mag;
        }
      }
    }
    const smDx = new Float64Array(n), smDy = new Float64Array(n);
    if (anyPush) {
      const TAPER = 20;
      for (let i = 0; i < n; i++) {
        if (reqMag[i] <= 0) continue;
        const ux = reqDx[i] / reqMag[i], uy = reqDy[i] / reqMag[i];
        for (let j = i; j >= 0 && cum[i] - cum[j] <= TAPER; j--) {
          const w = 0.5 * (1 + Math.cos((Math.PI * (cum[i] - cum[j])) / TAPER));
          const tx = reqDx[i] * w, ty = reqDy[i] * w;
          if (Math.hypot(tx, ty) > Math.hypot(smDx[j], smDy[j]) && (smDx[j] * ux + smDy[j] * uy >= 0 || (!smDx[j] && !smDy[j]))) {
            smDx[j] = tx; smDy[j] = ty;
          }
        }
        for (let j = i + 1; j < n && cum[j] - cum[i] <= TAPER; j++) {
          const w = 0.5 * (1 + Math.cos((Math.PI * (cum[j] - cum[i])) / TAPER));
          const tx = reqDx[i] * w, ty = reqDy[i] * w;
          if (Math.hypot(tx, ty) > Math.hypot(smDx[j], smDy[j]) && (smDx[j] * ux + smDy[j] * uy >= 0 || (!smDx[j] && !smDy[j]))) {
            smDx[j] = tx; smDy[j] = ty;
          }
        }
      }
      for (let i = 0; i < n; i++) {
        if (reqMag[i] > 0 && Math.hypot(smDx[i], smDy[i]) < reqMag[i]) { smDx[i] = reqDx[i]; smDy[i] = reqDy[i]; }
      }
    }
    const shifted = pts.map((pt, i) => [pt[0] + smDx[i], pt[1] + smDy[i]]);
    return clipSmallLoops(pruneBikeSpikes(shifted, 135, 70), 24);
  }

  // The network as street segments (meters). Each knows its routes, its service types ("keys")
  // and the left-to-right order of those types along a->b. Shared with the page for hit tests.
  function prepEdges(edges, lines) {
    return edges.map((e, k) => {
      const g0 = lines[e.l[0]].group;
      const layer = g0 === "rail" ? "r" : g0 === "water" ? "w" : "s";
      const key = (c) => `${layer}${c[0]},${c[1]}`;
      const byKey = new Map(), sum = new Map();
      e.l.forEach((i, idx) => {
        const v = VKEY(lines[i].cat);
        if (!byKey.has(v)) { byKey.set(v, []); sum.set(v, 0); }
        byKey.get(v).push(i);
        sum.set(v, sum.get(v) + idx);
      });
      const order = [...byKey.keys()].sort((a, b) => sum.get(a) / byKey.get(a).length - sum.get(b) / byKey.get(b).length);
      // direction of travel: per line (1 along c, 2 against, 0 both ways), and per service type
      // when every route of that type on the segment goes the same single way
      const dirOf = (i) => (e.d ? e.d[e.l.indexOf(i)] || 0 : 0);
      const kdir = new Map();
      for (const [v, list] of byKey) { const d0 = dirOf(list[0]); kdir.set(v, d0 && list.every((i) => dirOf(i) === d0) ? d0 : 0); }
      return { k, layer, c: e.c, l: e.l, byKey, order, kdir, dirOf, a: key(e.c[0]), b: key(e.c[e.c.length - 1]) };
    });
  }

  function createEngine(init) {
    const CAT = init.cat, GAP = init.gap, LINES = init.lines;
    const group = (cat) => CAT[VKEY(cat)].group;
    const lines = LINES.map((r) => ({ ...r, group: group(r.cat) }));
    const EDGES = prepEdges(init.edges, lines);
    for (const E of EDGES) {
      const pts = E.c.map(([lon, lat]) => toM(lon, lat));
      E.pts = pts;
      E.len = pts.reduce((acc, p, j) => (j ? acc + Math.hypot(p[0] - pts[j - 1][0], p[1] - pts[j - 1][1]) : 0), 0);
      const bb = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of pts) { if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x > bb[2]) bb[2] = x; if (y > bb[3]) bb[3] = y; }
      E.bb = bb;
      E.simp = new Map();
    }
    // continuous paths for every corridor key and every route (static, done once)
    const byKey = new Map();
    for (const E of EDGES) for (const v of E.byKey.keys()) { if (!byKey.has(v)) byKey.set(v, []); byKey.get(v).push(E); }
    const KEY_CHAINS = new Map([...byKey].map(([v, edges]) => [v, chainsFor(edges)]));
    // The bike network (data/bikes.json, pipeline/build_bikes.py): each piece is a list of steps,
    // either along a transit street segment (from/to as fractions of it, and the side of travel it
    // keeps) or on its own line. Along a segment it is drawn with the segment's own geometry, just
    // outside whatever bundle that segment shows in the view, so it runs flush and parallel to it.
    const BIKES = ((init.bikes && init.bikes.pieces) || []).map((pc, i) => {
      const bb = [Infinity, Infinity, -Infinity, -Infinity];
      const grow = (b2) => { bb[0] = Math.min(bb[0], b2[0]); bb[1] = Math.min(bb[1], b2[1]); bb[2] = Math.max(bb[2], b2[2]); bb[3] = Math.max(bb[3], b2[3]); };
      const steps = pc.s.map((st) => {
        // [edge, from, to, side, metres off the street's centre line when the path keeps its own
        // place beside it (a trail across a verge or a parking strip)]
        if (st[0] >= 0) { const E = EDGES[st[0]]; if (E) grow(E.bb); return { e: st[0], f0: st[1], f1: st[2], side: st[3], d: st[4] || 0, simp: new Map() }; }
        const pts = st.slice(1).map(([lon, lat]) => toM(lon, lat));
        for (const [x, y] of pts) grow([x, y, x, y]);
        return { e: -1, pts, simp: new Map() };
      }).filter((st) => st.e < 0 || EDGES[st.e]);
      const r = (init.bikes.routes || [])[pc.b] || {};
      // the map label is the piece's own street (a route of one kind runs along many), without its
      // kind ("NE 55th St", not "NE 55th St (Bicycle Lane)")
      const nl = ((init.bikes.labels || [])[i] || r.n || "").replace(/\s*\([^)]*\)\s*$/, "");
      return { b: pc.b, p: pc.p, np: pc.n || 1, k: pc.k || r.k || "pbl", n: r.n || "", nl, steps, bb };
    });
    // the part of a line from fraction f0 to f1 of its length (backwards when f1 < f0). With
    // `snap` (metres), an end that falls that close before a corner starts at the corner instead:
    // a stub of the street round the corner would set the line's first offset across the corner.
    function subPath(pts, f0, f1, snap = 0) {
      const cum = cumLen(pts), L = cum[cum.length - 1];
      let a = f0 * L, b = f1 * L;
      const rev = a > b;
      if (rev) [a, b] = [b, a];
      if (snap && b - a > 2 * snap) {
        // (only ends inside the street: at a junction the next street carries on round the corner)
        if (a > 0.5) for (let i = 1; i < pts.length - 1; i++) if (cum[i] > a && cum[i] - a < snap) { a = cum[i]; break; }
        if (b < L - 0.5) for (let i = pts.length - 2; i > 0; i--) if (cum[i] < b && b - cum[i] < snap) { b = cum[i]; break; }
      }
      const out = [pointAt(pts, cum, a)];
      for (let i = 0; i < pts.length; i++) if (cum[i] > a + 0.05 && cum[i] < b - 0.05) out.push(pts[i]);
      out.push(pointAt(pts, cum, b));
      return rev ? out.reverse() : out;
    }
    const byLine = LINES.map(() => []);
    for (const E of EDGES) for (const i of E.l) byLine[i].push(E);
    const ROUTE_CHAINS = byLine.map((edges) => chainsFor(edges, true));
    // where each route passes from one street segment to the next (for keeping its lane)
    const ROUTE_PAIRS = [];
    ROUTE_CHAINS.forEach((chains, i) => {
      for (const ch of chains) for (let k = 0; k + 1 < ch.length; k++) {
        if (ch[k].E !== ch[k + 1].E) ROUTE_PAIRS.push([i, ch[k].E.k, ch[k].fwd ? 1 : -1, ch[k + 1].E.k, ch[k + 1].fwd ? 1 : -1]);
      }
    });
    // Within each street's line of one service type, order the routes to match the streets they
    // come from and go on to, so their strands cross each other as little as possible (the order
    // the network was built with can disagree from one block to the next where routes join and
    // leave, and every disagreement is two strands swapping sides).
    const CONT = EDGES.map(() => []); // per segment: { i, F, f } — route i carries on into F; f relates the two sides
    for (const [i, e1, s1, e2, s2] of ROUTE_PAIRS) { CONT[e1].push({ i, F: e2, f: s1 * s2 }); CONT[e2].push({ i, F: e1, f: s1 * s2 }); }
    const keyOf = (i) => VKEY(LINES[i].cat);
    const xOf = (E, i) => { const list = E.byKey.get(keyOf(i)), j = list.indexOf(i); return j - (list.length - 1) / 2; };
    function swaps() {
      let n = 0;
      for (const E of EDGES) {
        const by = new Map(); // routes going on into the same segment the same way
        for (const c of CONT[E.k]) { const k = `${c.F}|${c.f}|${keyOf(c.i)}`; if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
        for (const list of by.values()) {
          for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
            const p = list[a], q = list[b], F = EDGES[p.F];
            if ((xOf(E, p.i) - xOf(E, q.i)) * p.f * (xOf(F, p.i) - xOf(F, q.i)) < 0) n++;
          }
        }
      }
      return n / 2;
    }
    const snapshot = () => EDGES.map((E) => new Map([...E.byKey].map(([v, l]) => [v, l.slice()])));
    const restore = (s) => EDGES.forEach((E, k) => { for (const [v, l] of s[k]) E.byKey.set(v, l); });
    const before = swaps();
    let best = before, snap = snapshot();
    for (let pass = 0; pass < 8 && best > 0; pass++) {
      for (const E of EDGES) {
        for (const [v, list] of E.byKey) {
          if (list.length < 2) continue;
          const want = new Map();
          for (const i of list) {
            const cs = CONT[E.k].filter((c) => c.i === i);
            want.set(i, cs.length ? cs.reduce((acc, c) => acc + c.f * xOf(EDGES[c.F], i), 0) / cs.length : xOf(E, i));
          }
          const cur = new Map(list.map((i, j) => [i, j]));
          list.sort((a, b) => (want.get(a) - want.get(b)) || (cur.get(a) - cur.get(b)));
        }
      }
      const n = swaps();
      if (n < best) { best = n; snap = snapshot(); }
    }
    restore(snap);
    // Averages can put a route between two neighbors it crosses at both ends. Minimize
    // actual inversions instead: move a strand only when the total at its joins falls.
    // Alternating direction avoids favoring whichever end was visited first.
    for (let pass = 0; pass < 16; pass++) {
      let changed = false;
      const scan = pass % 2 ? EDGES.slice().reverse() : EDGES;
      for (const E of scan) for (const [v, list] of E.byKey) {
        if (list.length < 2) continue;
        const votes = new Map(list.map((i) => [i, new Map()]));
        const groups = new Map();
        for (const c of CONT[E.k]) {
          if (keyOf(c.i) !== v) continue;
          const k = `${c.F}|${c.f}`;
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(c);
        }
        for (const cs of groups.values()) for (const a of cs) for (const b of cs) {
          if (a.i !== b.i && a.f * (xOf(EDGES[a.F], a.i) - xOf(EDGES[a.F], b.i)) > 0)
            votes.get(a.i).set(b.i, (votes.get(a.i).get(b.i) || 0) + 1);
        }
        for (let j = 0; j < list.length; j++) {
          const i = list[j], rest = list.filter((r) => r !== i);
          const costs = [rest.reduce((n, r) => n + (votes.get(i).get(r) || 0), 0)];
          for (const r of rest) costs.push(costs[costs.length - 1] - (votes.get(i).get(r) || 0) + (votes.get(r).get(i) || 0));
          let at = j;
          for (let q = 0; q < costs.length; q++) if (costs[q] < costs[at]) at = q;
          if (at !== j) { list.splice(j, 1); list.splice(at, 0, i); changed = true; }
        }
      }
      if (!changed) break;
    }
    // Carry an adjacent pair along its whole shared stretch before considering a swap.
    // Otherwise a long corridor can trap one crossing at each end: moving it one block
    // costs the same, so a strictly local optimizer can never remove the pair together.
    const pairLinks = EDGES.map(() => new Map());
    for (const E of EDGES) {
      const groups = new Map();
      for (const c of CONT[E.k]) {
        const k = `${c.F}|${c.f}|${keyOf(c.i)}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(c);
      }
      for (const cs of groups.values()) for (let a = 0; a < cs.length; a++) for (let b = a + 1; b < cs.length; b++) {
        const A = cs[a].i, B = cs[b].i, key = A < B ? `${A}|${B}` : `${B}|${A}`;
        if (!pairLinks[E.k].has(key)) pairLinks[E.k].set(key, []);
        pairLinks[E.k].get(key).push(cs[a]);
      }
    }
    for (let pass = 0; pass < 8; pass++) {
      let changed = false;
      const seen = new Set();
      for (const E of EDGES) for (const list of E.byKey.values()) for (let j = 1; j < list.length; j++) {
        const A = Math.min(list[j - 1], list[j]), B = Math.max(list[j - 1], list[j]), key = `${A}|${B}`;
        if (seen.has(`${E.k}:${key}`)) continue;
        const todo = [E.k], comp = new Set(todo);
        for (let q = 0; q < todo.length; q++) {
          const e = todo[q], d = xOf(EDGES[e], A) - xOf(EDGES[e], B);
          seen.add(`${e}:${key}`);
          for (const c of pairLinks[e].get(key) || []) {
            const fd = xOf(EDGES[c.F], A) - xOf(EDGES[c.F], B);
            if (Math.abs(fd) === 1 && d * c.f * fd > 0 && !comp.has(c.F)) { comp.add(c.F); todo.push(c.F); }
          }
        }
        let delta = 0;
        for (const e of comp) for (const c of pairLinks[e].get(key) || []) if (!comp.has(c.F))
          delta += (xOf(EDGES[e], A) - xOf(EDGES[e], B)) * c.f * (xOf(EDGES[c.F], A) - xOf(EDGES[c.F], B)) < 0 ? -1 : 1;
        if (delta < 0) {
          for (const e of comp) {
            const l = EDGES[e].byKey.get(keyOf(A)), a = l.indexOf(A), b = l.indexOf(B);
            [l[a], l[b]] = [l[b], l[a]];
          }
          changed = true;
        }
      }
      if (!changed) break;
    }
    best = swaps();
    // Long multi-route trunks can still trap deadlocks between disagreeing ends when
    // single-strand and adjacent-pair moves see zero net gain. Model each (edge, service)
    // bundle as a graph node and resolve each nonzero-swap component by peeling tree
    // branches off its cyclic 2-core, running BFS barycenter + insertion (+ bounded ILS
    // on small 2-cores), and extending the 2-core order cleanly back down the trees.
    function optimizeBundleGraph() {
      const nodes = [], nodeIdx = new Map(), arcs = [];
      for (const E of EDGES) {
        for (const [v, list] of E.byKey) {
          if (list.length < 2) continue;
          nodeIdx.set(`${E.k}|${v}`, nodes.length);
          nodes.push({ e: E.k, v, list: list.slice(), adj: [] });
        }
      }
      for (const E of EDGES) {
        const groups = new Map();
        for (const c of CONT[E.k]) {
          const k = `${c.F}|${c.f}|${keyOf(c.i)}`;
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(c);
        }
        for (const list of groups.values()) {
          const F = list[0].F, f = list[0].f, v = keyOf(list[0].i);
          if (E.k > F || list.length < 2) continue;
          const u = nodeIdx.get(`${E.k}|${v}`), w = nodeIdx.get(`${F}|${v}`);
          if (u === undefined || w === undefined) continue;
          const routes = [...new Set(list.map((c) => c.i))];
          if (routes.length < 2) continue;
          const ai = arcs.length;
          arcs.push({ u, w, f, routes, routeSet: new Set(routes) });
          nodes[u].adj.push({ to: w, ai });
          if (u !== w) nodes[w].adj.push({ to: u, ai });
        }
      }
      const arcSwaps = (ai) => {
        const { u, w, f, routes } = arcs[ai];
        const pu = new Map(nodes[u].list.map((r, j) => [r, j]));
        const pw = new Map(nodes[w].list.map((r, j) => [r, j]));
        let n = 0;
        for (let a = 0; a < routes.length; a++) for (let b = a + 1; b < routes.length; b++) {
          const r1 = routes[a], r2 = routes[b];
          if ((pu.get(r1) - pu.get(r2)) * f * (pw.get(r1) - pw.get(r2)) < 0) n++;
        }
        return n;
      };
      const extendOrder = (list, parentList, f, shared) => {
        const pOrd = new Map(parentList.map((r, j) => [r, f > 0 ? j : -j]));
        const sorted = [...shared].sort((a, b) => pOrd.get(a) - pOrd.get(b));
        let k = 0;
        return list.map((r) => (shared.has(r) ? sorted[k++] : r));
      };
      const bfsSpan = (root, inSet) => {
        const bfs = [root], vis = new Set([root]), pa = new Map();
        for (let i = 0; i < bfs.length; i++) for (const nb of nodes[bfs[i]].adj) {
          if (inSet.has(nb.to) && !vis.has(nb.to)) {
            vis.add(nb.to); bfs.push(nb.to); pa.set(nb.to, { parent: bfs[i], ai: nb.ai });
          }
        }
        return { bfs, pa };
      };
      const baryAndInsert = (bfs, inSet) => {
        for (let pass = 0; pass < 12; pass++) {
          let changed = false;
          const scan = pass % 2 ? bfs.slice().reverse() : bfs;
          for (const u of scan) {
            const list = nodes[u].list;
            if (list.length < 2) continue;
            const cur = new Map(list.map((r, j) => [r, j]));
            const nbPos = nodes[u].adj.filter((nb) => inSet.has(nb.to))
              .map((nb) => ({ arc: arcs[nb.ai], pw: new Map(nodes[nb.to].list.map((r, j) => [r, j])), len: nodes[nb.to].list.length }));
            const want = new Map();
            for (const r of list) {
              let sum = 0, cnt = 0;
              for (const { arc, pw, len } of nbPos) {
                if (!arc.routeSet.has(r)) continue;
                sum += arc.f * ((pw.get(r) + 0.5) / len - 0.5);
                cnt++;
              }
              want.set(r, cnt ? sum / cnt : (cur.get(r) + 0.5) / list.length - 0.5);
            }
            const next = list.slice().sort((a, b) => (want.get(a) - want.get(b)) || (cur.get(a) - cur.get(b)));
            if (next.some((r, j) => r !== list[j])) { nodes[u].list = next; changed = true; }
          }
          if (!changed) break;
        }
        for (let pass = 0; pass < 20; pass++) {
          let changed = false;
          const scan = pass % 2 ? bfs.slice().reverse() : bfs;
          for (const u of scan) {
            const list = nodes[u].list;
            if (list.length < 2) continue;
            const votes = new Map(list.map((r) => [r, new Map()]));
            for (const { to, ai } of nodes[u].adj) {
              if (!inSet.has(to)) continue;
              const { f, routes } = arcs[ai], pw = new Map(nodes[to].list.map((r, j) => [r, j]));
              for (let a = 0; a < routes.length; a++) for (let b = a + 1; b < routes.length; b++) {
                const r1 = routes[a], r2 = routes[b];
                if (f * (pw.get(r1) - pw.get(r2)) > 0) votes.get(r1).set(r2, (votes.get(r1).get(r2) || 0) + 1);
                else votes.get(r2).set(r1, (votes.get(r2).get(r1) || 0) + 1);
              }
            }
            for (let j = 0; j < list.length; j++) {
              const r = list[j], rest = list.filter((x) => x !== r);
              const costs = [rest.reduce((n, x) => n + (votes.get(r).get(x) || 0), 0)];
              for (const x of rest) costs.push(costs[costs.length - 1] - (votes.get(r).get(x) || 0) + (votes.get(x).get(r) || 0));
              let at = j;
              for (let q = 0; q < costs.length; q++) if (costs[q] < costs[at]) at = q;
              if (at !== j) { list.splice(j, 1); list.splice(at, 0, r); changed = true; }
            }
          }
          if (!changed) break;
        }
      };
      const alignSpan = (bfs, pa) => {
        for (let i = 1; i < bfs.length; i++) {
          const u = bfs[i], { parent, ai } = pa.get(u);
          nodes[u].list = extendOrder(nodes[u].list, nodes[parent].list, arcs[ai].f, arcs[ai].routeSet);
        }
      };
      const solveTree = (comp) => {
        const inComp = new Set(comp);
        const { bfs, pa } = bfsSpan(comp[0], inComp);
        const children = new Map(comp.map((u) => [u, []]));
        for (let i = 1; i < bfs.length; i++) children.get(pa.get(bfs[i]).parent).push(bfs[i]);
        const wt = new Map();
        for (let i = bfs.length - 1; i >= 0; i--) {
          const u = bfs[i], m = nodes[u].list.length;
          let w = m * (m - 1) / 2;
          for (const c of children.get(u)) w += wt.get(c);
          wt.set(u, w);
        }
        // Root at pair-weighted centroid so small disagreeing branches adapt to the trunk
        let cent = bfs[0], totW = wt.get(cent), moved = true;
        while (moved) {
          moved = false;
          for (const c of children.get(cent)) if (wt.get(c) * 2 > totW) { cent = c; moved = true; break; }
        }
        const { bfs: bfsC, pa: paC } = bfsSpan(cent, inComp);
        alignSpan(bfsC, paC);
      };
      const solveCore = (alive, coreArcs) => {
        const core = [...alive];
        const coreCost = () => coreArcs.reduce((s, ai) => s + arcSwaps(ai), 0);
        let root = core[0];
        for (const u of core) if (nodes[u].list.length > nodes[root].list.length) root = u;
        let bestCore = coreCost(), bestSnap = new Map(core.map((u) => [u, nodes[u].list.slice()]));
        const saveIfBetter = () => {
          const c = coreCost();
          if (c < bestCore) { bestCore = c; bestSnap = new Map(core.map((u) => [u, nodes[u].list.slice()])); }
        };
        const { bfs: bfs0, pa: pa0 } = bfsSpan(root, alive);
        baryAndInsert(bfs0, alive);
        saveIfBetter();
        if (bestCore > 0) {
          for (const u of core) nodes[u].list = bestSnap.get(u).slice();
          alignSpan(bfs0, pa0);
          baryAndInsert(bfs0, alive);
          saveIfBetter();
        }
        if (bestCore > 0 && core.length <= 200) {
          for (let trial = 0; trial < 40 && bestCore > 0; trial++) {
            for (const u of core) nodes[u].list = bestSnap.get(u).slice();
            const badArcs = coreArcs.filter((ai) => arcSwaps(ai) > 0);
            if (!badArcs.length) break;
            const ba = arcs[badArcs[trial % badArcs.length]];
            const pu = new Map(nodes[ba.u].list.map((r, j) => [r, j]));
            const pw = new Map(nodes[ba.w].list.map((r, j) => [r, j]));
            const badPairs = [];
            for (let x = 0; x < ba.routes.length; x++) for (let y = x + 1; y < ba.routes.length; y++) {
              const r1 = ba.routes[x], r2 = ba.routes[y];
              if ((pu.get(r1) - pu.get(r2)) * ba.f * (pw.get(r1) - pw.get(r2)) < 0) badPairs.push([r1, r2]);
            }
            if (!badPairs.length) break;
            const [rA, rB] = badPairs[Math.floor(trial / 4) % badPairs.length];
            const target = trial % 2 ? ba.u : ba.w, l = nodes[target].list;
            const ia = l.indexOf(rA), ib = l.indexOf(rB);
            [l[ia], l[ib]] = [l[ib], l[ia]];
            const rNode = trial % 3 === 0 ? core[trial % core.length] : target;
            const { bfs: bfs2, pa: pa2 } = bfsSpan(rNode, alive);
            if (trial % 3 === 0 || trial % 4 >= 2) alignSpan(bfs2, pa2);
            baryAndInsert(bfs2, alive);
            saveIfBetter();
          }
        }
        for (const u of core) nodes[u].list = bestSnap.get(u);
      };

      const seen = new Uint8Array(nodes.length);
      for (let start = 0; start < nodes.length; start++) {
        if (seen[start]) continue;
        const comp = [start];
        seen[start] = 1;
        for (let i = 0; i < comp.length; i++) for (const nb of nodes[comp[i]].adj) {
          if (!seen[nb.to]) { seen[nb.to] = 1; comp.push(nb.to); }
        }
        const compArcSet = new Set();
        for (const u of comp) for (const nb of nodes[u].adj) compArcSet.add(nb.ai);
        const compArcs = [...compArcSet];
        const compBefore = compArcs.reduce((s, ai) => s + arcSwaps(ai), 0);
        if (compBefore === 0) continue;

        const compSnap = new Map(comp.map((u) => [u, nodes[u].list.slice()]));
        const alive = new Set(comp);
        const deg = new Map(comp.map((u) => [u, nodes[u].adj.reduce((d, nb) => d + (nb.to === u ? 2 : 1), 0)]));
        const peelStack = [], peelQ = [];
        for (const u of comp) if (deg.get(u) <= 1) peelQ.push(u);
        for (let i = 0; i < peelQ.length; i++) {
          const u = peelQ[i];
          if (!alive.has(u)) continue;
          let parentEdge = null;
          for (const nb of nodes[u].adj) if (alive.has(nb.to)) { parentEdge = nb; break; }
          alive.delete(u);
          peelStack.push({ u, parentEdge });
          if (parentEdge) {
            const p = parentEdge.to;
            deg.set(p, deg.get(p) - 1);
            if (deg.get(p) <= 1) peelQ.push(p);
          }
        }
        if (alive.size === 0) {
          solveTree(comp);
        } else {
          const coreArcSet = new Set();
          for (const u of alive) for (const nb of nodes[u].adj) if (alive.has(nb.to)) coreArcSet.add(nb.ai);
          solveCore(alive, [...coreArcSet]);
          for (let i = peelStack.length - 1; i >= 0; i--) {
            const { u, parentEdge } = peelStack[i];
            if (parentEdge) nodes[u].list = extendOrder(nodes[u].list, nodes[parentEdge.to].list, arcs[parentEdge.ai].f, arcs[parentEdge.ai].routeSet);
          }
        }
        if (compArcs.reduce((s, ai) => s + arcSwaps(ai), 0) >= compBefore) {
          for (const u of comp) nodes[u].list = compSnap.get(u);
        }
      }
      for (const n of nodes) EDGES[n.e].byKey.set(n.v, n.list);
    }
    if (best > 0) {
      const baseSnap = snapshot();
      optimizeBundleGraph();
      const n = swaps();
      if (n < best) best = n; else restore(baseSnap);
    }
    const strandStats = { before, after: best };

    const runsIn = (lay, steps, key) => {
      const out = [];
      let cur = [];
      for (const st of steps) {
        const Lo = lay[st.E.k];
        if (Lo && (typeof key === "number" ? Lo.sp.has(key) : Lo.pos.has(key))) cur.push(st);
        else if (cur.length) { out.push(cur); cur = []; }
      }
      if (cur.length) out.push(cur);
      return out;
    };
    let last = null; // the last view's layout, for routePath
    const tagOrder = (a, b) => (CAT[VKEY(LINES[a].cat)].prio - CAT[VKEY(LINES[b].cat)].prio) || (LINES[a].rank - LINES[b].rank);
    const HMODE = { glass: 1, solid: 2, dots: 3, ties: 4 };
    // one-way arrows: +1 points along the drawn line, -1 against it, 0 none (two-way)
    const arrow = (dir, fwd) => (!dir ? 0 : (dir === 1) === fwd ? 1 : -1);
    // A shared street is one readable band, growing gently with the number of routes.
    const GROW = (n) => Math.min(2.6, 1 + 0.4 * Math.log2(Math.max(1, n)));

    // One view. p: { z (zoom step), zNow, u (px per line unit), capU, keyOn {key: bool}, selIdx, routeFilter,
    //   view [x0, y0, x1, y1] in meters, tags { gap, every, busZ }, theme ("l"/"d"),
    //   colors {key: css}, focusColors {key: css} }
    function build(p) {
      // z: the zoom the lanes are laid out for (follows the map closely while it zooms); zs: its
      // quarter step, for what should stay put while zooming (simplified shapes, tag spacing)
      const { z, zNow, u, capU, keyOn, selIdx, routeFilter } = p, zs = p.zs != null ? p.zs : z;
      const filterSet = routeFilter && routeFilter.length ? new Set(routeFilter) : null;
      // every feature carries zu: pixels per line unit at zoom 0 for this layout, so the map can
      // size lines from the same zoom their lanes were laid out for (no gaps opening between them
      // while you zoom, before the next layout arrives)
      const zu = u / 2 ** z;
      smooth = z >= CURVE_Z && !p.light; // light: seen only in passing, so corners stay corners
      const S = u * MPP0 / 2 ** z; // meters per unit at this zoom
      // line width per service type; all-day and rush-hour buses are drawn slimmer when zoomed out
      const W = (v) => CAT[v].w * ((p.wscale && p.wscale[v]) || 1);
      const selKey = selIdx >= 0 ? dkey(LINES[selIdx]) : null;
      const color = (key) => p.colors[key] || p.colors.local;
      // Overview colors can be deliberately softened. A selected or hovered route is an
      // active navigation target, so use its unmuted service color instead.
      const focusColor = (key) => (p.focusColors && p.focusColors[key]) || color(key);

      // 1. each segment in (or near) view: which corridors show, their lanes and squeeze
      const V = p.view;
      const lay = new Array(EDGES.length);
      const mpp = MPP0 / 2 ** zs;
      for (const E of EDGES) {
        if (E.bb[2] < V[0] || E.bb[0] > V[2] || E.bb[3] < V[1] || E.bb[1] > V[3]) { lay[E.k] = null; continue; }
        const hasRoute = (v) => {
          if (!filterSet) return true;
          const list = E.byKey.get(v);
          return list && list.some((i) => filterSet.has(i));
        };
        const keys = E.order.filter((v) => (keyOn[v] && hasRoute(v)) || (v === selKey && E.l.includes(selIdx)));
        if (!keys.length) { lay[E.k] = null; continue; }
        // routes of each corridor here, in lane order (only the selected one when its type is hidden)
        const rl = new Map(keys.map((v) => {
          let list = keyOn[v] ? (E.byKey.get(v) || []) : [selIdx];
          if (filterSet) list = list.filter((i) => filterSet.has(i) || i === selIdx);
          if (!list.length && v === selKey && E.l.includes(selIdx)) list = [selIdx];
          return [v, list];
        }));
        // how wide each corridor is: a street line grows with the number of routes on it (two
        // routes, twice as wide; then more slowly), each route a strand of it. Trains sharing
        // track are one line split lengthwise (1 Line green on one half, 2 Line blue on the other).
        // (Swift lines sharing a street are split the same way)
        const nBase = new Map();
        for (const v of keys) if (CAT[v].base) nBase.set(CAT[v].base, (nBase.get(CAT[v].base) || 0) + 1);
        const wk = new Map(keys.map((v) => {
          const c = CAT[v];
          // (the shared line is a little bolder than one Link line, so both halves read)
          if (c.base && E.layer !== "w") { const nb = nBase.get(c.base); return [v, nb > 1 ? W(v) * 1.3 / nb : W(v)]; }
          return [v, c.group === "bus" || c.group === "rapid" ? W(v) * GROW(rl.get(v).length) : W(v)];
        }));
        let T = -GAP;
        for (const v of keys) T += wk.get(v) + GAP;
        const s = Math.min(1, capU / T);
        const pos = new Map(), sp = new Map(), sw = new Map();
        let x = -T / 2;
        // boats: no side-by-side lanes; ferry routes only meet at the docks, where shifting
        // lanes would put little kinks into otherwise straight crossings
        for (const v of keys) {
          const w = wk.get(v), list = rl.get(v), n = list.length;
          pos.set(v, E.layer === "w" ? 0 : (x + w / 2) * s);
          // each route's strand inside its corridor (Link lines: the whole half that is theirs)
          const own = CAT[v].base && E.layer !== "w" ? 1 : n; // (boats: WSF and the other ferries are drawn as before)
          list.forEach((i, j) => { sp.set(i, E.layer === "w" ? 0 : (x + (own === 1 ? w / 2 : (j + 0.5) * w / n)) * s); sw.set(i, (own === 1 ? w : w / n) * s); });
          x += w + GAP;
        }
        const tol = (zs <= 11.0 ? 2.4 : zs <= 11.5 ? 1.8 : 1.0) * mpp;
        const ck = `${zs}`;
        let simp = E.simp.get(ck);
        if (!simp) { simp = simplify(E.pts, tol, E.a === E.b); E.simp.set(ck, simp); }
        lay[E.k] = { keys, s, T: T * s, pos, shift: 0, simp, wk, rl, sp, sw };
      }
      const runs = (steps, key) => runsIn(lay, steps, key);

      // 2. slide whole bundles sideways so every route keeps its place through junctions: a
      //    corridor carries on in line, and where it splits each branch carries on from its own
      //    side of the wider line
      const cons = [], byEdge = new Map();
      for (const [i, e1, s1, e2, s2] of ROUTE_PAIRS) {
        if (filterSet && !filterSet.has(i) && i !== selIdx) continue;
        const A = lay[e1], B = lay[e2];
        if (!A || !B || !A.sp.has(i) || !B.sp.has(i)) continue;
        const v = VKEY(LINES[i].cat);
        const w = 1 / Math.min(A.rl.get(v).length, B.rl.get(v).length);
        const n = cons.push([i, e1, s1, e2, s2, w]) - 1;
        for (const e of [e1, e2]) { if (!byEdge.has(e)) byEdge.set(e, []); byEdge.get(e).push(n); }
      }
      const iters = zs <= 11.0 ? 8 : zs <= 11.5 ? 12 : 30;
      for (let it = 0; it < iters; it++) {
        for (const [e, list] of byEdge) {
          const Le = lay[e];
          let num = 0, den = 0.35 * Le.keys.length;
          for (const n of list) {
            const [i, e1, s1, e2, s2, w] = cons[n];
            const [o, so, se] = e1 === e ? [e2, s2, s1] : [e1, s1, s2];
            num += w * (se * so * (lay[o].sp.get(i) + lay[o].shift) - Le.sp.get(i));
            den += w;
          }
          const lim = 0.3 * Le.T + 0.5;
          Le.shift = EDGES[e].layer === "w" ? 0 : Math.max(-lim, Math.min(lim, num / den));
        }
      }

      // one ease length per junction: long enough for the biggest lane change of any route there
      const easeLen = new Map();
      const ek = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
      for (const [i, e1, s1, e2, s2] of cons) {
        const d = Math.abs(s2 * (lay[e2].sp.get(i) + lay[e2].shift) - s1 * (lay[e1].sp.get(i) + lay[e1].shift)) * S;
        const key = ek(e1, e2), L = Math.max(14, 3.4 * d, 6 * S);
        if (!(easeLen.get(key) >= L)) easeLen.set(key, L);
      }
      const easeAt = (a, b) => easeLen.get(ek(a, b)) || 0;

      // 3. draw corridors, and the selected route on top
      const feats = [], selFeats = [];
      // One solid band per service type on a street. Individual route lanes are retained
      // for the selected/previewed route, instead of drawing dozens of hairlines at once.
      const hrOf = (c) => (c.inner === "glass" ? 0 : c.inner === "solid" ? 0.3 : c.inner === "dots" ? 0.32 : c.inner === "ties" ? 0.62 : 0);
      const keyLane = (v) => (Lo) => [Lo.pos.get(v), Lo.wk.get(v) * Lo.s / 2];
      // One row of one-way arrows per bundle: where the one-way service types on a street all go
      // the same way, only the most important of them carries the chevrons (each band's own row
      // would land at its own spacing, a scatter of arrows across one street). Bands that go
      // opposite ways keep their own rows; two-way bands have none anyway.
      const arrowOwner = new Map();
      const arrowFor = (E) => {
        if (arrowOwner.has(E.k)) return arrowOwner.get(E.k);
        const oneway = (lay[E.k] ? lay[E.k].keys : []).filter((v) => E.kdir.get(v));
        const d0 = oneway.length > 1 ? E.kdir.get(oneway[0]) : 0;
        const owner = d0 && oneway.every((v) => E.kdir.get(v) === d0)
          ? oneway.reduce((a, v) => (CAT[v].prio < CAT[a].prio ? v : a)) : null;
        arrowOwner.set(E.k, owner);
        return owner;
      };
      // Spatial grid of active transit bands in metres so bike corridors clear nearby parallel bands.
      const TCELL = 120, tSegs = [], tGrid = new Map();
      const addTSeg = (coords, halfM) => {
        for (let i = 0; i < coords.length - 1; i++) {
          const ax = coords[i][0], ay = coords[i][1], bx = coords[i + 1][0], by = coords[i + 1][1];
          const len = Math.hypot(bx - ax, by - ay);
          if (len < 0.5) continue;
          const idx = tSegs.push({ ax, ay, bx, by, len, ux: (bx - ax) / len, uy: (by - ay) / len, halfM }) - 1;
          const x0 = Math.floor((Math.min(ax, bx) - halfM - 30) / TCELL), x1 = Math.floor((Math.max(ax, bx) + halfM + 30) / TCELL);
          const y0 = Math.floor((Math.min(ay, by) - halfM - 30) / TCELL), y1 = Math.floor((Math.max(ay, by) + halfM + 30) / TCELL);
          for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
            const key = `${cx},${cy}`;
            let bkt = tGrid.get(key);
            if (!bkt) tGrid.set(key, (bkt = []));
            bkt.push(idx);
          }
        }
      };
      for (const [v, chains] of KEY_CHAINS) {
        const c = CAT[v];
        if (!keyOn[v]) continue;
        const water = c.group === "water";
        for (const ch of chains) {
          for (const run of runs(ch, v)) {
            drawPath(keyLane(v), run, lay, S, (k, coords) => {
              if (coords.length < 2) return;
              const st = run[k], Lo = lay[st.E.k], w = Lo.wk.get(v) * Lo.s;
              const wm = w + 0.14 * Lo.s;
              if (p.bikes && zs > 11.5 && !water) addTSeg(coords, (wm / 2) * S);
              feats.push({ type: "Feature", properties: { r: -1, cat: v, e: st.E.k, zu,
                wm, cm: w + 0.55 * Lo.s,
                hm: water || c.inner === "glass" && Lo.rl.get(v).length > 1 ? 0 : w * hrOf(c),
                sh: water ? 0 : w + 0.55 * Lo.s, ws: w * S, n: Lo.rl.get(v).length,
                g: c.group, c: color(v), s: 20 - c.prio, d: c.dash ? 1 : 0, h: HMODE[c.inner] || 0,
                // each route's strand in this band: "route:metres to the right of the band's centre
                // line, looking along the line as drawn", so the page can tell which route is under
                // the pointer instead of treating the band as one shared street
                so: water ? "" : Lo.rl.get(v).map((i) => i + ":" + ((st.fwd ? 1 : -1) * (Lo.sp.get(i) - Lo.pos.get(v)) * S).toFixed(1)).join(","),
                ar: water || (arrowFor(st.E) || v) !== v ? 0 : arrow(st.E.kdir.get(v), st.fwd) },
                geometry: { type: "LineString", coordinates: coords.map(toLL) } });
            }, water, !water, easeAt);
          }
        }
      }
      // one route, in its own strand
      const strand = (i) => (Lo) => [Lo.sp.get(i), Lo.sw.get(i) / 2];
      if (selIdx >= 0) {
        const c = CAT[selKey], col = focusColor(selKey);
        for (const ch of ROUTE_CHAINS[selIdx]) {
          for (const run of runs(ch, selIdx)) {
            drawPath(strand(selIdx), run, lay, S, (k, coords) => {
              if (coords.length < 2) return;
              selFeats.push({ type: "Feature", properties: { r: selIdx, cat: selKey, e: run[k].E.k, zu, c: col, d: c.dash ? 1 : 0, ar: c.group === "water" ? 0 : arrow(run[k].E.dirOf(selIdx), run[k].fwd),
                wm: c.w + 1.8, cm: c.w + 3.4, gm: c.w + 8, hm: c.inner === "glass" ? 0 : (c.w + 1.8) * 0.3 },
              geometry: { type: "LineString", coordinates: coords.map(toLL) } });
            }, c.group === "water", false, easeAt);
          }
        }
      }
      // bike routes: one line per piece, beside the bundle where it shares a transit street
      const bikes = [];
      if (p.bikes) {
        const tol = (zs <= 11.5 ? 1.2 : 0.6) * mpp, ck = `${zs}${smooth}`;
        for (const B of BIKES) {
          if (B.bb[2] < V[0] || B.bb[0] > V[2] || B.bb[3] < V[1] || B.bb[1] > V[3]) continue;
          const bw = p.bikes[B.k] || 1.3, steps = [], blay = [];
          B.steps.forEach((st, j) => {
            const Lo = st.e >= 0 ? lay[st.e] : null;
            let simp;
            if (Lo) {
              // exactly the centre line this view draws the street's bundle on (the same points,
              // simplified the same way drawPath simplifies it), cut where the bike line joins and
              // leaves it: so the bike line runs parallel to the bundle, not merely near it
              const hwk = (Lo.T / 2 + Math.abs(Lo.shift)) * S;
              const E = EDGES[st.e];
              const full = Lo.simp.length > 2 ? curve(simplify(Lo.simp, Math.min(0.25 * (1.25 * hwk + 6), 12), E.a === E.b), S) : Lo.simp;
              simp = subPath(full, st.f0, st.f1, Math.max(3, 1.5 * S));
            } else {
              // its own line, or a street whose transit this view doesn't show
              simp = st.simp.get(ck);
              if (!simp) { simp = curve(simplify(st.e >= 0 ? subPath(EDGES[st.e].pts, st.f0, st.f1) : st.pts, tol), S); st.simp.set(ck, simp); }
            }
            if (simp.length < 2) return;
            // the bundle's centre, as an offset to the right of the direction of travel
            const along = st.f1 >= st.f0 ? 1 : -1;
            // how wide the bundle's outermost band on the bike line's side is
            const side = st.side || 1;
            let wo = 0;
            if (Lo && Lo.keys.length) {
              const out = Lo.keys.reduce((a, v) => (along * side * (Lo.pos.get(v) - Lo.pos.get(a)) > 0 ? v : a));
              wo = Lo.wk.get(out) * Lo.s;
            }
            // a path that runs a little way off the street comes in toward it by about 14 pixels'
            // worth: so where the map is zoomed out it lies flush against the band like a lane on the
            // street, and zoomed in it slides out toward its own place, continuously with the zoom
            blay.push({ T: Lo ? Lo.T : 0, s: Lo ? Lo.s : 1, wo, shift: Lo ? along * Lo.shift : 0, side,
              // (on a street whose transit this view doesn't show, it keeps its whole real distance)
              far: st.d ? (Lo ? Math.max(0, Math.abs(st.d) - 14 * mpp) : Math.abs(st.d)) : 0, free: st.e < 0, simp, keep: true });
            steps.push({ E: { k: blay.length - 1, a: `b${j}a`, b: `b${j}b` }, fwd: true });
          });
          // Beside a bundle: flush against its outer edge (0.07 * Lo.s beyond Lo.wo / 2), while
          // clearParallelCorridors keeps colliding adjacent bands strictly outside combined envelopes.
          const lane = (Lo) => {
            if (!Lo.T && !Lo.far) return [0, bw / 2, 0];
            const edge = Lo.T > 0 ? Lo.wo / 2 + 0.07 * Lo.s + bw / 2 : 0, flush = Lo.T > 0 ? Lo.T / 2 + edge - Lo.wo / 2 : 0;
            const far = Lo.far ? Lo.far / S - Lo.side * Lo.shift : 0;
            // where the path keeps its own distance, a corner doesn't move it
            return far > flush ? [Lo.side * far, bw / 2, Lo.side * far + Lo.shift] : [Lo.side * flush, bw / 2, Lo.side * edge];
          };
          const ease = (Lo) => { const o = Math.abs(lane(Lo)[0] + Lo.shift) * S; return o < 0.5 ? 0 : Math.max(20, 3.4 * o, 6 * S); };
          const glide = (pts, J, Lh, atEnd, capFrac = 0.85) => {
            const q = atEnd ? pts.slice().reverse() : pts;
            const cum = cumLen(q), tot = cum[cum.length - 1];
            if (tot < 2) return pts;
            const sCut = Math.min(Lh, tot * capFrac);
            const mid = pointAt(q, cum, sCut);
            const tail = [];
            for (let i = 1; i < q.length; i++) if (cum[i] > sCut + 0.5) tail.push(q[i]);
            // Guard against a seam-reversal hook when J meets q obliquely at a junction.
            const out = tail.length ? [J, mid, ...tail] : [J, q[q.length - 1]];
            return atEnd ? out.reverse() : out;
          };
          if (!steps.length) continue;
          let coords;
          if (zs <= 11.5) {
            coords = [];
            for (const b of blay) {
              for (let i = coords.length && b.simp.length ? 1 : 0; i < b.simp.length; i++) coords.push(b.simp[i]);
            }
            if (coords.length < 2) continue;
          } else {
            for (let k = 0; k < blay.length; k++) {
              if (!blay[k].free) continue;
              const A = blay[k - 1], Bn = blay[k + 1];
              const both = A && !A.free && Bn && !Bn.free;
              const cap = both ? 0.45 : 0.85;
              if (A && !A.free) { const Lh = ease(A); if (Lh) blay[k].simp = glide(blay[k].simp, A.simp[A.simp.length - 1], Lh, false, cap); }
              if (Bn && !Bn.free) { const Lh = ease(Bn); if (Lh) blay[k].simp = glide(blay[k].simp, Bn.simp[0], Lh, true, cap); }
            }
            const rawCoords = [];
            drawPath(lane, steps, blay, S, (k, c) => {
              for (let i = rawCoords.length && c.length ? 1 : 0; i < c.length; i++) rawCoords.push(c[i]);
            }, false, false, null);
            if (rawCoords.length < 2) continue;
            coords = clearParallelCorridors(rawCoords, (bw / 2) * S, tGrid, tSegs, TCELL, S);
            if (coords.length < 2) continue;
          }
          bikes.push({ type: "Feature", properties: { b: B.b, p: B.p, np: B.np, k: B.k, n: B.n, nl: B.nl, zu, wm: bw, cm: bw + 0.55 },
            geometry: { type: "LineString", coordinates: coords.map(toLL) } });
        }
      }
      last = { lay, S, z, W, easeAt, zu, colors: p.colors, focusColors: p.focusColors };

      // 4. route-number tags. Connected blocks carrying the same routes form one stretch; a
      //    stretch gets one tag (on its longest block), plus repeats along long blocks, and the
      //    same set of numbers never repeats close to itself.
      const TD = p.tags;
      const labelKey = (v) => CAT[v].group !== "bus" || zNow >= TD.busZ;
      const labels = [], selLabels = [];
      const tagKey = new Map();
      for (const E of EDGES) {
        const Lo = lay[E.k];
        if (!Lo || Lo.collapsed) continue;
        const rs = [];
        for (const v of Lo.keys) {
          if (labelKey(v) && keyOn[v]) {
            for (const i of (Lo.rl.get(v) || [])) {
              if (!filterSet || filterSet.has(i) || i === selIdx) rs.push(i);
            }
          }
        }
        if (!rs.length) continue;
        rs.sort(tagOrder);
        tagKey.set(E.k, { k: `${p.theme}:${rs.join(".")}`, p: CAT[VKEY(LINES[rs[0]].cat)].prio, rs });
      }
      const parent = new Map();
      const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
      const firstAt = new Map();
      for (const [e, t] of tagKey) {
        parent.set(e, e);
        for (const node of [EDGES[e].a, EDGES[e].b]) {
          const key = `${node}|${t.k}`;
          if (firstAt.has(key)) parent.set(find(e), find(firstAt.get(key))); else firstAt.set(key, e);
        }
      }
      const best = new Map();
      for (const e of tagKey.keys()) { const root = find(e); if (!best.has(root) || EDGES[e].len > EDGES[best.get(root)].len) best.set(root, e); }
      const minGap = TD.gap * mpp, every = TD.every * mpp;
      const anyGap = (TD.any || 0) * mpp, cell = Math.max(anyGap, 1), grid = new Map();
      const crowded = (q) => {
        if (!anyGap) return false;
        const gx = Math.floor(q[0] / cell), gy = Math.floor(q[1] / cell);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          for (const o of grid.get(`${gx + dx},${gy + dy}`) || []) if (Math.hypot(o[0] - q[0], o[1] - q[1]) < anyGap) return true;
        }
        return false;
      };
      const remember = (q) => { const key = `${Math.floor(q[0] / cell)},${Math.floor(q[1] / cell)}`; if (!grid.has(key)) grid.set(key, []); grid.get(key).push(q); };
      const placed = new Map();
      // trains, RapidRide and frequent buses claim their space first, then longer stretches first
      const cands = [...tagKey].filter(([e]) => best.get(find(e)) === e || EDGES[e].len >= 700)
        .sort((x, y) => (x[1].p - y[1].p) || (EDGES[y[0]].len - EDGES[x[0]].len));
      for (const [e, t] of cands) {
        const E = EDGES[e];
        const cum = E.cum || (E.cum = cumLen(E.pts));
        const near = placed.get(t.k) || [];
        placed.set(t.k, near);
        const n = Math.max(1, Math.floor(E.len / every));
        const order = [...Array(n).keys()].sort((i, j) => Math.abs(i - (n - 1) / 2) - Math.abs(j - (n - 1) / 2));
        for (const i of order) {
          const d = E.len * (i + 0.5) / n, q = pointAt(E.pts, cum, d);
          if (near.some((o) => Math.hypot(o[0] - q[0], o[1] - q[1]) < minGap) || crowded(q)) continue;
          near.push(q);
          remember(q);
          // the numbers read in the same order as the lines they sit on: left to right across
          // a north-south street, top to bottom across an east-west one
          const q1 = pointAt(E.pts, cum, Math.max(0, d - 10)), q2 = pointAt(E.pts, cum, Math.min(E.len, d + 10));
          const dx = q2[0] - q1[0], dy = q2[1] - q1[1], L = Math.hypot(dx, dy) || 1, nx = dy / L, ny = -dx / L;
          const Lo = lay[e], vertical = Math.abs(dy) >= Math.abs(dx);
          const side = (i) => { const o = Lo.sp.has(i) ? Lo.sp.get(i) : 0; return vertical ? nx * o : -ny * o; };
          const ordered = t.rs.slice().sort((a, b) => (side(a) - side(b)) || tagOrder(a, b));
          // Keep the badges themselves upright.  A vertical corridor receives a
          // stacked/grid badge sprite so parallel services do not form a long
          // horizontal bar across the road.
          labels.push({ type: "Feature", properties: { k: `${p.theme}:${ordered.join(".")}:${vertical ? "v" : "h"}`, p: t.p }, geometry: { type: "Point", coordinates: toLL(q) } });
        }
      }
      // the selected route's own tag: along its whole path about every 550 px, never two within ~380 px
      if (selIdx >= 0) {
        const gap = Math.max(760, TD.gap * 1.3) * mpp, step = Math.max(900, TD.every) * mpp, pts = [];
        for (const E of EDGES.filter((x) => x.l.includes(selIdx)).sort((a, b) => b.len - a.len)) {
          const cum = E.cum || (E.cum = cumLen(E.pts));
          const n = Math.max(1, Math.floor(E.len / step));
          for (let i = 0; i < n; i++) {
            const q = pointAt(E.pts, cum, E.len * (i + 0.5) / n);
            if (pts.some((o) => Math.hypot(o[0] - q[0], o[1] - q[1]) < gap)) continue;
            pts.push(q);
            selLabels.push({ type: "Feature", properties: { k: `${p.theme}:${selIdx}` }, geometry: { type: "Point", coordinates: toLL(q) } });
          }
        }
      }
      return { feats, selFeats, labels, selLabels, selIdx, zs, bikes };
    }
    // Paths of routes in the last view, in their lanes, exactly over their corridor lines (for
    // hover previews).
    function routePaths(idxs) {
      if (!last) return [];
      const { lay, S, W, easeAt, zu, colors, focusColors } = last, out = [];
      for (const idx of idxs) {
        if (!LINES[idx]) continue;
        const v = dkey(LINES[idx]), c = CAT[v] || CAT.link;
        // drawn as one line of its type would be, centered on its own strand
        const wide = c.group === "bus" || c.group === "rapid";
        for (const ch of ROUTE_CHAINS[idx]) {
          for (const run of runsIn(lay, ch, idx)) {
            drawPath((Lo) => [Lo.sp.get(idx), Lo.sw.get(idx) / 2], run, lay, S, (k, coords) => {
              if (coords.length < 2) return;
              const Lo = lay[run[k].E.k], w = wide ? Math.min(Lo.wk.get(v), W(v)) * Lo.s : Lo.sw.get(idx);
              out.push({ type: "Feature", properties: { r: idx, cat: v, e: run[k].E.k, zu, c: (focusColors && focusColors[v]) || colors[v] || colors.link || colors.local, d: c.dash ? 1 : 0,
                ar: c.group === "water" ? 0 : arrow(run[k].E.dirOf(idx), run[k].fwd), wm: w + 0.14, cm: w + 0.55, gm: w + 2.8 },
              geometry: { type: "LineString", coordinates: coords.map(toLL) } });
            }, c.group === "water", false, easeAt);
          }
        }
      }
      return out;
    }
    const routePath = (idx) => routePaths([idx]);
    // The chosen route from end to end, laid out alone: what shows of it past the view's own lines
    // while zooming out. The layout on screen stays the last one, which hover paths are read from.
    function wholeRoute(p) {
      const was = last, wasSmooth = smooth;
      try { return build({ ...p, view: [-1e6, -1e6, 1e6, 1e6], routeFilter: [p.selIdx], bikes: null, light: true }).selFeats; }
      finally { last = was; smooth = wasSmooth; }
    }
    return { build, wholeRoute, routePath, routePaths, strandStats };
  }

  return { LAT0, LON0, KX, KY, MPP0, toM, toLL, VKEY, cumLen, prepEdges, createEngine };
})();

// In a worker: answer the page's messages ("init" once, then "build" per view).
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  let engine = null, buildId = 0, lastZoom = null;
  self.onmessage = (e) => {
    const m = e.data;
    if (!m || typeof m !== "object" || typeof m.type !== "string") return;
    try {
      if (m.type === "init") {
        if (m.ribbonsURL && typeof KCTMRibbons === "undefined") {
          const u = new URL(String(m.ribbonsURL), self.location.href);
          if (u.origin !== self.location.origin) throw new Error("Untrusted script origin");
          importScripts(u.href);
        }
        engine = KCTMGeom.createEngine(m.init);
        self.postMessage({ type: "ready" });
      } else if (m.type === "route" && engine) {
        const feats = engine.routePaths(m.idxs);
        const mesh = typeof KCTMRibbons !== "undefined" ? KCTMRibbons.compile(feats, { hover: true, widthScale: 1.65, zoom: lastZoom }) : null;
        self.postMessage({ type: "route", id: m.id, buildId, feats, mesh }, mesh ? mesh.map((b) => b.data.buffer) : []);
      } else if (m.type === "under" && engine) {
        // the whole network once, lightly, to draw around the view's own lines while zooming out
        // (asked of a worker of its own, see planUnder in app.js)
        const t0 = performance.now(), out = engine.build(m.p);
        const mesh = typeof KCTMRibbons !== "undefined" ? KCTMRibbons.compile(out.feats, { zoom: 10 }) : null; // no shadows
        self.postMessage({ type: "under", ms: performance.now() - t0, zu: out.feats.length ? out.feats[0].properties.zu : 0, mesh }, mesh ? mesh.map((b) => b.data.buffer) : []);
      } else if (m.type === "build" && engine) {
        const t = Date.now();
        lastZoom = m.p.zNow;
        const out = engine.build(m.p);
        buildId = m.id;
        const mesh = typeof KCTMRibbons !== "undefined" ? KCTMRibbons.compile(out.feats, { zoom: m.p.zNow }) : null;
        const selMesh = typeof KCTMRibbons !== "undefined" ? KCTMRibbons.compile(out.selFeats, { selected: true, zoom: m.p.zNow }) : null;
        const transfer = [...(mesh || []), ...(selMesh || [])].map((b) => b.data.buffer);
        self.postMessage({ type: "built", id: m.id, ms: Date.now() - t, ...out, mesh, selMesh }, transfer);
        if (m.p.selIdx >= 0 && mesh) { // (after the answer, which doesn't wait for it)
          const far = KCTMRibbons.compile(engine.wholeRoute(m.p), { selected: true, zoom: m.p.zNow });
          self.postMessage({ type: "selfar", id: m.id, mesh: far }, far.map((b) => b.data.buffer));
        }
      } else {
        self.postMessage({ type: "error", id: m.id, message: "Unhandled worker message" });
      }
    } catch (err) {
      self.postMessage({ type: "error", id: m.id, message: String(err && err.message || err) });
    }
  };
}
