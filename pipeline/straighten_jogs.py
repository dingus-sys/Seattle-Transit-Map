"""Straighten square steps in the street network (site/data/network.json, in place).

A street with two carriageways (15th Ave NW) or a wide crossing is traced on one side before a
junction and the other side after it, so the line steps a few metres sideways in an S. Such a step
is eased into a long, gentle slant. Junctions stay where they are and no route changes.

Some streets really do jog. A step is only eased where every route on it has a street-matched
path (route_shapes_matched.json) that drives straight through that place.
"""
import json
import math
import os
from collections import defaultdict

import build_graph as graph
from tidy_junctions import SITE, to_ll, to_m

STEP_MIN, STEP_MAX = 6.0, 22.0  # sideways distance of a step (m)
RUN_IN = 20.0      # the step is over this far from the junction (m)
FAR = 65.0         # the straight run beyond it is read from RUN_IN+5 to here (m)
SLANT = 7.0        # metres of length per metre sideways in the eased line
STRAIGHT = 5.0     # a route's path this close to one line, over the whole place, drives through


def length(p):
    return sum(math.dist(p[i], p[i + 1]) for i in range(len(p) - 1))


def at(p, s):
    for a, b in zip(p, p[1:]):
        d = math.dist(a, b)
        if d >= s and d > 0:
            t = s / d
            return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
        s -= d
    return p[-1]


def side(o, u, q):
    """signed distance of q from the line through o along unit vector u"""
    return (q[0] - o[0]) * u[1] - (q[1] - o[1]) * u[0]


def far_line(p):
    """(point, unit direction) of the straight run a little way along p, or None"""
    L = length(p)
    if L < 45:
        return None
    a, b = at(p, RUN_IN + 5), at(p, min(FAR, L))
    d = math.dist(a, b)
    if d < 15:
        return None
    u = ((b[0] - a[0]) / d, (b[1] - a[1]) / d)
    s = RUN_IN
    while s <= min(FAR, L):
        if abs(side(a, u, at(p, s))) > 2.0:
            return None
        s += 5
    return a, u


class Shapes:
    """Each route's matched paths, in a grid of segments."""
    CELL = 100.0

    def __init__(self):
        with open(os.path.join(graph.CACHE, "route_shapes_matched.json")) as fp:
            data = json.load(fp)
        self.grid = {}
        for slug, shape in data.items():
            grid = defaultdict(list)
            for n, line in enumerate(shape["lines"]):
                q = [to_m(c) for c in line]
                for a, b in zip(q, q[1:]):
                    for gx in range(int(min(a[0], b[0]) // self.CELL), int(max(a[0], b[0]) // self.CELL) + 1):
                        for gy in range(int(min(a[1], b[1]) // self.CELL), int(max(a[1], b[1]) // self.CELL) + 1):
                            grid[(gx, gy)].append((n, a, b))
            self.grid[slug] = grid

    def drives_through(self, slug, pts, u):
        """does one of the route's paths run alongside all of pts, heading u, without stepping?"""
        grid = self.grid.get(slug)
        if not grid:
            return False
        offs = defaultdict(list)
        for p in pts:
            best = {}
            gx, gy = int(p[0] // self.CELL), int(p[1] // self.CELL)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for n, a, b in grid.get((gx + dx, gy + dy), ()):
                        vx, vy = b[0] - a[0], b[1] - a[1]
                        L2 = vx * vx + vy * vy
                        if not L2 or abs(vx * u[0] + vy * u[1]) < 0.9 * math.sqrt(L2):
                            continue  # a crossing street
                        t = max(0.0, min(1.0, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2))
                        q = (a[0] + t * vx, a[1] + t * vy)
                        r = math.dist(p, q)
                        if r < best.get(n, (STEP_MAX, None))[0]:
                            best[n] = (r, side(pts[0], u, q))
            for n, (_, off) in best.items():
                offs[n].append(off)
        return any(len(o) == len(pts) and max(o) - min(o) <= STRAIGHT for o in offs.values())


def main():
    path = os.path.join(SITE, "network.json")
    with open(path) as fp:
        net = json.load(fp)
    with open(os.path.join(SITE, "routes.json")) as fp:
        routes = json.load(fp)
    routes = routes.get("routes", routes) if isinstance(routes, dict) else routes
    rail_or_water = {r["id"] for r in routes if r.get("cat") in ("link", "sounder", "amtrak", "monorail", "ferry", "watertaxi")}
    lines = net["lines"]
    edges = net["edges"]
    pts = [[to_m(c) for c in e["c"]] for e in edges]
    surface = [k for k, e in enumerate(edges) if lines[e["l"][0]] not in rail_or_water]
    shapes = Shapes()

    ends = defaultdict(list)
    for k in surface:
        for end in (0, 1):
            p = pts[k][0 if end == 0 else -1]
            ends[(round(p[0], 1), round(p[1], 1))].append((k, end))

    eased = []
    for node, here in ends.items():
        for k, end in here:
            p = pts[k] if end == 0 else pts[k][::-1]
            far = far_line(p)
            if not far:
                continue
            a, u = far
            off = abs(side(a, u, p[0]))
            if not STEP_MIN <= off <= STEP_MAX:
                continue
            # the line must go straight on from here: another edge of one of its routes leaves the
            # other way
            own = set(edges[k]["l"])
            onward = []
            for j, e2 in here:
                if j == k or not own & set(edges[j]["l"]):
                    continue
                q = pts[j] if e2 == 0 else pts[j][::-1]
                other = far_line(q)
                if other and u[0] * other[1][0] + u[1] * other[1][1] < -0.97 and abs(side(other[0], other[1], q[0])) < off / 2:
                    onward.append((j, q))
            if not onward:
                continue
            L = length(p)
            T = min(max(60.0, SLANT * off + RUN_IN), 0.8 * L)
            j, q = onward[0]
            back = min(FAR, length(q))
            place = [at(q, back - s) for s in range(0, int(back), 10)] + [at(p, s) for s in range(0, int(min(T, L)) + 1, 10)]
            if not all(shapes.drives_through(lines[i], place, u) for i in own & set(edges[j]["l"])):
                continue
            rest, s = [], 0.0
            for i in range(1, len(p)):
                s += math.dist(p[i - 1], p[i])
                if s > T:
                    rest.append(p[i])
            new = [p[0], at(p, T)] + rest
            pts[k] = new if end == 0 else new[::-1]
            edges[k]["c"] = [to_ll(x) for x in pts[k]]
            eased.append((round(off), to_ll(node)))

    with open(path, "w") as fp:
        json.dump(net, fp, separators=(",", ":"))
    print(f"straighten jogs: {len(eased)} square steps at junctions eased")
    return eased


if __name__ == "__main__":
    # easing one side of a junction can line up the other: go again until nothing changes
    for _ in range(4):
        if not main():
            break
