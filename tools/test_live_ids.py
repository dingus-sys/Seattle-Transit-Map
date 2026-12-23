"""Live data can know a route or stop by another number than the agency's own feed. Everett Transit
renumbered both and OneBusAway kept the old ones (Dec 23, 2026): the map showed no live buses for eight
of its ten routes and no arrivals at 460 stops. The build now lists those pairs and the page translates.
Run: python3 -m unittest tools.test_live_ids"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import zipfile

import pandas as pd

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import process_gtfs as pg  # noqa: E402


def routes(*rows):
    return pd.DataFrame(rows, columns=["route_id", "route_short_name", "route_long_name"])


def stops(*rows):
    return pd.DataFrame(rows, columns=["stop_id", "stop_code", "stop_lon", "stop_lat"])


class RenamedIds(unittest.TestCase):
    OURS = (routes(("15", "2", "S to Mariner"), ("18", "6", "Waterfront"), ("9", "", "Shuttle"), ("40", "X", "")),
            stops(("30342", "6394", "-122.2157", "47.90849"), ("10", "11", "-122.20", "47.95"), ("77", "500", "-122.21", "47.96"),
                  ("5", "", "-122.22", "47.97")))
    THEIRS = (routes(("1", "2", "S to Mariner"), ("18", "6", "Waterfront"), ("3", "", "Shuttle"), ("7", "X", ""), ("8", "X", "")),
              stops(("336", "6394", "-122.2157", "47.90849"), ("10", "11", "-122.20", "47.95"), ("78", "500", "-122.25", "47.96"),
                    ("30342", "99", "-122.10", "47.80")))

    def test_routes_by_number_and_stops_by_the_number_on_the_sign(self):
        r, s = pg.renamed_ids(self.OURS, self.THEIRS)
        self.assertEqual(r, {"15": "1", "9": "3"})  # same id left alone; two routes called X are a guess, so neither
        self.assertEqual(s, {"30342": "336"})       # the same sign number 3 km away is another stop

    def test_a_feed_the_live_service_copies_as_it_is_needs_nothing(self):
        self.assertEqual(pg.renamed_ids(self.OURS, self.OURS), ({}, {}))


class LiveIds(unittest.TestCase):
    """A feed whose stop ids safe_id changes, holding a route it runs for another agency."""
    FEED = {"key": "kcm", "default": "1", "agency": {"1": "1", "40": "40"}, "url": ""}

    def test_ids_the_map_rewrites_and_routes_run_for_another_agency(self):
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(pg, "FEED_DIR", d):
            with zipfile.ZipFile(os.path.join(d, "kcm.zip"), "w") as z:
                z.writestr("routes.txt", "route_id,agency_id,route_short_name\n100236,40,545\n7,1,7\n")
                z.writestr("stops.txt", "stop_id,stop_lon,stop_lat\nS_KE_SB,-122.23,47.38\n75403,-122.3,47.6\n")
            r, s = pg.live_ids([self.FEED])
        self.assertEqual(r, {"40_100236": ["1_100236"]})
        self.assertEqual(s, {"kcm-S-KE-SB": "1_S_KE_SB"})


class PageTranslates(unittest.TestCase):
    def test_both_ways_round(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node is not installed")
        with open(os.path.join(ROOT, "web", "app.js"), encoding="utf-8") as f:
            src = f.read()
        fn = "\n".join(re.search(r"^  function %s\(.*?^  }$" % n, src, re.M | re.S).group(0) for n in ("ownStopId", "obaStop"))
        code = """const LIVE = { stopAgency: { et: "97", kcm: "1" } };
        const LIVESTOP = { live: new Map([["et-30342", "97_336"]]), own: new Map([["97_336", "et-30342"]]) };
        %s
        console.log(JSON.stringify([obaStop("et-30342"), obaStop("et-10"), obaStop("kcm-75403"),
          ownStopId("336", "97"), ownStopId("97_336", "97"), ownStopId("1_75403", "1"), ownStopId("10", "97")]));""" % fn
        out = subprocess.run([node, "-e", code], capture_output=True, text=True, check=True).stdout
        self.assertEqual(json.loads(out), ["97_336", "97_10", "1_75403", "et-30342", "et-30342", "kcm-75403", "et-10"])


class NoFix(unittest.TestCase):
    def test_a_bus_at_zero_zero_is_not_drawn(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node is not installed")
        with open(os.path.join(ROOT, "web", "app.js"), encoding="utf-8") as f:
            line = re.search(r"^  const realFix = .*$", f.read(), re.M).group(0)
        code = line + """console.log(JSON.stringify([[47.6, -122.3], [0, 0], [48.42, -123.37], [45.53, -122.68], [47.6, 0], [NaN, NaN]]
          .map(([lat, lon]) => realFix({ lat, lon }))));"""
        out = subprocess.run([node, "-e", code], capture_output=True, text=True, check=True).stdout
        self.assertEqual(json.loads(out), [True, False, True, True, False, False])


if __name__ == "__main__":
    unittest.main()
