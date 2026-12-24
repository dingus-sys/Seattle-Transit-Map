"""Trips whose agency only gives straight lines between stops ride the matched street path (street_paths.py)."""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import street_paths as sp  # noqa: E402

deg = lambda pts: [[sp.LON0 + x / sp.KX, sp.LAT0 + y / sp.KY] for x, y in pts]  # noqa: E731
CORNER = deg([(0, 0), (400, 0), (400, 300), (900, 300)])  # along the streets: 1200 m


def trip(pts, d, r=0):
    return {"r": r, "c": deg(pts), "d": d, "s": ["x"] * len(d)}


class StreetPaths(unittest.TestCase):
    def run_on(self, pattern, guessed=(1,)):
        n = sp.street_paths([pattern], ["r"], {"r": {"lines": [CORNER], "guessed": list(guessed)}})
        return n, sp.to_m(pattern["c"])

    def test_a_trip_follows_the_streets_and_its_stops_move_with_it(self):
        p = trip([(0, 0), (400, 300), (900, 300)], [0, 500, 1000])
        n, c = self.run_on(p)
        self.assertEqual(n, (1, 1))
        self.assertEqual([(round(x), round(y)) for x, y in c], [(0, 0), (400, 0), (400, 300), (900, 300)])
        self.assertEqual([round(v / 10) * 10 for v in p["d"]], [0, 700, 1200])

    def test_a_short_trip_gets_its_part_of_the_path(self):
        p = trip([(400, 300), (900, 300)], [0, 500])
        _, c = self.run_on(p)
        self.assertEqual([(round(x), round(y)) for x, y in c], [(400, 300), (900, 300)])

    def test_a_stop_is_where_it_is_not_where_the_straight_line_passes_it(self):
        p = {**trip([(0, 0), (900, 300)], [0, 380, 949]), "s": ["a", "b", "c"]}
        where = dict(zip("abc", deg([(0, 0), (400, 250), (900, 300)])))
        sp.street_paths([p], ["r"], {"r": {"lines": [CORNER], "guessed": [1]}}, where)
        self.assertEqual([round(v / 10) * 10 for v in p["d"]], [0, 650, 1200])

    def test_the_wrong_way_a_far_stop_and_a_drawn_shape_stay(self):
        for p, guessed in ((trip([(900, 300), (400, 300), (0, 0)], [0, 500, 1000]), (1,)),
                           (trip([(0, 0), (400, 500)], [0, 640]), (1,)),
                           (trip([(0, 0), (400, 300)], [0, 500]), (0,))):
            was = [list(q) for q in p["c"]]
            n, _ = self.run_on(p, guessed)
            self.assertEqual(n[0], 0)
            self.assertEqual(p["c"], was)


if __name__ == "__main__":
    unittest.main()
