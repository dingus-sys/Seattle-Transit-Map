"""Bus lines stay on the streets: a shape that is only stops joined by straight lines is routed
along the streets (match_shapes), a knotted interchange is untied along its own links
(tidy_junctions), and check_off_street.py tells a line across a block from one on a street."""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from collections import Counter

import numpy as np
import shapely
from shapely.geometry import LineString, box

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import check_off_street as check  # noqa: E402
import match_shapes as ms  # noqa: E402
import tidy_junctions as tidy  # noqa: E402

BLOCK = 100.0
KNOWN = box(-1000, -1000, 2000, 2000)


def grid(n=9, main=()):
    """A street grid of n x n blocks; `main` lists the avenues (x index) that are arterials."""
    pieces = []
    for i in range(n + 1):
        for j in range(n):
            a = (i * BLOCK, j * BLOCK), (i * BLOCK, (j + 1) * BLOCK)
            pieces.append((LineString(a), {"class": "secondary" if i in main else "minor"}))
            pieces.append((LineString([p[::-1] for p in a]), {"class": "minor"}))
    with contextlib.redirect_stdout(io.StringIO()):
        return ms.Graph(pieces)


class StopToStopShapes(unittest.TestCase):
    def setUp(self):
        self.g = grid(main=(4,))
        self.streets = shapely.union_all(self.g.geoms)

    def guess(self, line):
        return ms.guesses(self.g.tree, self.g.geoms, line.coords, KNOWN)

    def test_only_a_line_that_leaves_the_streets_is_a_guess(self):
        line = LineString([(5, 0), (5, 700), (400, 300), (400, 800)])
        self.assertEqual(self.guess(line).tolist(), [False, True, False])
        self.assertFalse(ms.guesses(self.g.tree, self.g.geoms, line.coords, box(0, 0, 100, 100)).any())
        # one slanted piece in a long path the agency did draw is a ramp or a bridge, not a guess
        drawn = LineString([(0, 0), (0, 900), (100, 900), (100, 0), (200, 0), (200, 900), (280, 820), (280, 800)])
        self.assertFalse(self.guess(drawn).any())

    def test_the_way_between_two_stops_follows_the_streets(self):
        # stops beside 1st Ave and 7th St with nothing but a ruler line between them
        line = LineString([(108, 0), (108, 250), (650, 708), (900, 708)])
        guess = self.guess(line)
        path, _ = ms.match(self.g, line, guess)
        drawn = LineString(path)
        self.assertLess(drawn.difference(self.streets.buffer(0.5)).length, 0.1)
        self.assertTrue(ms.accept(line, path, guess))
        self.assertLess(shapely.distance(shapely.points(line.coords), drawn).max(), 15)
        self.assertLess(drawn.length, 800 + 710 + 60)  # the grid's own distance, no wandering

    def test_the_main_street_wins_between_equal_ways(self):
        line = LineString([(150, 105), (650, 805)])
        path, _ = ms.match(self.g, line, np.array([True]))
        on_main = LineString(path).intersection(LineString([(400, 0), (400, 900)]).buffer(0.5)).length
        self.assertGreater(on_main, 600)

    def test_a_drawn_shape_is_matched_as_before(self):
        line = LineString([(3, 0), (3, 395), (10, 403), (800, 403)])
        none = self.guess(line)
        self.assertFalse(none.any())
        self.assertEqual(ms.match(self.g, line, none), ms.match(self.g, line))

    def test_short_there_and_back_goes_long_one_stays(self):
        a, b, c, d = (0, 0), (100, 0), (100, 12), (200, 0)
        self.assertEqual(ms.drop_spurs([a, b, c, b, d]), [a, b, d])
        far = (100, 90)
        self.assertEqual(ms.drop_spurs([a, b, far, b, d]), [a, b, far, b, d])


class UntiedKnots(unittest.TestCase):
    """A square of ramps 150 m on a side beside a freeway, a street leading out of each corner."""
    W, E = tidy.to_ll((0, 0)), tidy.to_ll((150, 0))
    N, F = tidy.to_ll((0, 150)), tidy.to_ll((150, 150))

    def run_tidy(self, edges):
        with tempfile.TemporaryDirectory() as d:
            lines = ["bus-a", "bus-b", "bus-c"]
            with open(os.path.join(d, "network.json"), "w") as f:
                json.dump({"lines": lines, "edges": edges}, f)
            with open(os.path.join(d, "routes.json"), "w") as f:
                json.dump({"routes": [{"id": s, "cat": "local"} for s in lines]}, f)
            free = os.path.join(d, "freeways.json")
            with open(free, "w") as f:
                json.dump({"lines": [[tidy.to_ll((-30, -900)), tidy.to_ll((-30, 900))]]}, f)
            site, here = tidy.SITE, tidy.HERE
            tidy.SITE, tidy.HERE = d, d
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    counts = [tidy.main(), tidy.main()]
            finally:
                tidy.SITE, tidy.HERE = site, here
            with open(os.path.join(d, "network.json")) as f:
                return json.load(f)["edges"], counts

    def test_the_streets_keep_their_places(self):
        out = [tidy.to_ll(p) for p in ((-400, 0), (550, 0), (-400, 150), (550, 150))]
        edges = [{"c": [self.W, self.E], "l": [0, 1]}, {"c": [self.N, self.F], "l": [0, 2]},
                 {"c": [self.W, self.N], "l": [0, 2]}, {"c": [self.E, self.F], "l": [0, 1]},
                 {"c": [out[0], self.W], "l": [0, 1]}, {"c": [self.E, out[1]], "l": [0, 1, 2]},
                 {"c": [out[2], self.N], "l": [2]}, {"c": [self.F, out[3]], "l": [1]}]
        before = shapely.union_all([LineString([tidy.to_m(p) for p in e["c"]]) for e in edges])
        after, counts = self.run_tidy(edges)
        drawn = [LineString([tidy.to_m(p) for p in e["c"]]) for e in after]
        self.assertGreater(counts[0], 0)
        self.assertEqual(counts[1], 0, "running it again changes nothing")
        self.assertLess(max(d.hausdorff_distance(d.intersection(before.buffer(1))) for d in drawn), 2)
        # no loop is left, and every route still gets from each of its streets to the others
        ends = [(tuple(e["c"][0]), tuple(e["c"][-1])) for e in after]
        self.assertEqual(len(ends), len({p for q in ends for p in q}) - 1)
        for r, streets in ((0, 2), (1, 3), (2, 2)):
            mine = [q for e, q in zip(after, ends) if r in e["l"]]
            deg = Counter(p for q in mine for p in q)
            self.assertEqual(len(mine), len(deg) - 1, "in one piece")
            self.assertEqual(sum(1 for n in deg.values() if n == 1), streets, "and no loose ends")


class OffStreetCheck(unittest.TestCase):
    def setUp(self):
        self.x, self.y = check.fwd.transform(-122.2, 47.97)
        self.streets = [shapely.linestrings([(self.x + dx * 60, self.y - 500), (self.x + dx * 60, self.y + 500)]) for dx in range(8)]

    def measure(self, line, shapes=()):
        lon, lat = check.inv.transform(*zip(*[(self.x + a, self.y + b) for a, b in line]))
        net = {"lines": ["bus-a"], "edges": [{"c": list(zip(lon, lat)), "l": [0]}]}
        return check.measure(net, {}, self.streets, [], {"bus-a": [shapely.linestrings(s) for s in shapes]})

    def test_a_slant_across_blocks_is_off_even_where_it_crosses_a_street(self):
        res = self.measure([(0, 0), (420, 420)])
        self.assertGreater(res["off_km"], 0.4)
        self.assertEqual(res["routes"], ["bus-a"])

    def test_along_a_street_or_its_own_shape_is_fine(self):
        self.assertEqual(self.measure([(8, -300), (8, 300)])["off_km"], 0)
        shape = [(self.x, self.y), (self.x + 420, self.y + 420)]
        self.assertEqual(self.measure([(0, 0), (420, 420)], [shape])["off_km"], 0)

    def test_a_line_between_stops_is_no_evidence(self):
        shapes = {"bus-a": [shapely.linestrings([(self.x, self.y), (self.x + 420, self.y + 420)])],
                  "bus-b": [self.streets[0]]}
        self.assertEqual(check.drop_guesses(shapes, self.streets, []), ["bus-a"])
        self.assertEqual(len(shapes["bus-a"]), 0)


if __name__ == "__main__":
    unittest.main()
