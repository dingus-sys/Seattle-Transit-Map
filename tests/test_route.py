"""A line's way from stop to stop."""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from maker.check import along
from maker.route import Finder

GRID = [[(0, 0), (0, 100)], [(0, 100), (0, 200)], [(0, 100), (100, 100)], [(100, 100), (100, 200)], [(0, 200), (100, 200)]]
def way(stops, usable, streets=GRID, extra=()): return Finder(streets, [along(s) for s in streets], usable, extra).way([(*s, True) for s in stops])


class Way(unittest.TestCase):
    def test_straight_on(self): self.assertEqual(way([(5, 10), (5, 190)], {0: 0, 1: 0, 2: 0}), ([1, 2], [(0, 10), (1, 90)]))
    def test_backwards_along_the_same_streets(self): self.assertEqual(way([(-5, 190), (-5, 10)], {0: 0, 1: 0})[0], [-2, -1])
    def test_a_one_way_street_is_not_driven_against(self): self.assertEqual(way([(5, 10), (95, 195)], {0: 0, 1: 1, 2: -1, 3: 0, 4: 1})[0], [1, 2, 5])
    def test_two_stops_on_one_street(self): self.assertEqual(way([(5, 10), (5, 50), (5, 90)], {0: 0})[1], [(0, 10), (0, 50), (0, 90)])
    def test_into_a_dead_end_and_back(self):
        path, places = way([(5, 10), (60, 95), (5, 190)], {0: 0, 1: 0, 2: 0}); self.assertEqual(path, [1, 3, -3, 2]); self.assertEqual(places[1], (1, 60))
    def test_a_station_measured_a_little_ahead_of_the_shape(self):
        long = [[(0, 0), (0, 2000)]]; self.assertEqual(way([(0, 100), (0, 995), (0, 900), (0, 1500)], {0: 0}, long)[0], [1])
    def test_no_way_there(self): self.assertIsNone(way([(5, 10), (605, 10)], {0: 0, 5: 0}, GRID + [[(600, 0), (600, 100)]]))
    def test_a_loop_ends_where_it_began(self): self.assertEqual(way([(5, 50), (95, 150), (5, 50)], {i: 1 if i in (0, 1, 4) else 0 for i in range(5)})[0][0], 1)
    def test_every_step_touches_the_next(self):
        path, _ = way([(5, 10), (95, 150), (5, 190)], {i: 0 for i in range(5)}); end = lambda x, last: GRID[abs(x) - 1][-1 if (x > 0) == last else 0]
        for a, b in zip(path, path[1:]): self.assertEqual(end(a, True), end(b, False))


if __name__ == "__main__": unittest.main()
