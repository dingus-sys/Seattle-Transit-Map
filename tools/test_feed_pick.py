"""Pierce Transit's December 2026 pick, built on the day before, the day of and the day after.

The new feed (S1000139) starts Sunday, December 13, 2026; the one before it (S1000138v2) ends
Saturday the 12th. A build on the 12th has to keep the 12th's service from the old feed and take
the new feed from the 13th; a build on or after the 13th uses the new feed alone. Calendar
exceptions (a holiday removed, an extra date added) come through from whichever feed carries
the date. Small stand-in feeds with the same calendars, so this runs anywhere, any day.
Run: python tools/test_feed_pick.py"""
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
import process_gtfs as pg  # noqa: E402

D = lambda s: dt.date(int(s[:4]), int(s[4:6]), int(s[6:]))  # noqa: E731
DOW = "monday,tuesday,wednesday,thursday,friday,saturday,sunday"


def feed(version, services, extra_dates=()):
    """services: [(service_id, weekday flags '1111100', start, end, route)]"""
    files = {
        "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\n3,Pierce Transit,https://example.org,America/Los_Angeles\n",
        "routes.txt": "route_id,agency_id,route_short_name,route_long_name,route_type\n1,3,1,Sixth Ave - Pacific,3\n",
        "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\na,A,47.25,-122.44\nb,B,47.21,-122.44\n",
        "feed_info.txt": f"feed_publisher_name,feed_publisher_url,feed_lang,feed_version\nPT,https://example.org,en,{version}\n",
    }
    cal = [f"service_id,{DOW},start_date,end_date"]
    trips = ["route_id,service_id,trip_id,direction_id"]
    st = ["trip_id,arrival_time,departure_time,stop_id,stop_sequence"]
    for sid, flags, start, end, route in services:
        cal.append(f"{sid}," + ",".join(flags) + f",{start},{end}")
        tid = f"{version}-{sid}"
        trips.append(f"{route},{sid},{tid},0")
        st += [f"{tid},08:00:00,08:00:00,a,1", f"{tid},08:20:00,08:20:00,b,2"]
    cd = ["service_id,date,exception_type"] + [f"{s},{d},{t}" for s, d, t in extra_dates]
    files.update({"calendar.txt": "\n".join(cal) + "\n", "trips.txt": "\n".join(trips) + "\n",
                  "stop_times.txt": "\n".join(st) + "\n", "calendar_dates.txt": "\n".join(cd) + "\n"})
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for n, t in files.items():
            z.writestr(n, t)
    return buf.getvalue()


OLD = feed("S1000138v2", [("wk", "1111100", "20260927", "20261212", "1"),
                          ("sa", "0000010", "20260927", "20261212", "1"),
                          ("su", "0000001", "20260927", "20261212", "1")])
NEW = feed("S1000139", [("WK", "1111100", "20261213", "20270313", "1"),
                        ("SA", "0000010", "20261213", "20270313", "1"),
                        ("SU", "0000001", "20261213", "20270313", "1")],
           # Christmas runs the Sunday timetable: weekday service off, Sunday service on
           extra_dates=[("WK", "20261225", "2"), ("SU", "20261225", "1")])


class PiercePick(unittest.TestCase):
    def build(self, today):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        served = {"primary": NEW, "fallback": OLD}

        def fake_fetch(url, dest):
            with open(dest, "wb") as fh:
                fh.write(served[url])

        old_dir, old_fetch = pg.FEED_DIR, pg.fetch
        pg.FEED_DIR, pg.fetch = d, fake_fetch
        try:
            f = {"key": "pt", "url": "primary", "fallback": "fallback", "agency": {"3": "3"}, "default": "3"}
            out, versions = pg.load_feeds(feeds=[f], today=D(today))
        finally:
            pg.FEED_DIR, pg.fetch = old_dir, old_fetch
        return out, versions

    def running(self, out, ymd):
        """Which feed's trips run on a date: 'old' (the bridged S1000138v2), 'new', or both."""
        svc = pg.active_services(out["cal"], out.get("cal_dates"), ymd)
        trips = out["trips"][out["trips"].service_id.isin(svc)]
        return sorted({"old" if t.startswith("pt~pre|") else "new" for t in trips.trip_id})

    def test_day_before_bridges_saturday_only(self):
        out, versions = self.build("20261212")
        self.assertEqual(self.running(out, "20261212"), ["old"])   # Saturday: the old pick
        self.assertEqual(self.running(out, "20261213"), ["new"])   # Sunday: the new pick
        self.assertEqual(self.running(out, "20261214"), ["new"])   # Monday
        self.assertEqual(self.running(out, "20261211"), [])        # not before the build day

    def test_on_the_day_new_feed_alone(self):
        out, _ = self.build("20261213")
        self.assertFalse(any(t.startswith("pt~pre|") for t in out["trips"].trip_id))
        self.assertEqual(self.running(out, "20261213"), ["new"])

    def test_day_after_new_feed_alone(self):
        out, versions = self.build("20261214")
        self.assertFalse(any(t.startswith("pt~pre|") for t in out["trips"].trip_id))
        self.assertEqual(self.running(out, "20261214"), ["new"])
        self.assertIn("S1000139", versions.values())

    def test_calendar_exception_comes_through(self):
        out, _ = self.build("20261214")
        svc = pg.active_services(out["cal"], out["cal_dates"], "20261225")
        self.assertEqual(svc, {"pt|SU"})  # Christmas: Sunday service, no weekday service

    def test_bridge_cutoff(self):
        self.assertEqual(pg.bridge_cutoff("20261213", "20261213", D("20261212")), "20261212")
        self.assertIsNone(pg.bridge_cutoff("20261213", "20261213", D("20261213")))
        self.assertIsNone(pg.bridge_cutoff("20261213", "20261214", D("20261214")))

    def test_sample_days_around_the_pick(self):
        self.assertEqual(pg.sample_days(D("20261212")), {"weekday": "20261216", "saturday": "20261212", "sunday": "20261213"})
        self.assertEqual(pg.sample_days(D("20261214")), {"weekday": "20261216", "saturday": "20261219", "sunday": "20261220"})

    def test_today_is_seattle_date_not_the_runner_clock(self):
        old = os.environ.pop("TRANSIT_TODAY", None)
        try:
            os.environ["TRANSIT_TODAY"] = "20261213"
            self.assertEqual(pg.service_today(), D("20261213"))
        finally:
            os.environ.pop("TRANSIT_TODAY", None)
            if old:
                os.environ["TRANSIT_TODAY"] = old
        from zoneinfo import ZoneInfo
        self.assertEqual(pg.service_today(), dt.datetime.now(ZoneInfo("America/Los_Angeles")).date())



class CalendarGate(unittest.TestCase):
    """check_schedule_release --feeds reads the calendar date by date, exceptions and bridge included."""

    def run_gate(self, special, pt_trips):
        import check_schedule_release as c
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        with open(os.path.join(d, "pt.zip"), "wb") as fh:
            fh.write(NEW)
        with open(os.path.join(d, "pt.zip.bridge"), "wb") as fh:
            fh.write(OLD)
        routes = [{"id": "pt-1", "rt": ["3_1"]}]
        pats = [{"r": 0}]
        days = {k: [(0, 28800, 1200)] * pt_trips for k in ("weekday", "saturday", "sunday")}
        sch = {"dates": {"weekday": "20261216", "saturday": "20261212", "sunday": "20261213"},
               "patterns": pats, "days": days, "special": special,
               "variants": [{"base": "sunday", "drop": [], "add": []}]}
        old = (c.FEEDS, list(c.errors), list(c.notes))
        c.FEEDS, c.errors[:], c.notes[:] = d, [], []
        try:
            c.compare_calendar(sch, routes, "pt", "pt-")
            return list(c.errors), list(c.notes)
        finally:
            c.FEEDS, c.errors[:], c.notes[:] = old[0], old[1], old[2]

    def test_christmas_must_be_special(self):
        errs, notes = self.run_gate({}, 1)
        self.assertTrue(any("20261225" in e for e in errs), errs)
        self.assertTrue(any("with outgoing feed before 20261213" in n for n in notes), notes)

    @staticmethod
    def all_special():
        # every date after the samples differs from its sample day: the samples' Saturday is the
        # outgoing feed's, later ones the new feed's, as special_days marks them in the real file
        days = (dt.date(2026, 12, 12) + dt.timedelta(days=i) for i in range(120))
        return {d.strftime("%Y%m%d"): 0 for d in days if d.strftime("%Y%m%d") not in ("20261212", "20261213", "20261216")}

    def test_marked_dates_pass(self):
        errs, _ = self.run_gate(self.all_special(), 1)
        self.assertEqual(errs, [])

    def test_missing_trips_fail(self):
        errs, _ = self.run_gate(self.all_special(), 0)
        self.assertTrue(any("fewer trips" in e for e in errs), errs)


if __name__ == "__main__":
    unittest.main()
