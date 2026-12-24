"""The site's timetable against the agencies' own feeds, trip by trip and stop by stop.

    python3 tools/check_times.py [--max-share PERCENT] [YYYYMMDD ...]

For each date (default: today, the coming holidays, the weekend and a plain weekday later on):
  trips the agency runs that the site doesn't have, and trips the site has that don't run
  for the trips both have, how far the site's time at each stop is from the published one
It fails when more than PERCENT of any date's trips are wrong (default 0: any at all).
The feeds come from TRANSIT_CACHE (process_gtfs.load_feeds), downloaded when they aren't there.
"""
import argparse
import datetime as dt
import json
import os
import sys
from collections import Counter, defaultdict

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import process_gtfs as gtfs  # noqa: E402

DATA = os.path.join(ROOT, "site", "data")
OFF_SEC = 60  # a stop time this far from the published one is wrong to a rider


def default_dates(today):
    def after(d, ok):
        while not ok(d):
            d += dt.timedelta(days=1)
        return d
    y = today.year
    days = {today, after(today, lambda d: d.weekday() == 5), after(today, lambda d: d.weekday() == 6),
            after(today + dt.timedelta(days=18), lambda d: d.weekday() == 2)}
    days |= {d for d in (dt.date(y, 12, 24), dt.date(y, 12, 25), dt.date(y, 12, 31), dt.date(y + 1, 1, 1)) if 0 <= (d - today).days < 60}
    return [d.strftime("%Y%m%d") for d in sorted(days)]


def site_trips(sched, ymd):
    """[pattern, start, duration] of every trip the page shows for a date, built as the page builds it."""
    pats = sched["patterns"]
    wd = dt.datetime.strptime(ymd, "%Y%m%d").weekday()
    v = sched["special"].get(ymd)
    if v is None:
        return sched["days"]["saturday" if wd == 5 else "sunday" if wd == 6 else "weekday"]
    var = sched["variants"][v]
    drop = set(var["drop"])
    return [t for t in sched["days"][var["base"]] if pats[t[0]]["r"] not in drop] + var["add"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-share", type=float, default=0.0)
    ap.add_argument("dates", nargs="*")
    args = ap.parse_args()
    with open(os.path.join(DATA, "schedule.json")) as f:
        sched = json.load(f)
    with open(os.path.join(DATA, "routes.json")) as f:
        routes = json.load(f)["routes"]
    with open(os.path.join(DATA, "network.json")) as f:
        lines = json.load(f)["lines"]
    T, versions = gtfs.load_feeds()
    slug = {g: r["id"] for r in routes for g in r["gtfs"]}
    dates = args.dates or default_dates(gtfs.service_today())
    on = {d: gtfs.active_services(T["cal"], T["cal_dates"], d) for d in dates}
    trips = T["trips"][T["trips"].service_id.isin(set().union(*on.values())) & T["trips"].route_id.isin(slug)]
    st = T["st"][T["st"].trip_id.isin(set(trips.trip_id))].sort_values(["trip_id", "stop_sequence"], kind="stable")
    feed = {}
    ids, first = np.unique(st.trip_id.to_numpy(), return_index=True)
    ends = np.r_[first[1:], len(st)]
    dep, sid = st.dep.to_numpy(float), st.stop_id.to_numpy()
    for t, a, b in zip(ids, first, ends):
        x = dep[a:b]
        ok = ~np.isnan(x)
        if ok.sum() > 1:
            feed[t] = (np.interp(np.arange(len(x)), np.where(ok)[0], x[ok]), sid[a:b], ok)
    pats = sched["patterns"]
    stops_of = [p.get("s") or pats[p["b"]]["s"] for p in pats]
    frac = [np.array(p["f"]) for p in pats]
    bad = 0
    for d in dates:
        want, have = defaultdict(list), defaultdict(list)
        for t in trips[trips.service_id.isin(on[d])].itertuples(index=False):
            if t.trip_id in feed:
                x, s, ok = feed[t.trip_id]
                if x[-1] > x[0]:
                    want[(slug[t.route_id], int(x[0]), s[0], s[-1], len(s))].append(t.trip_id)
        for pi, s0, du in site_trips(sched, d):
            s = stops_of[pi]
            have[(lines[pats[pi]["r"]], s0, s[0], s[-1], len(s))].append((pi, du))
        lost, extra, off, seen = Counter(), Counter(), Counter(), 0
        worst = (0, "")
        for k in set(want) | set(have):
            a, b = want.get(k, []), have.get(k, [])
            # one trip published under two services (a school-day copy) is one bus on the page
            if a and not b:
                lost[k[0]] += len(a)
            elif b and not a:
                extra[k[0]] += len(b)
            for t in a if b else []:
                x, s, ok = feed[t]
                gap = min((np.abs(k[1] + frac[pi] * du - x)[ok].max() for pi, du in b if stops_of[pi] == list(s)), default=None)
                if gap is None:
                    lost[k[0]] += 1
                    continue
                seen += 1
                if gap >= OFF_SEC:
                    off[k[0]] += 1
                if gap > worst[0]:
                    worst = (gap, f"{k[0]} leaving {k[1] // 3600}:{k[1] % 3600 // 60:02d}")
        wrong = sum(lost.values()) + sum(extra.values()) + sum(off.values())
        bad += wrong > args.max_share / 100 * max(1, seen + sum(lost.values()))
        top = lambda c: ", ".join(f"{r} {n}" for r, n in c.most_common(8))  # noqa: E731
        print(f"{d}: {seen} trips match; {sum(lost.values())} missing{' (' + top(lost) + ')' if lost else ''}; "
              f"{sum(extra.values())} not published{' (' + top(extra) + ')' if extra else ''}; "
              f"{sum(off.values())} with a stop {OFF_SEC}+ s off{' (' + top(off) + ')' if off else ''}; worst {worst[0]:.0f} s {worst[1]}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
