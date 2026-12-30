"""Takes the sideways steps out of the lines.

A street that turns from one roadway into two (a freeway, a boulevard, a wide junction) makes a line jump from the middle to
one side, because every way of tracing follows the roadway it is given. The move is real; the jump is not. Here each jump
becomes one long, slight bend. It may never take a line farther from the road than it was, beyond half a street's width.

    edges, done = smooth(edges, roads)      edges: today's [{"c": [[lon, lat], ...], "l": [line, ...]}]; roads: [(shapely line in meters, class, one way?)]
"""
import collections, math

import numpy as np
import shapely

LOOK, SPAN = 35, 130                                         # meters used to see which way a line heads, and the length a step must fit in
SMALLEST, LARGEST = 5.2, 40                                 # a step this far to the side; what is left after a bend is under it
DENSE = 6                                                    # a point at least this often while working
ROOM = {"motorway": 10, "trunk": 9, "primary": 7}; ELSEWHERE = 5   # how far from a roadway's middle a line may lie because of this
CROSSING, RAMP, EXIT = 6, 30, 18                             # how far a place where other lines meet may move; one where only ramps join a freeway; one where a street reaches a freeway
DIVIDED = {"motorway": 30, "trunk": 20, "primary": 16, "secondary": 16, "tertiary": 16}   # two roadways of one road this close (twice, in meters): anywhere between them is on the road


def unhook(c, short=20, sharp=140):
    """Takes out a few meters driven past a corner and straight back: a mark tracing leaves. A longer way in and out again is a real one and stays; so does a street that is nothing else."""
    c = list(c); kx = 111195 * math.cos(math.radians(c[0][1])); d = lambda a, b: ((b[0] - a[0]) * kx, (b[1] - a[1]) * 111195); k = 1
    while k < len(c) - 1:
        a, b = d(c[k - 1], c[k]), d(c[k], c[k + 1]); la, lb = math.hypot(*a), math.hypot(*b)
        if min(la, lb) < short and (not la or not lb or (a[0] * b[0] + a[1] * b[1]) / (la * lb) < math.cos(math.radians(sharp))) and (len(c) > 3 or math.hypot(*d(c[0], c[-1])) > 1): del c[k]; k = max(1, k - 1)
        else: k += 1
    return c


def unit(v): n = math.hypot(*v); return v / n if n else v


def dense(c):
    out = [c[0]]
    for a, b in zip(c, c[1:]):
        n = max(1, math.ceil(math.hypot(*(b - a)) / DENSE)); out += [a + (b - a) * k / n for k in range(1, n + 1)]
    return np.array(out)


def measure(p): return np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])


def at(p, m, s): return np.column_stack([np.interp(s, m, p[:, 0]), np.interp(s, m, p[:, 1])])


def steps(p, m):
    """Where a line moves over and then goes on the same way: [(from, to, meters to the side)], the largest first."""
    s = np.arange(0, m[-1] - SPAN, 5.0)
    if not len(s): return []
    a, b, c, d = (at(p, m, s + o) for o in (0, LOOK, SPAN - LOOK, SPAN)); u, v, w = b - a, d - c, c - b; lu, lv = np.hypot(*u.T), np.hypot(*v.T)
    cos = (u * v).sum(1) / np.maximum(lu * lv, 1e-9); mean = u / np.maximum(lu, 1e-9)[:, None] + v / np.maximum(lv, 1e-9)[:, None]; mean /= np.maximum(np.hypot(*mean.T), 1e-9)[:, None]
    side = np.abs(mean[:, 0] * w[:, 1] - mean[:, 1] * w[:, 0]); hit = np.where((lu > LOOK - 2) & (lv > LOOK - 2) & (cos > .985) & (side > SMALLEST) & (side < LARGEST))[0]; out = []
    for h in hit:
        if out and s[h] - out[-1][1] <= 15: out[-1][1] = s[h]; out[-1][2] = max(out[-1][2], side[h])
        else: out.append([s[h], s[h], side[h]])
    return sorted(((x + LOOK, y + SPAN - LOOK, z) for x, y, z in out), key=lambda t: -t[2])


def bend(p, m, x, y):
    """The points between x and y meters, on one smooth bend that leaves and arrives the way the line already goes."""
    (a0, a), (b, b0) = at(p, m, np.array([max(0, x - 25), x])), at(p, m, np.array([y, min(m[-1], y + 25)])); inside = np.where((m > x) & (m < y))[0]; t = ((m[inside] - x) / (y - x))[:, None]; L = math.hypot(*(b - a)); u, v = unit(a - a0) * L, unit(b0 - b) * L
    return inside, (2 * t ** 3 - 3 * t ** 2 + 1) * a + (t ** 3 - 2 * t ** 2 + t) * u + (3 * t ** 2 - 2 * t ** 3) * b + (t ** 3 - t ** 2) * v


def chains(paths, lines):
    """Every line's way as long runs of streets: [[(street, forward?), ...], ...], and which street ends meet where."""
    ends = collections.defaultdict(list); key = lambda q: (round(q[0], 1), round(q[1], 1)); way = {}
    for i, p in enumerate(paths):
        m = measure(p); r = min(30, m[-1]); way[(i, 0)], way[(i, 1)] = unit(at(p, m, [r])[0] - p[0]), unit(at(p, m, [m[-1] - r])[0] - p[-1])
        ends[key(p[0])].append((i, 0)); ends[key(p[-1])].append((i, 1))
    node = {x: k for k, v in ends.items() for x in v}; mine = collections.defaultdict(list); out = {}
    for i, ls in enumerate(lines):
        for l in ls: mine[l].append(i)
    for l, streets in mine.items():
        here = collections.defaultdict(list); mate = {}
        for i in streets: here[node[(i, 0)]].append((i, 0)); here[node[(i, 1)]].append((i, 1))
        for x in here.values():                                                                              # at a fork, the straightest two run on into each other
            for cos, a, b in sorted((float(way[a] @ way[b]), a, b) for n, a in enumerate(x) for b in x[n + 1:] if a[0] != b[0]):
                if a not in mate and b not in mate and (cos < -.8 or len(x) == 2): mate[a], mate[b] = b, a
        used = set()
        for i in streets:
            if i in used: continue
            x, seen = (i, 0), {i}
            while x in mate and mate[x][0] not in seen: k, e = mate[x]; seen.add(k); x = (k, 1 - e)           # back to where the run starts
            run = []
            while True:
                k, e = x; used.add(k); run.append((k, e == 0)); nxt = mate.get((k, 1 - e))
                if not nxt or nxt[0] in used: break
                x = nxt
            name = tuple(k for k, _ in run); out.setdefault(min(name, name[::-1]), run)
    return list(out.values()), ends, node


class Ground:
    """Pieces of ground, cut into small tiles so that asking about a point stays quick however long a freeway is."""
    def __init__(self, pieces, tile=400):
        parts, self.of = [], []
        for n, g in enumerate(pieces):
            x0, y0, x1, y1 = g.bounds; boxes = [shapely.box(x, y, x + tile, y + tile) for x in np.arange(x0, x1, tile) for y in np.arange(y0, y1, tile)]
            if len(boxes) > 1: shapely.prepare(g); boxes = [b for b in boxes if g.intersects(b)]
            for b in boxes if len(boxes) > 1 else (): parts.append(shapely.intersection(g, b)); self.of.append(n)
            if len(boxes) < 2: parts.append(g); self.of.append(n)
        self.tree, self.of = shapely.STRtree(parts), np.array(self.of, int)

    def ask(self, points):
        """(which points lie on it, which pieces they lie on), one entry for every hit"""
        i, j = self.tree.query(shapely.points(points), predicate="intersects"); return i, self.of[j]


def between(roads):
    """The ground between the two roadways of divided roads. roads: [(line, class, one way?)]"""
    parts = []
    for kind, r in DIVIDED.items():
        mine = [g for g, c, *one in roads if c == kind and one and one[0]]
        if mine: parts += [g for g in shapely.get_parts(shapely.buffer(shapely.union_all(shapely.buffer(mine, r, quad_segs=2)), 1 - r, quad_segs=2)) if not g.is_empty]
    return Ground(parts)


def smooth(edges, roads, forward, inverse):
    paths = [dense(np.column_stack(forward(*np.asarray(e["c"], float).T[:2]))) for e in edges]; before = [p.copy() for p in paths]; lines = [set(e["l"]) for e in edges]; done = kept = 0; why = collections.Counter(); left = []
    tree = shapely.STRtree([r[0] for r in roads]); room = np.array([ROOM.get(r[1], ELSEWHERE) for r in roads], float); middle = between(roads); fast = np.array([r[1] in ("motorway", "trunk") for r in roads])

    def off(q):
        i, d = tree.query_nearest(shapely.points(q), return_distance=True, all_matches=False); far, ok = np.full(len(q), 99.), np.full(len(q), float(ELSEWHERE)); far[i[0]] = d; ok[i[0]] = room[i[1]]; far[middle.ask(q)[0]] = 0; return far, ok

    def ramps(ends):
        """Only freeways and their ramps meet here: such a place may move over with the freeway."""
        if ends not in known:
            q = [at(paths[i], m, [min(45, m[-1] / 2) if e == 0 else max(m[-1] - 45, m[-1] / 2)])[0] for i, e in ends for m in [measure(paths[i])]]
            k, d = tree.query_nearest(shapely.points(q), return_distance=True, all_matches=False); known[ends] = len(d) == len(ends) and bool((fast[k[1]] & (d < 25)).all())
        return known[ends]
    known = {}

    runs, start, tie = chains(paths, lines)
    for _ in range(2):
        for run in runs:
            tried = set(); here = {i for i, _ in run}
            def fixed(x):
                """How far this point may move: a place where other lines meet hardly, unless they are ramps."""
                if x[1] not in (0, len(paths[x[0]]) - 1): return math.inf
                others = tuple(e for e in start[tie[(x[0], 0 if x[1] == 0 else 1)]] if e[0] not in here); return math.inf if not others else RAMP if ramps(others) else EXIT if ramps(tuple(e for e in start[tie[(x[0], 0 if x[1] == 0 else 1)]] if e[0] in here)) else CROSSING
            row = [np.arange(len(paths[i]))[::1 if ahead else -1][1 if n else 0:] for n, (i, ahead) in enumerate(run)]; mine = [(i, int(k)) for (i, _), ks in zip(run, row) for k in ks]; p = None
            for _ in range(60):
                if p is None: p = np.concatenate([paths[i][ks] for (i, _), ks in zip(run, row)]); m = measure(p)
                if m[-1] < SPAN + 30: break
                todo = next(((x, y, z) for x, y, z in steps(p, m) if (round(x / 20), round(z)) not in tried), None)
                if not todo: break
                x, y, z = todo; tried.add((round(x / 20), round(z))); mid, good = (x + y) / 2, None
                for long in (max(y - x + 60, 18 * z), max(y - x + 20, 12 * z), max(y - x, 8 * z)):
                    long = min(long, 420); lo, hi = max(26, mid - long / 2), min(m[-1] - 26, mid + long / 2)
                    if hi - lo < 50: why['short'] += 1; continue
                    inside, new = bend(p, m, lo, hi)
                    if not len(inside) or np.hypot(*(new - p[inside]).T).max() > max(9, z): why['moves too far'] += 1; continue
                    was, now = off(p[inside])[0], off(new)
                    if any(math.hypot(*(q - p[n])) > CROSSING and math.hypot(*(q - p[n])) > fixed(mine[n]) for n, q in zip(inside, new)): why['drags a crossing'] += 1; continue
                    if (now[0] <= np.maximum(was + .5, now[1])).all(): good = (inside, new); break
                    why['off the road'] += 1
                if not good: kept += 1; left.append((float(z), *at(p, m, [mid])[0])); continue
                done += 1; moved = {}
                for n, q in zip(*good):
                    i, k = mine[n]; paths[i][k] = q
                    if k in (0, len(paths[i]) - 1): moved[tie[(i, 0 if k == 0 else 1)]] = q
                p = None
                for node, q in moved.items():                                                                 # what else meets there comes along, less and less
                    for i, e in start[node]:
                        path = paths[i]; end = 0 if e == 0 else len(path) - 1; by = q - path[end]
                        if i in here: path[end] = q; continue                                                 # it was bent with the rest
                        if not by.any(): continue
                        far = measure(path); far = far if e == 0 else far[-1] - far; reach = min(max(70, 9 * math.hypot(*by)), far.max()); f = np.clip(1 - far / reach, 0, 1); path += (f * f * (3 - 2 * f))[:, None] * by; path[end] = q
    out = []
    for e, p, b in zip(edges, paths, before):
        if np.abs(p - b).max() < .01: out.append(e); continue
        q = shapely.get_coordinates(shapely.simplify(shapely.LineString(p), .25)); q[0], q[-1] = p[0], p[-1]; lon, lat = inverse(*q.T); c = [[round(float(x), 6), round(float(y), 6)] for x, y in zip(lon, lat)]
        for k in (0, -1):
            if np.abs(p[k] - b[k]).max() < .01: c[k] = e["c"][k]                                                  # ends that didn't move stay exactly where the others expect them
        out.append({**e, "c": c})
    return out, {"steps taken out": done, "steps left as they are": kept, "why": dict(why), "left": left, "streets changed": sum(a is not b for a, b in zip(out, edges))}
