"""A day an agency's own calendar cancels is not a lost build: an agency can cancel everything on a
holiday of its own by calendar_dates.txt exceptions. The date used here, January 11, 2027, is one the
check's own holiday list does not skip.

The build records each such date (schedule.json "off"), the release check accepts no trips on it,
and with --feeds the check reads the agency's own feed to be sure it says so. A date that is only
empty, with no cancellation in the calendar, still fails. Run: python tools/test_days_off.py"""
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

DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
DAY_OFF = "20270111"


def calendar(*rows):
    """calendar.txt rows: (service id, seven 0/1 days from Monday, start, end)."""
    return pd.DataFrame([{"service_id": s, **dict(zip(DAYS, on)), "start_date": a, "end_date": b}
                         for s, on, a, b in rows])


def exceptions(*rows):
    return pd.DataFrame(rows, columns=["service_id", "date", "exception_type"])


class BuildRecordsDaysOff(unittest.TestCase):
    WEEKDAYS = ("wk", "1111100", "20260908", "20270201")

    def days_off(self, cal, cal_dates, dates=("20270108", DAY_OFF, "20270112")):
        horizon = [(d, "weekday", pg.active_services(cal, cal_dates, d)) for d in dates]
        return pg.days_off({"mason": {"wk", "sat"}}, horizon, cal)

    def test_a_weekday_service_cancelled_by_exception_is_recorded(self):
        cal = calendar(self.WEEKDAYS)
        self.assertEqual(self.days_off(cal, exceptions(("wk", DAY_OFF, "2"))), {"mason": [DAY_OFF]})

    def test_a_date_outside_the_calendar_is_not_a_day_off(self):
        ended = calendar(("wk", "1111100", "20260908", "20270108"))  # nothing published for the 11th
        not_started = calendar(("wk", "1111100", "20270201", "20270601"))  # a new pick only
        self.assertEqual(self.days_off(ended, None), {})
        self.assertEqual(self.days_off(not_started, None), {})

    def test_other_service_in_its_place_is_not_a_day_off(self):
        cal = calendar(self.WEEKDAYS, ("sat", "0000010", "20260908", "20270201"))
        swapped = exceptions(("wk", DAY_OFF, "2"), ("sat", DAY_OFF, "1"))
        self.assertEqual(self.days_off(cal, swapped), {})


class Gate(unittest.TestCase):
    """Two agencies with 20 trips each a day, except on the dates `empty` takes them off."""

    ROUTES = [{"id": "mason-1", "rt": ["mason_1"]}, {"id": "jefferson-1", "rt": ["jefferson_1"]}]

    def schedule(self, empty, off=None):
        """empty: {date: [route indexes with no trips that date]}."""
        day = [(r, 3600 * 8 + i, 600) for r in (0, 1) for i in range(20)]
        variants = [{"base": "weekday", "drop": drop, "add": []} for drop in empty.values()]
        sch = {"dates": {"weekday": "20270106", "saturday": "20270109", "sunday": "20270110"},
               "patterns": [{"r": 0}, {"r": 1}], "days": {"weekday": day, "saturday": day, "sunday": day},
               "special": {d: i for i, d in enumerate(empty)}, "variants": variants,
               "horizon": ["20270104", 90]}
        if off:
            sch["off"] = off
        return sch

    def setUp(self):
        gate.errors.clear()
        gate.notes.clear()

    def test_a_day_the_agencies_cancel_passes_and_is_noted(self):
        gate.check_every_day(self.schedule({DAY_OFF: [0, 1]}, {"mason": [DAY_OFF], "jefferson": [DAY_OFF]}), self.ROUTES)
        self.assertEqual(gate.errors, [])
        self.assertTrue(any("mason" in n and DAY_OFF in n for n in gate.notes), gate.notes)

    def test_another_empty_date_still_fails(self):
        sch = self.schedule({DAY_OFF: [0], "20270119": [0]}, {"mason": [DAY_OFF]})
        gate.check_every_day(sch, self.ROUTES)
        self.assertEqual(len(gate.errors), 1)
        self.assertIn("20270119", gate.errors[0])
        self.assertNotIn(DAY_OFF, gate.errors[0])

    def test_one_agencys_day_off_does_not_excuse_another(self):
        gate.check_every_day(self.schedule({DAY_OFF: [0, 1]}, {"mason": [DAY_OFF]}), self.ROUTES)
        self.assertEqual(len(gate.errors), 1)
        self.assertIn("jefferson", gate.errors[0])
        self.assertNotIn("mason", gate.errors[0])

    def feeds(self, end_date="20270201", cancelled=None):
        """A cached Mason feed: weekday service until end_date, cancelled on the given date."""
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        with zipfile.ZipFile(os.path.join(d, "mason.zip"), "w") as z:
            z.writestr("routes.txt", "route_id,agency_id,route_short_name\n1,480,1\n")
            z.writestr("trips.txt", "route_id,service_id,trip_id\n1,wk,t1\n")
            z.writestr("calendar.txt", "service_id," + ",".join(DAYS) + ",start_date,end_date\n"
                       f"wk,1,1,1,1,1,0,0,20260908,{end_date}\n")
            if cancelled:
                z.writestr("calendar_dates.txt", f"service_id,date,exception_type\nwk,{cancelled},2\n")
        return d

    def check_days_off(self, feeds):
        gate.check_days_off(self.schedule({DAY_OFF: [0]}, {"mason": [DAY_OFF]}), self.ROUTES, feeds)

    def test_the_feed_cancelling_the_date_passes(self):
        self.check_days_off(self.feeds(cancelled=DAY_OFF))
        self.assertEqual(gate.errors, [])

    def test_a_feed_with_trips_that_date_fails(self):
        self.check_days_off(self.feeds(cancelled="20270215"))
        self.assertEqual(len(gate.errors), 1)
        self.assertIn(DAY_OFF, gate.errors[0])

    def test_a_feed_that_is_only_empty_that_date_fails(self):
        self.check_days_off(self.feeds(end_date="20270108"))
        self.assertEqual(len(gate.errors), 1)
        self.assertIn(DAY_OFF, gate.errors[0])

    def test_a_day_off_with_no_cached_feed_fails(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        self.check_days_off(d)
        self.assertEqual(len(gate.errors), 1)
        self.assertIn("mason", gate.errors[0])


if __name__ == "__main__":
    unittest.main()
