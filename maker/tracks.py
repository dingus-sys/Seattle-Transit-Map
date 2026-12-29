"""Rail tracks beside or under streets.

    tracks(edges, streets) -> (edges, done)     edges, streets: [{"c": meters, ...}]
One tunnel with two tubes becomes one line. Where a track runs along a street with buses (Link in the middle of MLK Way), the
two would be drawn on top of each other: that stretch is cut out as its own edge with "beside": (side, bands of the street),
and the page draws it next to the street's lines, at every zoom.
"""
import collections, math

import numpy as np
import shapely
from shapely.ops import substring

from .smooth import dense, measure

NEAR, RUN, GAP, TUBES = 24, 150, 90, 70                      # meters: along a street means this close; for this long; with breaks this short; two tubes at most this far apart


def heading(p, m): a, b = np.clip(m - 8, 0, m[-1]), np.clip(m + 8, 0, m[-1]); f = lambda s: np.column_stack([np.interp(s, m, p[:, 0]), np.interp(s, m, p[:, 1])]); d = f(b) - f(a); return d / np.maximum(np.hypot(*d.T), 1e-9)[:, None]


def tubes(edges):
    """Two ways between the same two places, for the same lines and close together, are one."""
    seen, out, n = collections.defaultdict(list), [], 0
    for e in edges:
        k = (frozenset((tuple(e["c"][0]), tuple(e["c"][-1]))), frozenset(e["l"])); mine = shapely.LineString(e["c"]); twin = next((o for o in seen[k] if shapely.hausdorff_distance(mine, shapely.LineString(o["c"]), densify=.1) < TUBES), None)
        if twin is None: seen[k].append(e); out.append(e); continue
        d = dict(zip(twin["l"], twin.get("d") or [0] * len(twin["l"]))); there = e["c"][0] == twin["c"][0]; f = {0: 0, 1: 1, 2: 2} if there else {0: 0, 1: 2, 2: 1}; n += 1
        twin["d"] = [d[x] if d[x] == f[y] else 0 for x, y in ((x, dict(zip(e["l"], e.get("d") or [0] * len(e["l"])))[x]) for x in twin["l"])]
    return out, n


def tracks(edges, streets):
    edges, pairs = tubes([dict(e) for e in edges]); lines = [shapely.LineString(e["c"]) for e in streets]; tree = shapely.STRtree(lines); out, meters = [], 0
    for e in edges:
        p = dense(np.asarray(e["c"], float)); m = measure(p); way = heading(p, m); side, bands = np.zeros(len(p)), np.zeros(len(p), int); near = np.zeros(len(p), bool)
        i, j = tree.query(shapely.points(p), predicate="dwithin", distance=NEAR)
        for k, s in sorted(zip(i, j), key=lambda x: x[0]):
            g = lines[s]; u = g.project(shapely.Point(p[k])); a, b = g.interpolate(max(0, u - 8)), g.interpolate(min(g.length, u + 8)); d = np.array([b.x - a.x, b.y - a.y]); d /= max(math.hypot(*d), 1e-9)
            if abs(d @ way[k]) < .94: continue
            q = g.interpolate(u); near[k] = True; bands[k] = max(bands[k], streets[s]["bands"]); side[k] = way[k][0] * (q.y - p[k][1]) - way[k][1] * (q.x - p[k][0])          # > 0: the street lies to the left
        runs = []
        for k in np.where(near)[0]:
            if runs and m[k] - m[runs[-1][1]] <= GAP: runs[-1][1] = k
            else: runs.append([k, k])
        def crossing(a, b):                                                                                   # a track slanting over a street, from one side to the other, is not beside it
            s = side[a:b + 1][near[a:b + 1]]; n = max(1, len(s) // 4); return m[b] - m[a] < 1200 and s[:n].mean() * s[-n:].mean() < 0 and abs(s[:n].mean() - s[-n:].mean()) > 14
        runs = [r for r in runs if m[r[1]] - m[r[0]] >= RUN and not crossing(*r)]
        if not runs: out.append(e); continue
        whole = shapely.LineString(p); right = 1 if sum(np.sum(side[a:b + 1]) for a, b in runs) >= 0 else -1; at = 0; cut = lambda a, b: [list(map(float, q)) for q in shapely.get_coordinates(shapely.simplify(substring(whole, a, b), .3))]; parts = []
        for a, b in runs:
            a, b = (0 if m[a] < 40 else m[a]), (m[-1] if m[-1] - m[b] < 40 else m[b])
            if a > at: parts.append((at, a, None))
            parts.append((a, b, (right, int(np.median(bands[near & (m >= a) & (m <= b)]))))); at = b; meters += b - a
        if at < m[-1]: parts.append((at, m[-1], None))
        for a, b, how in parts: c = cut(a, b); c[0], c[-1] = (list(e["c"][0]) if a == 0 else c[0]), (list(e["c"][-1]) if b == m[-1] else c[-1]); out.append({**e, "c": c, **({"beside": how} if how else {})})
    for a, b in zip(out, out[1:]):                                                                          # pieces of one edge share their cut to the last digit
        if math.dist(a["c"][-1], b["c"][0]) < .5: b["c"][0] = list(a["c"][-1])
    return out, {"tubes made one": pairs, "km beside a street": round(float(meters) / 1000, 1), "pieces": len(out)}
