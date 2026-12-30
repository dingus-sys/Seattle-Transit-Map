"""Puts every line on the roadway it really uses.

    edges, done = settle(edges, roads, forward, inverse)      edges and roads as in smooth.py, with "d": which way each line goes there

Tracing leaves a line a few meters beside its street, and on a divided street a line that only goes one way may lie on the
roadway of the other direction. Here every point of a line first chooses its roadway (buses both ways: the middle of the road;
one way: the roadway of that direction), as steadily as possible along the street. Then all points of all streets move there
together, in one calculation: a crossing ends up where its streets cross, and what has no road of its own keeps its shape.
"""
import collections, math

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import splu

from .smooth import dense, measure

REACH, ALONG = 38, .94                                       # meters: how far a line may lie from its roadway; cosine: which roads run the same way
PAIR = {"motorway": 60, "trunk": 44, "primary": 36, "secondary": 36, "tertiary": 34, "minor": 26, "busway": 26}   # the farthest two roadways of one road
SMALL, ALONE, AGAINST, NONE = 7, 5, 16, 15                    # meters of detour worth avoiding: a driveway, one roadway for both ways, the wrong roadway, no road at all
KEEP, MOST = 6, 6                                             # the cost of changing roadway; choices kept for a point
PULLS = ((9, 40.), (24, 2.), (18, .4))                      # three times, finer each time: over how many meters a line's direction is taken, and how stiff it is. A notch in a line hides which way it goes until it is seen from farther off


def choices(points, heads, use, tree, a, b, kind, sense):
    """For every point the roads beside it: [[(meters to the left, cost), ...], ...]"""
    i, j = tree.query(shapely.points(points), predicate="dwithin", distance=REACH); u = b[j] - a[j]; long = np.hypot(*u.T); u /= long[:, None]; way = heads[i, 0] * u[:, 0] + heads[i, 1] * u[:, 1]; d = points[i] - a[j]; s = d[:, 0] * u[:, 0] + d[:, 1] * u[:, 1]
    ok = (np.abs(way) > ALONG) & (s > -2) & (s < long + 2); i, j, u, d, way = i[ok], j[ok], u[ok], d[ok], way[ok]; side = -(u[:, 0] * d[:, 1] - u[:, 1] * d[:, 0]) * np.sign(way)
    out = [[] for _ in points]; here = collections.defaultdict(list)
    for n, k, w, x in zip(i.tolist(), j.tolist(), way.tolist(), side.tolist()): here[n].append((x, kind[k], sense[k] * (1 if w > 0 else -1)))
    for n, roads in here.items():
        got, both = [], use[n] == 0
        for x, c, o in roads:
            small = SMALL if c == "service" else 0
            if o == 0 or o == use[n]: got.append((x, abs(x) + small))
            elif both: got.append((x, abs(x) + small + ALONE))
            else: got.append((x, abs(x) + small + AGAINST))
        if both:                                                                                            # traffic keeps right: the way back lies to the left
            for x, c, o in roads:
                if o != 1 or c not in PAIR: continue
                back = [y for y, e, q in roads if q == -1 and e == c and 3 < y - x < PAIR[c]]
                if back: mid = (x + min(back)) / 2; got.append((mid, abs(mid) * .6))
        got.sort(key=lambda t: t[1]); kept = []
        for x, c in got:
            if all(abs(x - y) > 1.2 for y, _ in kept): kept.append((x, c))
            if len(kept) == MOST: break
        out[n] = kept
    return out


def steady(row):
    """The choice at every point that costs least along the whole street: meters to the left, or None."""
    cost, back = None, []; options = [[*r, (None, NONE)] for r in row]
    for n, now in enumerate(options):
        c = np.array([x[1] for x in now], float) * .5
        if cost is None: cost = c; back.append(None); continue
        was = options[n - 1]; x = np.array([0 if q[0] is None else q[0] for q in was]); y = np.array([0 if q[0] is None else q[0] for q in now]); none = np.array([q[0] is None for q in was])[:, None] | np.array([q[0] is None for q in now])[None]
        go = cost[:, None] + np.where(none, KEEP, np.minimum(np.abs(x[:, None] - y[None]) * 1.5, KEEP * 2)); go[-1, -1] = cost[-1]; best = go.argmin(0); back.append(best); cost = go[best, np.arange(len(now))] + c
    k = int(cost.argmin()); out = []
    for n in range(len(options) - 1, -1, -1): out.append(options[n][k][0]); k = int(back[n][k]) if n else 0
    return out[::-1]


def settle(edges, roads, forward, inverse):
    paths = [dense(np.column_stack(forward(*np.asarray(e["c"], float).T[:2]))) for e in edges]; first = [p.copy() for p in paths]; lost = 0
    a, b, kind, sense = [], [], [], []
    for g, c, one in roads:
        q = shapely.get_coordinates(g); keep = np.hypot(*np.diff(q, axis=0).T) > .2; a.append(q[:-1][keep]); b.append(q[1:][keep]); n = int(keep.sum()); kind += [c] * n; sense += [1 if one else 0] * n
    a, b = np.concatenate(a), np.concatenate(b); tree = shapely.STRtree(shapely.linestrings(np.stack([a, b], 1)))
    # every point gets a number; street ends that meet share one
    number, key, nodes, ids, total = {}, lambda q: (round(q[0], 1), round(q[1], 1)), collections.defaultdict(list), [], 0
    for i, p in enumerate(paths):
        mine = []
        for k, q in enumerate(p):
            if k in (0, len(p) - 1):
                x = key(q)
                if x not in number: number[x] = total; total += 1
                mine.append(number[x]); nodes[number[x]].append((i, k))
            else: mine.append(total); total += 1
        ids.append(np.array(mine))
    for look, stiffness in PULLS: by, lost = pull(edges, paths, ids, nodes, total, (tree, a, b, kind, sense), look, stiffness); paths = [p + by[n] for p, n in zip(paths, ids)]
    out, moved, far = [], 0, 0.
    for e, p, q in zip(edges, first, paths):
        go = np.hypot(*(q - p).T).max(); ends = q[[0, -1]]
        if go < .4: q = p
        q = shapely.get_coordinates(shapely.simplify(shapely.LineString(q), .2)); q[[0, -1]] = ends; lon, lat = inverse(*q.T); out.append({**e, "c": [[round(float(x), 6), round(float(y), 6)] for x, y in zip(lon, lat)]}); moved += go > 3; far = max(far, float(go))
    return out, {"streets moved": int(moved), "farthest m": round(far), "points without a road": int(lost), "of": int(sum(map(len, paths)))}


def pull(edges, paths, ids, nodes, total, roads, look, stiffness):
    """How far every point has to go: [(x, y)], and how many have no road of their own."""
    tree, a, b, kind, sense = roads; heads, use = [], []
    for e, p in zip(edges, paths):
        m = measure(p); f = lambda s: np.column_stack([np.interp(s, m, p[:, 0]), np.interp(s, m, p[:, 1])]); h = f(np.minimum(m + look, m[-1])) - f(np.maximum(m - look, 0)); heads.append(h / np.maximum(np.hypot(*h.T), 1e-9)[:, None])
        d = set(e.get("d") or [0]); use += [{1: 1, 2: -1}.get(next(iter(d)), 0) if len(d) == 1 else 0] * len(p)
    points, H = np.concatenate(paths), np.concatenate(heads); picked = choices(points, H, use, tree, a, b, kind, sense); start = np.concatenate([[0], np.cumsum([len(p) for p in paths])])
    want = [steady(picked[start[i]:start[i + 1]]) for i in range(len(paths))]
    # one calculation for everything that moves: x and y of every point
    I, J, V, R, rows = [], [], [], [], 0
    def add(cols, vals, right): nonlocal rows; I.extend([rows] * len(cols)); J.extend(cols); V.extend(vals); R.append(right); rows += 1
    stiff = math.sqrt(stiffness)
    for p, w, h, n in zip(paths, want, heads, ids):
        for k, x in enumerate(w):
            c = int(n[k])
            if x is not None: weight = .35 if k in (0, len(w) - 1) else 1.; add((2 * c, 2 * c + 1), (-h[k][1] * weight, h[k][0] * weight), x * weight)
        for k in range(1, len(n) - 1):
            for o in (0, 1): add((2 * int(n[k - 1]) + o, 2 * int(n[k]) + o, 2 * int(n[k + 1]) + o), (stiff, -2 * stiff, stiff), 0.)
        for x, y in zip(n, n[1:]):
            for o in (0, 1): add((2 * int(x) + o, 2 * int(y) + o), (.35, -.35), 0.)
    for c, ends in nodes.items():                                                                            # streets that run straight on through a crossing stay straight
        if len(ends) < 2: continue
        out = [(ids[i][1 if k == 0 else -2], paths[i][1 if k == 0 else -2] - paths[i][k]) for i, k in ends]; out = [(int(x), v / max(np.hypot(*v), 1e-9)) for x, v in out]
        for n, (x, u) in enumerate(out):
            for y, v in out[n + 1:]:
                if u @ v < -.9:
                    for o in (0, 1): add((2 * x + o, 2 * c + o, 2 * y + o), (stiff, -2 * stiff, stiff), 0.)
    for c in range(2 * total): add((c,), (.06,), 0.)
    M = coo_matrix((V, (I, J)), shape=(rows, 2 * total)).tocsr(); R = np.array(R); by = splu((M.T @ M).tocsc()).solve(M.T @ R).reshape(-1, 2)
    return by, sum(x is None for w in want for x in w)
