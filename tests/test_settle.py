"""Lines lie on the roadway they use (issues 53 and 55 of December 29, 2026)."""
import unittest

import numpy as np
import shapely

from maker.settle import settle

SAME = lambda x, y: (np.asarray(x, float), np.asarray(y, float))
ACROSS = [(shapely.LineString([(400, 6), (0, 6)]), "tertiary", True), (shapely.LineString([(0, -6), (400, -6)]), "tertiary", True)]   # traffic keeps right: west on the north side


def edge(c, d=0): return {"c": [list(map(float, q)) for q in c], "l": [0], "d": [d]}
def middle(e, axis=1): p = np.array(e["c"]); return float(np.median(np.interp(np.linspace(60, 340, 50), *(p[np.argsort(p[:, 1 - axis])].T if axis else p[np.argsort(p[:, 1])][:, ::-1].T))))


class Settle(unittest.TestCase):
    def test_one_way_takes_the_roadway_of_its_direction(self):
        for d, y in ((1, -6), (2, 6)):
            with self.subTest(d=d): (e,), _ = settle([edge([(0, 6 if d == 1 else -6), (400, 6 if d == 1 else -6)], d)], ACROSS, SAME, SAME); self.assertAlmostEqual(middle(e), y, delta=.7)

    def test_both_ways_take_the_middle(self):
        (e,), _ = settle([edge([(0, 6), (400, 6)])], ACROSS, SAME, SAME); self.assertAlmostEqual(middle(e), 0, delta=.7)

    def test_a_notch_in_a_straight_street_goes(self):
        street = [(shapely.LineString([(0, 0), (400, 0)]), "tertiary", False)]; (e,), _ = settle([edge([(0, 0), (185, 0), (200, 5), (215, 0), (400, 0)])], street, SAME, SAME); self.assertLess(np.abs(np.array(e["c"])[:, 1]).max(), 1.6)

    def test_a_crossing_goes_where_the_streets_cross_and_stays_one_point(self):
        streets = [(shapely.LineString([(-200, 0), (200, 0)]), "tertiary", False), (shapely.LineString([(0, -200), (0, 200)]), "tertiary", False)]
        out, _ = settle([edge([(-200, 0), (5, 4)]), edge([(5, 4), (200, 0)]), edge([(5, 4), (0, 200)])], streets, SAME, SAME)
        self.assertEqual(out[0]["c"][-1], out[1]["c"][0]); self.assertEqual(out[0]["c"][-1], out[2]["c"][0]); self.assertLess(np.hypot(*out[0]["c"][-1]), 1.6)

    def test_a_driveway_beside_the_street_doesnt_draw_a_line_to_it(self):
        roads = [(shapely.LineString([(0, 0), (400, 0)]), "secondary", False), (shapely.LineString([(100, 8), (300, 8)]), "service", False)]; (e,), _ = settle([edge([(0, 3), (400, 3)])], roads, SAME, SAME); self.assertAlmostEqual(middle(e), 0, delta=.7)

    def test_without_a_road_a_line_keeps_its_shape(self):
        c = [(0, 500), (150, 520), (400, 500)]; (e,), _ = settle([edge(c)], ACROSS, SAME, SAME); self.assertLess(shapely.hausdorff_distance(shapely.LineString(e["c"]), shapely.LineString(c)), .5)


if __name__ == "__main__": unittest.main()
