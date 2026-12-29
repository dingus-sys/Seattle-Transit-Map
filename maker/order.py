"""Who stands where in a row, and which street follows which: worked out once for the whole network.

order(streets, paths) -> (rows, strokes)
    streets   each street's points in meters, in the direction it is drawn
    paths     (kind, path) for every line; a path is street numbers plus 1, minus when driven backwards
    rows      for each street its kinds from left to right, looking along it
    strokes   (kind, path): each kind on each street exactly once, joined through junctions

How the order is found. Take two kinds that share streets. As long as they stay together they keep their sides, so one
decision covers the whole stretch. The places where they part, at both ends, vote: the kind that turns left belongs on
the left. Each street's row is then put together from its pairs. The page never has to sort anything.
"""
import collections, itertools, math


def order(streets, paths):
    paths = sorted((k, list(p)) for k, p in paths)
    on = collections.defaultdict(set)                                              # street -> kinds
    links = collections.Counter()                                                  # (kind, street end, street end) -> how many lines go through
    for k, p in paths:
        for x in p: on[abs(x) - 1].add(k)
        for x, y in zip(p, p[1:]): links[(k, *sorted((leaving(x), entering(y))))] += 1
    # each end of a band continues into one other band: the busiest, then the straightest
    after = {}
    for (k, a, b), n in sorted(links.items(), key=lambda t: (-t[1], bend(streets, t[0][1], t[0][2]), t[0])):
        if a[0] != b[0] and (k, a) not in after and (k, b) not in after: after[(k, a)], after[(k, b)] = b, a
    # where a band goes from an end, also when it isn't the one that continues: the direction for the votes
    ways = collections.defaultdict(collections.Counter)
    for (k, a, b), n in links.items(): ways[(k, a)][b] += n; ways[(k, b)][a] += n

    left = {}                                                                      # (street, k1, k2) -> how strongly k1 stands left of k2
    for k1, k2 in itertools.combinations(sorted({k for ks in on.values() for k in ks}), 2):
        both, done = sorted(s for s, ks in on.items() if k1 in ks and k2 in ks), set()
        for s in both:
            if s in done: continue
            group, todo = {s: 1}, [s]                                              # the stretch they share; 1 or -1: drawn the same way as the first or not
            while todo:
                a = todo.pop()
                for e in (0, 1):
                    n1, n2 = after.get((k1, (a, e))), after.get((k2, (a, e)))
                    if n1 and n1 == n2 and n1[0] not in group: group[n1[0]] = group[a] * (1 if n1[1] != e else -1); todo.append(n1[0])
            done |= set(group); vote = 0.0
            for a, sign in group.items():
                for e in (0, 1):
                    w1, w2 = ways.get((k1, (a, e))), ways.get((k2, (a, e)))
                    if not w1 or not w2 or after.get((k1, (a, e))) == after.get((k2, (a, e))) is not None: continue
                    b1, b2 = w1.most_common(1)[0][0], w2.most_common(1)[0][0]
                    if b1 != b2: vote += sign * (1 if e else -1) * math.copysign(1, turned(streets, (a, e), b1) - turned(streets, (a, e), b2))
            if not vote:                                                           # nothing decides it: always the same way round on the ground
                (x0, y0), (x1, y1) = streets[s][0], streets[s][-1]; vote = .5 if (y1 - y0) + .3 * (x1 - x0) >= 0 else -.5
            for a, sign in group.items(): left[(a, k1, k2)] = vote * sign; left[(a, k2, k1)] = -vote * sign
    rows = []
    for i in range(len(streets)):
        ks = sorted(on[i]); rows.append(sorted(ks, key=lambda k: (-sum(math.copysign(1, left[(i, k, o)]) for o in ks if o != k), -sum(left[(i, k, o)] for o in ks if o != k), k)))
    # strokes: start at an end nothing leads into; what is left are loops
    strokes, used = [], set()
    ends = [(k, i, e) for i in range(len(streets)) for k in sorted(on[i]) for e in (0, 1)]
    for first in (True, False):
        for k, i, e in ends:
            if (k, i) in used or first and (k, (i, e)) in after: continue
            path, at = [], (i, e)
            while at and (k, at[0]) not in used:
                used.add((k, at[0])); path.append((at[0] + 1) * (1 if at[1] == 0 else -1)); at = after.get((k, (at[0], 1 - at[1])))
            strokes.append((k, path))
    return rows, strokes


def leaving(x): return (abs(x) - 1, 1 if x > 0 else 0)                             # a street's end: (street, 0 first point or 1 last)
def entering(x): return (abs(x) - 1, 0 if x > 0 else 1)
def away(streets, end, reach=25):
    """Direction in which a street leaves its end, looking a little way along it."""
    ps = streets[end[0]] if end[1] == 0 else streets[end[0]][::-1]; q = next((p for p in ps if math.dist(ps[0], p) >= reach), ps[-1]); return math.atan2(q[1] - ps[0][1], q[0] - ps[0][0])
def turned(streets, frm, to):
    """How far left (positive) you turn going from one street's end into another street, from -pi to pi."""
    a = away(streets, to) - (away(streets, frm) + math.pi); return (a + math.pi) % (2 * math.pi) - math.pi
def bend(streets, a, b): return round(abs(turned(streets, a, b)), 6)
