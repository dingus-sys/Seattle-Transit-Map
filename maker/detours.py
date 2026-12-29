"""The short ways off the street that a bus takes to reach a stop: into a park and ride, a station, a hospital.

Tracing drops many of them, so the line passed by while its stop stood 100 m away. The agency's own shape still has them. For
every stop far from its line, the stretch of that shape from where it leaves the drawn line to where it comes back is put in:
a way through, a road in and out (one line, not two on top of each other), or a road in with a small loop at its end.

    done = detours(g, shapes, serves, roads)       g: build_graph.Graph in meters; shapes: {line: [shapely line]}; serves: {line: [(x, y)]}
"""
import math

import numpy as np
import shapely
from shapely.ops import substring

FAR, NEAR, OFF, ON, LONGEST = 28, 28, 15, 6, 4000           # meters: a stop this far from its line; the shape passes this near it; that far from the line; back on the line; and no longer than this
SAME, PAIR, AIR = 25, 14, 120                                          # leaving and returning this close together is one place; there and back this close together is one road


def split(g, k, p):
    """The node at p on edge k; the edge is cut there unless an end is near."""
    e = g.edges[k]; line = shapely.LineString(e["c"]); d = line.project(shapely.Point(p))
    if d < 12: return e["a"]
    if d > line.length - 12: return e["b"]
    n = max(g.pos) + 1; first, last = substring(line, 0, d), substring(line, d, line.length); g.pos[n] = first.coords[-1]; g.remove(k)
    for a, b, c in ((e["a"], n, first), (n, e["b"], last)): j = g.add(a, b, list(c.coords), e["lines"]); g.edges[j].update({x: e[x].copy() for x in ("order", "dirs") if x in e})
    return n


def there_and_back(c):
    """(the road in, the loop at its end) of a way that comes back to where it began; either may be None."""
    line = shapely.LineString(c); u = np.arange(0, line.length / 2, 4); a, b = (shapely.get_coordinates(shapely.line_interpolate_point(line, x)) for x in (u, line.length - u)); apart = np.hypot(*(a - b).T) > PAIR
    k = int(np.argmax(apart)) if apart.any() else len(u); stem = [tuple(x) for x in (a[:k] + b[:k]) / 2]; rest = line.length - 2 * (u[k - 1] if k else 0)
    if rest < 70 or k == len(u): return stem + [line.interpolate(line.length / 2).coords[0]], None
    if u[max(k - 1, 0)] < 15: return None, c
    return stem, [stem[-1], *substring(line, u[k - 1], line.length - u[k - 1]).coords[1:-1], stem[-1]]


def in_the_air(c, roads):
    """Does this way leave the roads for more than AIR meters? Some agencies only join their stops with straight lines."""
    line = shapely.LineString(c); p = shapely.line_interpolate_point(line, np.arange(0, line.length, 10)); i, d = roads.query_nearest(p, return_distance=True, all_matches=False); far = np.full(len(p), 99.); far[i[0]] = d; run = 0
    for x in far > 25:
        run = run + 1 if x else 0
        if run * 10 > AIR: return True
    return False


def detours(g, shapes, serves, roads=None):
    from merge_parallel import _Merger, _merge_stretches
    added, new, long, air = 0, set(), 0, 0; roads = shapely.STRtree(roads) if roads else None; ways = {l: [shapely.LineString(p) if not isinstance(p, shapely.LineString) else p for p in ps] for l, ps in shapes.items()}

    def heading(line, p): u = line.project(shapely.Point(p)); a, b = line.interpolate(max(0, u - 6)), line.interpolate(min(line.length, u + 6)); return np.array([b.x - a.x, b.y - a.y])
    def put(l, a, b, c, both):
        """One new street from node a to node b (None: a new end) for line l."""
        if b is None: b = max(g.pos) + 1; g.pos[b] = tuple(c[-1])
        c = [tuple(g.pos[a]), *(tuple(map(float, q)) for q in shapely.get_coordinates(shapely.simplify(shapely.LineString(c), 1))[1:-1]), tuple(g.pos[b])]; line = shapely.LineString(c)
        if line.length < 8: return b
        mid = line.interpolate(line.length / 2); way = heading(line, mid.coords[0]); back = any(w.distance(mid) < 12 and heading(w, mid.coords[0]) @ way < 0 for w in ways[l])
        k = g.add(a, b, c, frozenset([l])); g.edges[k].update(order=[l], dirs={l: 0 if both or back else 1}); new.add(k); return b

    for l, stops in serves.items():
        mine = lambda: [(k, shapely.LineString(e["c"])) for k, e in g.edges.items() if l in e["lines"]]; edges = mine()
        if not edges: continue
        drawn = shapely.union_all([x for _, x in edges]); far = [q for q in dict.fromkeys(stops) if drawn.distance(shapely.Point(q)) > FAR]
        for q in far:
            for way in sorted(ways.get(l, []), key=lambda w: w.distance(shapely.Point(q))):
                pt = shapely.Point(q)
                if way.distance(pt) > NEAR or drawn.distance(pt) <= FAR: break
                s = np.append(np.arange(0, way.length, 5), way.length); d = shapely.distance(shapely.line_interpolate_point(way, s), drawn); at = way.project(pt); k = min(len(s) - 1, int(round(at / 5)))
                if d[k] < OFF: continue
                lo = hi = k; stop = lambda i, j: d[i] <= ON or d[i] <= OFF and 0 <= j < len(d) and d[j] >= d[i]
                while lo > 0 and not stop(lo, lo - 1): lo -= 1
                while hi < len(s) - 1 and not stop(hi, hi + 1): hi += 1
                if s[hi] - s[lo] > LONGEST: long += 1; continue
                ends = [None if d[i] > OFF else way.interpolate(s[i]).coords[0] for i in (lo, hi)]
                if ends == [None, None]: continue
                c = [tuple(x) for x in substring(way, s[lo], s[hi]).coords]
                if roads is not None and in_the_air(c, roads): air += 1; continue
                if ends[0] is None: ends.reverse(); c.reverse(); flip = True
                else: flip = False
                def node(p): e, _ = min(mine(), key=lambda x: x[1].distance(shapely.Point(p))); return split(g, e, p)
                a = node(ends[0])
                if ends[1] is None: put(l, a, None, c, True)
                elif math.dist(*ends) < SAME:
                    stem, loop = there_and_back(c)
                    if stem: a = put(l, a, None, stem, True)
                    if loop: put(l, a, a, loop, False)
                else: b = node(ends[1]); put(l, a, b, c, False)
                added += 1; drawn = shapely.union_all([x for _, x in mine()]); break
    if new:                                                                                          # lines that take the same detour share it, and a detour that follows a street already drawn joins it
        m = _Merger(g, 17.5, 60, 25, None); _merge_stretches(g, m, 17.5, 20, {k for k in new if k in g.edges}); m.merge_multi_edges()
    return {"detours put back": added, "too long": long, "not on any road": air}
