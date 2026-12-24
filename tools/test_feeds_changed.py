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
FEEDS = [{"key": "a", "url": "A", "fallback": "A2"}, {"key": "b", "url": "B"}]


def feed(text, year=2026):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr(zipfile.ZipInfo("trips.txt", (year, 1, 1, 0, 0, 0)), text)
    return b.getvalue()


class FeedsChanged(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.record = os.path.join(tmp.name, "record.json")
        self.data = os.path.join(tmp.name, "routes.json")
        self.servers = {"A": feed("a"), "A2": feed("mirror"), "B": feed("b")}
        self.built(TODAY - dt.timedelta(days=1))
        with open(self.record, "w") as f:
            json.dump(self.ask()[2], f)

    def built(self, day):
        with open(self.data, "w") as f:
            json.dump({"meta": {"built": day.isoformat()}}, f)

    def get(self, url):
        if url not in self.servers:
            raise OSError("::set-output name=x::from the server")
        return self.servers[url]

    def ask(self, **kw):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            got = fc.decide(FEEDS, self.record, self.data, TODAY, self.get, **kw)
        self.assertNotIn("from the server", out.getvalue())
        return got

    def test_nothing_changed(self):
        self.assertFalse(self.ask()[0])

    def test_same_tables_zipped_again(self):
        self.servers["B"] = feed("b", 2027)
        self.assertFalse(self.ask()[0])

    def test_one_feed_changed(self):
        self.servers["B"] = feed("b2")
        build, why, _ = self.ask()
        self.assertTrue(build)
        self.assertEqual(why, "changed: b")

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

    def test_outage_is_no_change(self):
        del self.servers["A"], self.servers["B"]
        build, _, state = self.ask()
        self.assertFalse(build)
        self.assertEqual(sorted(state["b"]), ["own"])  # kept for when the server is back

    def test_not_a_zip_is_no_change(self):
        self.servers["B"] = b"<html>maintenance</html>"
        self.assertFalse(self.ask()[0])

    def test_mirror_compared_with_mirror_then_own_again(self):
        del self.servers["A"]
        with open(self.record, "w") as f:
            json.dump(self.ask()[2], f)  # a build made from the mirror
        self.servers["A2"] = feed("mirror 2")
        self.assertTrue(self.ask()[0])
        self.servers["A"] = feed("a")
        self.assertTrue(self.ask()[0])

    def test_force(self):
        self.assertTrue(self.ask(force=True)[0])


if __name__ == "__main__":
    unittest.main()
