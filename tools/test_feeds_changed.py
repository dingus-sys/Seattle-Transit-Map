"""The daily refresh's light check (tools/feeds_changed.py). Small zips, no network.
Run: python3 -m unittest tools.test_feeds_changed"""
import contextlib
import datetime as dt
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import feeds_changed as fc  # noqa: E402

TODAY = dt.date(2026, 12, 24)
FEEDS = [{"key": "a", "url": "A"}, {"key": "b", "url": "B"}, {"key": "wsf", "url": "W"}]


def feed(text, year=2026, info=None):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr(zipfile.ZipInfo("trips.txt", (year, 1, 1, 0, 0, 0)), text)
        if info:
            z.writestr("feed_info.txt", info)
    return b.getvalue()


class FeedsChanged(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.record = os.path.join(tmp.name, "record.json")
        self.data = os.path.join(tmp.name, "routes.json")
        self.servers = {"A": feed("a"), "B": feed("b", info="Dec 24"), "W": feed("w")}
        self.built(TODAY - dt.timedelta(days=1))
        self.recorded({k: {"own": fc.content_hash(self.servers[u])} for k, u in (("a", "A"), ("b", "B"), ("wsf", "W"))})

    def recorded(self, what):
        with open(self.record, "w") as f:
            json.dump(what, f)

    def built(self, day):
        with open(self.data, "w") as f:
            json.dump({"meta": {"built": day.isoformat()}}, f)

    def get(self, url):
        if url not in self.servers:
            raise OSError("\n::set-output name=x::from the server")
        return self.servers[url]

    def ask(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            got = fc.decide(FEEDS, self.record, self.data, TODAY, self.get)
        self.assertNotIn("from the server", out.getvalue())
        return got

    def test_nothing_changed(self):
        self.assertEqual(self.ask()[::2], (False, False))

    def test_same_tables_zipped_again_or_only_feed_info_moved(self):
        self.servers["B"] = feed("b", 2027, info="Dec 25")
        self.assertFalse(self.ask()[0])

    def test_rolling_feeds_wait_for_the_week(self):
        self.servers["W"] = feed("another day")
        self.assertFalse(self.ask()[0])
        self.built(TODAY - dt.timedelta(days=7))
        self.assertTrue(self.ask()[0])

    def test_a_rolling_feed_the_build_could_not_take_is_asked_every_day(self):
        with open(self.record) as f:
            self.recorded({**json.load(f), "wsf": {"stand_in": "last-good"}})
        self.assertEqual(self.ask(), (True, "changed: wsf", True))
        del self.servers["W"]  # still down
        self.assertFalse(self.ask()[0])

    def test_one_feed_changed(self):
        self.servers["B"] = feed("b2")
        self.assertEqual(self.ask()[:2], (True, "changed: b"))

    def test_week_old_data(self):
        for days, want in ((6, False), (7, True), (-1, True)):
            self.built(TODAY - dt.timedelta(days=days))
            self.assertEqual(self.ask()[0], want, days)

    def test_no_record_or_no_data_builds(self):
        os.remove(self.data)
        self.assertTrue(self.ask()[0])
        self.built(TODAY)
        os.remove(self.record)
        self.assertTrue(self.ask()[0])

    def test_outage_and_maintenance_page_are_no_change(self):
        del self.servers["A"]
        self.servers["B"] = b"<html>maintenance</html>"
        self.assertFalse(self.ask()[0])

    def test_a_stand_in_in_the_committed_record_is_said(self):
        del self.servers["A"], self.servers["B"]
        self.recorded({"wsf": {"own": fc.content_hash(self.servers["W"])}, "a": {"stand_in": "last-good"}})
        self.assertEqual(self.ask()[::2], (False, True))


if __name__ == "__main__":
    unittest.main()
