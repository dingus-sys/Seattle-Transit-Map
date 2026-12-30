"""Every stop on its own side of the street and beside its line (issues 52 and 54 of December 29, 2026)."""
import io, tempfile, unittest, zipfile
from pathlib import Path

from maker.curb import curb
from maker.sides import two_sides


def feed(folder, name, rows):
    with zipfile.ZipFile(Path(folder, f"{name}.zip"), "w") as z: z.writestr("stops.txt", "stop_id,stop_name,stop_lat,stop_lon,stop_code\n" + "".join(f"{i},Main St & 1st Ave,{la},{lo},{i}\n" for i, la, lo in rows))


class TwoSides(unittest.TestCase):
    def setUp(self): self.dir = tempfile.TemporaryDirectory(); self.addCleanup(self.dir.cleanup)
    def joined(self, *more): return [{"id": "kcm-1", "name": "Main St & 1st Ave", "lon": -122.3, "lat": 47.6, "code": "1", "alias": list(more)}]

    def test_one_agency_two_numbers_are_two_stops(self):
        feed(self.dir.name, "kcm", [(1, 47.6, -122.3), (2, 47.6, -122.2998)]); got, n = two_sides(self.joined("kcm-2"), self.dir.name)
        self.assertEqual((n, [s["id"] for s in got], got[1]["lon"], got[1]["code"], got[0].get("alias")), (1, ["kcm-1", "kcm-2"], -122.2998, "2", None))

    def test_another_agencys_number_goes_with_the_nearest(self):
        feed(self.dir.name, "kcm", [(1, 47.6, -122.3), (2, 47.6, -122.2998)]); feed(self.dir.name, "ct", [(9, 47.6, -122.29981)]); got, _ = two_sides(self.joined("ct-9", "kcm-2"), self.dir.name)
        self.assertEqual([s.get("alias") for s in got], [None, ["ct-9"]])

    def test_one_sign_with_two_numbers_stays_one(self):
        feed(self.dir.name, "kcm", [(1, 47.6, -122.3), (2, 47.60002, -122.3)]); got, n = two_sides(self.joined("kcm-2"), self.dir.name); self.assertEqual((n, len(got), got[0]["alias"]), (0, 1, ["kcm-2"]))

    def test_without_the_agencies_files_nothing_changes(self): self.assertEqual(two_sides(self.joined("kcm-2"), self.dir.name), (self.joined("kcm-2"), 0))


class Curb(unittest.TestCase):
    STREET = [[(0., 0.), (400., 0.)]]
    def put(self, *at, back=False, left=(), last=False):
        stops = [{"kind": "bus", "at": q} for q in [*at, (0, -5), (400, -5)]]; e = len(at); ways = [{"path": [1], "stops": [[e, 0], *([i, q[0]] for i, q in enumerate(at)), *([] if last else [[e + 1, 400]])]}] + ([{"path": [-1], "stops": [[e + 1, 0], *([i, 400 - q[0]] for i, q in reversed(list(enumerate(at)))), [e, 400]]}] if back else []); curb([{"ways": ways}], self.STREET, stops, left); return [tuple(round(v, 1) for v in s["at"]) for s in stops[:len(at)]]

    def test_a_far_sign_comes_to_the_curb(self): self.assertEqual(self.put((100, -24)), [(100, -7.5)])
    def test_a_sign_on_the_line_goes_beside_it(self): self.assertEqual(self.put((100, -1)), [(100, -4.5)])
    def test_the_doors_open_on_the_right(self): self.assertEqual(self.put((100, 6)), [(100, -6)])
    def test_at_the_last_stop_the_bus_has_turned_around(self): self.assertEqual(self.put((300, 6), last=True), [(300, 6)])
    def test_a_stop_in_the_middle_of_the_street_may_stay_on_the_left(self): self.assertEqual(self.put((100, 6), left={0}), [(100, 6)])
    def test_served_both_ways_it_stays_on_its_side(self): self.assertEqual(self.put((100, 6), back=True), [(100, 6)])
    def test_a_terminals_own_ground_is_left_alone(self): self.assertEqual(self.put((100, -80)), [(100, -80)])
    def test_two_bays_dont_land_on_each_other(self): a, b = self.put((100, -10), (101, -22)); self.assertGreater(abs(a[1] - b[1]) + abs(a[0] - b[0]), 8)


if __name__ == "__main__": unittest.main()
