"""A day an agency's own calendar cancels is not a lost build: Jefferson Transit runs nothing on
Veterans Day, by calendar_dates.txt exceptions, and no holiday list in the check has that day.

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
VETERANS = "20271111"  # a Thursday
NEXT_DAY = "20271112"


def calendar(*rows):
    """calendar.txt rows: (service id, seven 0/1 days from Monday, start, end)."""
    return pd.DataFrame([{"service_id": s, **dict(zip(DAYS, on)), "start_date": a, "end_date": b}
                         for s, on, a, b in rows])


def exceptions(*rows):
    return pd.DataFrame(rows, columns=["service_id", "date", "exception_type"])


class BuildRecordsDaysOff(unittest.TestCase):
    WEEKDAYS = ("wk", "1111100", "20270908", "20280201")

    def days_off(self, cal, cal_dates, dates=("20271110", VETERANS, NEXT_DAY)):
        horizon = [(d, "weekday", pg.active_services(cal, cal_dates, d)) for d in dates]
        return pg.days_off({"mason": {"wk", "sat"}}, horizon, cal)

    def test_a_weekday_service_cancelled_by_exception_is_recorded(self):
        cal = calendar(self.WEEKDAYS)
        self.assertEqual(self.days_off(cal, exceptions(("wk", VETERANS, "2"))), {"mason": [VETERANS]})

    def test_a_date_outside_the_calendar_is_not_a_day_off(self):
        ended = calendar(("wk", "1111100", "20270908", "20271110"))  # nothing published for the 11th
        not_started = calendar(("wk", "1111100", "20280101", "20280601"))  # a new pick only
        self.assertEqual(self.days_off(ended, None), {})
        self.assertEqual(self.days_off(not_started, None), {})

    def test_other_service_in_its_place_is_not_a_day_off(self):
        cal = calendar(self.WEEKDAYS, ("sat", "0000010", "20270908", "20280201"))
        swapped = exceptions(("wk", VETERANS, "2"), ("sat", VETERANS, "1"))
        self.assertEqual(self.days_off(cal, swapped), {})


class ClosedByTheAgency(unittest.TestCase):
    """Everett, Clallam and Island say they run nothing on Christmas Day; their feeds list a full weekday."""
    XMAS, NEW_YEAR = "20261225", "20270101"
    CAL = calendar(("wk", "1111100", "20260908", "20271231"), ("sat", "0000010", "20260908", "20271231"))

    def test_the_day_is_cancelled_and_recorded_as_off(self):
        cd = pg.cancel_closed_days(self.CAL, None, [self.XMAS])
        self.assertEqual(pg.active_services(self.CAL, cd, self.XMAS), set())
        self.assertEqual(pg.active_services(self.CAL, cd, "20261224"), {"wk"})
        horizon = [(d, "weekday", pg.active_services(self.CAL, cd, d)) for d in ("20261224", self.XMAS)]
        self.assertEqual(pg.days_off({"et": {"wk", "sat"}}, horizon, self.CAL), {"et": [self.XMAS]})

    def test_the_feeds_own_exceptions_are_kept_and_an_open_day_adds_none(self):
        own = exceptions(("wk", self.NEW_YEAR, "2"), ("sat", self.NEW_YEAR, "1"))
        cd = pg.cancel_closed_days(self.CAL, own, [self.XMAS])
        self.assertEqual(pg.active_services(self.CAL, cd, self.NEW_YEAR), {"sat"})
        self.assertIs(pg.cancel_closed_days(self.CAL, own, []), own)

    def test_a_forgotten_holiday_is_flagged_and_a_handled_one_is_not(self):
        def doubts(cd, ag="mason"):
            days = [self.XMAS, "20261228"]
            return pg.holiday_doubts({ag: {"wk", "sat"}}, [(d, "weekday", pg.active_services(self.CAL, cd, d)) for d in days], self.CAL)
        self.assertEqual(doubts(None), [("mason", self.XMAS)])
        self.assertEqual(doubts(exceptions(("wk", self.XMAS, "2"), ("sat", self.XMAS, "1"))), [])
        self.assertEqual(doubts(pg.cancel_closed_days(self.CAL, None, [self.XMAS])), [])
        self.assertEqual(doubts(None, "wsf"), [])

    def test_a_short_day_keeps_only_the_trips_inside_its_hours(self):
        eve = "20261224"
        trips = pd.DataFrame([{"trip_id": t, "service_id": "wk", "route_id": "m"} for t in ("a", "b", "c")])
        st = pd.DataFrame([{"trip_id": t, "stop_sequence": i, "dep": h * 3600 + i * 120}
                           for t, h in (("a", 6), ("b", 12), ("c", 20)) for i in (1, 2)])
        trips, st, cd = pg.shorten_day(trips, st, self.CAL, None, eve, ("7:30", "18:00"))
        def on(d):
            return sorted(trips[trips.service_id.isin(pg.active_services(self.CAL, cd, d))].trip_id)
        self.assertEqual(on(eve), ["b~20261224"])
        self.assertEqual(on("20261223"), ["a", "b", "c"])
        self.assertEqual(st[st.trip_id == "b~20261224"].dep.tolist(), [43320, 43440])

    def test_a_route_can_stop_earlier_than_the_rest_on_a_short_day(self):
        trips = pd.DataFrame([{"trip_id": f"{r}{h}", "service_id": "wk", "route_id": r} for r in ("bus", "boat") for h in (15, 16, 17)])
        st = pd.DataFrame([{"trip_id": t, "stop_sequence": 1, "dep": int(t[-2:]) * 3600} for t in trips.trip_id])
        trips, _, cd = pg.shorten_day(trips, st, self.CAL, None, "20261224", ("0:00", "16:59", {"boat": "15:25"}))
        on = trips[trips.service_id.isin(pg.active_services(self.CAL, cd, "20261224"))].trip_id
        self.assertEqual(sorted(on), ["boat15~20261224", "bus15~20261224", "bus16~20261224"])

    def test_one_route_off_for_a_day_leaves_the_rest_alone(self):
        trips = pd.DataFrame([{"trip_id": t, "service_id": s, "route_id": r}
                              for t, s, r in (("a", "wk", "car"), ("b", "wk", "bus"), ("c", "sat", "car"))])
        cal = calendar(("wk", "1111100", "20261201", "20270201"), ("sat", "0000010", "20261201", "20270201"))
        for cal_dates in (None, exceptions(("sat", "20261225", "1"), ("wk", "20270101", "2"))):
            before = {d: set(trips[trips.service_id.isin(pg.active_services(cal, cal_dates, d))].trip_id)
                      for d in ("20261224", "20261225", "20261226", "20270101")}
            t2, c2, d2 = pg.cancel_routes(trips, cal, cal_dates, "20261225", {"car"})
            for d, want in before.items():
                got = set(t2[t2.service_id.isin(pg.active_services(c2, d2, d))].trip_id)
                self.assertEqual(got, want - {"a", "c"} if d == "20261225" else want, d)

    def test_the_closures_are_dates_of_known_feeds(self):
        from config import CLOSED, FEEDS, ROUTES_OFF, SHORT_DAYS
        self.assertLessEqual(set(CLOSED) | set(SHORT_DAYS) | set(ROUTES_OFF), {f["key"] for f in FEEDS})
        for dates in CLOSED.values():
            for ymd in dates:
                pd.Timestamp(ymd)


class Gate(unittest.TestCase):
    """Two agencies with 20 trips each a day, except on the dates `empty` takes them off."""

    ROUTES = [{"id": "mason-1", "rt": ["mason_1"]}, {"id": "jefferson-1", "rt": ["jefferson_1"]}]

    def schedule(self, empty, off=None):
        """empty: {date: [route indexes with no trips that date]}."""
        day = [(r, 3600 * 8 + i, 600) for r in (0, 1) for i in range(20)]
        variants = [{"base": "weekday", "drop": drop, "add": []} for drop in empty.values()]
        sch = {"dates": {"weekday": "20271103", "saturday": "20271106", "sunday": "20271107"},
               "patterns": [{"r": 0}, {"r": 1}], "days": {"weekday": day, "saturday": day, "sunday": day},
               "special": {d: i for i, d in enumerate(empty)}, "variants": variants,
               "horizon": ["20271101", 90]}
        if off:
            sch["off"] = off
        return sch

    def setUp(self):
        gate.errors.clear()
        gate.notes.clear()

    def test_a_day_the_agencies_cancel_passes_and_is_noted(self):
        gate.check_every_day(self.schedule({VETERANS: [0, 1]}, {"mason": [VETERANS], "jefferson": [VETERANS]}), self.ROUTES)
        self.assertEqual(gate.errors, [])
        self.assertTrue(any("mason" in n and VETERANS in n for n in gate.notes), gate.notes)

    def test_another_empty_date_still_fails(self):
        sch = self.schedule({VETERANS: [0], NEXT_DAY: [0]}, {"mason": [VETERANS]})
        gate.check_every_day(sch, self.ROUTES)
        self.assertEqual(len(gate.errors), 1)
        self.assertIn(NEXT_DAY, gate.errors[0])
        self.assertNotIn(VETERANS, gate.errors[0])

    def test_one_agencys_day_off_does_not_excuse_another(self):
        gate.check_every_day(self.schedule({VETERANS: [0, 1]}, {"mason": [VETERANS]}), self.ROUTES)
        self.assertEqual(len(gate.errors), 1)
        self.assertIn("jefferson", gate.errors[0])
        self.assertNotIn("mason", gate.errors[0])

    def feeds(self, end_date="20280201", cancelled=None):
        """A cached Mason feed: weekday service until end_date, cancelled on the given date."""
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        with zipfile.ZipFile(os.path.join(d, "mason.zip"), "w") as z:
            z.writestr("routes.txt", "route_id,agency_id,route_short_name\n1,480,1\n")
            z.writestr("trips.txt", "route_id,service_id,trip_id\n1,wk,t1\n")
            z.writestr("calendar.txt", "service_id," + ",".join(DAYS) + ",start_date,end_date\n"
                       f"wk,1,1,1,1,1,0,0,20270908,{end_date}\n")
            if cancelled:
                z.writestr("calendar_dates.txt", f"service_id,date,exception_type\nwk,{cancelled},2\n")
        return d

    def check_days_off(self, feeds):
        gate.check_days_off(self.schedule({VETERANS: [0]}, {"mason": [VETERANS]}), self.ROUTES, feeds)

    def test_the_feed_cancelling_the_date_passes(self):
        self.check_days_off(self.feeds(cancelled=VETERANS))
        self.assertEqual(gate.errors, [])

    def test_a_feed_with_trips_that_date_fails(self):
        self.check_days_off(self.feeds(cancelled="20271125"))
        self.assertEqual(len(gate.errors), 1)
        self.assertIn(VETERANS, gate.errors[0])

    def test_a_feed_that_is_only_empty_that_date_fails(self):
        self.check_days_off(self.feeds(end_date="20271110"))
        self.assertEqual(len(gate.errors), 1)
        self.assertIn(VETERANS, gate.errors[0])

    def test_a_day_off_with_no_cached_feed_fails(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        self.check_days_off(d)
        self.assertEqual(len(gate.errors), 1)
        self.assertIn("mason", gate.errors[0])


if __name__ == "__main__":
    unittest.main()
