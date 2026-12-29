"""Each test breaks one rule of docs/rebuild/DATA.md in otherwise perfect data and expects that rule's code, and no other."""
import json, os, sys, tempfile, unittest
from pathlib import Path
sys.path[:0] = [os.path.dirname(__file__), os.path.join(os.path.dirname(__file__), "..")]
import tiny
from maker.check import check


class Check(unittest.TestCase):
    def codes(self, change=lambda d: None, **manifest):
        d = tiny.data(); change(d)
        with tempfile.TemporaryDirectory() as f: return sorted({c for c, _ in check(tiny.write(f, d, **manifest), limits={}).problems})

    def breaks(self, code, change, **manifest): self.assertEqual(self.codes(change, **manifest), [code])

    def test_good_data_passes(self): self.assertEqual(self.codes(), [])

    def test_F1_a_changed_file_is_caught(self):
        with tempfile.TemporaryDirectory() as f:
            tiny.write(f, tiny.data()); m = json.loads(Path(f, "manifest.json").read_text()); q = Path(f, m["files"]["stops"]["path"]); q.write_text(q.read_text() + " ")
            self.assertEqual({c for c, _ in check(f, limits={}).problems}, {"F1"})
    def test_F1_a_missing_file_is_caught(self):
        with tempfile.TemporaryDirectory() as f:
            tiny.write(f, tiny.data()); m = json.loads(Path(f, "manifest.json").read_text()); os.remove(f"{f}/{m['files']['times']['path']}")
            self.assertEqual({c for c, _ in check(f, limits={}).problems}, {"F1"})
    def test_F1_an_older_format_is_refused(self): self.assertEqual(self.codes(format=1), ["F1"])

    def test_F2_a_missing_field(self): self.breaks("F2", lambda d: d["lines"]["lines"][0].pop("label"))
    def test_F2_a_reference_to_nothing(self): self.breaks("F2", lambda d: d["times"]["rides"][0].update(line=99))
    def test_F2_a_wrong_type(self): self.breaks("F2", lambda d: d["stops"]["stops"][0].update(at="here"))
    def test_F2_an_unknown_kind(self): self.breaks("F2", lambda d: d["lines"]["lines"][1].update(kind="rocket"))
    def test_F2_a_street_number_of_zero(self): self.breaks("F2", lambda d: d["lines"]["lines"][0]["ways"][0].update(path=[0, 2]))

    def test_M1_outside_the_region(self): self.breaks("M1", lambda d: d["network"]["streets"][0].update(p=[0, 0, 0, 900]))
    def test_M1_a_street_of_one_point(self): self.breaks("M1", lambda d: d["network"]["streets"][0].update(p=[tiny.LON, tiny.LAT, 0, 0]))
    def test_M2_a_street_nobody_uses(self): self.breaks("M2", lambda d: d["network"]["streets"].append({"p": tiny.flat(tiny.B, (tiny.LON + 900, tiny.LAT + 900)), "row": [], "shift": 0}))
    def test_M2_a_kind_twice_in_a_row(self): self.breaks("M2", lambda d: d["network"]["streets"][1]["row"].append(["frequent", 0, [0]]))
    def test_M3_a_band_nobody_draws(self): self.breaks("M3", lambda d: d["network"]["strokes"].pop())
    def test_M3_a_band_drawn_twice(self): self.breaks("M3", lambda d: d["network"]["strokes"].append(["link", [1]]))
    def test_M3_a_stroke_that_jumps(self): self.breaks("M3", lambda d: d["network"]["strokes"][0].__setitem__(1, [1, -2]))
    def test_M4_a_street_that_does_not_list_the_line(self): self.breaks("M4", lambda d: d["network"]["streets"][1]["row"][0].__setitem__(2, [1]))
    def test_M4_a_line_against_a_one_way_band(self): self.breaks("M4", lambda d: d["network"]["streets"][1]["row"][0].__setitem__(1, 1))
    def test_M5_a_sidestep(self):
        def jog(d): d["network"]["streets"][1]["p"] = tiny.flat(tiny.B, (tiny.LON, tiny.LAT + 1100), (tiny.LON + 110, tiny.LAT + 1150), (tiny.LON + 110, tiny.LAT + 1400), (tiny.LON, tiny.LAT + 1450), tiny.C)
        self.breaks("M5", jog)
    def test_M5_a_real_corner_is_fine(self):
        def corner(d):
            end = (tiny.LON + 1400, tiny.LAT + 900); d["network"]["streets"][1]["p"] = tiny.flat(tiny.B, end)
            for i, side in ((1, -60), (2, 60)): d["stops"]["stops"][i]["at"] = [end[0] / 1e6, (end[1] + side) / 1e6]
            for w in d["lines"]["lines"][0]["ways"]: w["stops"][1][1] = 205
        self.assertEqual(self.codes(corner), [])

    def test_M6_a_line_that_goes_back_and_forth(self): self.breaks("M6", lambda d: d["lines"]["lines"][0]["ways"].append({"dir": 0, "to": "Ballard", "via": None, "path": [1, -1] * 4, "stops": [[0, 0], [5, 100], [3, 800]]}))
    def test_M7_a_line_that_is_nowhere(self): self.assertIn("M7", self.codes(lambda d: d["lines"]["lines"][1].update(ways=[])))
    def test_S1_a_stop_far_away(self): self.breaks("S1", lambda d: d["stops"]["stops"][0].update(at=[(tiny.LON + 600) / 1e6, tiny.LAT / 1e6]))
    def test_S2_stops_out_of_order(self): self.breaks("S2", lambda d: d["lines"]["lines"][0]["ways"][0].update(stops=[[0, 200], [1, 0]]))
    def test_S3_a_line_that_runs_on(self): self.breaks("S3", lambda d: (d["lines"]["lines"][0]["ways"][0]["stops"][1].__setitem__(1, 100), d["stops"]["stops"][1].update(at=[(tiny.LON + 60) / 1e6, (tiny.LAT + 900) / 1e6])))
    def test_S4_a_stop_across_the_street(self): self.breaks("S4", lambda d: d["stops"]["stops"][0].update(at=[(tiny.LON - 60) / 1e6, tiny.LAT / 1e6]))
    def test_S5_two_stops_with_one_name(self): self.breaks("S5", lambda d: d["stops"]["stops"][1].update(name="45th St"))
    def test_S5_a_note_tells_them_apart(self): self.assertEqual(self.codes(lambda d: d["stops"]["stops"][1].update(name="45th St", note="at 47th")), [])

    def test_W1_no_destination(self): self.breaks("W1", lambda d: d["lines"]["lines"][0]["ways"][0].update(to=""))
    def test_W1_the_way_inside_the_destination(self): self.breaks("W1", lambda d: d["times"]["rides"][0].update(to="Ballard via Wallingford"))
    def test_W2_shouting(self): self.breaks("W2", lambda d: d["stops"]["stops"][0].update(name="NORTHGATE"))
    def test_W2_short_capitals_are_names(self): self.assertEqual(self.codes(lambda d: d["stops"]["stops"][0].update(name="SODO")), [])

    def test_W3_two_directions_with_one_name(self): self.breaks("W3", lambda d: d["lines"]["lines"][0]["ways"][1].update(to="Ballard", via="Wallingford"))
    def test_T2_a_sign_that_changes_nowhere(self): self.breaks("T2", lambda d: d["times"]["rides"][0].update(turns=[[2, "Ballard", None]]))
    def test_T1_a_calendar_that_is_too_short(self): self.breaks("T1", lambda d: d["times"]["calendars"].__setitem__(0, "111"))
    def test_T1_too_few_days(self): self.breaks("T1", lambda d: d["times"].update(calendars=["1" * 20, "1" * 20]), days=20)
    def test_T2_time_runs_backwards(self): self.breaks("T2", lambda d: d["times"]["rides"][0].update(shapes=[[60, 0]]))
    def test_T2_a_stop_without_a_time(self): self.breaks("T2", lambda d: d["times"]["rides"][0].update(shapes=[[0]]))
    def test_T3_a_line_that_never_runs(self): self.breaks("T3", lambda d: d["times"]["rides"].pop())
    def test_T3_an_ended_timetable_is_no_fault(self): self.assertEqual(self.codes(lambda d: d["times"].update(rides=[]), feeds=[{"id": "kcm", "agency": "King County Metro", "state": "ended", "since": "20261227", "ends": "20261220"}]), [])
    def test_T4_a_day_without_an_agency(self): self.breaks("T4", lambda d: d["times"].update(calendars=["1" * 59 + "0", "1" * 59 + "0"]))
    def test_T4_a_day_off_is_fine(self): self.assertEqual(self.codes(lambda d: d["times"].update(calendars=["0" + "1" * 59] * 2, off={"kcm": ["20261228"]})), [])

    def test_a_limit_allows_what_is_known_and_nothing_more(self):
        d = tiny.data(); d["stops"]["stops"][0]["at"] = [(tiny.LON + 600) / 1e6, tiny.LAT / 1e6]
        with tempfile.TemporaryDirectory() as f:
            tiny.write(f, d); self.assertEqual(check(f, limits={"S1": 1}).problems, []); self.assertEqual(check(f, limits={"S1": 1}).counts["S1"], 1)
            self.assertEqual([c for c, _ in check(f, limits={"S1": 0}).problems], ["S1"])
            self.assertEqual(check(f, limits={"S1": 0.9}).problems, [], "a share of the stops"); self.assertEqual([c for c, _ in check(f, limits={"S1": 0.01}).problems], ["S1"])


if __name__ == "__main__": unittest.main()
