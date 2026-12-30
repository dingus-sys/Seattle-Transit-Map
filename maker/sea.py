"""Boats: simple lines, side by side where they share water.

    sea(edges, land, first) -> (edges, {what was done})
        edges   [{"p": points in meters, "l": lines}], one for each way across the water as the agencies draw it
        land    f(points) -> how many of them are on land
        first   f(edge) -> sorts the edges: those that come first keep their own course, the others join them

The agencies give every crossing a course of its own, so four boats that leave Anacortes one behind the other cross each
other twenty times on paper. Here a boat that runs beside another one for a while shares its course, and leaves it at a
gentle angle where it really turns off. Docks stay exactly where they are.
"""
import base64, collections, heapq, json, math
import numpy as np, shapely
from .water import dots

NEAR, STAY = 420.0, 650.0              # a boat joins a course this close to its own, and leaves it once it is farther away than that
ALIKE = math.cos(math.radians(35))     # and only if it heads the same way
SHORT = 1200.0                         # beside each other for less than this is only a crossing
GAP, DRIFT = 2500.0, 1300.0            # drifting apart for less than this, or never farther than that, doesn't count: they go the same way
AT = 60.0                              # a dock this close to a course is on it
TURN = 2.6                             # how early a boat leaves a course: meters ahead for each meter aside
STEP = 50.0
CALM = (260.0, 160.0, 90.0, 45.0, 20.0)   # how far a course may be straightened, as long as it stays on the water


def shore(path, inverse):
    """land() from the picture of the water today's builder draws (site/data/water.json)."""
    d = json.loads(path.read_text()); w, h, n = d["w"], d["h"], 2 ** d["z"] * d["px"]; gray = np.frombuffer(dots(base64.b64decode(d["png"]), w, h), np.uint8).reshape(h, w)
    def land(p):
        lon, lat = map(np.asarray, inverse(*np.asarray(p, float).T)); x = ((lon + 180) / 360 * n - d["x0"] * d["px"]).astype(int); y = ((1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n - d["y0"] * d["px"]).astype(int)
        ok = (x >= 0) & (x < w) & (y >= 0) & (y < h); return int((gray[y[ok], x[ok]] <= 127).sum())
    return land


def spaced(p, step=STEP):
    g = shapely.LineString(p); n = max(2, int(math.ceil(g.length / step)) + 1); return shapely.get_coordinates(shapely.line_interpolate_point(g, np.linspace(0, g.length, n)))


def rounded(p, reach=450.0):
    """Corners as arcs: they begin at most this far from the corner."""
    out = [p[0]]
    for a, b, c in zip(p, p[1:], p[2:]):
        u, v = a - b, c - b; m, n = np.hypot(*u), np.hypot(*v)
        if not m or not n: continue
        r = min(reach, m * .48, n * .48); s, e = b + u / m * r, b + v / n * r; k = max(3, int(r / 40)); t = np.linspace(0, 1, k + 1)[:, None]; out += list((1 - t) ** 2 * s + 2 * t * (1 - t) * b + t * t * e)
    return np.array(out + [p[-1]])


def calm(p, land):
    """The course without wiggles: as straight as the shore allows."""
    p = np.asarray(p, float); had = land(spaced(p))
    for by in CALM:
        q = rounded(shapely.get_coordinates(shapely.LineString(p).simplify(by)))
        if land(spaced(q)) <= had: return q
    return p


class Water:
    def __init__(self): self.p, self.on, self.n = {}, {}, 0
    def add(self, p, lines):
        p = np.asarray(p, float); keep = np.r_[True, np.hypot(*np.diff(p, axis=0).T) > .5]; keep[-1] = True; p = p[keep]
        if len(p) > 2 and np.hypot(*(p[-1] - p[-2])) <= .5: p = np.delete(p, -2, 0)
        self.p[self.n] = p; self.on[self.n] = dict(lines); self.n += 1; return self.n - 1
    def node(self, i, last): return tuple(np.round(self.p[i][-1 if last else 0], 1))
    def split(self, i, s):
        """A place on a course becomes a crossing; one that is nearly at its end is that end. Returns it."""
        g = shapely.LineString(self.p[i])
        if s < 2 * STEP: return self.node(i, False)
        if s > g.length - 2 * STEP: return self.node(i, True)
        q = np.round(shapely.get_coordinates(g.interpolate(s))[0], 1); at = np.r_[0, np.cumsum(np.hypot(*np.diff(self.p[i], axis=0).T))]; k = int(np.searchsorted(at, s)); p, on = self.p.pop(i), self.on.pop(i)
        self.add(np.vstack([p[:k], q]), on); self.add(np.vstack([q, p[k:]]), on); return tuple(q)
    def way(self, a, b):
        """The pieces between two crossings, the shortest way, or None."""
        out = collections.defaultdict(list)
        for i, p in self.p.items(): n = shapely.LineString(p).length; x, y = self.node(i, False), self.node(i, True); out[x].append((y, n, i)); out[y].append((x, n, i))
        heap, done = [(0.0, a, ())], set()
        while heap:
            c, at, path = heapq.heappop(heap)
            if at == b: return c, path
            if at in done: continue
            done.add(at)
            for y, n, i in out[at]:
                if y not in done: heapq.heappush(heap, (c + n, y, (*path, i)))
        return None
    def nearest(self, q):
        """For each point: how far the nearest course heading the same way is, which one, and how far along."""
        h = np.gradient(q, axis=0); h /= np.maximum(np.hypot(*h.T), 1e-9)[:, None]; pts = shapely.points(q); far, which, along = np.full(len(q), np.inf), np.full(len(q), -1), np.zeros(len(q))
        for i, p in self.p.items():
            g = shapely.LineString(p); s = shapely.line_locate_point(g, pts); d = shapely.distance(g, pts); t = shapely.get_coordinates(shapely.line_interpolate_point(g, np.minimum(s + 30, g.length))) - shapely.get_coordinates(shapely.line_interpolate_point(g, np.maximum(s - 30, 0))); t /= np.maximum(np.hypot(*t.T), 1e-9)[:, None]
            good = (np.abs((t * h).sum(1)) > ALIKE) & (d < far); far[good], which[good], along[good] = d[good], i, s[good]
        return far, which, along


def together(far):
    """[(first, last)] of the points that go along with another course."""
    runs, k, n = [], 0, len(far)
    while k < n:
        if far[k] > NEAR: k += 1; continue
        a = k
        while a and far[a - 1] <= STAY and (not runs or a - 1 > runs[-1][1]): a -= 1
        while k + 1 < n and far[k + 1] <= STAY: k += 1
        while far[a] > NEAR: a += 1
        b = k
        while far[b] > NEAR: b -= 1
        if runs and ((a - runs[-1][1]) * STEP < GAP or far[runs[-1][1]:a].max() < DRIFT): runs[-1] = (runs[-1][0], b)
        else: runs.append((a, b))
        k += 1
    return [(a, b) for a, b in runs if (b - a) * STEP >= SHORT or (a == 0 and b == n - 1)]


def sea(edges, land, first=lambda e: -shapely.LineString(e["p"]).length):
    net, done = Water(), collections.Counter()
    for e in sorted(edges, key=first):
        lines = dict.fromkeys(e["l"], 0); q = spaced(calm(e["p"], land)); q[0], q[-1] = np.round(e["p"][0], 1), np.round(e["p"][-1], 1); n = len(q); far, which, along = net.nearest(q) if net.p else (np.full(n, np.inf), None, None); at, here, was = 0, tuple(q[0]), dict(net.p)
        for a, b in together(far):
            # where it comes onto the course and where it leaves it: early enough to turn gently
            on = [(int(which[a]), along[a], far[a], a, 1), (int(which[b]), along[b], far[b], b, -1)]; spots = []
            for i, s, d, k, way in on:
                m = min(max(1, int(TURN * d / STEP)), max(1, (b - a) // 3)) if d > AT or 0 < k < n - 1 else 0; j = min(b, max(a, k + way * m)); j = j if which[j] >= 0 and far[j] <= STAY else k; spots.append(shapely.get_coordinates(shapely.LineString(was[int(which[j])]).interpolate(along[j]))[0])
            nodes = []
            for x in spots:                                                                      # looked up afresh: the first cut may have renumbered the course the second one is on
                pt = shapely.Point(x); i = min(net.p, key=lambda i: shapely.LineString(net.p[i]).distance(pt)); nodes.append(net.split(i, shapely.LineString(net.p[i]).project(pt)))
            found = net.way(*nodes) if nodes[0] != nodes[1] else None
            if not found or found[0] > 1.35 * (b - a) * STEP + 600: continue
            if here != nodes[0]: net.add(rounded(shapely.get_coordinates(shapely.LineString(np.vstack([here, q[at + 1:a], nodes[0]])).simplify(15))) if a > at + 1 else np.array([here, nodes[0]]), lines)
            for i in found[1]: net.on[i].update(lines)
            done["km shared"] += found[0] / 1000; at, here = b, nodes[1]
        if here != tuple(q[-1]) and (at < n - 1 or math.dist(here, q[-1]) > AT): net.add(np.vstack([here, *([q[at + 1:-1]] if at + 1 < n - 1 else []), q[-1]]), lines)
        elif here != tuple(q[-1]): net.add(np.array([here, q[-1]]), lines)
    done["km shared"] = round(done["km shared"]); done["pieces"] = len(net.p)
    return [{"p": net.p[i], "l": list(net.on[i]), "d": [0] * len(net.on[i])} for i in net.p], dict(done)
