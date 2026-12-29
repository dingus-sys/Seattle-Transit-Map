"""Rows keep their order through junctions, and lines leave a row on the side they turn to."""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from maker.order import order

N = lambda y0, y1, x=0: [(x, y0), (x, y1)]                 # a street going north
def seen(row, sign): return row if sign > 0 else row[::-1]  # the row as somebody traveling that way sees it, left to right


class Order(unittest.TestCase):
    def test_same_sides_when_the_next_street_is_drawn_backwards(self):
        rows, strokes = order([N(0, 100), N(200, 100), N(200, 300)], [("bus", [1, -2, 3]), ("rapid", [1, -2, 3])])
        self.assertEqual(seen(rows[0], 1), seen(rows[1], -1)); self.assertEqual(seen(rows[0], 1), seen(rows[2], 1))
        self.assertEqual(sorted(strokes), [("bus", [1, -2, 3]), ("rapid", [1, -2, 3])])

    def test_a_line_that_turns_left_is_on_the_left(self):
        west, east = [(0, 100), (-100, 100)], [(0, 100), (100, 100)]
        for left, right in (("bus", "rapid"), ("rapid", "bus")):
            rows, _ = order([N(0, 100), west, east], [(left, [1, 2]), (right, [1, 3])]); self.assertEqual(rows[0], [left, right])

    def test_the_turn_decides_far_back_along_the_street(self):
        streets = [N(i * 100, i * 100 + 100) for i in range(5)] + [[(0, 500), (-100, 500)], [(0, 500), (0, 600)]]
        rows, _ = order(streets, [("rapid", [1, 2, 3, 4, 5, 6]), ("bus", [1, 2, 3, 4, 5, 7])])
        self.assertEqual(rows[:5], [["rapid", "bus"]] * 5)

    def test_joining_from_the_right_lands_on_the_right(self):
        rows, _ = order([[(100, 0), (0, 0)], N(-100, 0), N(0, 100)], [("bus", [1, 3]), ("rapid", [2, 3])]); self.assertEqual(rows[2], ["rapid", "bus"])

    def test_every_band_is_drawn_once_also_where_a_line_forks(self):
        streets = [N(0, 100), N(100, 200), [(0, 100), (100, 100)]]
        rows, strokes = order(streets, [("bus", [1, 2]), ("bus", [1, 3]), ("bus", [-2, -1])])
        drawn = sorted(abs(x) for _, path in strokes for x in path); self.assertEqual(drawn, [1, 2, 3]); self.assertIn(("bus", [1, 2]), strokes)

    def test_a_loop_comes_back_to_where_it_started(self):
        sq = [[(0, 0), (0, 100)], [(0, 100), (100, 100)], [(100, 100), (100, 0)], [(100, 0), (0, 0)]]
        rows, strokes = order(sq, [("bus", [1, 2, 3, 4]), ("rapid", [1, 2, 3, 4])])
        self.assertEqual(len({tuple(r) for r in rows}), 1); self.assertEqual(len(strokes), 2)

    def test_the_same_question_gets_the_same_answer(self):
        streets = [N(0, 100), N(100, 200), [(0, 100), (100, 100)], [(0, 100), (-100, 100)]]
        paths = [("bus", [1, 2]), ("rapid", [1, 3]), ("link", [1, 4]), ("local", [1, 2])]
        self.assertEqual(order(streets, paths), order(streets, paths[::-1])); self.assertEqual(order(streets, paths)[0][0][0], "link"); self.assertEqual(order(streets, paths)[0][0][-1], "rapid")


if __name__ == "__main__": unittest.main()
