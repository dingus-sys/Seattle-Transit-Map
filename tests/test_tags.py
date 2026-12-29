"""Line numbers have places of their own."""
import math, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from maker.tags import AWAY, CLEAR, EARTH, tags

KINDS = ["local", "frequent", "link1"]
def run(streets, rows, stations=()): return tags([], streets, {"streets": [{"row": [[k, 0, ls] for k, ls in r]} for r in rows]}, KINDS, stations)
LONG = [[(0, i * 1000), (0, i * 1000 + 1000)] for i in range(12)]


class Tags(unittest.TestCase):
    def test_every_line_gets_a_number(self):
        got = {i for i, _, _ in run(LONG[:2], [[("frequent", [1])], [("local", [2])]])}; self.assertEqual(got, {0, 1})
    def test_places_keep_clear_of_each_other_at_their_zoom_and_closer_in(self):
        got = run(LONG, [[("frequent", [1])]] * 12)
        for i, _, z in got:
            for j, _, y in got:
                if i != j: self.assertGreaterEqual(abs(i - j) * 1000, CLEAR * EARTH / (512 * 2 ** max(z, y)) - 1)
    def test_trains_come_before_buses(self):
        got = run(LONG[:2], [[("local", [2])], [("link1", [1])]]); first = lambda i: min(z for j, _, z in got if j == i); self.assertLess(first(1), first(0))
    def test_a_long_line_has_more_numbers_closer_in(self):
        got = run(LONG, [[("frequent", [1])]] * 12); count = lambda z: sum(y <= z for _, _, y in got); self.assertLess(count(12), count(15))
    def test_no_number_stands_on_a_station(self):
        station = (0, 500); got = run(LONG[:1], [[("link1", [1])]], [station]); self.assertTrue(got)                    # the middle of the street is the station: the number stands beside it, not nowhere
        for _, m, z in got: self.assertGreaterEqual(abs(m - 500), AWAY * EARTH / (512 * 2 ** z) - 1)
    def test_one_long_piece_gets_more_than_one_number(self):
        got = [t for t in run([[(0, 0), (0, 20000)]], [[("link1", [1])]]) if t[2] <= 14]; self.assertGreater(len(got), 5)
        spots = sorted(m for _, m, _ in got); self.assertTrue(all(b - a >= CLEAR * EARTH / (512 * 2 ** 14) - 1 for a, b in zip(spots, spots[1:])))


if __name__ == "__main__": unittest.main()
