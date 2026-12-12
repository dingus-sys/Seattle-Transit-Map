"""Pioneer Square and King Street: twin junctions traced at one intersection become one
(merge_parallel.join_twins), route stubs left by the repairs come off (repair_network.
prune_route_stubs), and two rail lines crossing at a shallow angle cross at one point instead
of sharing a short link (tidy_junctions, rule 1b).
Run: python tools/test_junction_fixes.py"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "pipeline"))
import build_graph as graph  # noqa: E402
import repair_network as rn  # noqa: E402
import tidy_junctions as tidy  # noqa: E402
from merge_parallel import merge_parallel_copies  # noqa: E402
from shapely.geometry import Point  # noqa: E402

from test_merge_parallel import check_ends, make  # noqa: E402


def routes_at(g, p):
    n = next(n for n, q in g.pos.items() if tuple(q) == tuple(p) and g.adj.get(n))
    return {s for k in g.adj[n] for s in g.edges[k]["lines"]}


class TwinJunctions(unittest.TestCase):
    def test_4th_and_jackson(self):
        # 4th Ave S runs north-south at x=41; S Jackson St east-west at y=10. Southbound buses
        # were traced through their own junction P on Jackson, 20 m west of 4th Ave (T).
        Q, T, R, P, U, O = (40, 38), (42, 12), (41, -32), (22, 6), (54, 9), (0, 0)
        g = make([
            ([(40, 198), Q], {"1": 2, "101": 2, "5": 2}),
            ([Q, P], {"1": 2, "5": 2}),               # southbound jog west...
            ([P, (41, -11), R], {"5": 2}),            # ...and back to 4th Ave
            ([Q, (45, 26), T], {"101": 1}),           # northbound, on 4th Ave
            ([T, R], {"101": 1}),
            ([R, (42, -291)], {"101": 1, "5": 2}),
            ([O, (7, 11), P], {"14": 1}),             # Jackson west
            ([P, U], {"1": 1, "14": 1}),              # Jackson east
            ([U, T], {"62": 1}),
            ([U, (143, 12)], {"1": 1, "14": 1, "62": 1}),
            ([(-278, 14), O], {"14": 1}),
            ([(-55, 115), O], {"7": 1}), ([O, (36, -56), (42, -291)], {"7": 1}),
        ])
        merge_parallel_copies(g)
        # one junction at 4th and Jackson, on 4th Ave's own line, which every route there uses
        self.assertFalse(g.adj.get(next(n for n, q in g.pos.items() if tuple(q) == P), None))
        self.assertTrue({"1", "101", "5", "14", "62"} <= routes_at(g, T))
        # 4th Ave between Q and R is one bundle each way, not a jog and a straight line
        qr = [e for e in g.edges.values() if "5" in e["lines"] and "101" in e["lines"]]
        self.assertTrue(qr)
        check_ends(self, g)

    def test_two_streets_a_block_apart_stay(self):
        # two parallel avenues 30 m apart both crossing the same two streets: not one junction
        g = make([
            ([(0, 100), (0, 0)], {"a": 1}), ([(0, 0), (0, -100)], {"a": 1}),
            ([(30, 100), (30, 0)], {"b": 1}), ([(30, 0), (30, -100)], {"b": 1}),
            ([(-100, 0), (0, 0)], {"c": 1}), ([(0, 0), (30, 0)], {"c": 1}), ([(30, 0), (130, 0)], {"c": 1}),
        ])
        merge_parallel_copies(g)
        live = [q for n, q in g.pos.items() if g.adj.get(n)]
        self.assertIn((0, 0), [tuple(q) for q in live])
        self.assertIn((30, 0), [tuple(q) for q in live])


class RouteStubs(unittest.TestCase):
    def test_stub_after_repair_comes_off_but_stop_stub_stays(self):
        g = make([
            ([(0, 0), (0, 300)], {"5": 1, "9": 1}), ([(0, 300), (0, 600)], {"5": 1, "9": 1}),
            ([(0, 300), (-40, 350)], {"5": 1, "9": 1}),   # a 64 m spur: a stub for both
            ([(-300, 300), (0, 300)], {"7": 1}),
        ])
        stops = {"9": [(Point(-40, 350), "s1")]}
        removed = rn.prune_route_stubs(g, stops)
        self.assertEqual(removed, 1)
        spur = next(e for e in g.edges.values() if (-40, 350) in (tuple(e["c"][0]), tuple(e["c"][-1])))
        self.assertEqual(spur["lines"], {"9"})


class RailCrossing(unittest.TestCase):
    def run_tidy(self, edges, lines, cats):
        d = tempfile.mkdtemp()
        to_ll = lambda p: list(tidy.to_ll(p))
        net = {"lines": lines, "edges": [{"c": [to_ll(p) for p in c], "l": l} for c, l in edges]}
        with open(os.path.join(d, "network.json"), "w") as f:
            json.dump(net, f)
        with open(os.path.join(d, "routes.json"), "w") as f:
            json.dump([{"id": s, "cat": c} for s, c in zip(lines, cats)], f)
        old = tidy.SITE
        tidy.SITE = d
        try:
            tidy.main()
        finally:
            tidy.SITE = old
        with open(os.path.join(d, "network.json")) as f:
            out = json.load(f)
        return [([tidy.to_m(c) for c in e["c"]], e["l"]) for e in out["edges"]]

    def test_shallow_crossing_meets_at_one_point(self):
        # the Link tunnel (lines 0, 1) and the BNSF tunnel (2, 3) at King Street
        o = tidy.to_m((-122.33, 47.60))
        P = lambda x, y: (o[0] + x, o[1] + y)
        edges = [
            ([P(-400, 600), P(-95, 85), P(0, 0)], [0, 1]),
            ([P(-400, 600), P(-310, 580), P(2, 88), P(0, 0)], [2, 3]),
            ([P(0, 0), P(22, -53)], [0, 1, 2, 3]),
            ([P(22, -53), P(48, -70), P(190, -940)], [0, 1]),
            ([P(22, -53), P(20, -73), P(10, -400)], [2, 3]),
        ]
        out = self.run_tidy(edges, ["st-1", "st-2", "st-n", "amtrak"], ["link", "link", "sounder", "amtrak"])
        self.assertFalse([l for _, l in out if set(l) == {0, 1, 2, 3}])
        self.assertEqual(len(out), 4)

    def test_shared_track_stays(self):
        # the 1 and 2 Lines join and run together: one edge in, shared track out
        o = tidy.to_m((-122.33, 47.60))
        P = lambda x, y: (o[0] + x, o[1] + y)
        edges = [
            ([P(-400, 0), P(0, 0)], [0]), ([P(0, 400), P(0, 0)], [1]),
            ([P(0, 0), P(40, 0)], [0, 1]),
            ([P(40, 0), P(400, 0)], [0, 1]),
            ([P(40, 0), P(40, -400)], [0, 1]),
        ]
        out = self.run_tidy(edges, ["st-1", "st-2"], ["link", "link"])
        self.assertTrue([l for _, l in out if set(l) == {0, 1}])


if __name__ == "__main__":
    unittest.main()
