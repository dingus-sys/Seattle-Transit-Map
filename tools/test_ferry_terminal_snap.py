"""Regression checks for shore-aligned passenger ferry terminals."""
import json
import pathlib
import sys
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))
from align_ferry_terminals import FERRY_SHORE_ENDPOINTS, meters, reach_terminal  # noqa: E402


class FerryTerminalSnapTests(unittest.TestCase):
    def test_terminal_access_points_are_unique_and_in_puget_sound_region(self):
        self.assertEqual(len(FERRY_SHORE_ENDPOINTS), len(set(FERRY_SHORE_ENDPOINTS.values())))
        for stop_id, (lon, lat) in FERRY_SHORE_ENDPOINTS.items():
            self.assertTrue(stop_id.startswith("kt-"))
            self.assertGreater(lon, -123)
            self.assertLess(lon, -122)
            self.assertGreater(lat, 47)
            self.assertLess(lat, 48)

    def test_generated_terminal_markers_use_shore_access_points(self):
        data = json.loads((ROOT / "site/data/stops.json").read_text())
        station_for_stop = {
            stop_id: station
            for station in data["stations"]
            for stop_id in station.get("stops", [])
            if stop_id in FERRY_SHORE_ENDPOINTS
        }
        self.assertEqual(set(station_for_stop), set(FERRY_SHORE_ENDPOINTS))
        for stop_id, target in FERRY_SHORE_ENDPOINTS.items():
            station = station_for_stop[stop_id]
            self.assertLess(meters((station["lon"], station["lat"]), target), 1,
                            f"{stop_id} must sit on its shore-side access point")

    def test_a_path_that_ends_at_the_old_dock_turns_for_the_new_one_offshore(self):
        # Clinton - Mukilteo as the feed has it: the path ends at the dock closed in 2020
        line = [[-122.349821, 47.975108], [-122.339073, 47.9688], [-122.309204, 47.954834],
                [-122.306374, 47.951443], [-122.304027, 47.948785]]
        clinton, mukilteo = (-122.349821, 47.975108), (-122.297, 47.9506)
        for path in (line, line[::-1]):
            path = [list(p) for p in path]
            self.assertTrue(reach_terminal(path, [clinton, mukilteo]))
            if path[0] == list(mukilteo):
                path.reverse()
            self.assertEqual((path[0], path[-1]), (list(clinton), list(mukilteo)))
            self.assertGreater(min(meters(p, line[-1]) for p in path), 300, "it no longer calls at the old dock")
            sailed = sum(meters(a, b) for a, b in zip(path, path[1:]))
            self.assertLess(sailed, 1.05 * meters(clinton, mukilteo), "and takes no dogleg along the shore")

    def test_a_path_that_reaches_its_terminal_is_left_alone(self):
        line = [[-122.35, 47.975], [-122.31, 47.955], [-122.2971, 47.9507]]
        before = [list(p) for p in line]
        self.assertFalse(reach_terminal(line, [(-122.35, 47.975), (-122.297, 47.9506)]))
        self.assertEqual(line, before)


if __name__ == "__main__":
    unittest.main()
