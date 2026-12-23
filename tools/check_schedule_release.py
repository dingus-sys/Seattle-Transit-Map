"""Release check for site/data/schedule.json: known failure modes, run against the built file.

    python3 tools/check_schedule_release.py            # the data alone (what CI can do)
    python3 tools/check_schedule_release.py --feeds    # also compare trips with the agencies' feeds in .cache/gtfs/feeds

Each check is a mistake the published timetable has made (audit of November 25, 2026):
  * pickup / drop-off restrictions never made it into the file (the exporter was fixed but the data
    was not rebuilt, so a bus was offered at a stop where it won't pick up);
  * Amtrak Cascades times in New York time (a train leaving Seattle at 11:55 instead of 8:55) and a
    feed's one-day slip inside a trip (Seattle to Portland taking 27 hours);
  * routes whose trips were filed under another route that shares their path and stops (Jefferson 11);
  * routes missing because none of the three sample days runs them;
  * no stay-aboard links, no dwell times, no headsigns on the patterns that need one.
  * an agency with no trips at all on some date of the next two weeks (Pierce Transit's December 13,
    2026 pick: a build the day before had to keep Saturday's trips from the outgoing feed).
With --feeds, a sample of real trips is read from the feeds and their stop times compared with what
the file will say (departure share * duration); the share more than 90 s off must stay small. Pierce
Transit's and Metro's calendars (calendar.txt plus calendar_dates.txt exceptions, and the outgoing
feed kept for the days before a pick) are read date by date: every date whose trips differ from its
sample day's must be a special date in the file, and the file must carry that date's trips.
"""
import pathlib
import json
import os
import random
import sys
import zipfile
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.environ.get("SCHEDULE_DATA_DIR") or os.path.join(ROOT, "site", "data")
FEEDS = os.path.join(ROOT, ".cache", "gtfs", "feeds")
errors, notes = [], []


def check(ok, msg):
    if not ok:
        errors.append(msg)


def hm(sec):
    return f"{int(sec // 3600) % 24}:{int(sec % 3600 // 60):02d}"


def main():
    sch = json.loads(pathlib.Path(os.path.join(DATA, "schedule.json")).read_text())
    routes = json.loads(pathlib.Path(os.path.join(DATA, "routes.json")).read_text())["routes"]
    pats = sch["patterns"]
    n_nb = sum("nb" in p for p in pats)
    n_na = sum("na" in p for p in pats)
    check(n_nb > 50 and n_na > 50, f"pickup/drop-off restrictions are missing from the timetable (nb {n_nb}, na {n_na})")
    check(sum("w" in p for p in pats) > 50, "no stop dwell times (w) in the timetable: getting off a waiting bus will use its departure time")
    check(len(sch.get("through", [])) > 100, "no stay-aboard trip links (through) in the timetable")
    check(sum("h" in p for p in pats) > 100, "patterns carry no headsigns (h)")

    # longest trip anywhere
    longest = max((du, k) for k, v in sch["days"].items() if k in ("weekday", "saturday", "sunday") for _, _, du in v)
    check(longest[0] <= 16 * 3600, f"a trip lasts {longest[0] / 3600:.1f} h on {longest[1]}")

    ri = {r["id"]: i for i, r in enumerate(routes)}
    # Amtrak Cascades: Seattle times, no day-long trips
    a = ri.get("amtrak-amtrak-cascades")
    if a is not None:
        starts, long_trips = [], []
        for pi, s0, du in sch["days"]["weekday"]:
            p = pats[pi]
            if p["r"] != a:
                continue
            base = pats[p["b"]] if "b" in p else p
            if base["s"][0] == "amtrak-SEA":
                starts.append(s0)
            if base["s"][0] in ("amtrak-SEA", "amtrak-PDX") and base["s"][-1] in ("amtrak-SEA", "amtrak-PDX") and du > 4.5 * 3600:
                long_trips.append((hm(s0), du / 3600))
        check(starts and all(4 * 3600 <= s <= 23 * 3600 + 1800 for s in starts), f"Cascades leave Seattle at {[hm(s) for s in starts]}: wrong time zone?")
        check(not long_trips, f"Seattle-Portland Cascades trips over 4.5 h: {long_trips}")
        notes.append(f"Cascades from Seattle (weekday): {sorted(hm(s) for s in starts)}")

    # every route that runs on a sample day has its own trips, with its own identity
    trips_by_route = defaultdict(Counter)
    for k in ("weekday", "saturday", "sunday"):
        for pi, _, _ in sch["days"][k]:
            trips_by_route[pats[pi]["r"]][k] += 1
    missing = []
    for r in routes:
        i = ri[r["id"]]
        for k in ("weekday", "saturday", "sunday"):
            published = (r["sched"].get(k) or {}).get("trips", 0)
            if published and not trips_by_route[i][k]:
                missing.append((r["id"], k, published))
    check(not missing, f"routes advertise trips the timetable doesn't have under their id: {missing[:8]}")
    j11 = ri.get("jefferson-11")
    if j11 is not None:
        check(trips_by_route[j11]["weekday"] >= 30, f"Jefferson route 11 has {trips_by_route[j11]['weekday']} weekday trips in the timetable (40 advertised)")

    # routes that don't run on a sample day are still on the map and in the planner
    for slug in ("metro-982", "wta-98", "wta-14s"):
        check(slug in ri, f"{slug} (no service on the sample days, trips on other dates) is missing from the catalog")

    check_every_day(sch, routes)

    if "--feeds" in sys.argv:
        check_ends(sch, routes)
        check_days_off(sch, routes)
        compare_with_feeds(sch, routes)
        for key, prefix in (("pt", "pt-"), ("kcm", "metro-")):
            compare_calendar(sch, routes, key, prefix)

    for n in notes:
        print("  " + n)
    if errors:
        print("FAIL:")
        for e in errors:
            print("  - " + e)
        sys.exit(1)
    print("PASS: schedule release checks")


HOLIDAYS = {"0101", "0704", "1225"}  # fixed-date days some agencies don't run (moving ones: see kind_of)


def kind_of(d):
    return "saturday" if d.weekday() == 5 else "sunday" if d.weekday() == 6 else "weekday"


def ymd_date(ymd):
    import datetime as dt
    return dt.date(int(ymd[:4]), int(ymd[4:6]), int(ymd[6:]))


def trips_on(sch, ymd):
    """The trips the page uses for a date: its sample day, or its variant (base day, routes swapped)."""
    if ymd in sch.get("special", {}):
        v = sch["variants"][sch["special"][ymd]]
        drop = set(v["drop"])
        pats = sch["patterns"]
        return [t for t in sch["days"][v["base"]] if pats[t[0]]["r"] not in drop] + [tuple(t) for t in v["add"]]
    return sch["days"][kind_of(ymd_date(ymd))]


def agency_counts(sch, routes, ymd):
    pats = sch["patterns"]
    c = Counter()
    for t in trips_on(sch, ymd):
        c[routes[pats[t[0]]["r"]]["id"].split("-")[0]] += 1
    return c


def moving_holiday(d):
    """Thanksgiving, Memorial Day, Labor Day, Martin Luther King Jr. Day, Presidents' Day: agencies
    may run a reduced or no timetable (Mason and Jefferson Transit run nothing on the last two)."""
    if d.month == 11 and d.weekday() == 3 and 22 <= d.day <= 28:
        return True
    if d.month in (1, 2) and d.weekday() == 0 and 15 <= d.day <= 21:  # third Monday
        return True
    if d.month == 5 and d.weekday() == 0 and d.day >= 25:
        return True
    return d.month == 9 and d.weekday() == 0 and d.day <= 7


def check_every_day(sch, routes):
    """No agency that runs on a sample day has no trips at all on a date of the next two weeks.

    A pick (a new feed that starts on a future date) once left the days before it empty for that
    agency: Pierce Transit's December 13, 2026 feed, built on the 12th. Dates after the end of an
    agency's published timetable (sch["ends"]; check_ends holds it to the feed) have no trips to
    miss: Skagit Transit's stopped on January 3, 2027 with no later one yet. Nor have the dates its
    calendar cancels (sch["off"]; check_days_off): Jefferson Transit on Veterans Day."""
    import datetime as dt
    start = min(ymd_date(v) for v in sch["dates"].values())
    ends, off = sch.get("ends", {}), sch.get("off", {})
    for ag, last in sorted(ends.items()):
        note = f"{ag}: published timetable ends {last}; no trips after it until the agency publishes the next one"
        notes.append(note)
        if last < (start + dt.timedelta(days=14)).strftime("%Y%m%d"):
            print(f"::warning title=Timetable running out::{note}")  # shows on the workflow run's summary
    gone = []
    for i in range(14):
        d = start + dt.timedelta(days=i)
        ymd = d.strftime("%Y%m%d")
        if ymd[4:] in HOLIDAYS or moving_holiday(d):
            continue
        base = agency_counts(sch, routes, sch["dates"][kind_of(d)])
        on = agency_counts(sch, routes, ymd)
        for ag, n in base.items():
            if n >= 20 and not on.get(ag) and not (ag in ends and ymd > ends[ag]):
                if ymd in off.get(ag, ()):
                    notes.append(f"{ag}: no trips on {ymd}, which its own calendar cancels")
                else:
                    gone.append((ymd, ag, n))
    check(not gone, f"agencies with no trips on a date (date, agency, its sample-day trips): {gone[:8]}")
    # The pick itself: the sample Saturday was the outgoing feed's last day, and without the bridge
    # it had none of Pierce's trips. An agency that runs on weekdays and Sundays runs on Saturdays.
    per_kind = {k: agency_counts(sch, routes, v) for k, v in sch["dates"].items()}
    no_sat = sorted(ag for ag, n in per_kind["weekday"].items()
                    if n >= 20 and per_kind["sunday"].get(ag, 0) >= 20 and not per_kind["saturday"].get(ag))
    check(not no_sat, f"agencies running weekdays and Sundays but nothing on the sample Saturday {sch['dates']['saturday']}: {no_sat}")
    pt = {y: agency_counts(sch, routes, y).get("pt", 0) for y in ("20261212", "20261213", "20261214")}
    notes.append("Pierce Transit trips around the December 13 pick: " + ", ".join(f"{y} {n}" for y, n in pt.items()))


def agency_feeds(routes, ag, feeds):
    """(zip path, route ids) for each cached feed, outgoing-pick bridges included, that has routes
    of this agency on the map."""
    import pandas as pd
    sys.path.insert(0, os.path.join(ROOT, "pipeline"))
    from config import FEEDS as SOURCES
    ours = {rt for r in routes if r["id"].split("-")[0] == ag for rt in r.get("rt", [])}
    for f in SOURCES:
        for path in (os.path.join(feeds, f"{f['key']}.zip"), os.path.join(feeds, f"{f['key']}.zip.bridge")):
            if not os.path.exists(path):
                continue
            table = pd.read_csv(zipfile.ZipFile(path).open("routes.txt"), dtype=str, keep_default_na=False)
            agency_ids = table["agency_id"] if "agency_id" in table else [""] * len(table)
            mapped = {rid for a, rid in zip(agency_ids, table.route_id)
                      if f"{f['agency'].get(a, f['default'])}_{rid}" in ours}
            if mapped:
                yield path, mapped


def check_days_off(sch, routes, feeds=FEEDS):
    """A date excused as cancelled by the agency really is: no feed its routes come from has a trip
    on it, and one of them says why (its weekly calendar runs trips that day, and calendar_dates.txt
    takes them all away). Finding the date empty is not enough."""
    for ag, dates in sorted(sch.get("off", {}).items()):
        cals = [(feed_calendar(path, mapped)[0], feed_calendar(path, mapped, exceptions=False)[0])
                for path, mapped in agency_feeds(routes, ag, feeds)]
        running = [y for y in dates if any(on(y) for on, _ in cals)]
        unsaid = [y for y in dates if y not in running and not any(weekly(y) for _, weekly in cals)]
        check(not running, f"{ag}: calendar said to cancel {running[:8]}, but its feed has trips then")
        check(not unsaid, f"{ag}: calendar said to cancel {unsaid[:8]}, but no cached feed shows that")


def check_ends(sch, routes, feeds=FEEDS):
    """An agency excused because its timetable has run out has no trips after that date in any feed
    its routes come from either: a build that lost trips can't excuse itself."""
    import datetime as dt
    for ag, last in sorted(sch.get("ends", {}).items()):
        start, ndays = ymd_date(sch["horizon"][0]), int(sch["horizon"][1])
        after = [y for y in ((start + dt.timedelta(days=i)).strftime("%Y%m%d") for i in range(ndays)) if y > last]
        read, later = False, set()
        for path, mapped in agency_feeds(routes, ag, feeds):
            read = True
            on = feed_calendar(path, mapped)[0]
            later.update(y for y in after if on(y))
        check(read, f"{ag}: timetable said to end {last}, but no cached feed to confirm it")
        check(not later, f"{ag}: timetable said to end {last}, but its feed has trips on {sorted(later)[:8]}")


def feed_calendar(path, mapped, exceptions=True):
    """{ymd: frozenset(trip ids)} reader for one feed zip, limited to route ids on the map.
    exceptions=False reads the weekly calendar alone, without calendar_dates.txt."""
    import pandas as pd
    zf = zipfile.ZipFile(path)
    names = set(zf.namelist())
    trips = pd.read_csv(zf.open("trips.txt"), dtype=str, usecols=["route_id", "service_id", "trip_id"])
    trips = trips[trips.route_id.isin(mapped)]
    cal = pd.read_csv(zf.open("calendar.txt"), dtype=str) if "calendar.txt" in names else None
    cd = pd.read_csv(zf.open("calendar_dates.txt"), dtype=str) if "calendar_dates.txt" in names else None
    by_sid = trips.groupby("service_id").trip_id.apply(frozenset).to_dict()
    wd = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    starts = ([cal.start_date.min()] if cal is not None and len(cal) else []) + \
        ([cd[cd.exception_type == "1"].date.min()] if cd is not None and (cd.exception_type == "1").any() else [])
    lo = min(starts) if starts else "99999999"
    sys.path.insert(0, os.path.join(ROOT, "pipeline"))
    from config import CLOSED  # days the agency says it is closed and its feed doesn't
    closed = CLOSED.get(os.path.basename(path).split(".")[0], ())

    def on(ymd):
        d = ymd_date(ymd)
        sv = set()
        if cal is not None and len(cal):
            sv = set(cal[(cal[wd[d.weekday()]] == "1") & (cal.start_date <= ymd) & (cal.end_date >= ymd)].service_id)
        if exceptions and cd is not None and len(cd):
            x = cd[cd.date == ymd]
            sv |= set(x[x.exception_type == "1"].service_id)
            sv -= set(x[x.exception_type == "2"].service_id)
        if exceptions and ymd in closed:
            sv = set()
        return frozenset(t for s in sv for t in by_sid.get(s, ()))
    return on, lo


def compare_calendar(sch, routes, key, prefix):
    """Every date of the horizon, from the agency's own calendar: a date whose trips differ from its
    sample day's is a special date, and the file has about as many of that agency's trips as the feed."""
    import datetime as dt
    path = os.path.join(FEEDS, f"{key}.zip")
    if not os.path.exists(path):
        notes.append(f"no cached {key} feed: calendar comparison skipped")
        return
    mapped = {rt.split("_", 1)[1] for r in routes if r["id"].startswith(prefix) for rt in r.get("rt", []) if "_" in rt}
    on, first = feed_calendar(path, mapped)
    bridge = os.path.join(FEEDS, f"{key}.zip.bridge")
    on_pre = feed_calendar(bridge, mapped)[0] if os.path.exists(bridge) else None
    trips_for = lambda y: on_pre(y) if (on_pre and y < first) else on(y)  # noqa: E731
    # the dates the build searched for special dates (90 from its own today: the planner's window);
    # a date past it is the next build's to mark
    if sch.get("horizon"):
        start, ndays = ymd_date(sch["horizon"][0]), int(sch["horizon"][1])
    else:  # a file from before the horizon was recorded
        start = ymd_date(min(sch.get("special") or sch["dates"].values()))
        ndays = 90
    unmarked, short = [], []
    sample = {k: trips_for(v) for k, v in sch["dates"].items()}
    for i in range(ndays):
        d = start + dt.timedelta(days=i)
        y = d.strftime("%Y%m%d")
        feed = trips_for(y)
        if not feed:
            continue
        if feed != sample[kind_of(d)] and y not in sch.get("special", {}):
            unmarked.append(y)
        have = agency_counts(sch, routes, y).get(prefix.rstrip("-"), 0)
        if have < 0.9 * len(feed):
            short.append((y, have, len(feed)))
    notes.append(f"{key} calendar: {ndays} dates read from {start:%Y%m%d} ({'with' if on_pre else 'no'} outgoing feed before {first})")
    check(not unmarked, f"{key}: dates whose trips differ from their sample day but aren't special dates: {unmarked[:8]}")
    check(not short, f"{key}: dates with fewer trips in the file than in the feed (date, file, feed): {short[:8]}")


def compare_with_feeds(sch, routes):
    """A sample of trips read from the agency feeds against what the timetable file gives for them."""
    import pandas as pd
    z = os.path.join(FEEDS, "kcm.zip")
    if not os.path.exists(z):
        notes.append("no cached Metro feed: feed comparison skipped")
        return
    zf = zipfile.ZipFile(z)
    trips = pd.read_csv(zf.open("trips.txt"), dtype=str)
    st = pd.read_csv(zf.open("stop_times.txt"), dtype=str, usecols=["trip_id", "stop_id", "departure_time", "stop_sequence", "pickup_type"])
    cal = pd.read_csv(zf.open("calendar.txt"), dtype=str)
    day = sch["dates"]["weekday"]
    wd = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    import datetime as dt
    d = dt.date(int(day[:4]), int(day[4:6]), int(day[6:]))
    on = set(cal[(cal[wd[d.weekday()]] == "1") & (cal.start_date <= day) & (cal.end_date >= day)].service_id)
    rid_slug = {r["rt"][0]: r["id"] for r in routes if r["id"].startswith("metro-")}
    ri = {r["id"]: i for i, r in enumerate(routes)}
    by_start = defaultdict(list)
    pats = sch["patterns"]
    for pi, s0, du in sch["days"]["weekday"]:
        by_start[s0].append((pi, du))
    tr = trips[trips.service_id.isin(on)].sample(n=min(600, len(trips)), random_state=7)
    sec = lambda t: int(t.split(":")[0]) * 3600 + int(t.split(":")[1]) * 60 + int(t.split(":")[2])  # noqa: E731
    bad = tot = matched = 0
    worst = []
    st = st[st.trip_id.isin(set(tr.trip_id))].copy()
    st["seq"] = st.stop_sequence.astype(int)
    st = st.sort_values(["trip_id", "seq"])
    for tid, g in st.groupby("trip_id"):
        g = g[g.departure_time != ""]
        if len(g) < 3:
            continue
        t = [sec(x) for x in g.departure_time]
        ids = ["kcm-" + "".join(c if c.isalnum() else "-" for c in str(s)).strip("-") for s in g.stop_id]
        found = None
        for pi, du in by_start.get(t[0], ()):
            p = pats[pi]
            base = pats[p["b"]] if "b" in p else p
            if abs(du - (t[-1] - t[0])) <= 60 and set(ids) <= set(base["s"]):
                found = (pi, base)
                break
        if not found:
            continue
        matched += 1
        pi, base = found
        p = pats[pi]
        idx = {s: i for i, s in enumerate(base["s"])}
        du = t[-1] - t[0]
        for sid, ts in zip(ids, t):
            pred = t[0] + p["f"][idx[sid]] * du
            tot += 1
            if abs(pred - ts) > 90:
                bad += 1
                worst.append((round(abs(pred - ts)), tid, sid))
    notes.append(f"feed comparison: {matched} Metro trips matched, {tot} stop times compared, {bad} more than 90 s off")
    check(matched >= 100, f"only {matched} of the sampled Metro trips were found in the timetable file")
    check(tot and bad / tot <= 0.02, f"{bad} of {tot} stop times differ from Metro's feed by more than 90 s; worst {sorted(worst, reverse=True)[:3]}")


if __name__ == "__main__":
    main()
