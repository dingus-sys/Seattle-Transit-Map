"""Today's data in the new format: it keeps every rule, and every date has the trips today's page would show."""
import collections, json, os, subprocess, sys, tempfile, unittest
from pathlib import Path
ROOT = Path(__file__).parent.parent; sys.path.insert(0, str(ROOT))
from maker.check import check
from maker import from_old

# the rule in today's page (schedDayKey in web/app.js), run from its own source so the two can't drift apart
NODE = r"""
const fs = require("fs"), src = fs.readFileSync(process.argv[1] + "/web/app.js", "utf8");
let SCHED = JSON.parse(fs.readFileSync(process.argv[1] + "/site/data/schedule.json")); const ROUTES = [], timetableOver = () => false;
const at = src.indexOf("function schedDayKey("), end = src.indexOf("\n  }\n", at) + 4; eval("var pick = " + src.slice(at, end));
const out = {}; for (const [ymd, w] of JSON.parse(process.argv[2])) { const n = {}; for (const [p, s, d] of SCHED.days[pick(ymd, w)]) { const k = SCHED.patterns[p].r + " " + s; n[k] = (n[k] || 0) + 1; } out[ymd] = n; }
console.log(JSON.stringify(out));
"""


@unittest.skipUnless((from_old.CACHE / "route_shapes_matched.json").exists(), "only where the agencies' files and the streets were read (TRANSIT_CACHE)")
class FromOld(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(); from_old.QUIET = True; cls.data = from_old.main(cls.tmp.name); cls.m = json.loads(Path(cls.tmp.name, "manifest.json").read_text())
    @classmethod
    def tearDownClass(cls): cls.tmp.cleanup()

    def test_keeps_every_rule(self): self.assertEqual(check(self.tmp.name).problems, [])
    def test_no_line_is_lost(self):
        old = {r["id"] for r in json.loads((ROOT / "site/data/routes.json").read_text())["routes"]}; self.assertEqual({l["id"] for l in self.data["lines"]["lines"]}, old)
        for l in self.data["lines"]["lines"]: self.assertTrue(l["ways"], l["id"])
    def test_every_date_has_the_trips_of_todays_page(self):
        import datetime
        first = datetime.datetime.strptime(self.m["from"], "%Y%m%d"); days = [first + datetime.timedelta(n) for n in (0, 4, 5, 7, 22, 50)]              # a Sunday, New Year's Eve and Day, a Sunday, two Mondays that are holidays or near one
        ask = [(d.strftime("%Y%m%d"), {5: "saturday", 6: "sunday"}.get(d.weekday(), "weekday")) for d in days]
        want = json.loads(subprocess.run(["node", "-e", NODE, str(ROOT), json.dumps(ask)], capture_output=True, text=True, check=True).stdout); t = self.data["times"]; off_map = 0
        for (ymd, _), d in zip(ask, days):
            n, got = (d - first).days, collections.Counter()
            for r in t["rides"]:
                for _, c, *starts in r["runs"]:
                    if t["calendars"][c][n] == "1": got.update(f"{r['line']} {s}" for s in starts)
            missing = collections.Counter(want[ymd]) - got; self.assertFalse(got - collections.Counter(want[ymd]), ymd); self.assertLessEqual(sum(missing.values()), 12, ymd)     # only trips that never stop on the map
    def test_no_trip_loses_a_stop_on_the_map(self):                                              # December 29: the first 512 of the day lost Northgate, where only a few trips end
        r = from_old.REGION; old = json.loads((ROOT / "site/data/stops.json").read_text())["stops"]; on = {s["id"] for s in old if s.get("ext") and r["west"] < s["lon"] < r["east"] and r["south"] < s["lat"] < r["north"]}
        stops = self.data["stops"]["stops"]; used = {stops[i]["id"] for x in self.data["times"]["rides"] for i in x["stops"]}; self.assertTrue(on); self.assertEqual(on - used, set())
    def test_old_stop_numbers_still_lead_somewhere(self):
        have = {i for s in self.data["stops"]["stops"] for i in [s["id"], *s["was"]]}
        for s in json.loads((ROOT / "site/data/stops.json").read_text())["stops"]:
            if not s.get("ext"): self.assertIn(s["id"], have)


if __name__ == "__main__": unittest.main()
