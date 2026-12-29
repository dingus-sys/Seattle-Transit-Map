import datetime as dt
import unittest

from maker import daily

def feed(i, state="fresh", since="20261227", ends="20270326"): return {"id": i, "agency": i.upper(), "state": state, "since": since, "ends": ends}
def made(*feeds): return {"from": "20261227", "days": 90, "feeds": list(feeds)}
D = dt.date


class Daily(unittest.TestCase):
    def test_silent_when_all_is_well(self): self.assertEqual(daily.reasons(made(feed("a"), feed("b", ends="20270201")), D(2026, 12, 29)), {})
    def test_a_timetable_that_ends_soon(self):
        f = daily.reasons(made(feed("a", ends="20270103"), feed("b", ends="20270113")), D(2026, 12, 29)); self.assertEqual(list(f), ["ends a"]); self.assertIn("ends on January 3", f["ends a"]); self.assertIn("ended on January 3", daily.reasons(made(feed("a", ends="20270103")), D(2027, 1, 4))["ends a"])
    def test_ending_with_the_window_is_no_news(self): self.assertEqual(daily.reasons(made(feed("a", ends="20270326")), D(2027, 3, 20)), {})
    def test_an_old_copy_counts_after_a_week(self):
        m = made(feed("a", "kept", "20261220")); self.assertEqual(daily.reasons(m, D(2026, 12, 26)), {}); self.assertEqual(list(daily.reasons(m, D(2026, 12, 27))), ["kept a"])
    def test_one_issue_and_an_email_only_for_something_new(self):
        a, both = {"x": "One."}, {"x": "One.", "y": "Two."}; self.assertEqual(daily.step({}, None, "r"), []); (act, title, text), = daily.step(a, None, "r"); self.assertEqual((act, title), ("create", daily.TITLE)); issue = {"number": 7, "body": text}
        self.assertEqual([s[0] for s in daily.step(a, issue, "r")], ["edit"]); steps = daily.step(both, issue, "r"); self.assertEqual([s[0] for s in steps], ["edit", "comment"]); self.assertIn("Two.", steps[1][2]); self.assertNotIn("One.", steps[1][2]); self.assertEqual([s[0] for s in daily.step({}, issue, "r")], ["close"])
    def test_days_without_a_good_update(self):
        r = lambda c, d: {"conclusion": c, "createdAt": f"2026-12-{d}T12:00:00Z"}; t = D(2026, 12, 29); self.assertEqual(daily.failing_days([], t), 0); self.assertEqual(daily.failing_days([r("failure", 27), r("success", 28)], t), 0); self.assertEqual(daily.failing_days([r("success", 26), r("failure", 27), r("", 29), r("failure", 28)], t), 3); self.assertIn("failing", daily.reasons(made(), t, failing=3)); self.assertNotIn("failing", daily.reasons(made(), t, failing=2))


if __name__ == "__main__": unittest.main()
