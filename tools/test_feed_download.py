"""A feed handed over from a download cache's old copy is fetched again past the cache (Clallam, Dec 23, 2026).
Run: python3 -m unittest tools.test_feed_download"""
import contextlib
import datetime as dt
import io
import os
import sys
import unittest
import unittest.mock
import urllib.parse
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pipeline"))
import process_gtfs as pg  # noqa: E402

URL, DAY = "https://host.example/files/clallam_transit_gtfs.zip", dt.date(2026, 12, 23)


def a_zip(text):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("stops.txt", text)
    return b.getvalue()


class Reply(io.BytesIO):
    def __init__(self, data, age):
        super().__init__(data)
        self.headers = {"Age": age} if age else {}


class Download(unittest.TestCase):
    OLD, NEW = a_zip("September"), a_zip("December")

    def get(self, age, second=None):
        asked = []

        def urlopen(req, timeout):
            asked.append(req.full_url)
            if len(asked) == 1:
                return Reply(self.OLD, age)
            if second is None:
                raise OSError("down")
            return Reply(second, None)
        with unittest.mock.patch.object(pg.urllib.request, "urlopen", urlopen), contextlib.redirect_stdout(io.StringIO()):
            return pg.download(URL, DAY), asked

    def test_an_old_copy_is_asked_for_again_at_the_same_address(self):
        data, asked = self.get("1036800", self.NEW)
        self.assertEqual(data, self.NEW)
        self.assertNotEqual(asked[1], URL)
        self.assertEqual(urllib.parse.unquote(asked[1]), URL)

    def test_a_recent_copy_or_no_cache_is_taken_as_it_is(self):
        for age in ("3600", None, "soon"):
            data, asked = self.get(age, self.NEW)
            self.assertEqual((data, len(asked)), (self.OLD, 1))

    def test_the_old_copy_stands_in_when_the_second_answer_is_no_feed(self):
        self.assertEqual(self.get("1036800")[0], self.OLD)
        self.assertEqual(self.get("1036800", b"<html>not found</html>")[0], self.OLD)

    def test_each_day_has_its_own_spelling(self):
        days = {pg.respelled(URL, DAY + dt.timedelta(days=i)) for i in range(400)}
        self.assertEqual(len(days), 400)


if __name__ == "__main__":
    unittest.main()
