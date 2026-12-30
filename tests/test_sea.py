import math, unittest
import numpy as np, shapely
from maker.sea import sea, calm, rounded, together

DRY = lambda p: 0
def line(*p): return np.array(p, float)
def crossings(out):
    G = [shapely.LineString(e["p"]) for e in out]; n = 0
    for i, a in enumerate(G):
        for b in G[i + 1:]:
            x = a.intersection(b); ends = [shapely.Point(g.coords[k]) for g in (a, b) for k in (0, -1)]
            if not x.is_empty: n += sum(min(p.centroid.distance(q) for q in ends) > 30 for p in getattr(x, "geoms", [x]))
    return n
def course(out, l):
    """How far one line sails, and the loose ends of its pieces."""
    mine = [e for e in out if l in e["l"]]; ends = {}
    for e in mine:
        for q in (e["p"][0], e["p"][-1]): k = tuple(np.round(q, 1)); ends[k] = ends.get(k, 0) + 1
    return sum(shapely.LineString(e["p"]).length for e in mine), sorted(k for k, n in ends.items() if n % 2)


class Sea(unittest.TestCase):
    def test_two_that_weave_share_one_course(self):
        x = np.arange(0, 10001, 500.0); a, b = np.column_stack([x, 100 * np.sin(x / 700)]), np.column_stack([x, 100 * np.cos(x / 600)]); a[0] = b[0] = (0, 0); a[-1] = b[-1] = (10000, 0)
        out, done = sea([{"p": a, "l": [1]}, {"p": b, "l": [2]}], DRY); self.assertEqual(crossings(out), 0); self.assertTrue(any(set(e["l"]) == {1, 2} and shapely.LineString(e["p"]).length > 9000 for e in out))

    def test_every_boat_still_goes_from_its_own_dock_to_its_own_dock(self):
        a = line((0, 0), (8000, 0), (12000, 5000)); b = line((100, -250), (8000, -100), (12000, -5000))
        out, _ = sea([{"p": a, "l": [1]}, {"p": b, "l": [2]}], DRY)
        for l, p in ((1, a), (2, b)):
            far, ends = course(out, l); self.assertEqual(ends, sorted(map(tuple, (p[0], p[-1])))); self.assertLess(abs(far - shapely.LineString(p).length), 500)

    def test_it_leaves_the_shared_course_gently(self):
        out, _ = sea([{"p": line((0, 0), (14000, 0)), "l": [1]}, {"p": line((0, 0), (7000, 0), (14000, 4000)), "l": [2]}], DRY); own = next(e for e in out if e["l"] == [2])["p"]; own = own if own[0][0] < own[-1][0] else own[::-1]
        turn = math.degrees(math.atan2(*(own[1] - own[0])[::-1])); self.assertLess(abs(turn), 32)

    def test_two_that_only_cross_stay_apart(self):
        out, done = sea([{"p": line((0, 0), (10000, 0)), "l": [1]}, {"p": line((5000, -5000), (5000, 5000)), "l": [2]}], DRY); self.assertEqual((len(out), done["km shared"]), (2, 0))

    def test_never_straightened_over_land(self):
        cape = shapely.box(4000, -100, 6000, 900); land = lambda p: int(shapely.contains_xy(cape, *np.asarray(p).T).sum()); p = line((0, 0), (3800, 1000), (6200, 1000), (10000, 0)); self.assertEqual(land(calm(p, land)), 0)
        self.assertLess(len(shapely.LineString(calm(line((0, 0), (3000, 40), (6000, -40), (10000, 0)), DRY)).simplify(1).coords), 3)

    def test_corners_become_arcs(self):
        p = rounded(line((0, 0), (2000, 0), (2000, 2000))); a = np.diff(p, axis=0); h = np.degrees(np.unwrap(np.arctan2(a[:, 1], a[:, 0]))); self.assertLess(np.abs(np.diff(h)).max(), 15); self.assertEqual((tuple(p[0]), tuple(p[-1])), ((0, 0), (2000, 2000)))

    def test_same_trip_never_far_apart_is_one_course(self):
        n = 100; far = np.r_[np.full(n, 100.0), np.full(n, 1000.0), np.full(n, 100.0)]; self.assertEqual(together(far), [(0, 3 * n - 1)]); far[150] = 2000; self.assertEqual(len(together(far)), 2)


if __name__ == "__main__": unittest.main()
