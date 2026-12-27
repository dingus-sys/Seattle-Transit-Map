"""A stop a feed gives no time for is not a timepoint: marked as one, a trip was split from the others of its
pattern and its guessed time was shown as the agency's own (Dec 27, process_gtfs.export_schedule)."""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pipeline"))
import process_gtfs as pg  # noqa: E402


class MissingStopTime(unittest.TestCase):
    def patterns(self, times):
        stops = pd.DataFrame({"stop_lon": [-122.33, -122.32, -122.31], "stop_lat": [47.61] * 3,
                              "stop_name": list("ABC")}, index=["S1", "S2", "S3"])
        trips = pd.DataFrame([{"service_id": "W", "route_id": "R", "shape_id": "H", "trip_id": f"T{i}",
                               "trip_headsign": "", "block_id": ""} for i in range(len(times))])
        st = pd.DataFrame([{"trip_id": f"T{i}", "stop_sequence": n + 1, "stop_id": f"S{n + 1}", "dep": v, "arr": v,
                            "timepoint": "0", "pickup_type": "0", "drop_off_type": "0"}
                           for i, row in enumerate(times) for n, v in enumerate(row)])
        shapes = {"H": [(-122.33, 47.61), (-122.32, 47.61), (-122.31, 47.61)]}
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "schedule.json")
            with contextlib.redirect_stdout(io.StringIO()):
                pg.export_schedule(trips, st, stops, shapes, {"weekday": {"W"}}, {"R": "r"}, {"r": 0}, path, horizon=(),
                                   transfers=None, known_stops={"S1", "S2", "S3"}, exact_tp_slugs={"r"})
            with open(path) as f:
                return json.load(f)["patterns"]

    def test_missing_time_is_no_timepoint(self):
        self.assertEqual([p.get("tp") for p in self.patterns([[3600.0, np.nan, 7200.0]])], [[0, 2]])

    def test_every_time_given_stays_exact(self):
        self.assertEqual([p.get("tp") for p in self.patterns([[3600.0, 5400.0, 7200.0]])], [1])


if __name__ == "__main__":
    unittest.main()
