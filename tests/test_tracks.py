"""Rail beside a street (maker/tracks.py), on small made-up tracks."""
import unittest

try:
    import numpy as np
    from maker.tracks import tracks
except ImportError: np = None

E = lambda c, l=(0,), **more: {"c": [list(map(float, q)) for q in c], "l": list(l), **more}


@unittest.skipIf(np is None, "needs numpy and shapely")
class Tracks(unittest.TestCase):
    def test_a_track_in_the_middle_of_a_street_is_set_beside_it_for_just_that_stretch(self):
        out, _ = tracks([E([(0, 0), (3000, 0)])], [E([(1000, 4), (2000, 4)], bands=2)]); self.assertEqual([e.get("beside") for e in out], [None, (1, 2), None])      # the street is a little to the left, so the track goes right
        self.assertEqual([tuple(a["c"][-1]) == tuple(b["c"][0]) for a, b in zip(out, out[1:])], [True, True]); self.assertEqual((out[0]["c"][0], out[-1]["c"][-1]), ([0, 0], [3000, 0])); self.assertLess(abs(out[1]["c"][0][0] - 1000), 40)

    def test_a_street_that_only_crosses_changes_nothing(self):
        out, done = tracks([E([(0, 0), (3000, 0)])], [E([(1000, -500), (1000, 500)], bands=1), E([(0, 60), (3000, 60)], bands=1)]); self.assertEqual(len(out), 1); self.assertEqual(done["km beside a street"], 0)

    def test_a_track_that_slants_across_a_street_stays_where_it_is(self):
        self.assertEqual([e.get("beside") for e in tracks([E([(0, 0), (3000, 0)])], [E([(1000, -20), (1400, 20)], bands=1)])[0]], [None])

    def test_two_tubes_are_one_line_both_ways(self):
        out, done = tracks([E([(0, 0), (400, 10), (800, 0)], d=[1]), E([(800, 0), (400, -10), (0, 0)], d=[1])], []); self.assertEqual((len(out), done["tubes made one"], out[0]["d"]), (1, 1, [0]))


if __name__ == "__main__": unittest.main()
