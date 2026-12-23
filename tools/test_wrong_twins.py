"""A route drawn on two streets between the same two junctions keeps only the one it runs on.
Run: python3 -m unittest tools.test_wrong_twins"""
import os
import sys
import unittest

from shapely.geometry import MultiLineString

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pipeline"))
import build_graph as graph  # noqa: E402
import repair_network as rn  # noqa: E402

STREET = [(0, 0), (500, 0), (1000, 0)]


def net(second, first_lines, second_lines):
    g = graph.Graph({0: (0, 0), 1: (1000, 0)}, [[0, 1, STREET], [0, 1, second]])
    a, b = sorted(g.edges)
    g.edges[a].update(lines=frozenset(first_lines), order=list(first_lines))
    g.edges[b].update(lines=frozenset(second_lines), order=list(second_lines))
    return g, a, b


class WrongTwins(unittest.TestCase):
    PATH = {"r": MultiLineString([STREET]), "x": MultiLineString([[(0, 0), (500, 260), (1000, 0)]])}

    def test_the_route_leaves_the_freeway_and_the_others_stay(self):
        g, a, b = net([(0, 0), (500, 260), (1000, 0)], ["r"], ["x", "r"])
        self.assertEqual([d[0] for d in rn.drop_wrong_twins(g, self.PATH)], ["r"])
        self.assertEqual((g.edges[a]["lines"], g.edges[b]["lines"], g.edges[b]["order"]), ({"r"}, {"x"}, ["x"]))

    def test_an_edge_left_with_no_route_goes(self):
        g, a, b = net([(0, 0), (500, 260), (1000, 0)], ["r"], ["r"])
        rn.drop_wrong_twins(g, self.PATH)
        self.assertEqual(list(g.edges), [a])

    def test_a_one_way_pair_a_block_apart_is_left_alone(self):
        g, a, b = net([(0, 0), (500, 90), (1000, 0)], ["r"], ["r"])
        self.assertEqual(rn.drop_wrong_twins(g, self.PATH), [])

    def test_both_kept_when_the_route_really_uses_both(self):
        g, a, b = net([(0, 0), (500, 260), (1000, 0)], ["r"], ["r"])
        both = {"r": MultiLineString([STREET, [(0, 0), (500, 260), (1000, 0)]])}
        self.assertEqual(rn.drop_wrong_twins(g, both), [])

    def test_both_kept_when_neither_is_its_path(self):
        g, a, b = net([(0, 0), (500, 260), (1000, 0)], ["r"], ["r"])
        self.assertEqual(rn.drop_wrong_twins(g, {"r": MultiLineString([[(0, -900), (1000, -900)]])}), [])


if __name__ == "__main__":
    unittest.main()
