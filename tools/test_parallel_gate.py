"""check_parallel_copies.against_known: an overlap not in tools/parallel_known.json, one that
grew, or too many real copies fail the gate; the listed ones pass.
Run: python tools/test_parallel_gate.py"""
import copy
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from check_parallel_copies import KNOWN, ROOT, against_known, find_copies  # noqa: E402


class ParallelGate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(ROOT, "site", "data", "network.json")) as f:
            cls.net = json.load(f)
        with open(os.path.join(ROOT, "site", "data", "routes.json")) as f:
            routes = json.load(f)
        routes = routes["routes"] if isinstance(routes, dict) else routes
        cls.pairs = find_copies(cls.net, routes)
        with open(KNOWN) as f:
            cls.known = json.load(f)

    def test_listed_pairs_pass(self):
        self.assertEqual(against_known(self.net, self.pairs, self.known), [])

    def test_unlisted_pair_fails(self):
        if not self.pairs:
            self.skipTest("no overlaps left")
        k = copy.deepcopy(self.known)
        L, E = self.net["lines"], self.net["edges"]
        _, a, b = max(self.pairs)
        mine = {tuple(sorted(L[i] for i in E[a]["l"])), tuple(sorted(L[i] for i in E[b]["l"]))}
        k["pairs"] = [p for p in k["pairs"] if {tuple(sorted(p["a"])), tuple(sorted(p["b"]))} != mine]
        self.assertTrue(any("new overlap" in m for m in against_known(self.net, self.pairs, k)))

    def test_grown_pair_fails(self):
        if not self.pairs:
            self.skipTest("no overlaps left")
        k = copy.deepcopy(self.known)
        for p in k["pairs"]:
            p["m"] = 1.0
        self.assertTrue(any("grew" in m for m in against_known(self.net, self.pairs, k)))

    def test_too_many_copies_fails(self):
        k = copy.deepcopy(self.known)
        for p in k["pairs"]:
            p["kind"] = "copy"
        k["max_copies"] = 0
        if self.pairs:
            self.assertTrue(any("real copies" in m for m in against_known(self.net, self.pairs, k)))


if __name__ == "__main__":
    unittest.main()
