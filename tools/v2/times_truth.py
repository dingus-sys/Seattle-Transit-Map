"""Compares the times in a data folder with the agencies' own timetable files (GTFS): the same line, stop and minute.

    python3 tools/v2/times_truth.py app/data <folder with the agencies' zip files> [ct,pt,kt] [20261230,20270101,20270102]

Without a list: the agencies whose files give a time at every stop, on the next Wednesday, Saturday, Sunday and federal holiday. More than 2% of an agency's
departures wrong on a day fails. Days we know better than the file (config.py: CLOSED, SHORT_DAYS, ROUTES_OFF) are left out. Use the files the data was built from.

Reads both from scratch and shares no code with the builder, so it can't repeat the builder's mistakes.
"""
import collections, csv, datetime, io, json, sys, zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline")); import config                                                                     # noqa: E401, E402
folder, feeds = Path(sys.argv[1]), Path(sys.argv[2]).expanduser(); m = json.loads((folder / "manifest.json").read_text()); known = lambda feed, date: any(date in (k.get(feed) or {}) for k in (config.CLOSED, config.SHORT_DAYS, config.ROUTES_OFF))
def coming():
    from pandas.tseries.holiday import USFederalHolidayCalendar
    a = datetime.datetime.strptime(m["from"], "%Y%m%d"); days = [a + datetime.timedelta(i) for i in range(m["days"])]; off = {d.strftime("%Y%m%d") for d in USFederalHolidayCalendar().holidays(days[0], days[-1])}
    pick = [next(d for d in days if d.weekday() == w and d.strftime("%Y%m%d") not in off) for w in (2, 5, 6)]; return sorted({d.strftime("%Y%m%d") for d in pick} | set(sorted(off)[:1]))
want = sys.argv[3].split(",") if len(sys.argv) > 3 else [f for f in "kcm,st,ct,pt,et,kt,it,wta,skagit,wsf,mono".split(",") if (feeds / f"{f}.zip").exists()]; dates = sys.argv[4].split(",") if len(sys.argv) > 4 else coming()
load = lambda n: json.loads((folder / m["files"][n]["path"]).read_text())
lines, stops, times = load("lines")["lines"], load("stops")["stops"], load("times"); first = datetime.datetime.strptime(m["from"], "%Y%m%d")
same = {i: s["id"] for s in stops for i in [s["id"], *s["was"]]}; short = lambda s: "".join(c for c in s.lower() if c.isalnum()); bad = 0
for feed in want:
    z = zipfile.ZipFile(feeds / f"{feed}.zip"); read = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig")) if n in z.namelist() else []
    routes = {r["route_id"]: r for r in read("routes.txt")}; trips = list(read("trips.txt")); st = collections.defaultdict(list)
    for r in read("stop_times.txt"): st[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], r["departure_time"]))
    cal, extra = list(read("calendar.txt")), list(read("calendar_dates.txt")); mine = {i for i, l in enumerate(lines) if l["feed"] == feed}; live = {short(l["label"]) for i, l in enumerate(lines) if i in mine}
    for date in dates:
        if known(feed, date): print(f"{feed} {date}: left out, its website says other than its file"); continue
        d = datetime.datetime.strptime(date, "%Y%m%d"); n = (d - first).days; on = {c["service_id"] for c in cal if c["start_date"] <= date <= c["end_date"] and c[d.strftime("%A").lower()] == "1"}
        for x in extra:
            if x["date"] == date: (on.add if x["exception_type"] == "1" else on.discard)(x["service_id"])
        theirs, ours = collections.Counter(), collections.Counter()
        for t in trips:
            if t["service_id"] not in on: continue
            for _, s, at in st[t["trip_id"]]:
                s = f"{feed}-{s}"
                if s in same and at: h, mi, se = map(int, at.split(":")); theirs[(same[s], h * 60 + mi)] += 1
        for r in times["rides"]:
            if r["line"] not in mine: continue
            for sh, c, *starts in r["runs"]:
                if times["calendars"][c][n] == "1":
                    for s0 in starts:
                        for s, off in zip(r["stops"], r["shapes"][sh]): ours[(stops[s]["id"], (s0 + off) // 60)] += 1
        if not theirs: print(f"{feed} {date}: no trips in the agency's file, {sum(ours.values())} in ours"); bad += bool(ours); continue
        hit = sum((theirs & ours).values()); near = 0; a, b = theirs - ours, ours - theirs
        for (s, t), k in list(a.items()):
            for dt in (1, -1):
                q = min(a[(s, t)], b[(s, t + dt)]); near += q; a[(s, t)] -= q; b[(s, t + dt)] -= q
        total = sum(theirs.values()); print(f"{feed} {date}: {total} departures; same minute {hit / total:.1%}, one minute off {near / total:.1%}, missing {sum(a.values())}, not in the agency's file {sum(b.values())}"); bad += sum(a.values()) + sum(b.values()) > total * .02
sys.exit(bool(bad))
