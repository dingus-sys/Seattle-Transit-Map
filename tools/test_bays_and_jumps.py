"""Small shapes the repairs leave right: a freeway's bundle runs straight through an interchange
(repair_network.straighten_freeway). A route turning around in a bus bay is one line there, not two (repair_network.fold_bays), and a bus
shape with a jump in it is still a path unless jumps are most of it (process_gtfs.is_path)."""
import os
import sys
import unittest

from shapely.geometry import box

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import build_graph as graph  # noqa: E402
import process_gtfs as gtfs  # noqa: E402
import repair_network as repair  # noqa: E402


def bay(wide, long=70.0, around=("a",), across=("a", "b")):
    g = graph.Graph({0: (0, 0), 1: (long, 0)}, [])
    for c, lines in (([(0, 0), (long, 0)], across), ([(0, 0), (10, -wide), (long - 10, -wide), (long, 0)], around)):
        g.edges[g.add(0, 1, c, frozenset(lines))].update(order=sorted(lines), dirs={s: 1 for s in lines})
    return g


class Bays(unittest.TestCase):
    def test_a_narrow_bay_is_one_line(self):
        g = bay(20)
        self.assertEqual(repair.fold_bays(g), 1)
        (e,) = g.edges.values()
        self.assertEqual(e["c"], [(0, 0), (70.0, 0)])
        self.assertEqual(e["dirs"], {"a": 0, "b": 1})

    def test_a_route_that_only_uses_the_far_side_stays_there(self):
        g = bay(20, around=("a", "c"))
        repair.fold_bays(g)
        self.assertEqual(sorted(sorted(e["lines"]) for e in g.edges.values()), [["a", "b"], ["c"]])

    def test_three_sides_between_the_same_junctions(self):
        g = bay(22)
        g.edges[g.add(0, 1, [(0, 0), (10, 23), (60, 23), (70.0, 0)], frozenset("s"))].update(order=["s"], dirs={})
        self.assertEqual(repair.fold_bays(g), 1)
        self.assertEqual(sorted(sorted(e["lines"]) for e in g.edges.values()), [["a", "b"], ["s"]])

    def test_a_turning_circle_that_comes_back_along_its_own_road(self):
        def circle(back):
            g = bay(200)
            for k in list(g.edges):
                g.remove(k)
            g.edges[g.add(0, 1, [(0, 0), (70.0, 0)], frozenset("ab"))].update(order=["a", "b"], dirs={})
            g.edges[g.add(0, 1, [(0, 0), (-25, 15), (-10, 38), (12, 30), (15, back), (70.0, back), (70.0, 0)], frozenset("a"))].update(order=["a"], dirs={})
            return g
        self.assertEqual(repair.fold_bays(circle(8)), 1)
        self.assertEqual(repair.fold_bays(circle(30)), 0)   # a street of its own: a real loop

    def test_a_block_and_a_long_loop_are_real_streets(self):
        for g in (bay(60), bay(20, long=150.0), bay(20, around=("c",))):
            self.assertEqual(repair.fold_bays(g), 0)
            self.assertEqual(len(g.edges), 2)


def freeway(xs, lines=("a", "b", "c", "d")):
    """a freeway going north with junctions every 80 m at these offsets, a side street at each"""
    pos = {i: (x, 80.0 * i) for i, x in enumerate(xs)}
    g = graph.Graph(pos, [])
    for i in range(len(xs) - 1):
        g.edges[g.add(i, i + 1, [pos[i], pos[i + 1]], frozenset(lines))].update(order=list(lines), dirs={})
    for i in range(1, len(xs) - 1):
        g.pos[100 + i] = (300, 80.0 * i)
        g.edges[g.add(i, 100 + i, [pos[i], (150, 80.0 * i), (300, 80.0 * i)], frozenset("z"))].update(order=["z"], dirs={})
    return g


class Freeways(unittest.TestCase):
    ZONE = box(-100, -100, 100, 1000)

    def test_steps_from_junction_to_junction_are_taken_out(self):
        g = freeway([0, 35, -30, 0])
        self.assertEqual(repair.straighten_freeway(g, self.ZONE), 1)
        self.assertTrue(all(abs(g.pos[i][0]) < 0.01 for i in range(4)))
        for e in g.edges.values():  # everything still meets at the junctions
            self.assertEqual((tuple(e["c"][0]), tuple(e["c"][-1])), (tuple(g.pos[e["a"]]), tuple(g.pos[e["b"]])))
        self.assertEqual([e["c"][-1] for e in g.edges.values() if e["lines"] == {"z"}], [(300, 80.0), (300, 160.0)])

    def test_a_side_street_never_shrinks_to_nothing(self):
        g = freeway([0, 35, -30, 0])
        g.pos[200] = (0.5, 80.0)
        g.edges[g.add(1, 200, [(35, 80.0), (0.5, 80.0)], frozenset("y"))].update(order=["y"], dirs={})
        repair.straighten_freeway(g, self.ZONE)
        self.assertTrue(all(g.length(k) > 15 for k in g.edges))

    def test_never_onto_the_ramp_beside_it(self):
        g = freeway([0, 35, -30, 0])
        g.pos[300], g.pos[301] = (6.0, 5.0), (6.0, 235.0)
        g.edges[g.add(300, 301, [(6.0, 5.0), (6.0, 235.0)], frozenset("z"))].update(order=["z"], dirs={})
        before = {k: list(e["c"]) for k, e in g.edges.items()}
        self.assertEqual(repair.straighten_freeway(g, self.ZONE), 0)
        self.assertEqual(before, {k: list(e["c"]) for k, e in g.edges.items()})

    def test_a_curve_a_street_and_a_quiet_line_stay(self):
        for g, zone in ((freeway([0, 40, 50, 40, 0]), self.ZONE), (freeway([0, 35, -30, 0]), box(500, 0, 600, 10)),
                        (freeway([0, 35, -30, 0], ("a", "b")), self.ZONE)):
            was = dict(g.pos)
            self.assertEqual(repair.straighten_freeway(g, zone), 0)
            self.assertEqual(g.pos, was)


class Jumps(unittest.TestCase):
    # degrees of latitude: 0.001 is 111 m
    street = [(-122.2, 47.9 + i * 0.001) for i in range(120)]

    def test_a_drawn_path_with_one_jump_is_a_path(self):
        self.assertTrue(gtfs.is_path(self.street + [(-122.2, 48.05)]))

    def test_two_stops_joined_by_a_ruler_and_a_point_are_not(self):
        self.assertFalse(gtfs.is_path([(-122.2, 47.9), (-122.2, 48.05)]))
        self.assertFalse(gtfs.is_path([(-122.2, 47.9), (-122.2, 47.9)]))


if __name__ == "__main__":
    unittest.main()
