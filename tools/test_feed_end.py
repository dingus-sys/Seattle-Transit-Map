"""An agency whose published timetable runs out: Skagit Transit's feed stops on January 3, 2027,
and the refresh of December 21 failed on January 4 and 5, when no trips exist to show.

The build records each such end date (schedule.json "ends"), the release check accepts no trips
after it, and with --feeds the check reads the agency's own feed to be sure nothing later was
lost on the way. Run: python tools/test_feed_end.py"""
import contextlib
import datetime as dt
import io
import os
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "pipeline"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_schedule_release as gate  # noqa: E402
import process_gtfs as pg  # noqa: E402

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


if __name__ == "__main__":
    unittest.main()
