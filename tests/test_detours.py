"""Ways off the street to a stop, taken from the agency's shape (maker/detours.py), on small made-up streets."""
import sys, unittest
from pathlib import Path

try:
    import numpy as np, shapely
    sys.path.insert(0, str(Path(__file__).parent.parent / "pipeline")); import build_graph
    from maker.detours import detours
except ImportError: np = None


def run(streets, shapes, serves, roads=None):
    pos, node, raw = {}, {}, []
    for c, *_ in streets:
        for q in (c[0], c[-1]): node.setdefault(q, len(node)); pos[node[q]] = tuple(map(float, q))
        raw.append((node[c[0]], node[c[-1]], [tuple(map(float, q)) for q in c]))
    g = build_graph.Graph(pos, raw)
    for e, (_, l) in zip(g.edges.values(), streets): e.update(lines=frozenset(l), order=list(l), dirs={x: 0 for x in l})
    done = detours(g, shapes, serves, roads); return g, done
def to(g, l, q): return min(shapely.LineString(e["c"]).distance(shapely.Point(q)) for e in g.edges.values() if l in e["lines"])


MAIN = [([(0, 0), (1000, 0)], [0])]
@unittest.skipIf(np is None, "needs numpy, shapely and the old builder's graph")
class Detours(unittest.TestCase):
    def test_a_way_through_a_park_and_ride(self):
        g, done = run(MAIN, {0: [[(0, 0), (400, 0), (400, 120), (600, 120), (600, 0), (1000, 0)]]}, {0: [(500, 125)]}); self.assertEqual(done["detours put back"], 1); self.assertLess(to(g, 0, (500, 125)), 8)
        self.assertEqual(sorted(len(g.adj[n]) for n in g.pos), [1, 1, 3, 3])                          # joined to the street at both ends

    def test_a_road_in_and_out_is_one_line(self):
        g, _ = run(MAIN, {0: [[(0, 0), (500, 0), (500, 200), (506, 200), (506, 0), (1000, 0)]]}, {0: [(510, 195)]}); new = [e for e in g.edges.values() if abs(shapely.LineString(e["c"]).centroid.y) > 5]
        self.assertEqual(len(new), 1); self.assertLess(abs(shapely.LineString(new[0]["c"]).length - 200), 15); self.assertEqual(new[0]["dirs"][0], 0)

    def test_a_road_in_with_a_loop_at_its_end(self):
        g, _ = run(MAIN, {0: [[(0, 0), (500, 0), (500, 100), (450, 150), (500, 220), (556, 150), (506, 100), (506, 0), (1000, 0)]]}, {0: [(500, 225)]}); loops = [e for e in g.edges.values() if e["a"] == e["b"]]
        self.assertEqual(len(loops), 1); self.assertEqual(len(g.adj[loops[0]["a"]]), 2); self.assertLess(to(g, 0, (500, 225)), 10)

    def test_the_line_goes_on_to_its_last_stop(self):
        g, _ = run(MAIN, {0: [[(0, 0), (1000, 0), (1000, 150)]]}, {0: [(1005, 150)]}); self.assertLess(to(g, 0, (1005, 150)), 8); self.assertEqual(sum(len(a) == 1 for a in g.adj.values()), 2)

    def test_nothing_is_made_up(self):
        for shape, stop in (([(0, 0), (1000, 0)], (500, 120)), ([(0, 0), (400, 0), (400, 120), (600, 120), (600, 0), (1000, 0)], (500, 20))): g, done = run(MAIN, {0: [shape]}, {0: [stop]}); self.assertEqual((len(g.edges), done["detours put back"]), (1, 0))

    def test_no_line_through_the_air(self):
        shape = {0: [[(0, 0), (300, 0), (500, 400), (700, 0), (1000, 0)]]}; street = shapely.LineString([(0, 0), (1000, 0)]); lane = shapely.LineString([(300, 0), (500, 400), (700, 0)])
        for roads, n in (([street], 0), ([street, lane], 1)): self.assertEqual(run(MAIN, shape, {0: [(500, 400)]}, roads)[1]["detours put back"], n)

    def test_two_lines_on_one_detour_share_it(self):
        shape = [(0, 0), (400, 0), (400, 120), (600, 120), (600, 0), (1000, 0)]; g, done = run([([(0, 0), (1000, 0)], [0, 1])], {0: [shape], 1: [[(x + 3, y + 3) for x, y in shape]]}, {0: [(500, 125)], 1: [(500, 125)]})
        self.assertEqual([sorted(e["lines"]) for e in g.edges.values() if shapely.LineString(e["c"]).centroid.y > 50], [[0, 1]])


if __name__ == "__main__": unittest.main()
