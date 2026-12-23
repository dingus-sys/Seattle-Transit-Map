"""An agency whose published timetable runs out: Skagit Transit's feed stops on January 3, 2027,
and the refresh of December 21 failed on January 4 and 5, when no trips exist to show.

The build records each such end date (schedule.json "ends"), the release check accepts no trips
after it, and with --feeds the check reads the agency's own feed to be sure nothing later was
lost on the way. Run: python tools/test_feed_end.py"""
import contextlib
import datetime as dt
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "pipeline"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_schedule_release as gate  # noqa: E402
import process_gtfs as pg  # noqa: E402
import validate_data as vd  # noqa: E402

D = lambda s: dt.date(int(s[:4]), int(s[4:6]), int(s[6:]))  # noqa: E731

AGENCY_ID = "e0e4541a-2714-487b-b30c-f5c6cb4a310f"  # Skagit's in its feed


def ymds(start, n):
    d = dt.datetime.strptime(start, "%Y%m%d").date()
    return [(d + dt.timedelta(days=i)).strftime("%Y%m%d") for i in range(n)]


def horizon(service_on):
    """90 days from December 23, 2026, as horizon_services gives them."""
    return [(d, "weekday", service_on(d)) for d in ymds("20261223", 90)]


class TimetableEnds(unittest.TestCase):
    def test_records_the_last_date_of_a_timetable_that_runs_out(self):
        h = horizon(lambda d: ({"sk"} if d <= "20270103" else set()) | {"kc"})
        self.assertEqual(pg.timetable_ends({"skagit": {"sk"}, "metro": {"kc"}}, h), {"skagit": "20270103"})

    def test_an_agency_whose_every_route_has_ended_is_recorded(self):
        routes = [{"id": "skagit-101", "ends": "20270103"}, {"id": "skagit-40x", "ends": "20270102"},
                  {"id": "sound-transit-545"}, {"id": "sound-transit-510", "ends": "20270101"}]
        self.assertEqual(pg.ended_agencies(routes), {"skagit": "20270103"})

    def test_a_gap_is_not_an_end(self):
        h = horizon(lambda d: set() if "20270104" <= d <= "20270110" else {"sk"})
        self.assertEqual(pg.timetable_ends({"skagit": {"sk"}}, h), {})


class Gate(unittest.TestCase):
    """One agency with 20 trips every day, except as `without` says."""

    ROUTES = [{"id": "skagit-101", "rt": ["skagit_101"]}]

    def schedule(self, without, ends=None):
        day = [(0, 3600 * 8 + i, 600) for i in range(20)]
        sch = {"dates": {"weekday": "20261223", "saturday": "20261226", "sunday": "20261227"},
               "patterns": [{"r": 0}], "days": {"weekday": day, "saturday": day, "sunday": day},
               "special": {d: 0 for d in without}, "variants": [{"base": "weekday", "drop": [0], "add": []}],
               "horizon": ["20261223", 90]}
        if ends:
            sch["ends"] = ends
        return sch

    def setUp(self):
        gate.errors.clear()
        gate.notes.clear()

    def test_no_trips_after_the_published_end_passes(self):
        gate.check_every_day(self.schedule(["20270104", "20270105"], {"skagit": "20270103"}), self.ROUTES)
        self.assertEqual(gate.errors, [])
        self.assertTrue(any("20270103" in n for n in gate.notes), gate.notes)

    def test_an_empty_date_before_the_published_end_still_fails(self):
        gate.check_every_day(self.schedule(["20261229", "20270104"], {"skagit": "20270103"}), self.ROUTES)
        self.assertEqual(len(gate.errors), 1)
        self.assertIn("20261229", gate.errors[0])
        self.assertNotIn("20270104", gate.errors[0])

    def test_an_empty_date_with_no_published_end_still_fails(self):
        gate.check_every_day(self.schedule(["20270104"]), self.ROUTES)
        self.assertIn("20270104", gate.errors[0])

    def test_a_timetable_about_to_run_out_is_raised_on_the_workflow_run(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            gate.check_every_day(self.schedule([], {"skagit": "20270103", "kt": "20270313"}), self.ROUTES)
        warnings = [ln for ln in out.getvalue().splitlines() if ln.startswith("::warning")]
        self.assertEqual(len(warnings), 1, warnings)  # not the one that is months away
        self.assertIn("skagit", warnings[0])

    def feeds(self, end_date):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        if end_date:
            with zipfile.ZipFile(os.path.join(d, "skagit.zip"), "w") as z:
                z.writestr("routes.txt", f"route_id,agency_id,route_short_name\n101,{AGENCY_ID},101\n")
                z.writestr("trips.txt", "route_id,service_id,trip_id\n101,wk,t1\n")
                z.writestr("calendar.txt", "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,"
                           f"start_date,end_date\nwk,1,1,1,1,1,1,1,20261127,{end_date}\n")
        return d

    def check_ends(self, feed_end):
        gate.check_ends(self.schedule([], {"skagit": "20270103"}), self.ROUTES, self.feeds(feed_end))

    def test_the_feed_agreeing_passes(self):
        self.check_ends("20270103")
        self.assertEqual(gate.errors, [])

    def test_a_feed_with_later_trips_fails(self):
        self.check_ends("20270328")
        self.assertIn("20270104", gate.errors[0])

    def test_an_end_that_cannot_be_checked_fails(self):
        self.check_ends(None)
        self.assertIn("skagit", gate.errors[0])


def calendar(*rows):
    """(service_id, weekday flags '1111100', start, end)"""
    days = "monday tuesday wednesday thursday friday saturday sunday".split()
    return pd.DataFrame([{"service_id": s, **dict(zip(days, flags)), "start_date": a, "end_date": b}
                         for s, flags, a, b in rows])


def exceptions(*rows):
    return pd.DataFrame(rows, columns=["service_id", "date", "exception_type"])


def tables(*feeds):
    """feeds: (key, [service ids], mirror?) as load_feeds prefixes them"""
    routes = pd.DataFrame([{"route_id": f"{k}|1", "mirror": mirror} for k, _, mirror in feeds])
    trips = pd.DataFrame([{"route_id": f"{k}|1", "service_id": s} for k, sids, _ in feeds for s in sids])
    return routes, trips


class EndedFeeds(unittest.TestCase):
    """A feed with nothing left to run keeps its routes on the map, drawn from its last weeks."""

    CAL = calendar(("sk|wk", "1111100", "20261127", "20270103"), ("sk|sa", "0000010", "20261127", "20270103"),
                   ("sk|su", "0000001", "20261127", "20270103"), ("sk|old", "1111111", "20261001", "20261101"),
                   ("kc|wk", "1111100", "20261127", "20270320"))
    TABLES = tables(("sk", ["sk|wk", "sk|sa", "sk|su", "sk|old"], False), ("kc", ["kc|wk"], False))

    def ended(self, today, cal=None, cal_dates=None, t=None):
        routes, trips = t or self.TABLES
        return pg.ended_feeds(routes, trips, self.CAL if cal is None else cal, cal_dates, D(today))

    def test_a_feed_with_nothing_left_keeps_its_last_week(self):
        out = self.ended("20270104")
        self.assertEqual(list(out), ["sk"])
        self.assertEqual(out["sk"]["last"], "20270103")
        self.assertEqual(out["sk"]["days"], {"weekday": {"sk|wk"}, "saturday": {"sk|sa"}, "sunday": {"sk|su"}})
        self.assertEqual(out["sk"]["window"], {"sk|wk", "sk|sa", "sk|su"})  # not the pick that left in November

    def test_every_weekday_of_the_last_weeks_is_offered_to_grade_a_route(self):
        # a Tuesday/Thursday route isn't on the reference Wednesday; without these it reads as rush hour
        cal = pd.concat([self.CAL, calendar(("sk|tt", "0101000", "20261127", "20270103"))])
        t = tables(("sk", ["sk|wk", "sk|tt"], False), ("kc", ["kc|wk"], False))
        self.assertIn({"sk|wk", "sk|tt"}, self.ended("20270104", cal=cal, t=t)["sk"]["weekdays"])

    def test_it_stays_ended_weeks_later(self):
        self.assertEqual(self.ended("20270301")["sk"]["last"], "20270103")

    def test_a_feed_with_service_today_is_not_ended(self):
        self.assertEqual(self.ended("20270103"), {})

    def test_a_feed_that_starts_later_is_not_ended(self):
        cal = calendar(("sk|wk", "1111100", "20270201", "20270601"))
        self.assertEqual(self.ended("20270104", cal=cal, t=tables(("sk", ["sk|wk"], False))), {})

    def test_the_last_date_is_the_last_one_that_runs(self):
        cd = exceptions(("sk|wk", "20261231", "2"), ("sk|wk", "20270101", "2"), ("sk|sa", "20270102", "2"),
                        ("sk|su", "20270103", "2"), ("sk|wk", "20261230", "2"))
        out = self.ended("20270104", cal_dates=cd)["sk"]
        self.assertEqual(out["last"], "20261229")
        self.assertEqual(out["days"]["weekday"], {"sk|wk"})  # an earlier Wednesday stands in
        self.assertEqual(out["days"]["saturday"], {"sk|sa"})

    def test_a_stale_mirror_does_not_count_so_a_failed_download_still_blocks(self):
        t = tables(("sk", ["sk|wk"], True))
        self.assertEqual(self.ended("20270104", t=t), {})


class Mirror(unittest.TestCase):
    """load_feeds says which routes came from a fallback mirror."""

    def load(self, primary_ok, cached_only=False):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("routes.txt", "route_id,agency_id,route_short_name,route_long_name,route_type\n1,3,1,One,3\n")
            z.writestr("trips.txt", "route_id,service_id,trip_id\n1,wk,t\n")
            z.writestr("calendar.txt", "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
                       "wk,1,1,1,1,1,0,0,20261201,20270601\n")
            z.writestr("stops.txt", "stop_id,stop_name,stop_lat,stop_lon\na,A,47.2,-122.4\n")
            z.writestr("stop_times.txt", "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt,08:00:00,08:00:00,a,1\n")

        if cached_only:  # a fresh download was asked for, every address fails, an old copy is on disk
            with open(os.path.join(d, "pt.zip"), "wb") as fh:
                fh.write(buf.getvalue())
            os.environ["FRESH_FEEDS"] = "1"
            self.addCleanup(os.environ.pop, "FRESH_FEEDS", None)

        def fake_fetch(url, dest):
            if cached_only or (url == "primary" and not primary_ok):
                raise OSError("down")
            with open(dest, "wb") as fh:
                fh.write(buf.getvalue())

        old_dir, old_fetch = pg.FEED_DIR, pg.fetch
        pg.FEED_DIR, pg.fetch = d, fake_fetch
        try:
            f = {"key": "pt", "url": "primary", "fallback": "mirror", "agency": {"3": "3"}, "default": "3"}
            with contextlib.redirect_stdout(io.StringIO()):
                out, _ = pg.load_feeds(feeds=[f], today=D("20261222"))
        finally:
            pg.FEED_DIR, pg.fetch = old_dir, old_fetch
        return out["routes"].mirror.tolist()

    def test_own_feed_and_mirror(self):
        self.assertEqual(self.load(True), [False])
        self.assertEqual(self.load(False), [True])

    def test_an_old_cached_copy_after_failed_downloads_counts_as_a_mirror(self):
        self.assertEqual(self.load(False, cached_only=True), [True])


class PathsWithoutTrips(unittest.TestCase):
    """An ended route keeps its path in schedule.json (live buses ride it) but has no trips."""

    def export(self):
        stops = pd.DataFrame([{"stop_id": s, "stop_name": s, "stop_lat": lat, "stop_lon": -122.33}
                              for s, lat in (("a", 47.60), ("b", 47.61))]).set_index("stop_id")
        trips = pd.DataFrame([{"route_id": r, "trip_id": t, "service_id": s, "direction_id": "0", "shape_id": sh,
                               "trip_headsign": "B", "block_id": "blk"}
                              for r, t, s, sh in (("kc|1", "live", "kc|wk", "s1"), ("sk|1", "gone", "sk|wk", "s2"))])
        st = pd.DataFrame([{"trip_id": t, "stop_id": s, "dep": sec, "arr": sec, "stop_sequence": n,
                            "pickup_type": "", "drop_off_type": "", "timepoint": ""}
                           for t, at in (("live", 28800), ("gone", 29400)) for n, (s, sec) in enumerate((("a", at), ("b", at + 300)), 1)])
        shapes = {"s1": [(-122.33, 47.60), (-122.33, 47.61)], "s2": [(-122.33, 47.60), (-122.33, 47.61)]}
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        path = os.path.join(d, "schedule.json")
        with contextlib.redirect_stdout(io.StringIO()):
            pg.export_schedule(trips, st, stops, shapes, {"weekday": {"kc|wk"}, "saturday": set(), "sunday": set()},
                               {"kc|1": "metro-1", "sk|1": "skagit-1"}, {"metro-1": 0, "skagit-1": 1}, path,
                               horizon=[("20270106", "weekday", {"kc|wk"})], idle={"sk|wk"})
        with open(path) as f:
            return json.load(f)

    def test_path_and_stops_are_kept_and_no_trip_is_listed(self):
        sch = self.export()
        self.assertEqual(sorted(p["r"] for p in sch["patterns"]), [0, 1])
        gone = next(p for p in sch["patterns"] if p["r"] == 1)
        self.assertEqual(gone["s"], ["a", "b"])
        self.assertEqual(len(gone["c"]), 2)
        listed = {pi for k in sch["days"] for pi, _, _ in sch["days"][k]} | {t[0] for v in sch["variants"] for t in v["add"]}
        self.assertEqual({sch["patterns"][pi]["r"] for pi in listed}, {0})
        self.assertNotIn("through", sch)  # no stay-aboard link onto a trip that doesn't run


class Validator(unittest.TestCase):
    """validate_data's agency rule: no weekday trips is fine only past the published timetable."""

    ROUTES = [{"id": "skagit-101", "agencyShort": "Skagit", "cat": "local"},
              {"id": "metro-1", "agencyShort": "Metro", "cat": "local"}]
    DAYS = {"weekday": [(0, 28800, 600)]}
    PATS = [{"r": 1}, {"r": 0}]

    def errors(self, ends):
        return vd.agency_errors(self.ROUTES, self.PATS, self.DAYS, ends, "20270106", {"Skagit", "Metro"})

    def test_an_ended_timetable_has_no_trips_to_show(self):
        self.assertEqual(self.errors({"skagit": "20270103"}), [])

    def test_no_trips_with_no_published_end_still_fails(self):
        self.assertEqual(self.errors({}), ["Agency Skagit has 0 weekday trips"])

    def test_an_end_after_the_sample_day_does_not_excuse(self):
        self.assertEqual(self.errors({"skagit": "20270109"}), ["Agency Skagit has 0 weekday trips"])

    def test_a_missing_agency_still_fails(self):
        errs = vd.agency_errors(self.ROUTES[1:], [{"r": 0}], self.DAYS, {"skagit": "20270103"}, "20270106", {"Skagit", "Metro"})
        self.assertEqual(errs, ["Missing key agency feeds: {'Skagit'}"])


class Holidays(unittest.TestCase):
    """Mason and Jefferson run nothing on Martin Luther King Jr. Day or (Jefferson) Presidents' Day."""

    ROUTES = [{"id": "mason-1", "rt": ["mason_1"]}]

    def check(self, weekday, without):
        day = [(0, 3600 * 8 + i, 600) for i in range(20)]
        sch = {"dates": {"weekday": weekday, "saturday": weekday, "sunday": weekday},
               "patterns": [{"r": 0}], "days": {"weekday": day, "saturday": day, "sunday": day},
               "special": {d: 0 for d in without}, "variants": [{"base": "weekday", "drop": [0], "add": []}]}
        gate.errors.clear()
        gate.notes.clear()
        gate.check_every_day(sch, self.ROUTES)
        return gate.errors

    def test_mlk_and_presidents_day_may_have_no_service(self):
        self.assertEqual(self.check("20270106", ["20270118"]), [])
        self.assertEqual(self.check("20270210", ["20270215"]), [])

    def test_the_day_after_may_not(self):
        self.assertEqual(len(self.check("20270106", ["20270119"])), 1)
        self.assertEqual(len(self.check("20270210", ["20270216"])), 1)


if __name__ == "__main__":
    unittest.main()
