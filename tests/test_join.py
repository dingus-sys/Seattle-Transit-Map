"""The two roadways of one road drawn as one line (maker/join.py), on small made-up roads."""
import sys, unittest
from pathlib import Path

try:
    import numpy as np, shapely
    sys.path.insert(0, str(Path(__file__).parent.parent / "pipeline")); import build_graph                  # noqa: F401
    from maker.join import join
except ImportError: np = None

SAME = lambda x, y: (x, y)
def road(*p, kind="secondary", one=True): return shapely.LineString(p), kind, one
def run(edges, roads): return join([{"c": [list(map(float, q)) for q in c], "l": l, "d": d} for c, l, d in edges], roads, SAME, SAME)
def at(edges, x): return sorted(round(p.y, 1) for e in edges for p in shapely.get_parts(shapely.intersection(shapely.LineString(e["c"]), shapely.LineString([(x, -100), (x, 100)]))))


PAIR = [([(0, 0), (900, 0)], [0, 1], [1, 1]), ([(900, 24), (0, 24)], [0], [1])]; ROADS = [road((0, 0), (900, 0)), road((900, 24), (0, 24))]


@unittest.skipIf(np is None, "needs numpy, shapely and the old builder's graph")
class Join(unittest.TestCase):
    def test_two_roadways_become_one_line_down_the_middle(self):
        out, done = run(PAIR, ROADS); self.assertEqual(done["roadways joined"], 1); self.assertEqual(at(out, 450), [12.0]); e = max(out, key=lambda e: shapely.LineString(e["c"]).length); self.assertEqual(sorted(e["l"]), [0, 1])
        self.assertEqual(dict(zip(e["l"], e["d"]))[0], 0); self.assertNotEqual(dict(zip(e["l"], e["d"]))[1], 0)             # line 0 goes both ways now, line 1 still one way

    def test_two_streets_side_by_side_stay_two(self):
        out, done = run(PAIR, [r[:2] + (False,) for r in ROADS]); self.assertEqual(done["roadways joined"], 0); self.assertEqual(at(out, 450), [0, 24])
        self.assertEqual([e["c"] for e in out], [[[0, 0], [900, 0]], [[900, 24], [0, 24]]])                                # and nothing about them changes

    def test_a_street_that_met_one_roadway_still_meets_the_line(self):
        cross = ([(900, 0), (900, -300)], [2], [0]); out, _ = run(PAIR + [cross], ROADS); ends = [tuple(e["c"][k]) for e in out for k in (0, -1)]; third = next(e for e in out if e["l"] == [2])
        self.assertTrue(any(ends.count(tuple(third["c"][k])) > 1 for k in (0, -1)))

    def test_a_short_stretch_is_left_alone(self):
        out, done = run([([(0, 0), (90, 0)], [0], [1]), ([(90, 24), (0, 24)], [0], [1])], [road((0, 0), (90, 0)), road((90, 24), (0, 24))]); self.assertEqual(done["roadways joined"], 0)


if __name__ == "__main__": unittest.main()
