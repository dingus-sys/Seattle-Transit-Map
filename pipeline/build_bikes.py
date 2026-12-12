"""Place the bike network beside the transit lines: site/data/bikes.json.

A bike lane on a street with buses was drawn from its own survey line, a few metres off the
street the bus band is drawn on and not quite parallel to it, so the two crossed, gapped and
overlapped. Here every bike line (pipeline/bikes_clean.json; the pieces of one route and one kind
that meet end to end are walked as one line) is walked every few metres; where it runs along a
street segment of the transit network (within ATTACH_M, the same way) it is tied to that segment:
from where to where along it (fractions, so the page's own projection is used) and on which side.
The page then draws it with the segment's own geometry, flush against the outside of whatever
bundle of lines that segment shows in the current view, and on its own line where no transit runs.

Where it leaves one street segment for the next one through the junction they share, or leaves a
segment for a few metres and comes back to it (a crossing, a jog round a bus island), or ends a
few metres past the end of its run along a street, it stays with the bundle: those short stretches
on its own line drew loops and hooks beside the band. Run after the network is built (build_all.py).

bikes.json: {net: network.json's hash, routes: [{n: name, k: kind, km}], pieces: [{b: route, k: kind,
  p: index into props, n: streets it runs along, s: [[edge, from, to, side(, off)] | [-1, [lon, lat], ...]]}],
  props: [source properties], stats: {sdot_miles: {kind: miles in SDOT's own network}, fetched}
  (the key's shares)}
  side: +1 right of the direction of travel, -1 left. off: its own distance from the street (m), when
  that is more than SLACK_M.
"""
import hashlib
import json
import math
import os
import sys
from collections import defaultdict

import numpy as np
import shapely
import shapely.ops
from pyproj import Transformer
from shapely.geometry import LineString
from shapely.strtree import STRtree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from config import SITE  # noqa: E402

CLEAN = os.path.join(HERE, "bikes_clean.json")
fwd = Transformer.from_crs(4326, 32610, always_xy=True)
inv = Transformer.from_crs(32610, 4326, always_xy=True)
STEP = 4.0
ATTACH_M = 35.0     # a bike line this close to a transit street, the same way, runs along it (a lane on
                    # the far roadway of a divided street, a trail across a verge or a parking strip)
SLACK_M = 12.0      # ...and one further off than this keeps its own distance where the map is zoomed in
                    # far enough to show it (flush against the band while the band is wider than that)
MIN_RUN = 30.0      # shorter stretches along a street are crossings, not shared streets
FAR_RUN = 120.0     # ...and a path further off than SLACK_M runs beside the street only for this long
BRIDGE_M = 150.0    # a stretch off the bundle shorter than this, between two runs along it, stays on it
TAIL_M = 40.0       # ...and so does one at either end of a line
END_M = 20.0        # a line ending this close to a transit street runs on to it
WATER_CATS = {"ferry", "watertaxi"}
SKIP_RAIL = {"sounder", "amtrak"}


def to_m(coords):
    a = np.asarray(coords, float)
    x, y = fwd.transform(a[:, 0], a[:, 1])
    return np.column_stack([x, y])


def to_ll(pts):
    lon, lat = inv.transform(pts[:, 0], pts[:, 1])
    return [[round(float(a), 6), round(float(b), 6)] for a, b in zip(lon, lat)]


def resample(pts, step=STEP):
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    n = max(2, int(math.ceil(d[-1] / step)) + 1)
    s = np.linspace(0, d[-1], n)
    return np.column_stack([np.interp(s, d, pts[:, 0]), np.interp(s, d, pts[:, 1])])


def runs(vals):
    out, i = [], 0
    while i < len(vals):
        j = i
        while j < len(vals) and vals[j] == vals[i]:
            j += 1
        out.append((vals[i], i, j))
        i = j
    return out


def chains(feats):
    """The pieces of one route and one kind that meet end to end (clean_bikes.py puts the ends of
    joined pieces on one point), in order: each chain is [(feature index, reversed), ...]."""
    groups = defaultdict(list)
    for i, f in enumerate(feats):
        groups[(f["properties"]["b"], f["properties"]["k"])].append(i)
    out = []
    for idx in groups.values():
        at = defaultdict(list)
        for i in idx:
            c = feats[i]["geometry"]["coordinates"]
            at[tuple(c[0])].append((i, 0))
            at[tuple(c[-1])].append((i, 1))
        seen = set()

        def walk(i, rev):
            ch = []
            while i is not None and i not in seen:
                seen.add(i)
                ch.append((i, rev))
                c = feats[i]["geometry"]["coordinates"]
                end = tuple(c[0] if rev else c[-1])
                nxt = [x for x in at[end] if x[0] != i and x[0] not in seen]
                if len(at[end]) != 2 or not nxt:
                    break
                i, rev = nxt[0][0], nxt[0][1] == 1
            return ch
        # start at an end that meets nothing (or a junction), then whatever is left (loops)
        for i in idx:
            c = feats[i]["geometry"]["coordinates"]
            for e, rev in ((tuple(c[0]), False), (tuple(c[-1]), True)):
                if i not in seen and len(at[e]) != 2:
                    out.append(walk(i, rev))
        for i in idx:
            if i not in seen:
                out.append(walk(i, False))
    return [ch for ch in out if ch]


CHORD_M = 15.0  # longest arm a sharp corner between two steps is cut back by


def _prune_spikes_m(pts, max_ang=125.0, max_arm=50.0):
    """Drop sharp out-and-back foldback spurs (>max_ang with arm <max_arm) cleanly."""
    if len(pts) < 3:
        return pts
    arr = np.asarray(pts, float)
    min_cos = math.cos(math.radians(max_ang))
    changed = True
    while changed and len(arr) >= 3:
        changed = False
        kept = [arr[0]]
        i = 1
        while i < len(arr) - 1:
            ax, ay = arr[i][0] - kept[-1][0], arr[i][1] - kept[-1][1]
            bx, by = arr[i + 1][0] - arr[i][0], arr[i + 1][1] - arr[i][1]
            la, lb = math.hypot(ax, ay), math.hypot(bx, by)
            if la < 0.3 or lb < 0.3:
                changed = True
                i += 1
                continue
            if (ax * bx + ay * by) / (la * lb) < min_cos and min(la, lb) < max_arm:
                changed = True
                i += 1
                continue
            kept.append(arr[i])
            i += 1
        kept.append(arr[-1])
        arr = np.asarray(kept, float)
    return arr


def main():
    net_path = os.path.join(SITE, "data", "network.json")
    with open(net_path) as fp:
        net = json.load(fp)
    with open(os.path.join(SITE, "data", "routes.json")) as fp:
        cats = {r["id"]: r["cat"] for r in json.load(fp)["routes"]}
    lines = net["lines"]
    # Surface transit streets come first; grade-parallel Link corridors follow so trails beside
    # Light Rail (SODO Trail, East Lake Sammamish) can align outside Link ribbons, and crowded()
    # sees both surface and rail corridors.
    edges, eidx, rail_edges, rail_eidx = [], [], [], []
    for k, e in enumerate(net["edges"]):
        c0 = cats.get(lines[e["l"][0]])
        if c0 in WATER_CATS or c0 in SKIP_RAIL:
            continue
        ls = LineString(to_m(e["c"]))
        if c0 == "link":
            rail_edges.append(ls)
            rail_eidx.append(k)
        else:
            edges.append(ls)
            eidx.append(k)
    n_surf = len(edges)
    edges.extend(rail_edges)
    eidx.extend(rail_eidx)
    tree, E = STRtree(edges), np.asarray(edges, dtype=object)
    ends = [(tuple(net["edges"][k]["c"][0]), tuple(net["edges"][k]["c"][-1])) for k in eidx]
    with open(CLEAN) as fp:
        clean = json.load(fp)
    feats = clean["features"]
    props, routes, pieces = [], {}, []
    pkey = {}
    attached_m = total_m = 0.0

    def prop_index(p):
        own = {k: v for k, v in p.items() if k not in ("b", "bn", "bkm", "k", "bk")}
        key = json.dumps(own, sort_keys=True)
        if key not in pkey:
            pkey[key] = len(props)
            props.append(own)
        return pkey[key]

    for ch in chains(feats):
        parts = []
        for i, rev in ch:
            c = to_m(feats[i]["geometry"]["coordinates"])
            parts.append(c[::-1] if rev else c)
        line = _prune_spikes_m(np.vstack([parts[0]] + [p[1:] for p in parts[1:]]))
        if LineString(line).length < 1:
            continue
        # the chain's own details: those of its longest piece
        main_i = max(ch, key=lambda x: LineString(feats[x[0]]["geometry"]["coordinates"]).length)[0]
        p = feats[main_i]["properties"]
        b = p["b"]
        routes.setdefault(b, {"n": p["bn"], "k": p["bk"], "km": p["bkm"]})
        pts = resample(line)
        n = len(pts)
        g = np.gradient(pts, axis=0)
        hd = np.arctan2(g[:, 1], g[:, 0])
        # nearest transit street segment the same way, per sample
        best = np.full(n, -1)
        bestd = np.full(n, np.inf)
        loc = np.zeros(n)
        along = np.zeros(n, bool)  # going the segment's own way
        sd = np.zeros(n)  # how far to the right of travel the line is from the segment (metres)
        pi, wi = tree.query(shapely.points(pts), predicate="dwithin", distance=ATTACH_M)
        if len(pi):
            G = E[wi]
            P = shapely.points(pts[pi])
            L = shapely.length(G)
            lc = shapely.line_locate_point(G, P)
            q = shapely.get_coordinates(shapely.line_interpolate_point(G, lc))
            qa = shapely.get_coordinates(shapely.line_interpolate_point(G, np.maximum(0, lc - 2)))
            qb = shapely.get_coordinates(shapely.line_interpolate_point(G, np.minimum(L, lc + 2)))
            eh = np.arctan2(qb[:, 1] - qa[:, 1], qb[:, 0] - qa[:, 0])
            dd = np.abs((eh - hd[pi] + np.pi) % (2 * np.pi) - np.pi)
            par = np.minimum(dd, np.pi - dd) < math.radians(22)
            dist = np.hypot(q[:, 0] - pts[pi, 0], q[:, 1] - pts[pi, 1])
            is_trail = p["k"] in ("trail", "unpaved")
            for t in np.nonzero(par)[0]:
                w = wi[t]
                if w >= n_surf and not is_trail:
                    continue
                i = pi[t]
                # Stay on the segment already followed when about as close; prefer surface streets over Link when both fit.
                d = dist[t] - (1.5 if i and best[i - 1] == w else 0) + (8.0 if w >= n_surf else 0.0)
                if d < bestd[i]:
                    bestd[i], best[i] = d, w
                    loc[i] = lc[t] / max(L[t], 1e-9)
                    along[i] = dd[t] < math.pi / 2
                    # left of the segment's own direction is positive in x-east/y-north metres
                    left = (qb[t, 0] - qa[t, 0]) * (pts[i, 1] - q[t, 1]) - (qb[t, 1] - qa[t, 1]) * (pts[i, 0] - q[t, 0]) > 0
                    sd[i] = dist[t] * (1 if left != along[i] else -1)
        # drop short stretches: crossings and brushes past a junction, and a path that only comes
        # within reach of a street for a moment (it isn't running beside it)
        for v, i, j in runs(best.tolist()):
            if v >= 0 and (j - i) * STEP < (FAR_RUN if abs(float(np.median(sd[i:j]))) > SLACK_M else MIN_RUN):
                best[i:j] = -1

        def node(v, start, fw):
            """The junction where a run along segment v starts (start) or ends, going its own way (fw)."""
            a, z = ends[v]
            return (a if fw else z) if start else (z if fw else a)

        def frac(v, nd):
            return 0.0 if ends[v][0] == nd else 1.0

        # stay with the bundle over short stretches off it
        rr = runs(best.tolist())
        for t, (v, i, j) in enumerate(rr):
            if v >= 0:
                continue
            gap = (j - i) * STEP
            A = rr[t - 1][0] if t > 0 else -1
            B = rr[t + 1][0] if t < len(rr) - 1 else -1
            if A >= 0 and B >= 0 and gap < BRIDGE_M:
                if A == B:  # off the same segment and back on: along it all the way
                    best[i:j] = A
                    loc[i:j] = np.linspace(loc[i - 1], loc[j], j - i + 2)[1:-1]
                    along[i:j] = along[i - 1]
                    sd[i:j] = (sd[i - 1] + sd[j]) / 2
                    continue
                na, nb = node(A, False, along[i - 1]), node(B, True, along[j])
                if na == nb:  # on to the next segment through the junction they share
                    h = (i + j) // 2
                    best[i:h], best[h:j] = A, B
                    loc[i:h] = np.linspace(loc[i - 1], frac(A, na), h - i + 1)[1:]
                    loc[h:j] = np.linspace(frac(B, nb), loc[j], j - h + 1)[:-1]
                    along[i:h], along[h:j] = along[i - 1], along[j]
                    sd[i:h], sd[h:j] = sd[i - 1], sd[j]
            elif gap < TAIL_M and (A >= 0) != (B >= 0) and (i == 0 or j == n):
                # a short end past the run along a street: on along the street, as far as it goes
                if A >= 0:
                    L = E[A].length
                    s = 1 if along[i - 1] else -1
                    best[i:j], along[i:j], sd[i:j] = A, along[i - 1], sd[i - 1]
                    loc[i:j] = np.clip(loc[i - 1] + s * STEP * np.arange(1, j - i + 1) / L, 0, 1)
                else:
                    L = E[B].length
                    s = 1 if along[j] else -1
                    best[i:j], along[i:j], sd[i:j] = B, along[j], sd[j]
                    loc[i:j] = np.clip(loc[j] - s * STEP * np.arange(j - i, 0, -1) / L, 0, 1)
        local_tmp = {k: i for i, k in enumerate(eidx)}

        def clean_free_coords(pts_m):
            c = _prune_spikes_m(pts_m)
            c = _prune_spikes_m(to_m(to_ll(c)))
            return to_ll(c)

        def push_step(st):
            if steps:
                p_prev = to_m([steps[-1][-1]])[0] if steps[-1][0] < 0 else np.asarray(
                    E[local_tmp[steps[-1][0]]].interpolate(steps[-1][2] * E[local_tmp[steps[-1][0]]].length).coords[0]
                )
                p_cur = to_m([st[1]])[0] if st[0] < 0 else np.asarray(
                    E[local_tmp[st[0]]].interpolate(st[1] * E[local_tmp[st[0]]].length).coords[0]
                )
                gap_m = float(np.hypot(*(p_cur - p_prev)))
                if gap_m > 3.0:
                    if st[0] < 0 and steps[-1][0] >= 0:
                        ll = clean_free_coords(np.vstack([p_prev, to_m(st[1:])]))
                        if len(ll) < 2:
                            return
                        st = [-1] + ll
                    elif st[0] >= 0 and steps[-1][0] < 0:
                        ll = clean_free_coords(np.vstack([to_m(steps[-1][1:]), p_cur]))
                        if len(ll) >= 2:
                            steps[-1] = [-1] + ll
                    elif gap_m < 200.0:
                        steps.append([-1] + to_ll(np.vstack([p_prev, p_cur])))
            steps.append(st)

        def step_line(st):
            """A step along a segment as metres in travel order, and the segment's length."""
            g = E[local_tmp[st[0]]]
            L = g.length
            a, z = st[1] * L, st[2] * L
            c = np.asarray(shapely.ops.substring(g, min(a, z), max(a, z)).coords)
            return (c[::-1] if a > z else c), L

        def end_at(st, f):
            g = E[local_tmp[st[0]]]
            return np.asarray(g.interpolate(f * g.length).coords[0])

        def sharp(u, w, deg=135):
            lu, lw = float(np.hypot(*u)), float(np.hypot(*w))
            return lu >= 0.5 and lw >= 0.5 and float(u @ w) / (lu * lw) < math.cos(math.radians(deg))

        def trim_folds(steps):
            """Where two steps meet, the line must not turn back on itself or turn sharper than 135
            degrees. A junction whose node overshoots the corner (both segments run on a few metres
            past where the line turns) sent the line out to the node and straight back: both steps
            stop where they part instead. A sharp corner between two short arms at a junction is cut
            with a short straight chord, as push_step bridges a gap (Dec 2026: 5th Ave NE, Eastrail,
            Lake to Lake Trail, Beacon Ave S, 16th Ave SW, MLK Jr Way S, Sammamish River Trail)."""
            k = 0
            while k < len(steps) - 1:
                s1, s2 = steps[k], steps[k + 1]
                if s1[0] >= 0 and s2[0] >= 0:
                    orig = (s1[2], s2[1])
                    for _ in range(8):  # an overshoot traced both ways: trim the overlap
                        c1, L1 = step_line(s1)
                        c2, L2 = step_line(s2)
                        if len(c1) < 2 or len(c2) < 2 or not sharp(c1[-1] - c1[-2], c2[1] - c2[0], 170):
                            break
                        d = min(float(np.hypot(*(c1[-1] - c1[-2]))), float(np.hypot(*(c2[1] - c2[0]))))
                        if d + 1.0 >= abs(s1[2] - s1[1]) * L1 or d + 1.0 >= abs(s2[2] - s2[1]) * L2:
                            break
                        s1[2] = round(s1[2] - math.copysign(d / L1, s1[2] - s1[1]), 5)
                        s2[1] = round(s2[1] + math.copysign(d / L2, s2[2] - s2[1]), 5)
                    if float(np.hypot(*(end_at(s1, s1[2]) - end_at(s2, s2[1])))) > 3.0:
                        s1[2], s2[1] = orig
                    c1, L1 = step_line(s1)
                    c2, L2 = step_line(s2)
                    if len(c1) >= 2 and len(c2) >= 2 and sharp(c1[-1] - c1[-2], c2[1] - c2[0]):
                        a1 = min(CHORD_M, float(np.hypot(*(c1[-1] - c1[-2]))))
                        a2 = min(CHORD_M, float(np.hypot(*(c2[1] - c2[0]))))
                        if a1 + 1.0 < abs(s1[2] - s1[1]) * L1 and a2 + 1.0 < abs(s2[2] - s2[1]) * L2:
                            s1[2] = round(s1[2] - math.copysign(a1 / L1, s1[2] - s1[1]), 5)
                            s2[1] = round(s2[1] + math.copysign(a2 / L2, s2[2] - s2[1]), 5)
                            steps.insert(k + 1, [-1] + to_ll(np.vstack([end_at(s1, s1[2]), end_at(s2, s2[1])])))
                            k += 1
                elif s1[0] >= 0 and s2[0] < 0 and len(s1) == 4:  # on to its own line: drop its points that go back
                    F = to_m(s2[1:])
                    q = end_at(s1, s1[2])
                    if float(np.hypot(*(F[0] - q))) >= 0.5:  # the join itself is a segment of the line
                        F = np.vstack([q, F])
                    for _ in range(8):
                        c1, L1 = step_line(s1)
                        if len(F) < 3 or len(c1) < 2 or not sharp(c1[-1] - c1[-2], F[1] - F[0]):
                            break
                        d = min(float(np.hypot(*(c1[-1] - c1[-2]))), float(np.hypot(*(F[1] - F[0]))))
                        if d + 1.0 >= abs(s1[2] - s1[1]) * L1:
                            break
                        s1[2] = round(s1[2] - math.copysign(d / L1, s1[2] - s1[1]), 5)
                        F = np.vstack([end_at(s1, s1[2]), F[2:]])
                    steps[k + 1] = [-1] + to_ll(F)
                elif s1[0] < 0 and s2[0] >= 0 and len(s2) == 4:  # off its own line onto a segment: the same, mirrored
                    F = to_m(s1[1:])
                    q = end_at(s2, s2[1])
                    if float(np.hypot(*(F[-1] - q))) >= 0.5:
                        F = np.vstack([F, q])
                    for _ in range(8):
                        c2, L2 = step_line(s2)
                        if len(F) < 3 or len(c2) < 2 or not sharp(F[-1] - F[-2], c2[1] - c2[0]):
                            break
                        d = min(float(np.hypot(*(c2[1] - c2[0]))), float(np.hypot(*(F[-1] - F[-2]))))
                        if d + 1.0 >= abs(s2[2] - s2[1]) * L2:
                            break
                        s2[1] = round(s2[1] + math.copysign(d / L2, s2[2] - s2[1]), 5)
                        F = np.vstack([F[:-2], end_at(s2, s2[1])])
                    steps[k] = [-1] + to_ll(F)
                k += 1

        total_m += n * STEP
        steps = []
        rr = runs(best.tolist())
        for t, (v, i, j) in enumerate(rr):
            if v < 0:
                # own geometry; it starts and ends where the neighbouring runs along a street
                # do, on that segment's line, so the path has no step at the change
                a, z = max(0, i - 1), min(n - 1, j)
                seg = pts[a:z + 1].copy()
                if i > 0 and best[i - 1] >= 0:
                    seg[0] = shapely.get_coordinates(shapely.line_interpolate_point(E[best[i - 1]], loc[i - 1], normalized=True))[0]
                if j < n and best[j] >= 0:
                    seg[-1] = shapely.get_coordinates(shapely.line_interpolate_point(E[best[j]], loc[j], normalized=True))[0]
                # a line that ends just short of a transit street (it meets a lane drawn beside the
                # band there, or the street itself) runs on to the street, so its end is under the
                # band rather than stopping short of the lines drawn beside it
                for at_end in ((i == 0, False), (j >= n, True)):
                    if not at_end[0] or len(seg) < 2:
                        continue
                    q = seg[-1] if at_end[1] else seg[0]
                    q_prev = seg[-2] if at_end[1] else seg[1]
                    hit = tree.query(shapely.Point(q), predicate="dwithin", distance=END_M)
                    if len(hit):
                        dd = shapely.distance(E[hit], shapely.Point(q))
                        g = E[hit[int(np.argmin(dd))]]
                        if float(dd.min()) > 0.5:
                            p2 = np.asarray(g.interpolate(g.project(shapely.Point(q))).coords[0])
                            u1, u2 = q - q_prev, p2 - q
                            lu1, lu2 = float(np.hypot(*u1)), float(np.hypot(*u2))
                            if lu1 > 0.5 and lu2 > 0.5 and float(u1 @ u2) / (lu1 * lu2) > math.cos(math.radians(100)):
                                seg = np.vstack([seg, p2]) if at_end[1] else np.vstack([p2, seg])
                seg = _prune_spikes_m(np.asarray(LineString(seg).simplify(0.15).coords))
                seg = _prune_spikes_m(to_m(to_ll(seg)))
                if len(seg) >= 2:
                    push_step([-1] + to_ll(seg))
                continue
            attached_m += (j - i) * STEP
            f0, f1 = float(loc[i]), float(loc[j - 1])
            # straight on to the next segment through their junction: meet at the junction itself
            if t > 0 and rr[t - 1][0] >= 0:
                A = rr[t - 1][0]
                if node(A, False, along[i - 1]) == node(v, True, along[i]):
                    f0 = frac(v, node(v, True, along[i]))
            if t < len(rr) - 1 and rr[t + 1][0] >= 0:
                B = rr[t + 1][0]
                if node(v, False, along[j - 1]) == node(B, True, along[j]):
                    f1 = frac(v, node(v, False, along[j - 1]))
            if abs(f1 - f0) * E[v].length < 1.0:
                continue
            # a trail a little way off the street: how far, and on which side (a lane on the street
            # itself is placed by the side rule below)
            d = float(np.median(sd[i:j]))
            push_step([int(eidx[v]), round(f0, 5), round(f1, 5), 1] + ([round(d * 2) / 2] if abs(d) > SLACK_M else []))
        trim_folds(steps)
        if steps:
            pieces.append({"b": b, "p": prop_index(p), "k": p["k"], "n": len(ch), "s": steps})
    # Which sides of a stretch of street have another transit street running alongside close by (the
    # other half of a one-way pair, a freeway beside its frontage road): a bike line drawn flush on
    # that side would lie on the other street's band. As sides of the segment: +1 right of its way.
    local = {k: i for i, k in enumerate(eidx)}

    def crowded(v, f0, f1):
        g = E[local[v]]
        L = g.length
        a, b = sorted((f0 * L, f1 * L))
        at = np.linspace(a, b, max(2, int((b - a) / 15) + 1))
        p = shapely.get_coordinates(shapely.line_interpolate_point(g, at))
        q0 = shapely.get_coordinates(shapely.line_interpolate_point(g, np.maximum(0, at - 2)))
        q1 = shapely.get_coordinates(shapely.line_interpolate_point(g, np.minimum(L, at + 2)))
        t = q1 - q0
        t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-9)[:, None]
        right = np.column_stack([t[:, 1], -t[:, 0]])
        hd = np.arctan2(t[:, 1], t[:, 0])
        out = set()
        for side in (1, -1):
            hit = np.zeros(len(p), bool)
            for r in (10.0, 20.0, 30.0, 42.0):
                probe = p + side * r * right
                pi, wi = tree.query(shapely.points(probe), predicate="dwithin", distance=6.0)
                for i, w in zip(pi.tolist(), wi.tolist()):
                    if w == local[v] or hit[i]:
                        continue
                    G = E[w]
                    lc = G.project(shapely.Point(probe[i]))
                    u0, u1 = G.interpolate(max(0, lc - 2)), G.interpolate(min(G.length, lc + 2))
                    dh = abs((math.atan2(u1.y - u0.y, u1.x - u0.x) - hd[i] + math.pi) % (2 * math.pi) - math.pi)
                    hit[i] = min(dh, math.pi - dh) < math.radians(25)
            if hit.mean() > 0.35:
                out.add(side)
        return out

    # one side per route, the same all along it (a lane that hops sides at every block reads as
    # two lanes): the right of travel. Two routes on one street keep apart: the second takes the left.
    # Where most of a run along the streets has another street's band close alongside on that side
    # (and less on the other), the whole run takes the other side, leaving that side to the band.
    taken, moved = {}, 0
    seglen = lambda st: abs(st[2] - st[1]) * E[local[st[0]]].length
    for pc in sorted(pieces, key=lambda x: x["b"]):
        runs_, cur = [], []
        for st in pc["s"] + [[-1]]:
            if st[0] >= 0 and len(st) == 4:
                cur.append(st)
            elif cur:
                runs_.append(cur)
                cur = []
        for run in runs_:
            busyR = busyL = 0.0
            busies = []
            for st in run:
                busy = crowded(st[0], st[1], st[2])
                busies.append(busy)
                r = 1 if st[2] >= st[1] else -1  # right of travel, as a side of the segment
                busyR += seglen(st) * (r in busy)
                busyL += seglen(st) * (-r in busy)
            total = sum(seglen(st) for st in run)
            travel = -1 if busyR > 0.4 * total and busyL < 0.7 * busyR else 1
            moved += travel < 0
            for st, busy in zip(run, busies):
                fwdE = st[2] >= st[1]
                sideE = travel if fwdE else -travel  # as a side of the segment
                prev = taken.get(st[0])
                # Avoid flipping a second bike route onto a side that collides with a parallel corridor.
                if travel > 0 and prev is not None and prev[1] == sideE and prev[0] != pc["b"] and (-sideE not in busy):
                    sideE = -sideE
                taken.setdefault(st[0], (pc["b"], sideE))
                st[3] = sideE if fwdE else -sideE
        for st in pc["s"]:
            if st[0] >= 0 and len(st) > 4:  # a path off to one side: that side
                st[3] = 1 if st[4] > 0 else -1
    # The steps were measured in UTM metres; the page measures a segment's length in Web Mercator
    # (geom.js subPath, app.js sliceEdgeByArc). The scale of each changes differently along a long
    # segment, so one fraction fell up to 4 m apart in the two (a hook where a step met the next
    # line). Each fraction is the same point, carried segment by segment into Mercator lengths.
    def merc_cum(k):
        c = np.asarray(net["edges"][k]["c"], float)
        y = np.degrees(np.log(np.tan(np.pi / 4 + np.radians(c[:, 1]) / 2)))
        return np.concatenate([[0], np.cumsum(np.hypot(np.diff(c[:, 0]), np.diff(y)))])

    utm_cum = {}
    for pc in pieces:
        for st in pc["s"]:
            if st[0] < 0:
                continue
            k = st[0]
            if k not in utm_cum:
                u = to_m(net["edges"][k]["c"])
                utm_cum[k] = (np.concatenate([[0], np.cumsum(np.hypot(*np.diff(u, axis=0).T))]), merc_cum(k))
            cu, cm = utm_cum[k]
            if cu[-1] <= 0 or cm[-1] <= 0:
                continue
            for j in (1, 2):
                d = min(max(st[j], 0.0), 1.0) * cu[-1]
                i = int(np.clip(np.searchsorted(cu, d, side="right") - 1, 0, len(cu) - 2))
                span = cu[i + 1] - cu[i]
                t = (d - cu[i]) / span if span > 1e-9 else 0.0
                st[j] = round(float((cm[i] + t * (cm[i + 1] - cm[i])) / cm[-1]), 5)
    # which network the segment numbers refer to (tools/check_bikes.py checks they still match)
    with open(net_path, "rb") as fp:
        net_id = hashlib.sha1(fp.read()).hexdigest()[:16]
    # (a route's index is its number b)
    rlist = [routes.get(b, {"n": "", "k": "pbl", "km": 0}) for b in range(max(routes) + 1)] if routes else []
    out = {"net": net_id, "routes": rlist, "pieces": pieces, "props": props, "stats": clean.get("stats", {})}
    path = os.path.join(SITE, "data", "bikes.json")
    with open(path, "w") as fp:
        json.dump(out, fp, separators=(",", ":"))
    print(f"bikes: {len(routes)} routes, {len(pieces)} lines; {attached_m / max(total_m, 1):.0%} of "
          f"{total_m / 1000:.0f} km runs beside transit lines ({moved} runs on the far side from a street "
          f"alongside); {os.path.getsize(path) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
