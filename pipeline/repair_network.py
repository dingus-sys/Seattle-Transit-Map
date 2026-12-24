"""Restore route continuity and turnarounds after junction simplification.

The short-gap repair during tracing runs before junctions are folded and has a 2.5 km
limit. Run it once more on the finished surface network, allowing long freeway gaps.
Every added path comes from that route's own shape and joins existing route edges.
Rail and ferry geometry is preserved. This step never invents straight-line bridges.
"""
import json
import math
import os

from config import REGION  # noqa: E402
import build_graph as graph
import numpy as np
import shapely
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import substring, unary_union

from merge_parallel import merge_parallel_copies
from restore_turnarounds import restore_turnarounds


def drop_wrong_twins(g, routes, far=150.0, near=100.0, step=20.0):
    """Take a route off a stretch it doesn't use when it is also drawn on the one it does.

    Two streets between the same two junctions (166th beside I-5 at Swamp Creek) can both be
    given to a route that runs on one of them. Of two edges with the same ends, a route leaves
    the one that strays more than `far` from its own path if the other stays within `near`.
    """
    twins, dropped = {}, []
    for k, e in g.edges.items():
        twins.setdefault(frozenset((e["a"], e["b"])), []).append(k)
    for keys in twins.values():
        if len(keys) < 2:
            continue
        for slug in sorted(set().union(*(g.edges[k]["lines"] for k in keys))):
            mine = [k for k in keys if slug in g.edges[k]["lines"]]
            if len(mine) < 2 or slug not in routes:
                continue
            off = {}
            for k in mine:
                line = LineString(g.edges[k]["c"])
                ds = np.append(np.arange(0, line.length, step), line.length)
                off[k] = float(shapely.distance(shapely.line_interpolate_point(line, ds), routes[slug]).max())
            if min(off.values()) > near:
                continue
            for k in mine:
                if off[k] <= far:
                    continue
                e = g.edges[k]
                e["lines"] = e["lines"] - {slug}
                if "order" in e:
                    e["order"] = [s for s in e["order"] if s != slug]
                dropped.append((slug, round(LineString(e["c"]).length), round(off[k])))
                if not e["lines"]:
                    g.remove(k)
    return dropped


def restore_spans(g, routes):
    """Restore large source-path omissions, including branches that have no loose end.

    A removed terminal loop can leave the route connected elsewhere, so degree-based
    repair never sees it. Require a source span of at least 300 m more than 160 m
    from the drawing. Walk back to existing coverage at each end and join there.
    At most one end may be a new, genuine source-path endpoint. Never bridge by air.
    """
    restored, shared = 0, {}
    for slug, shape in routes.items():
        def mine():
            return [(k, LineString(e["c"])) for k, e in g.edges.items() if slug in e["lines"]]

        if not mine():  # nothing drawn to anchor a restored span to
            continue
        drawn = unary_union([line for _, line in mine()])
        cover = drawn.buffer(160)
        for part in shape.geoms:
            missing = part.difference(cover)
            if max((p.length for p in getattr(missing, "geoms", [missing])), default=0) < 300:
                continue
            ds = np.append(np.arange(0, part.length, 20.0), part.length)
            distances = shapely.distance(shapely.line_interpolate_point(part, ds), drawn)
            far = distances > 160
            starts = np.flatnonzero(far & ~np.r_[False, far[:-1]])
            ends = np.flatnonzero(far & ~np.r_[far[1:], False])
            for first, last in zip(starts, ends):
                if ds[last] - ds[first] < 280:
                    continue
                lo, hi = first, last
                while lo > 0 and distances[lo] > 80:
                    lo -= 1
                while hi < len(ds) - 1 and distances[hi] > 80:
                    hi += 1
                if ds[hi] - ds[lo] > 20000:
                    continue
                sub = substring(part, ds[lo], ds[hi])
                # A previous direction/variant of this route may already have filled it.
                if sub.difference(cover).length < 300:
                    continue
                anchors, new_ends = [], 0
                for d in (ds[lo], ds[hi]):
                    p = part.interpolate(d)
                    candidates = mine()  # splitting the first anchor can change edge ids
                    k, line = min(candidates, key=lambda item: item[1].distance(p))
                    if line.distance(p) <= 100:
                        anchors.append(("edge", k, p.coords[0]))
                    elif d == 0 or d == part.length:
                        anchors.append(("end", None, p.coords[0]))
                        new_ends += 1
                    else:
                        anchors = []
                        break
                if len(anchors) != 2 or new_ends > 1:
                    continue
                nodes = []
                for kind, _, p in anchors:
                    if kind == "end":
                        n = max(g.pos) + 1
                        g.pos[n] = p
                    else:
                        k, _ = min(mine(), key=lambda item: item[1].distance(Point(p)))
                        n = graph.split_edge(g, k, p)
                    nodes.append(n)
                a, b = nodes
                key = frozenset(nodes)
                coords = [g.pos[a]] + list(sub.coords)[1:-1] + [g.pos[b]]
                same = next((k for k in shared.get(key, []) if k in g.edges and LineString(g.edges[k]["c"]).hausdorff_distance(LineString(coords)) < 80), None)
                if same is not None:
                    g.edges[same]["lines"] |= {slug}
                else:
                    shared.setdefault(key, []).append(g.add(a, b, coords, frozenset({slug})))
                restored += 1
                drawn = unary_union([line for _, line in mine()])
                cover = drawn.buffer(160)
    return restored


def load_stops_by_route():
    path = os.path.join(graph.SITE, "data", "stops.json")
    if not os.path.exists(path):
        return {}
    with open(path) as f:
        data = json.load(f)
    stops_by_slug = {}
    for s in data.get("stops", []) + data.get("stations", []):
        if s.get("ext"):
            continue
        pt = Point(graph.fwd.transform(s["lon"], s["lat"]))
        for r in s.get("routes", []):
            stops_by_slug.setdefault(r, []).append((pt, s["id"]))
    return stops_by_slug


def restore_stop_spans(g, routes, stops_by_slug):
    """Restore source-path spans for active transit stops that were omitted or collapsed away."""
    restored, shared = 0, {}
    for slug, shape in routes.items():
        if slug not in stops_by_slug:
            continue
        def mine():
            return [(k, LineString(e["c"])) for k, e in g.edges.items() if slug in e["lines"]]
        lines_list = mine()
        if not lines_list:
            continue
        drawn = unary_union([line for _, line in lines_list])
        uncovered = [pt for pt, sid in stops_by_slug[slug] if drawn.distance(pt) > 22.0]
        if not uncovered:
            continue

        cover = drawn.buffer(20.0)
        for part in shape.geoms:
            part_stops = [pt for pt in uncovered if part.distance(pt) < 18.0]
            if not part_stops:
                continue
            missing = part.difference(cover)
            if missing.is_empty:
                continue
            ds = np.append(np.arange(0, part.length, 10.0), part.length)
            distances = shapely.distance(shapely.line_interpolate_point(part, ds), drawn)
            far = distances > 20.0
            starts = np.flatnonzero(far & ~np.r_[False, far[:-1]])
            ends = np.flatnonzero(far & ~np.r_[far[1:], False])
            for first, last in zip(starts, ends):
                lo, hi = first, last
                while lo > 0 and distances[lo] > 8.0:
                    lo -= 1
                while hi < len(ds) - 1 and distances[hi] > 8.0:
                    hi += 1
                if ds[hi] - ds[lo] < 20 or ds[hi] - ds[lo] > 10000:
                    continue
                sub = substring(part, ds[lo], ds[hi])
                if not any(sub.distance(pt) < 18.0 for pt in part_stops):
                    continue
                anchors, new_ends = [], 0
                for d in (ds[lo], ds[hi]):
                    p = part.interpolate(d)
                    candidates = mine()
                    k, line = min(candidates, key=lambda item: item[1].distance(p))
                    if line.distance(p) <= 25:
                        anchors.append(("edge", k, p.coords[0]))
                    elif d == 0 or d == part.length:
                        anchors.append(("end", None, p.coords[0]))
                        new_ends += 1
                    else:
                        anchors = []
                        break
                if len(anchors) != 2 or new_ends > 1:
                    continue
                nodes = []
                for kind, _, p in anchors:
                    if kind == "end":
                        n = max(g.pos) + 1
                        g.pos[n] = p
                    else:
                        k, _ = min(mine(), key=lambda item: item[1].distance(Point(p)))
                        n = graph.split_edge(g, k, p)
                    nodes.append(n)
                a, b = nodes
                key = frozenset(nodes)
                coords = [g.pos[a]] + list(sub.coords)[1:-1] + [g.pos[b]]
                same = next((k for k in shared.get(key, []) if k in g.edges and LineString(g.edges[k]["c"]).hausdorff_distance(LineString(coords)) < 40), None)
                if same is not None:
                    g.edges[same]["lines"] |= {slug}
                else:
                    shared.setdefault(key, []).append(g.add(a, b, coords, frozenset({slug})))
                restored += 1
                drawn = unary_union([line for _, line in mine()])
                cover = drawn.buffer(20.0)
    return restored


def bridge_route_components(g, surface, max_gap=25000.0):
    """Reconnect broken route components across freeway or tracing gaps along the route's own shape."""
    bridged = 0
    for slug, shape in surface.items():
        mine = [k for k, e in g.edges.items() if slug in e["lines"]]
        if not mine:
            continue

        adj = {}
        for k in mine:
            e = g.edges[k]
            adj.setdefault(e["a"], []).append(e["b"])
            adj.setdefault(e["b"], []).append(e["a"])

        visited = set()
        comps = []
        for n in adj:
            if n not in visited:
                comp = []
                q = [n]
                visited.add(n)
                while q:
                    cur = q.pop()
                    comp.append(cur)
                    for nxt in adj.get(cur, []):
                        if nxt not in visited:
                            visited.add(nxt)
                            q.append(nxt)
                comps.append(comp)

        if len(comps) <= 1:
            continue

        def _connected_components():
            seen, out = set(), []
            for start in adj:
                if start in seen:
                    continue
                comp, q = [], [start]
                seen.add(start)
                while q:
                    cur = q.pop()
                    comp.append(cur)
                    for nxt in adj.get(cur, []):
                        if nxt not in seen:
                            seen.add(nxt)
                            q.append(nxt)
                out.append(comp)
            return out

        while len(comps) > 1:
            best = None
            best_score = float("inf")
            for part in getattr(shape, "geoms", [shape]):
                comp_projs = []
                for c in comps:
                    nodes_on = []
                    for n in c:
                        P = Point(g.pos[n])
                        dist = part.distance(P)
                        if dist < 60:
                            nodes_on.append((part.project(P), n, dist))
                    comp_projs.append(nodes_on)

                for c1_idx in range(len(comps)):
                    for c2_idx in range(c1_idx + 1, len(comps)):
                        for s1, n1, d1 in comp_projs[c1_idx]:
                            for s2, n2, d2 in comp_projs[c2_idx]:
                                gap = abs(s2 - s1)
                                if not (5 < gap < max_gap):
                                    continue
                                # Rank across all parts using path gap plus perpendicular endpoint offset so
                                # an opposite carriageway ~55 m away does not beat the actual carriageway.
                                score = gap + 2.0 * (d1 + d2)
                                if score < best_score:
                                    best_score = score
                                    best = (part, s1, n1, d1, s2, n2, d2, gap)

            if not best:
                # If REGION clipping severed an excursion just outside the map border (e.g. wta-27 at 48.85),
                # connect component endpoints that both lie right on the REGION border within 1 km.
                # Test border proximity in lon/lat so UTM convergence across REGION does not skew edges.
                on_border = set()
                for comp in comps:
                    for n in comp:
                        lon, lat = graph.inv.transform(*g.pos[n])
                        if min(abs(lon - REGION["west"]), abs(lon - REGION["east"]),
                               abs(lat - REGION["south"]), abs(lat - REGION["north"])) <= 0.001:
                            on_border.add(n)
                b_pair = None
                b_dist = 1000.0
                for c1_idx in range(len(comps)):
                    for c2_idx in range(c1_idx + 1, len(comps)):
                        for n1 in comps[c1_idx]:
                            x1, y1 = g.pos[n1]
                            for n2 in comps[c2_idx]:
                                x2, y2 = g.pos[n2]
                                d_b = math.hypot(x2 - x1, y2 - y1)
                                lim = b_dist if (n1 in on_border and n2 in on_border) else min(b_dist, 80.0)
                                if 5.0 < d_b < lim:
                                    b_dist = d_b
                                    b_pair = (n1, n2)
                if not b_pair:
                    break
                a, b = b_pair
                coords = [g.pos[a], g.pos[b]]
            else:
                part, s1, n1, d1, s2, n2, d2, gap = best
                lo, hi = min(s1, s2), max(s1, s2)
                sub = substring(part, lo, hi)
                a = n1 if s1 < s2 else n2
                b = n2 if s1 < s2 else n1
                # Avoid drawing a sideways V-detour when the matched shape sits farther to the side than the bridge.
                if d1 + d2 > gap and gap < 80:
                    coords = [g.pos[a], g.pos[b]]
                else:
                    coords = [g.pos[a]] + list(sub.coords)[1:-1] + [g.pos[b]]

            comp_of = {n: idx for idx, comp in enumerate(comps) for n in comp}
            key = frozenset((a, b))
            existing = next((k for k, e in g.edges.items() if frozenset((e["a"], e["b"])) == key), None)
            if existing is None:
                bridge_ls = LineString(coords)
                for k, e in g.edges.items():
                    ca, cb = comp_of.get(e["a"]), comp_of.get(e["b"])
                    if ca is not None and cb is not None and ca != cb and LineString(e["c"]).hausdorff_distance(bridge_ls) < 30:
                        existing = k
                        break

            if existing is not None:
                ge = g.edges[existing]
                ge["lines"] |= {slug}
                ea, eb = ge["a"], ge["b"]
            else:
                g.add(a, b, coords, frozenset({slug}))
                ea, eb = a, b
            bridged += 1

            adj.setdefault(ea, []).append(eb)
            adj.setdefault(eb, []).append(ea)
            comps = _connected_components()
    return bridged


def open_skinny_loops(g, min_roundness=0.15, min_stub=15.0):
    """Draw an out-and-back as a dead end instead of a flattened loop.

    A route that runs out to a stop and straight back along the same street (Island
    Transit 4 to Troxell at Monkey Hill Rd) is restored as an edge that starts and
    ends at one node and encloses nothing. Drawn, that is a doubled line with a hook
    at its tip. Keep its way out, to the point farthest from where it leaves, as a
    stub. Real loops around a block enclose area and are kept. A spike shorter than
    `min_stub` is below the map's street detail and is removed.
    """
    opened = removed = 0
    for eid in [k for k, e in g.edges.items() if e["a"] == e["b"]]:
        e = g.edges[eid]
        c = e["c"]
        line = LineString(c)
        if len(c) < 3 or line.length == 0:
            continue
        roundness = 4 * math.pi * Polygon(c).area / line.length ** 2 if len(c) >= 4 else 0.0
        if roundness >= min_roundness:
            continue
        far = max(range(len(c)), key=lambda i: math.dist(c[0], c[i]))
        g.remove(eid)
        if math.dist(c[0], c[far]) < min_stub:
            removed += 1
            continue
        tip = max(g.pos) + 1
        g.pos[tip] = tuple(c[far])
        k = g.add(e["a"], tip, c[:far + 1], e["lines"])
        # travelled both ways, so the stub has no one-way arrow
        g.edges[k].update(order=list(e.get("order", sorted(e["lines"]))), dirs={s: 0 for s in e["lines"]})
        opened += 1
    return opened, removed


def prune_micro_loops(g, max_len=150.0, max_routes=2, min_stub=20.0):
    """Collapse non-P&R micro-loops (<80 m overall, or <150 m with <=2 routes) at existing junctions."""
    opened = removed = 0
    for eid in [k for k, e in g.edges.items() if e["a"] == e["b"]]:
        e = g.edges[eid]
        c = e["c"]
        if len(c) < 3:
            continue
        L = LineString(c).length
        if L >= 80.0 and not (L < max_len and len(e["lines"]) <= max_routes):
            continue
        if len(g.adj.get(e["a"], ())) < 2:
            continue
        far = max(range(len(c)), key=lambda i: math.dist(c[0], c[i]))
        span = math.dist(c[0], c[far])
        g.remove(eid)
        if span < min_stub:
            removed += 1
            continue
        tip = max(g.pos) + 1
        g.pos[tip] = tuple(c[far])
        k = g.add(e["a"], tip, [c[0], c[far]] if far == 1 else c[:far + 1], e["lines"])
        g.edges[k].update(order=list(e.get("order", sorted(e["lines"]))), dirs={s: 0 for s in e["lines"]})
        opened += 1
    return opened, removed


BAY_WIDE = 25.0   # the two sides of a bus bay are at most this far apart ...
BAY_LONG = 110.0  # ... and at most this long
CIRCLE_WIDE, CIRCLE_LONG = 45.0, 240.0   # meters: a turning circle no bigger than this


def fold_bays(g):
    """A route that turns around in a bus bay is drawn on both sides of it: two short lines between the
    same two junctions, a bus length apart, which read as one street drawn twice (Island 1C and 2C
    west of Stanwood). Such a route keeps the shorter side, in both directions."""
    folded = 0
    sides = {}
    for k, e in g.edges.items():
        if e["a"] != e["b"]:
            sides.setdefault(tuple(sorted((e["a"], e["b"]))), []).append(k)
    for eids in sides.values():
        eids.sort(key=lambda k: (LineString(g.edges[k]["c"]).length, k))
        for i, keep in enumerate(eids):
            for k in eids[i + 1:]:
                if keep not in g.edges or k not in g.edges:
                    continue
                a, b = g.edges[keep], g.edges[k]
                both = a["lines"] & b["lines"]
                la, lb = LineString(a["c"]), LineString(b["c"])
                # a small turning circle whose way back lies on the road it left (Burlington: 44 m of it)
                circle = (both == b["lines"] and lb.length <= CIRCLE_LONG and la.hausdorff_distance(lb) <= CIRCLE_WIDE
                          and la.intersection(lb.buffer(10)).length > 0.6 * la.length)
                if not both or not circle and (lb.length > BAY_LONG or la.hausdorff_distance(lb) > BAY_WIDE):
                    continue
                a.setdefault("dirs", {}).update({s: 0 for s in both})
                folded += 1
                if both == b["lines"]:
                    g.remove(k)
                    continue
                b["lines"] = b["lines"] - both
                b["order"] = [s for s in b.get("order", ()) if s not in both]
                b["dirs"] = {s: d for s, d in b.get("dirs", {}).items() if s not in both}
    return folded


JOG_LINK = 170.0   # a jog on a freeway is made of links shorter than this ...
JOG_BUSY = 4       # ... that this many routes run along ...
JOG_SIDE = 36.0    # ... with its junctions this close to the straight line through them: half a freeway's width (at 40 m it cut a street corner on the I-90 lid)
JOG_TURN = 60.0    # turning (degrees) that goes one way and back again: a curve only goes one way


def _turning(c):
    """(all the turning along a line, the part of it that is taken back) in degrees"""
    line = list(LineString(c).simplify(1.0).coords)
    way = [math.atan2(b[1] - a[1], b[0] - a[0]) for a, b in zip(line, line[1:])]
    turns = [math.degrees(math.remainder(b - a, 2 * math.pi)) for a, b in zip(way, way[1:])]
    total = sum(map(abs, turns))
    return total, total - abs(sum(turns))


def _on_top(g, keys, near):
    """{(edge, other): metres} where one of these edges lies on another street edge with other routes, by the
    rule of tools/check_parallel_copies.py (10 m, most of the shorter one), a little stricter."""
    out = {}
    for k in keys:
        a = LineString(g.edges[k]["c"])
        for j in near(k):
            if j == k or (j in keys and j < k) or g.edges[j]["lines"] == g.edges[k]["lines"]:
                continue
            b = LineString(g.edges[j]["c"])
            short, other = (a, b) if a.length <= b.length else (b, a)
            inside = short.intersection(other.buffer(11)).length if short.length >= 25 else 0
            if inside > 0.55 * short.length and inside > 32:
                out[k, j] = inside
    return out


def straighten_freeway(g, mask):
    """Where ramps meet a freeway, its junctions sit a little left and right of it, and the whole bundle
    steps from one to the next (I-5 at Star Lake). Put them on the straight line through the interchange.
    This runs last: the repairs before it compare the drawn lines with the routes' own paths."""
    if mask is None:
        return 0
    zone = mask.buffer(15)
    short = {k for k, e in g.edges.items() if e["a"] != e["b"] and len(e["lines"]) >= JOG_BUSY
             and g.length(k) < JOG_LINK and zone.covers(LineString(e["c"]))}
    done, moved = set(), 0
    ids = sorted(g.edges)
    tree = shapely.STRtree([LineString(g.edges[k]["c"]) for k in ids])
    near = lambda k: [ids[i] for i in tree.query(LineString(g.edges[k]["c"]), predicate="dwithin", distance=80)]

    def onward(k, n):
        """the short link the same bundle goes on along past node n"""
        c = g.coords_from(k, n)
        best = None
        for j in sorted(g.adj[n] & short - {k}):
            both = len(g.edges[k]["lines"] & g.edges[j]["lines"])
            d = g.coords_from(j, n)
            u, v = (c[0][0] - c[-1][0], c[0][1] - c[-1][1]), (d[-1][0] - d[0][0], d[-1][1] - d[0][1])
            if both >= JOG_BUSY and u[0] * v[0] + u[1] * v[1] > 0 and (best is None or both > best[0]):
                best = (both, j)
        return best[1] if best else None

    for k0 in sorted(short):
        if k0 in done:
            continue
        chain, nodes = [k0], [g.edges[k0]["a"], g.edges[k0]["b"]]
        for front in (False, True):
            while True:
                k, n = (chain[0], nodes[0]) if front else (chain[-1], nodes[-1])
                j = onward(k, n)
                m = g.other(j, n) if j is not None else None
                if j is None or j in done or m in nodes:
                    break
                chain.insert(0, j) if front else chain.append(j)
                nodes.insert(0, m) if front else nodes.append(m)
        done.update(chain)
        # the longest piece of the chain that jogs about one straight line
        i = 0
        while i < len(chain) - 1:
            for j in range(len(chain), i + 1, -1):
                part, at = chain[i:j], nodes[i:j + 1]
                c = [p for k, n in zip(part, at) for p in g.coords_from(k, n)]
                A, B = g.pos[at[0]], g.pos[at[-1]]
                line, L = LineString([A, B]), math.dist(A, B)
                if L < 1 or shapely.distance(shapely.points(c), line).max() > JOG_SIDE or _turning(c)[1] < JOG_TURN:
                    continue
                t = [line.project(Point(g.pos[n])) for n in at]
                if any(y - x < 5 for x, y in zip(t, t[1:])):
                    continue
                # a side street must not shrink to nothing as its junction moves towards its other end
                if any(math.dist(line.interpolate(d).coords[0], g.pos[g.other(k, n)]) < 15
                       for n, d in list(zip(at, t))[1:-1] for k in g.adj[n] - set(part)):
                    continue
                touched = {k for n in at[1:-1] for k in g.adj[n]} | set(part)
                was = {k: g.edges[k]["c"] for k in touched}, {n: g.pos[n] for n in at}
                over = _on_top(g, touched, near)
                for n, d in list(zip(at, t))[1:-1]:
                    to = line.interpolate(d).coords[0]
                    dx, dy = to[0] - g.pos[n][0], to[1] - g.pos[n][1]
                    reach = max(40.0, 1.6 * math.hypot(dx, dy))
                    for k in g.adj[n] - set(part):
                        p = g.coords_from(k, n)
                        T, acc, out = min(reach, 0.6 * LineString(p).length), 0.0, []
                        for a, b in zip([p[0], *p], p):
                            acc += math.dist(a, b)
                            w = 0.5 * (1 + math.cos(math.pi * acc / T)) if acc < T else 0.0
                            out.append((b[0] + dx * w, b[1] + dy * w))
                        out[0] = to
                        if g.edges[k]["a"] == g.edges[k]["b"]:
                            out[-1] = to
                        g.edges[k]["c"] = out if g.edges[k]["a"] == n else out[::-1]
                    g.pos[n] = to
                for k in part:
                    g.edges[k]["c"] = [g.pos[g.edges[k]["a"]], g.pos[g.edges[k]["b"]]]
                # straight, but now on top of its own ramp or the street beside it: as it was
                if any(m > over.get(pair, 0) + 3 for pair, m in _on_top(g, touched, near).items()):
                    for k in touched:
                        g.edges[k]["c"] = was[0][k]
                    g.pos.update(was[1])
                    continue
                moved += 1
                i = j - 1
                break
            i += 1
    return moved


def _clean_poly_pts(pts, max_ang=135.0, max_arm=45.0):
    """Drop <0.5 m near-duplicate vertices, <1 deg collinear vertices (<20 m), and sharp >135 deg zig-zag hooks."""
    pts = [tuple(p) for p in pts]
    if len(pts) < 3:
        return pts
    changed = True
    while changed and len(pts) >= 3:
        changed = False
        out = [pts[0]]
        for p in pts[1:-1]:
            if math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) < 0.5:
                changed = True
                continue
            out.append(p)
        if math.hypot(pts[-1][0] - out[-1][0], pts[-1][1] - out[-1][1]) < 0.5 and len(out) >= 2:
            out.pop()
            changed = True
        out.append(pts[-1])
        pts = out
        if len(pts) < 3:
            break
        kept = [pts[0]]
        i = 1
        while i < len(pts) - 1:
            ax, ay = pts[i][0] - kept[-1][0], pts[i][1] - kept[-1][1]
            bx, by = pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]
            la, lb = math.hypot(ax, ay), math.hypot(bx, by)
            if la < 0.5 or lb < 0.5:
                changed = True
                i += 1
                continue
            dot = max(-1.0, min(1.0, (ax * bx + ay * by) / (la * lb)))
            ang = math.degrees(math.acos(dot))
            if (ang < 1.0 and min(la, lb) < 20.0) or (ang > max_ang and min(la, lb) < max_arm):
                changed = True
                i += 1
                continue
            kept.append(pts[i])
            i += 1
        kept.append(pts[-1])
        pts = kept
    return pts


def prune_route_stubs(g, stops_by_slug, max_len=80.0, stop_m=25.0):
    """tidy_junctions' route-stub rule, again after the repairs: a route on a short edge whose
    far end leads nowhere for it, while the route goes on in two directions at the near end,
    is a stub left by restoring a span (4th Ave S at S Jackson St: the 5, 24, 28, 33 and 545
    ran 67 m up 2nd Ave Extension S and stopped). A stub that reaches one of the route's own
    stops stays. Returns the number of (edge, route) stubs removed."""
    removed = 0
    for _ in range(5):
        changed = False
        for k in sorted(g.edges):
            e = g.edges.get(k)
            if e is None:
                continue
            line = LineString(e["c"])
            if line.length > max_len:
                continue
            for slug in sorted(e["lines"]):
                deg = [sum(1 for j in g.adj[n] if slug in g.edges[j]["lines"]) for n in (e["a"], e["b"])]
                if min(deg) != 1 or max(deg) < 3:
                    continue
                far = Point(e["c"][0] if deg[0] == 1 else e["c"][-1])
                if any(far.distance(pt) <= stop_m for pt, _ in stops_by_slug.get(slug, ())):
                    continue
                e["lines"] = frozenset(e["lines"] - {slug})
                if "order" in e:
                    e["order"] = [x for x in e["order"] if x != slug]
                e.get("dirs", {}).pop(slug, None)
                removed += 1
                changed = True
            if not e["lines"]:
                g.remove(k)
        if not changed:
            break
    return removed


def prune_spikes(g, max_ang=135.0, max_arm=45.0):
    """Remove sharp intra-edge reversals (>135 deg with short arm <45 m) and redundant vertices."""
    pruned = 0
    for e in g.edges.values():
        before = len(e["c"])
        cleaned = _clean_poly_pts(e["c"], max_ang=max_ang, max_arm=max_arm)
        if len(cleaned) >= 2 and len(cleaned) < before:
            e["c"] = cleaned
            pruned += before - len(cleaned)
    return pruned


def load_network(path):
    """The finished network as a Graph of its surface edges (other layers pass through)."""
    with open(path) as f:
        net = json.load(f)
    routes, rank, _ = graph.load_routes()
    surface = {slug: shape for slug, (layer, shape) in routes.items() if layer == "surface"}
    nodes, positions, raw, metadata, other = {}, {}, [], [], []
    for edge in net["edges"]:
        slugs = [net["lines"][i] for i in edge["l"]]
        if slugs[0] not in surface:
            other.append(edge)
            continue
        ends = [tuple(edge["c"][0]), tuple(edge["c"][-1])]
        for end in ends:
            if end not in nodes:
                nodes[end] = len(positions)
                positions[nodes[end]] = graph.fwd.transform(*end)
        coords = list(LineString(zip(*graph.fwd.transform(*zip(*edge["c"])))).simplify(2.0).coords)
        raw.append((nodes[ends[0]], nodes[ends[1]], coords))
        metadata.append((slugs, edge.get("d", [0] * len(slugs))))
    g = graph.Graph(positions, raw)
    for edge, (slugs, directions) in zip(g.edges.values(), metadata):
        edge.update(lines=frozenset(slugs), order=slugs, dirs=dict(zip(slugs, directions)))
    return net, g, other, surface, rank


def write_network(path, net, g, other, surface, rank, mask):
    # Infer direction only for new links; split links retain their original metadata.
    new = graph.Graph(g.pos, [])
    source_ids = {}
    for k, edge in g.edges.items():
        if "dirs" not in edge:
            j = new.add(edge["a"], edge["b"], edge["c"], edge["lines"])
            source_ids[j] = k
    graph.edge_directions(new, surface, mask)
    for j, k in source_ids.items():
        g.edges[k]["dirs"] = new.edges[j].get("dirs", {})
    line_index = {slug: i for i, slug in enumerate(net["lines"])}
    for edge in g.edges.values():
        slugs = edge.get("order", [])
        slugs = slugs + sorted(edge["lines"] - set(slugs), key=lambda s: rank[s])
        # Two meters is below the map's useful street detail. Remove the densely
        # sampled matching trace at build time while keeping every junction fixed.
        simple = LineString(edge["c"]).simplify(2.0)
        lon, lat = graph.inv.transform(*zip(*simple.coords))
        coords = [[round(x, 6), round(y, 6)] for x, y in zip(lon, lat)]
        coords = [coords[0]] + [c for p, c in zip(coords, coords[1:]) if c != p]
        if len(coords) >= 3:
            mx, my = graph.fwd.transform(*zip(*coords))
            mpts = list(zip(mx, my))
            # Filter indices keeping endpoints, matching _clean_poly_pts after 6-dec rounding
            keep_idx = list(range(len(mpts)))
            changed = True
            while changed and len(keep_idx) >= 3:
                changed = False
                nxt = [keep_idx[0]]
                for pos in range(1, len(keep_idx) - 1):
                    p0, p1, p2 = mpts[nxt[-1]], mpts[keep_idx[pos]], mpts[keep_idx[pos + 1]]
                    ax, ay = p1[0] - p0[0], p1[1] - p0[1]
                    bx, by = p2[0] - p1[0], p2[1] - p1[1]
                    la, lb = math.hypot(ax, ay), math.hypot(bx, by)
                    if la < 0.5 or lb < 0.5:
                        changed = True
                        continue
                    ang = math.degrees(math.acos(max(-1.0, min(1.0, (ax * bx + ay * by) / (la * lb)))))
                    if (ang < 1.0 and min(la, lb) < 20.0) or (ang > 135.0 and min(la, lb) < 45.0):
                        changed = True
                        continue
                    nxt.append(keep_idx[pos])
                nxt.append(keep_idx[-1])
                keep_idx = nxt
            coords = [coords[i] for i in keep_idx]
        if len(coords) < 2:
            continue
        rec = {"c": coords, "l": [line_index[s] for s in slugs]}
        directions = [edge.get("dirs", {}).get(s, 0) for s in slugs]
        if any(directions):
            rec["d"] = directions
        other.append(rec)
    for rec in other:
        if len(rec["c"]) >= 3:
            mpts = list(zip(*graph.fwd.transform(*zip(*rec["c"]))))
            cleaned = _clean_poly_pts(mpts, max_ang=135.0, max_arm=70.0)
            if 2 <= len(cleaned) < len(rec["c"]):
                lon, lat = graph.inv.transform(*zip(*cleaned))
                rec["c"] = [[round(x, 6), round(y, 6)] for x, y in zip(lon, lat)]
    net["edges"] = other
    with open(path, "w") as f:
        json.dump(net, f, separators=(",", ":"))


def main():
    path = os.path.join(graph.SITE, "data", "network.json")
    net, g, other, surface, rank = load_network(path)
    mask = graph.freeway_mask()
    filled = graph.fill_gaps(g, surface, mask, max_span=20000)
    bridged = graph.bridge_loose_ends(g, surface, mask, max_span=20000)
    restored = restore_spans(g, surface)
    stops_by_slug = load_stops_by_route()
    stop_spans = restore_stop_spans(g, surface, stops_by_slug)
    comp_bridged = bridge_route_components(g, surface, max_gap=25000.0)
    raw = {}
    if graph.MATCHED:
        raw_routes, _, _ = graph.load_routes(prefer_matched=False)
        # An agency's shape that is only its stops joined by straight lines (match_shapes found
        # guesses in it) shows no turnarounds of its own: its lines just cross each other.
        with open(os.path.join(graph.CACHE, "route_shapes_matched.json")) as f:
            guessed = {slug for slug, s in json.load(f).items() if any(s.get("guessed", ()))}
        raw = {slug: shape for slug, (layer, shape) in raw_routes.items() if layer == "surface" and slug not in guessed}
    turnarounds = restore_turnarounds(g, surface, raw)
    opened, spikes = open_skinny_loops(g)
    print(f"final continuity: {filled} gaps filled, {bridged} loose ends reconnected, "
          f"{restored} omitted spans, {stop_spans} stop spans, {comp_bridged} component gaps reconnected and {turnarounds} turnarounds restored; "
          f"{opened} out-and-back loops drawn as dead ends, {spikes} spikes removed", flush=True)
    # Every step above adds a route's missing piece from that route's own shape, so routes
    # repaired along one street are separate copies a few meters apart: put them on one edge.
    stretches, duplicates, welded = merge_parallel_copies(g, mask=mask)
    opened, spikes = open_skinny_loops(g)
    ml_open, ml_drop = prune_micro_loops(g)
    bays = fold_bays(g)
    comp_bridged2 = bridge_route_components(g, surface, max_gap=25000.0)
    if comp_bridged2:
        stretches2, duplicates2, welded2 = merge_parallel_copies(g, mask=mask)
        stretches, duplicates, welded = stretches + stretches2, duplicates + duplicates2, welded + welded2
    twins = drop_wrong_twins(g, surface)
    print(f"bus bays drawn as one line: {bays}", flush=True)
    print(f"streets a route was drawn on beside its own: {', '.join(f'{s} ({m} m)' for s, m, _ in twins) or 'none'}", flush=True)
    stubs = prune_route_stubs(g, stops_by_slug)
    pruned_pts = prune_spikes(g)
    print(f"route stubs left by the repairs: {stubs} removed", flush=True)
    print(f"freeway lines straightened through an interchange: {straighten_freeway(g, mask)}", flush=True)
    print(f"shared streets: {stretches} stretches and {duplicates} duplicate edges merged onto one "
          f"bundle, {welded} pieces welded; {opened + ml_open} more dead ends, {spikes + ml_drop} more spikes removed, "
          f"{comp_bridged2} post-merge gaps bridged, {pruned_pts} reversal/redundant vertices pruned", flush=True)
    write_network(path, net, g, other, surface, rank, mask)


if __name__ == "__main__":
    main()
