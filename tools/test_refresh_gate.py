"""The refresh workflow's decisions (tools/refresh_gate.py), with gh stood in for.
Run: python3 -m unittest tools.test_refresh_gate"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import refresh_gate as rg  # noqa: E402

DAY = "2026-12-24"


def run(n, conclusion, hour, status="completed", day=DAY):
    return {"databaseId": n, "status": status, "conclusion": conclusion, "createdAt": f"{day}T{hour}:17:00Z"}


def zipped(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for name, data in files.items():
            z.writestr(name, data)
    return b.getvalue()


class Gate(unittest.TestCase):
    def call(self, fn, answer, *args):
        self.calls = []

        def gh(*a):
            self.calls.append(a)
            got = answer(a)
            if got is None:
                raise subprocess.CalledProcessError(1, "gh")
            return got if isinstance(got, bytes) else json.dumps(got).encode()
        with unittest.mock.patch.object(rg, "gh", gh), contextlib.redirect_stdout(io.StringIO()):
            return fn(*args)

    def mode(self, runs, event="schedule"):
        return self.call(rg.mode, lambda a: runs, {"EVENT": event, "GITHUB_RUN_ID": "9"}, DAY)

    def test_mode(self):
        self.assertEqual(self.mode([], "workflow_dispatch"), "full")
        self.assertEqual(self.mode([]), "check")
        self.assertEqual(self.mode(None), "check")
        self.assertEqual(self.mode([run(1, "failure", 11), run(9, "", 15, "in_progress")]), "full")
        self.assertEqual(self.mode([run(1, "failure", 11), run(2, "failure", 15)]), "full")
        self.assertEqual(self.mode([run(1, "failure", 11, day="2026-12-23")]), "check")
        self.assertEqual(self.mode([run(1, "success", 11)]), "skip")
        # a success earlier today counts although the run between was cancelled
        self.assertEqual(self.mode([run(1, "success", 11), run(2, "cancelled", 15)]), "skip")
        self.assertEqual(self.mode([run(2, "cancelled", 15)]), "check")

    def restore(self, artifacts, zips):
        with tempfile.TemporaryDirectory() as d:
            def answer(a):
                if a[1].endswith("/zip"):
                    return zips.get(int(a[1].split("/")[-2]))
                return None if artifacts is None else {"artifacts": artifacts}
            self.call(rg.restore, answer, {"TRANSIT_LAST_GOOD": d, "GITHUB_REPOSITORY": "o/r"})
            out = {}
            for name in os.listdir(d):
                with open(os.path.join(d, name), "rb") as f:
                    out[name] = f.read()
            return out

    def test_restore_merges_the_three_newest_from_main(self):
        def art(n, day, branch="main", head=1, expired=False):
            return {"id": n, "expired": expired, "created_at": f"2026-12-{day}",
                    "workflow_run": {"head_branch": branch, "repository_id": 1, "head_repository_id": head}}
        arts = [art(4, "23"), art(3, "22"), art(2, "21"), art(1, "20"), art(5, "24", "other"),
                art(6, "24", head=7), art(7, "24", expired=True)]
        zips = {1: zipped({"old.zip": "1"}), 2: zipped({"kcm.zip": "2", "pt.zip": "2"}),
                3: zipped({"kcm.zip": "3", "st.zip": "3"}), 4: zipped({"kcm.zip": "4"}),
                **{n: zipped({"kcm.zip": "bad"}) for n in (5, 6, 7)}}
        self.assertEqual(self.restore(arts, zips), {"kcm.zip": b"4", "pt.zip": b"2", "st.zip": b"3"})
        del zips[4]  # the newest can't be downloaded
        self.assertEqual(self.restore(arts, zips), {"kcm.zip": b"3", "pt.zip": b"2", "st.zip": b"3"})
        self.assertEqual(self.restore([], {}), {})
        self.assertEqual(self.restore(None, {}), {})

    def test_stood_in(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json") as f:
            json.dump({"kcm": {"own": "x"}, "pt": {"stand_in": "last-good"}, "et": {"stand_in": "missing"}}, f)
            f.flush()
            self.assertEqual(rg.stood_in(f.name), "et: missing, pt: last-good")
        self.assertEqual(rg.stood_in(""), "")

    def report(self, issues, **env):
        base = {"EVENT": "schedule", "CRON": rg.LAST_CRON, "CHECK_RESULT": "success", "REFRESH_RESULT": "success",
                "MODE": "check", "DEGRADED": "false", "STOOD_IN": "", "RUN_URL": "http://run"}
        self.call(rg.report, lambda a: issues if a[:2] == ("issue", "list") else b"", dict(base, **env))
        return [c[1:3] for c in self.calls if c[1] != "list"]

    def test_report(self):
        def issue(n, title=rg.TITLE, login="app/github-actions"):
            return {"number": n, "title": title, "author": {"login": login}}
        old = issue(21, "Weekly transit data refresh failed (2026-11-16)")
        opened = [("create", "--title")]
        self.assertEqual(self.report([old], REFRESH_RESULT="failure"), opened)
        self.assertEqual(self.report(None, REFRESH_RESULT="failure"), opened)
        self.assertEqual(self.report([old, issue(30, login="someone")], CHECK_RESULT="failure"), [("comment", "30")])
        self.assertEqual(self.report([], REFRESH_RESULT="failure", CRON="17 11 * * *"), [])
        self.assertEqual(self.report([], REFRESH_RESULT="failure", EVENT="workflow_dispatch", CRON=""), opened)
        self.assertEqual(self.report([issue(30)], STOOD_IN="pt: last-good"), [("comment", "30")])
        self.assertEqual(self.report([], STOOD_IN="pt: last-good", CRON="17 11 * * *"), opened)
        everything = [old, issue(30), issue(31, login="someone"), issue(32, rg.TITLE + " again")]
        self.assertEqual(self.report(everything), [("close", "30")])
        self.assertEqual(self.report(everything, REFRESH_RESULT="skipped"), [("close", "30")])
        self.assertEqual(self.report(everything, REFRESH_RESULT="skipped", DEGRADED="true"), [])
        self.assertEqual(self.report(everything, REFRESH_RESULT="skipped", MODE="skip", DEGRADED=""), [])
        self.assertEqual(self.report(everything, EVENT="workflow_dispatch"), [])
        self.assertEqual(self.report([], REFRESH_RESULT="cancelled", CRON=rg.LAST_CRON), opened)  # out of time
        self.assertEqual(self.report(everything, REFRESH_RESULT="cancelled", CRON="17 11 * * *"), [])
        self.assertEqual(self.report(everything, REFRESH_RESULT="cancelled", EVENT="workflow_dispatch", CRON=""), [])

    def test_the_workflow_has_the_last_time_this_script_expects(self):
        with open(os.path.join(os.path.dirname(__file__), "..", ".github", "workflows", "refresh-data.yml")) as f:
            text = f.read()
        self.assertIn(f'- cron: "{rg.LAST_CRON}"', text)
        self.assertNotIn("run: |\n          mode=", text)


if __name__ == "__main__":
    unittest.main()
