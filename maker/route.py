"""A line's way through the streets: from stop to stop, in order, never through thin air.

    Finder(streets, usable).way(stops) -> (path, places)
        streets   points in meters for each street
        usable    {street: direction} the line may use; 1 along, -1 against, 0 both ways
        stops     [(x, y, side)] in order; side True when the stop must be on the right
        path      street numbers plus 1, minus when driven backwards
        places    for each stop (index in path, meters along that street in the direction of travel)

Every stop has a few possible places on the line's streets. The cheapest chain wins: short way, close to the stops, on
the right-hand side, not against a one-way street, not turning on the spot.
"""
import collections, heapq, math

WRONG_WAY, TURN_BACK, LEFT, REACH = 4.0, 250.0, 25.0, 150.0
SKIP = 200.0                                                                        # what it costs to ignore a point of the agency's shape
SLACK = 150.0                                                                       # a place this little before the last one is the same place, measured less exactly
def away(off, stop=True): return min(off * off / (3 if stop else 5), (4000 if stop else 700) + off)  # 10 m from the street is normal, 60 m is another street. The bus does drive to its stops: a kilometer around is no reason to leave one out


def nearest(ps, ds, q):
    """[(meters along, distance, side)] of the point of a street nearest to q; side > 0: q lies to the left."""
    best = None
    for i in range(1, len(ps)):
        (ax, ay), (bx, by) = ps[i - 1], ps[i]; dx, dy = bx - ax, by - ay; n = dx * dx + dy * dy
        t = 0 if not n else min(1, max(0, ((q[0] - ax) * dx + (q[1] - ay) * dy) / n)); off = math.hypot(ax + t * dx - q[0], ay + t * dy - q[1])
        if best is None or off < best[1]: best = (ds[i - 1] + t * (ds[i] - ds[i - 1]), off, dx * (q[1] - ay) - dy * (q[0] - ax))
    return best


class Finder:
    def __init__(self, streets, lengths, usable, extra=()):
        self.s, self.usable, self.extra, self.known, self.out = streets, usable, set(extra), {}, collections.defaultdict(list)
        self.ds = lengths
        for i in list(usable) + list(self.extra):
            for x in (i + 1, -i - 1): self.out[self.node(x, False)].append(x)

    def node(self, x, last):
        ps = self.s[abs(x) - 1]; p = ps[-1 if (x > 0) == last else 0]; return round(p[0], 1), round(p[1], 1)
    def cost(self, x):
        i = abs(x) - 1; d = self.usable.get(i, 0); return (WRONG_WAY if d * x < 0 else 1) * (3 if i in self.extra else 1)
    def full(self, x): return self.ds[abs(x) - 1][-1]

    def after(self, x):
        """Cost of getting from the end of x to the start of every street reachable from it, and the street before each."""
        if x in self.known: return self.known[x]
        far, back, heap = {}, {}, [(0.0, x)]; done = set()
        while heap:
            c, a = heapq.heappop(heap)
            if a in done and a != x: continue
            done.add(a)
            for b in self.out[self.node(a, True)]:
                n = c + (TURN_BACK if b == -a else 0)
                if n < far.get(b, math.inf): far[b], back[b] = n, a; heapq.heappush(heap, (n + self.full(b) * self.cost(b), b))
        self.known[x] = far, back; return far, back

    def places(self, q):
        near = [(i, *nearest(self.s[i], self.ds[i], q)) for i in self.usable]; near += [(i, *nearest(self.s[i], self.ds[i], q)) for i in self.extra]
        if not near: return []
        limit = max(REACH, min(n[2] for n in near) + 20); out = []
        for i, m, off, side in sorted((n for n in near if n[2] <= limit), key=lambda n: n[2])[:8]:
            for x, at, left in ((i + 1, m, side > 0), (-i - 1, self.ds[i][-1] - m, side < 0)): out.append((x, at, (q[3] * away(off, q[3] == 1) if len(q) > 3 else away(off)) + (LEFT if q[2] and left and off > 2 else 0)))
        return out

    def way(self, stops):
        rows = [self.places(stops[0])]; best = [[(p[2], None) for p in rows[0]]]
        if not rows[0]: return None
        for q in stops[1:]:
            a, now = rows[-1], best[-1]; b, line = self.places(q), []
            for x2, m2, c2 in b:
                top = (math.inf, None)
                for k, (x1, m1, _) in enumerate(a):
                    c = now[k][0]
                    if c >= top[0]: continue
                    if x1 == x2 and m2 >= m1 - SLACK: step = (m2 - m1 if m2 >= m1 else 2 * (m1 - m2)) * self.cost(x1)
                    else:
                        far = self.after(x1)[0].get(x2)
                        if far is None: continue
                        step = (self.full(x1) - m1) * self.cost(x1) + far + m2 * self.cost(x2)
                    if c + step < top[0]: top = (c + step, k)
                line.append((top[0] + c2, top[1]))
            if len(q) > 3 and q[3] < 1:                                                            # a point of the agency's shape may be passed over, a stop may not
                hold = sorted((c + SKIP, k) for k, (c, _) in enumerate(now) if c < math.inf)[:12]; b = b + [(a[k][0], a[k][1], 0) for _, k in hold]; line += hold
            if all(c == math.inf for c, _ in line): return None
            rows.append(b); best.append(line)
        k = min(range(len(best[-1])), key=lambda i: best[-1][i][0]); picks = []
        for r in range(len(best) - 1, -1, -1): picks.append(rows[r][k][:2]); k = best[r][k][1]
        picks.reverse(); path, places = [picks[0][0]], [(0, picks[0][1])]
        for (x1, m1), (x2, m2) in zip(picks, picks[1:]):
            if not (x1 == x2 and m2 >= m1 - SLACK):
                back, steps, at = self.after(x1)[1], [x2], x2
                while back[at] != x1:
                    at = back[at]; steps.append(at)
                    if len(steps) > 400: return None
                path += steps[::-1]
            places.append((len(path) - 1, max(m2, places[-1][1]) if places[-1][0] == len(path) - 1 else m2))
        return path, places
