"""One agency's bad feed must not stop the weekly update or quietly drop the agency: its last good
copy ($TRANSIT_LAST_GOOD) stands in while its calendar lasts. Small zips, no network.
Run: python3 -m unittest tools.test_bad_feed"""
import contextlib
import datetime as dt
import io
import json
import os
import sys
import tempfile
import unittest
import unittest.mock
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pipeline"))
import process_gtfs as pg  # noqa: E402

TODAY = dt.date(2026, 12, 24)
URL = "https://agency.example/gtfs.zip"


def feed(start="20261201", end="20270301", trips=10, **change):
    """A small feed's bytes; change: table=text replaces it, table=None leaves it out."""
    t = {
        "agency": "agency_id,agency_name,agency_timezone\nA,Small Transit,America/Los_Angeles\n",
        "routes": "route_id,agency_id,route_short_name,route_type\nR,A,1,3\n",
        "trips": "route_id,service_id,trip_id\n" + "".join(f"R,S,t{i}\n" for i in range(trips)),
        "stops": "stop_id,stop_name,stop_lat,stop_lon\na,A St,48,-122\nb,B St,48.1,-122\n",
        "stop_times": "trip_id,stop_id,arrival_time,departure_time,stop_sequence\n"
                      + "".join(f"t{i},a,8:00:00,8:00:00,1\nt{i},b,8:10:00,8:10:00,2\n" for i in range(trips)),
        "calendar": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
                    f"S,1,1,1,1,1,1,1,{start},{end}\n",
    }
    t.update(change)
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for name, text in t.items():
            if text is not None:
                z.writestr(f"{name}.txt", text)
    return b.getvalue()


BROKEN = {
    "download fails": OSError("timed out"),
    "not a zip": b"<html>maintenance</html>",
    "truncated zip": feed()[:200],
    "damaged member": feed().replace(b"Small Transit", b"Small Tr4nsit"),
    "routes missing": feed(routes=None),
    "routes header only": feed(routes="route_id,agency_id,route_short_name,route_type\n"),
    "stops empty file": feed(stops=""),
    "stop_times missing": feed(stop_times=None),
    "stop_times header only": feed(stop_times="trip_id,stop_id,arrival_time,departure_time,stop_sequence\n"),
    "stops cut short": feed(stops="stop_id,stop_name,stop_lat,stop_lon\na,A St,48,-122\n"),
    "no calendar": feed(calendar=None),
    "calendar all past": feed("20260101", "20260301"),
    "far fewer trips": feed(trips=3),
}
def without(table):
    b, out = zipfile.ZipFile(io.BytesIO(feed())), io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for n in b.namelist():
            if n != f"{table}.txt":
                z.writestr(n, b.read(n))
    return out.getvalue()


BROKEN["trips missing"] = without("trips")


class BadFeed(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.good = os.path.join(self.dir, "good")
        self.record = os.path.join(self.dir, "record.json")

    def noted(self):
        with open(self.record) as f:
            return json.load(f)["small"]

    def build(self, answer, key="small", mirror=None, run="1", keep=True, today=TODAY):
        """load_feeds on an empty cache, as on a new GitHub machine; only the last-good folder survives."""
        f = {"key": key, "url": URL, "agency": {"A": "small"}, "default": "small"}
        if mirror:
            f["fallback"] = URL + "?mirror"
        answers = {URL: answer, URL + "?mirror": mirror}

        def fetch(url, dest):
            if isinstance(answers[url], Exception):
                raise answers[url]
            with open(dest, "wb") as out:
                out.write(answers[url])
        cache = tempfile.mkdtemp(dir=self.dir, prefix=run)
        env = {"TRANSIT_LAST_GOOD": self.good if keep else "", "FRESH_FEEDS": "1",
               "TRANSIT_FEEDS_RECORD": self.record}
        said = io.StringIO()
        with unittest.mock.patch.object(pg, "FEED_DIR", cache), unittest.mock.patch.object(pg, "fetch", fetch), \
                unittest.mock.patch.dict(os.environ, env), contextlib.redirect_stdout(said):
            out, _ = pg.load_feeds([f], today)
        self.cache = cache
        return out, said.getvalue()

    def stored(self):
        with open(os.path.join(self.good, "small.zip"), "rb") as f:
            return f.read()

    def test_every_broken_feed_gives_way_to_the_last_good_copy(self):
        good = feed()
        self.build(good)
        for name, answer in BROKEN.items():
            with self.subTest(name):
                out, said = self.build(answer)
                self.assertEqual(len(out["trips"]), 10, said)
                self.assertFalse(out["routes"].mirror.any())
                self.assertIn("::warning title=Stale feed::small", said)
                self.assertEqual(self.stored(), good)  # a bad copy never replaces the good one
                with open(os.path.join(self.cache, "small.zip"), "rb") as f:
                    self.assertEqual(f.read(), good)  # the release checks read what was built from

    def end_the_stored_copy(self, key):
        self.build(feed(end="20261224"), key=key)
        with open(os.path.join(self.good, f"{key}.zip"), "wb") as f:
            f.write(feed("20261101", "20261220"))

    def test_an_outage_over_an_ended_copy_stops_the_build_for_a_required_agency(self):
        self.end_the_stored_copy("kcm")
        with self.assertRaisesRegex(RuntimeError, "run out"):
            self.build(OSError("down"), key="kcm")

    def test_a_cut_is_taken_after_three_days_of_the_same_feed(self):
        self.build(feed())
        small = feed(trips=3)
        for day in range(3):
            out, said = self.build(small, today=TODAY + dt.timedelta(days=day))
            self.assertEqual(len(out["trips"]), 10, said)
            self.assertEqual(self.noted()["cut"]["since"], TODAY.isoformat())
            self.assertNotIn("own", self.noted())  # not taken, so not recorded as built from
        out, said = self.build(small, today=TODAY + dt.timedelta(days=3))
        self.assertEqual(len(out["trips"]), 3, said)
        self.assertEqual(self.noted(), {"own": pg.content_hash(small)})
        self.assertEqual(self.stored(), small)

    def test_reading_the_cache_again_after_the_build_changes_neither_record_nor_stored_copy(self):
        env = {"TRANSIT_LAST_GOOD": self.good, "TRANSIT_FEEDS_RECORD": self.record, "FRESH_FEEDS": ""}
        def again(key="small", **more):  # what check_times.py does once the data is built
            with unittest.mock.patch.dict(os.environ, env), unittest.mock.patch.object(pg, "FEED_DIR", self.cache), \
                    contextlib.redirect_stdout(io.StringIO()):
                pg.load_feeds([{"key": key, "url": URL, "agency": {"A": "small"}, "default": "small", **more}], TODAY)
        good = feed()
        self.build(good)
        self.build(feed(trips=3))
        refused = self.noted()
        self.assertIn("cut", refused)
        again()
        self.assertEqual((self.noted(), self.stored()), (refused, good))
        self.build(OSError("down"), mirror=feed(trips=9))
        taken = self.noted()
        again(fallback=URL + "/mirror")
        self.assertEqual((self.noted(), self.stored()), (taken, good))

    def test_another_small_feed_starts_the_three_days_again(self):
        self.build(feed())
        self.build(feed(trips=3))
        out, said = self.build(feed(trips=2), today=TODAY + dt.timedelta(days=3))
        self.assertEqual(len(out["trips"]), 10, said)

    def test_a_cut_the_mirror_shows_too_is_taken_at_once(self):
        self.build(feed())
        out, said = self.build(feed(trips=3), mirror=feed(trips=3))
        self.assertEqual(len(out["trips"]), 3, said)
        self.assertFalse(out["routes"].mirror.any())

    def test_a_calendar_that_ends_early_beats_a_longer_stored_copy(self):
        # the stored copy is busy only on weekdays from January; the new one, normal, ends Jan 1
        week = "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
        def two(end, later):
            old, out = zipfile.ZipFile(io.BytesIO(feed(calendar=week + f"S,1,1,1,1,1,1,1,20261201,{end}\n" + later, trips=14))), io.BytesIO()
            with zipfile.ZipFile(out, "w") as z:
                for n in old.namelist():
                    z.writestr(n, "route_id,service_id,trip_id\n" + "".join(f"R,{'S' if i < 4 else 'B'},t{i}\n" for i in range(14))
                               if n == "trips.txt" else old.read(n))
            return out.getvalue()
        self.build(two("20270301", "B,1,1,1,1,1,0,0,20270104,20270301\n"))
        new = two("20270101", "")
        out, said = self.build(new)
        self.assertEqual(self.noted(), {"own": pg.content_hash(new)}, said)

    def test_the_record_names_only_what_was_taken_from_the_agency(self):
        good = feed()
        self.build(good)
        self.assertEqual(self.noted(), {"own": pg.content_hash(good)})
        self.build(OSError("down"))
        self.assertEqual(self.noted(), {"stand_in": "last-good"})
        self.build(OSError("down"), mirror=feed())
        self.assertEqual(self.noted(), {})

    def test_text_from_a_server_never_reaches_the_log(self):
        self.build(feed())
        _, said = self.build(OSError("x\n::error::from the server"), mirror=OSError("\n::add-mask::from the server"))
        self.assertNotIn("from the server", said)
        self.assertIn("OSError", said)

    def test_an_ended_last_good_copy_of_an_optional_agency_is_an_ended_timetable(self):
        self.end_the_stored_copy("small")
        out, said = self.build(OSError("down"))
        over = pg.ended_feeds(out["routes"], out["trips"], out["cal"], out.get("cal_dates"), TODAY)
        self.assertEqual(over["small"]["last"], "20261220", said)

    def test_with_no_good_copy_an_optional_agency_is_left_off_and_said_so(self):
        for name, answer in BROKEN.items():
            if name in ("calendar all past", "far fewer trips"):
                continue  # readable: used as they are
            with self.subTest(name):
                f = {"key": "other", "url": URL, "agency": {"A": "o"}, "default": "o"}
                ok = {"key": "small", "url": URL + "?ok", "agency": {"A": "small"}, "default": "small"}

                def fetch(url, dest):
                    data = feed() if url.endswith("?ok") else answer
                    if isinstance(data, Exception):
                        raise data
                    with open(dest, "wb") as out:
                        out.write(data)
                said = io.StringIO()
                with unittest.mock.patch.object(pg, "FEED_DIR", tempfile.mkdtemp(dir=self.dir)), \
                        unittest.mock.patch.object(pg, "fetch", fetch), contextlib.redirect_stdout(said):
                    out, _ = pg.load_feeds([f, ok], TODAY)
                self.assertEqual(len(out["routes"]), 1)
                self.assertIn("::warning title=Agency missing::other", said.getvalue())

    def test_a_required_agency_with_no_usable_copy_still_stops_the_build(self):
        with self.assertRaises(RuntimeError):
            self.build(b"<html></html>", key="kcm", keep=False)

    def test_a_good_mirror_is_used_when_the_download_is_unreadable(self):
        out, said = self.build(feed(stops=""), mirror=feed())
        self.assertEqual(len(out["trips"]), 10, said)
        self.assertTrue(out["routes"].mirror.all())
        self.assertFalse(os.path.exists(os.path.join(self.good, "small.zip")))

    def test_a_timetable_that_starts_later_is_bridged_from_the_stored_copy(self):
        old = feed("20261201", "20261231")
        self.build(old)
        out, said = self.build(feed("20270101", "20270301"))
        self.assertIn("bridged pre-pick active service", said)
        self.assertEqual(len(out["trips"]), 20)
        self.assertEqual(self.stored(), old)


if __name__ == "__main__":
    unittest.main()
