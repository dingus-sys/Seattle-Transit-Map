"""One line for the two roadways of one road.

A divided road is traced as two roads 15 to 40 m apart, so a line that goes out on one and comes back on the other is drawn
twice. Here such a pair becomes one, down the middle. Two streets that only happen to run side by side stay two: both have to
lie on the ground of one divided road (smooth.between).

    edges, done = join(edges, roads, forward, inverse)      edges as in smooth.py, with "d": which way each line goes, if it goes one way
"""
import math

import numpy as np
import shapely
from shapely.ops import substring

from .detours import detours; from .smooth import between, dense, measure

APART, MIN_RUN, TAPER = 42, 120, 60                          # meters: the farthest two roadways, the shortest stretch worth joining, and how gently the ends come in


def centered(c, other):
    """c moved halfway to the other roadway, easing in and out at its ends, which stay."""
    p = dense(np.asarray(c, float)); m = measure(p); q = shapely.get_coordinates(shapely.line_interpolate_point(other, shapely.line_locate_point(other, shapely.points(p)))); by = (q - p) / 2
    far = np.hypot(*by.T); by[far > APART / 2 + 2] = 0; f = np.clip(np.minimum(m, m[-1] - m) / min(TAPER, m[-1] / 2), 0, 1); return [tuple(x) for x in p + (f * f * (3 - 2 * f))[:, None] * by]


def join(edges, roads, forward, inverse, shapes=None, serves=None):
    import build_graph; from merge_parallel import _Merger, _strength
    pos, node, raw = {}, {}, []
    for e in edges:
        ends = [tuple(e["c"][0]), tuple(e["c"][-1])]
        for x in ends:
            if x not in node: node[x] = len(pos); pos[node[x]] = tuple(float(v) for v in forward(*x))
        raw.append((node[ends[0]], node[ends[1]], list(zip(*(map(float, v) for v in forward(*zip(*e["c"])))))))
    where = {n: x for x, n in node.items()}; g = build_graph.Graph(pos, raw)
    for e, old in zip(g.edges.values(), edges): e.update(lines=frozenset(old["l"]), order=list(old["l"]), dirs=dict(zip(old["l"], old.get("d") or [0] * len(old["l"]))), old=old)
    extra = detours(g, {l: [shapely.LineString(np.column_stack(forward(*np.asarray(c, float).T[:2]))) for c in cs] for l, cs in shapes.items()}, {l: [tuple(map(float, forward(*q))) for q in qs] for l, qs in serves.items()}, [r[0] for r in roads]) if serves else {}
    ground = between(roads); m = _Merger(g, APART, 60, MIN_RUN, None); known = {}

    def on(k):
        """The pieces of divided road this edge runs on, and how much of it does."""
        c = g.edges[k]["c"]; key = (k, len(c), c[0], c[-1])
        if key not in known:
            p = dense(np.asarray(c, float)); hit = ground.ask(p); known[key] = {int(i) for i in set(hit[1])} if len(set(hit[0])) >= .6 * len(p) else set()
        return known[key]

    done, meters, no = 0, 0, set()
    for _ in range(12):
        ids = [k for k in g.edges if g.length(k) > 40 and on(k)]; geo = {k: shapely.LineString(g.edges[k]["c"]) for k in ids}; tree = shapely.STRtree([geo[k] for k in ids]); busy, now = set(), 0
        for b in sorted(ids, key=lambda k: _strength(g, k)):
            if b in busy or b not in g.edges: continue
            near = [ids[j] for j in tree.query(geo[b], predicate="dwithin", distance=APART)]; near = [a for a in near if a != b and a in g.edges and a not in busy and (b, a) not in no and on(a) & on(b)]
            if not near: continue
            found = m.best_run(b, near)
            if not found: continue
            a, length, run = found; s0, s1 = run[:2]; gone = substring(geo[b], s0, s1)
            mid = shapely.get_coordinates(shapely.segmentize(gone, 15))                                     # the whole stretch has to be on that ground, on both roadways
            if s1 - s0 < MIN_RUN or len(set(ground.ask(mid)[0])) < .9 * len(mid): no.add((b, a)); continue
            before = set(g.edges); got = m.apply(b, a, length, run)
            if got is None: no.add((b, a)); busy |= set(g.edges) - before; continue
            e = g.edges[got]; e["c"] = centered(e["c"], gone); e.pop("old", None); busy |= (set(g.edges) - before) | {a, b}; now += 1; done += 1; meters += s1 - s0
        m.merge_multi_edges()
        if not now: break
    m.join_chains(); out = []
    for e in g.edges.values():
        old = e.get("old"); same = old and len(e["c"]) == len(old["c"]) and e["a"] in where and e["b"] in where and where[e["a"]] == tuple(old["c"][0]) and where[e["b"]] == tuple(old["c"][-1]) and e["lines"] == frozenset(old["l"]) and [e["dirs"].get(x, 0) for x in old["l"]] == list(old.get("d") or [0] * len(old["l"]))
        if same: out.append(old); continue
        q = shapely.get_coordinates(shapely.simplify(shapely.LineString(e["c"]), .5)); lon, lat = inverse(*q.T); c = [[round(float(x), 6), round(float(y), 6)] for x, y in zip(lon, lat)]
        for i, n in ((0, e["a"]), (-1, e["b"])): x = where.get(n) or tuple(round(float(v), 6) for v in inverse(*g.pos[n])); where[n] = x; c[i] = list(x)
        l = [x for x in e["order"] if x in e["lines"]]; l += sorted(e["lines"] - set(l)); out.append({"c": c, "l": l, "d": [e["dirs"].get(x, 0) for x in l]})
    return out, {**extra, "roadways joined": done, "km": round(float(meters) / 1000, 1), "streets": len(out)}
