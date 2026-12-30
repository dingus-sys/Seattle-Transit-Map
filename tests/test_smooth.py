"""Lines without sideways steps (maker/smooth.py), on small made-up streets."""
import unittest

try:
    import numpy as np, shapely
    from maker.smooth import measure, smooth, steps, unhook
except ImportError: np = None

SAME = lambda x, y: (x, y)
road = lambda *p, kind="motorway", one=False: (shapely.LineString(p), kind, one)


def run(edges, roads): new, done = smooth([{"c": [list(map(float, q)) for q in c], "l": l} for c, l in edges], roads, SAME, SAME); return [np.array(e["c"]) for e in new], done
def left(*parts): p = np.concatenate([parts[0], *(q[1:] for q in parts[1:])]); return steps(p, measure(p))


@unittest.skipIf(np is None, "needs numpy and shapely")
class Smooth(unittest.TestCase):
    def test_a_jump_to_one_roadway_becomes_one_slight_bend(self):
        (a,), _ = run([([(0, 0), (400, 0), (415, 10), (800, 10)], [0])], [road((0, 0), (400, 0)), road((400, 10), (800, 10)), road((400, -10), (800, -10))])
        self.assertEqual(left(a), []); self.assertEqual((list(a[0]), list(a[-1])), ([0, 0], [800, 10])); self.assertLess(np.abs(np.diff(np.degrees(np.arctan2(*np.diff(a, axis=0).T[::-1])))).max(), 8)

    def test_streets_that_met_still_meet(self):
        (a, b, c), _ = run([([(0, 0), (400, 0)], [0]), ([(400, 0), (412, 8), (800, 8)], [0]), ([(400, 0), (400, -300)], [1])], [road((0, 0), (400, 0)), road((400, 8), (800, 8)), road((400, 0), (400, -300))])
        self.assertEqual(list(a[-1]), list(b[0])); self.assertEqual(list(a[-1]), list(c[0])); self.assertEqual(left(a, b), []); self.assertEqual(list(c[-1]), [400, -300])

    def test_a_corner_stays_a_corner_and_a_plain_line_is_not_touched(self):
        for c in ([(0, 0), (300, 0), (300, 300)], [(0, 0), (800, 0)]):
            (a,), done = run([(c, [0])], [road(*c)]); self.assertEqual([list(q) for q in a], [list(q) for q in c]); self.assertEqual(done["streets changed"], 0)

    def test_a_line_never_leaves_its_road(self):
        c = [(0, 0), (300, 0), (330, 30), (700, 30)]; (a,), done = run([(c, [0])], [road(*c, kind="minor")]); way = shapely.LineString(c); self.assertLess(max(way.distance(shapely.Point(q)) for q in shapely.get_coordinates(shapely.segmentize(shapely.LineString(a), 5))), 5.6)

    def test_a_crossing_where_other_lines_meet_is_not_dragged_away(self):
        lines = [([(0, 0), (380, 0), (400, 12)], [0]), ([(400, 12), (800, 24)], [0]), ([(400, 12), (400, 400)], [1]), ([(400, 12), (400, -400)], [1])]; new, _ = run(lines, [road((0, 0), (800, 0)), road((0, 24), (800, 24)), road((400, -400), (400, 400))]); self.assertLessEqual(np.hypot(*(new[0][-1] - [400, 12])), 6.1)

    def test_between_two_roadways_of_one_road_is_on_the_road(self):
        roads = [road((0, 0), (900, 0), kind="secondary", one=True), road((900, 18), (0, 18), kind="secondary", one=True)]; jump = [([(0, 0), (400, 0), (415, 18), (900, 18)], [0])]
        (a,), done = run(jump, roads); self.assertEqual(left(a), []); self.assertEqual(done["steps taken out"], 1)
        (b,), done = run(jump, [r[:2] + (False,) for r in roads]); self.assertEqual(done["steps taken out"], 0)          # two streets side by side are not one road

    def test_a_freeway_runs_straight_past_a_ramp_and_the_ramp_follows(self):
        lines = [([(0, 0), (400, 0), (430, 16)], [0]), ([(430, 16), (900, 16)], [0]), ([(430, 16), (520, 80), (700, 300)], [1])]; roads = [road((0, y), (900, y), one=True) for y in (0, 16)] + [road((430, 16), (520, 80), (700, 300), one=True)]
        (a, b, c), _ = run(lines, roads); self.assertEqual(left(a, b), []); self.assertEqual(list(a[-1]), list(b[0])); self.assertEqual(list(a[-1]), list(c[0])); self.assertEqual(list(c[-1]), [700, 300])


@unittest.skipUnless(np, "needs numpy and shapely")
class Hooks(unittest.TestCase):
    at = staticmethod(lambda *p: [[round(-122.3 + x / 74979, 7), round(47.6 + y / 111195, 7)] for x, y in p])
    def test_a_few_meters_past_a_corner_and_back_go(self): self.assertEqual(unhook(self.at((0, 0), (100, 0), (107, 0), (100, 0), (100, 80))), self.at((0, 0), (100, 0), (100, 80)))
    def test_the_way_into_a_terminal_and_out_stays(self): p = self.at((0, 0), (100, 0), (100, 60), (101, 0), (200, 0)); self.assertEqual(unhook(p), p)
    def test_an_ordinary_corner_stays(self): p = self.at((0, 0), (100, 0), (100, 9), (190, 9)); self.assertEqual(unhook(p), p)
    def test_a_street_that_is_only_in_and_out_keeps_its_middle(self): p = self.at((0, 0), (17, 0), (0, 0)); self.assertEqual(unhook(p), p)


if __name__ == "__main__": unittest.main()
