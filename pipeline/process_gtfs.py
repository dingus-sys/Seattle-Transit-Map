"""Turn the agencies' GTFS feeds into the map's route and stop data.

Outputs
  site/data/routes.json   route catalog: names, category, colors, frequency, span,
                          schedule-at-a-glance table, stop sequences
  site/data/stops.json    stops and stations with the routes serving them
  CACHE/route_shapes.json representative geometry per route (input to build_graph.py)
"""
import datetime as dt
import io
import json
import math
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
import zipfile
from collections import Counter, defaultdict
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
from pandas.tseries.holiday import USFederalHolidayCalendar
from shapely.geometry import LineString, box

sys.path.insert(0, os.path.dirname(__file__))
from feed_hash import content_hash  # noqa: E402
from config import CACHE, CLOSED, EVERY_DAY, FEEDS, LIVE_FEEDS, OBA_AGENCIES, RAIL_REGION, REGION, ROUTES_OFF, SHORT_DAYS, SITE  # noqa: E402

FEED_DIR = os.path.join(CACHE, "gtfs", "feeds")
EXT = os.path.join(CACHE, "ext")
DATA = os.path.join(SITE, "data")

# small-town and rural agencies, whose all-day routes can run only every few hours
RURAL_AGENCIES = {"skagit", "island", "clallam", "mason", "jefferson", "wta"}

AGENCY = {
    "1": ("King County Metro", "Metro"),
    "40": ("Sound Transit", "Sound Transit"),
    "23": ("Seattle Streetcar", "Streetcar"),
    "96": ("Seattle Center Monorail", "Monorail"),
    "95": ("Washington State Ferries", "WSF"),
    "29": ("Community Transit", "CT"),
    "97": ("Everett Transit", "Everett"),
    "3": ("Pierce Transit", "PT"),
    "19": ("Intercity Transit", "IT"),
    "20": ("Kitsap Transit", "KT"),
    "51": ("Amtrak", "Amtrak"),
    "6289": ("Solid Ground", "Solid Ground"),
    "skagit": ("Skagit Transit", "Skagit"),
    "island": ("Island Transit", "Island"),
    "clallam": ("Clallam Transit", "Clallam"),
    "mason": ("Mason Transit", "Mason"),
    "jefferson": ("Jefferson Transit", "Jefferson"),
    "wta": ("Whatcom Transportation Authority", "WTA"),
}

# Map categories, in drawing priority order (first = most important).
CATEGORIES = [
    ("link", "Link light rail"),
    ("sounder", "Sounder commuter rail"),
    ("amtrak", "Amtrak Cascades"),
    ("streetcar", "Seattle Streetcar"),
    ("monorail", "Monorail"),
    ("rapidride", "RapidRide"),
    ("swift", "Swift BRT"),
    ("frequent", "Frequent bus"),
    ("local", "All-day bus"),
    ("peak", "Rush-hour & limited bus"),
    ("shuttle", "Link shuttle bus"),
    ("dart", "Dial-a-Ride (DART)"),
    ("watertaxi", "Water Taxi"),
    ("ferry", "Ferry"),
]
CAT_RANK = {c: i for i, (c, _) in enumerate(CATEGORIES)}

NAME_FIX = {
    ("Seattle", "rail"): "King Street Station",
    ("Seattle", "ferry"): "Colman Dock ferry terminal",
    ("Pier 50 Seattle Ferry Dock", "ferry"): "Pier 50 passenger ferries",
    ("West Seattle Water Taxi & Colman Dock", "ferry"): "Pier 50 passenger ferries",
    ("Vashon Island Water Taxi & Colman Dock", "ferry"): "Pier 50 passenger ferries",
    ("Water Taxi Route & Harbor Ave SW", "ferry"): "Seacrest Park water taxi dock",
    ("Vashon Passenger Ferry & Vashon Ferry Dock", "ferry"): "Vashon passenger ferry dock",
    ("Vashon Island", "ferry"): "Vashon Island ferry terminal",
    ("Fauntleroy", "ferry"): "Fauntleroy ferry terminal",
    ("Westlake Center", "rail"): "Westlake Center (Monorail)",
    ("Seattle Center", "rail"): "Seattle Center (Monorail)",
    ("Westlake Hub", "rail"): "Westlake Hub (Streetcar)",
}

def is_holiday(day):
    return len(USFederalHolidayCalendar().holidays(pd.Timestamp(day), pd.Timestamp(day))) > 0


MAP_TZ = "America/Los_Angeles"


def service_today():
    """The date the build is for: Seattle's date (a GitHub runner's clock is UTC, so a run
    started after 4 PM Pacific took tomorrow for today), or TRANSIT_TODAY=YYYYMMDD, which makes
    a rebuild (and the tests) give the same answer whatever day it runs on."""
    v = os.environ.get("TRANSIT_TODAY")
    if v:
        return dt.datetime.strptime(v, "%Y%m%d").date()
    return dt.datetime.now(ZoneInfo(MAP_TZ)).date()


def sample_days(today=None):
    """Next Wednesday, Saturday and Sunday (today counts) that aren't a federal holiday, used as
    typical service days. Holiday timetables drop weekday-only routes (Kitsap's commuter and school
    runs, Metro's peak-only routes), so a holiday sample day would take them off the map: on
    Veterans Day 2026 that dropped 47 Kitsap and 6 Metro routes."""
    today = today or service_today()

    def nxt(wd):
        d = today + dt.timedelta(days=(wd - today.weekday()) % 7)
        while is_holiday(d):
            d += dt.timedelta(days=7)
        return d.strftime("%Y%m%d")

    return {"weekday": nxt(2), "saturday": nxt(5), "sunday": nxt(6)}


# TRANSIT_SAMPLE_DAYS=weekday,saturday,sunday (YYYYMMDD) rebuilds with a previous build's sample
# days, so a timetable-only change doesn't also shift which routes are on the map
DAYS = (dict(zip(("weekday", "saturday", "sunday"), os.environ["TRANSIT_SAMPLE_DAYS"].split(",")))
        if os.environ.get("TRANSIT_SAMPLE_DAYS") else sample_days())
PERIODS = [  # (key, label, start hour, end hour)
    ("am", "Morning rush", 6, 9),
    ("mid", "Midday", 9, 15),
    ("pm", "Afternoon rush", 15, 18),
    ("eve", "Evening", 18, 22),
    ("late", "Late night", 22, 26),
]


def respelled(url, day):
    """The same address written another way for each day: some letters of the file name percent-encoded."""
    head, name = url.rsplit("/", 1)
    bits, out = day.toordinal(), ""
    for ch in name:
        if ch.isalpha():
            out += f"%{ord(ch):02X}" if bits & 1 else ch
            bits >>= 1
        else:
            out += ch
    return f"{head}/{out}"


def download(url, today=None):
    """A feed's bytes. One that comes from a download cache's old copy is asked for again under another spelling
    of its address, which the cache doesn't know: Clallam's host lets caches keep a file for a year and drops
    any ?query, so GitHub was still given its September timetable on Dec 23, two weeks after a new one."""
    def get(u):
        req = urllib.request.Request(u, headers={"User-Agent": "puget-sound-transit-map build"})
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.read(), r.headers.get("Age") or ""
    data, age = get(url)
    if age.isdigit() and int(age) > 86400 and "?" not in url:
        try:
            fresh = get(respelled(url, today or service_today()))[0]
            zipfile.ZipFile(io.BytesIO(fresh))
            return fresh
        except Exception as e:
            print(f"  ! {url}: kept a copy {int(age) // 86400} days old ({type(e).__name__})")
    return data


def fetch(url, dest):
    last_err = None
    for attempt in range(3):
        try:
            data = download(url)
            zipfile.ZipFile(io.BytesIO(data))  # must be a valid zip
            with open(dest, "wb") as f:
                f.write(data)
            return
        except urllib.error.HTTPError as e:
            last_err = e
            if e.code in (404, 410):
                raise
        except Exception as e:
            last_err = e
        if attempt < 2:
            time.sleep(1.5 * (attempt + 1))
    raise last_err


# a gap this long between two consecutive stops is a feed error, not a timetable: no vehicle on
# this map takes more than eight hours between two stops
MAX_SEGMENT_SEC = 8 * 3600


def tz_shift_sec(feed_tz, when=None):
    """Seconds to add to a feed's service-day times (kept in the agency's own time zone, as GTFS
    requires) to read them as Seattle wall-clock times. Amtrak publishes America/New_York, so its
    Cascades trains leave three hours "late" until this is applied. Both zones change clocks on the
    same dates, so one offset serves every day of the year."""
    if not feed_tz or feed_tz == MAP_TZ:
        return 0
    when = when or dt.datetime.combine(service_today(), dt.time(12))
    off = lambda z: ZoneInfo(z).utcoffset(when.replace(tzinfo=None)).total_seconds()  # noqa: E731
    return int(off(MAP_TZ) - off(feed_tz))


def parse_times(col):
    """'7:52:00' -> 28320.0 (NaN when blank). Vectorised over a string column."""
    parts = col.str.extract(r"^\s*(\d+):(\d+):(\d+)\s*$").astype(float)
    return parts[0] * 3600 + parts[1] * 60 + parts[2]


SLIP_CANDIDATES = (86400, 82800, 90000)  # a day, or a day less/more an hour (a clock-change slip)


def repair_time_jumps(st):
    """Fix a one-day slip inside one trip. Amtrak's feed (November 2026) has Seattle-Portland trips
    that run Kelso 14:15 then Vancouver 37:54, and Portland-Seattle trips Portland 9:45 then
    Vancouver 33:01: from there on every time is 23 hours too late (the agency publishes 14:54 and
    10:01). A time that long after the last one is not a timetable, it is a day added by mistake.
    Taking a day (or a day less an hour) off that stop and the ones after it restores the 39-minute
    leg. Trips that really cross midnight don't have a gap this long between two stops and are left
    alone. A gap that no slip explains is left as it is and counted here.
    Expects columns trip_id, stop_sequence, arr, dep (seconds); returns the table sorted by trip."""
    fixed, unexplained = 0, 0
    st = st.sort_values(["trip_id", "stop_sequence"], kind="stable").reset_index(drop=True)
    t = st.dep.where(st.dep.notna(), st.arr)
    last = t.groupby(st.trip_id, sort=False).ffill().shift(1)
    same = (st.trip_id.shift(1) == st.trip_id)
    bad = set(st.trip_id[same & ((t - last) > MAX_SEGMENT_SEC)])
    if not bad:
        return st
    arr, dep = st.arr.to_numpy(copy=True), st.dep.to_numpy(copy=True)
    for _, g in st[st.trip_id.isin(bad)].groupby("trip_id", sort=False):
        prev = None
        for k in g.index:
            a, d = arr[k], dep[k]
            tt = d if not np.isnan(d) else a
            c = 0
            if prev is not None and not np.isnan(tt):
                # each stop takes the slip (none, a day, a day less or plus an hour) that leaves the
                # shortest sensible leg: the feed's own slips are not all the same size (Kelso 14:15,
                # Vancouver 37:54 = +23 h, Portland 39:20 = +24 h)
                fits = [(tt - s_ - prev, s_) for s_ in (0,) + SLIP_CANDIDATES if 0 <= tt - s_ - prev <= MAX_SEGMENT_SEC]
                if fits:
                    c = min(fits)[1]
                    fixed += c != 0
                else:
                    unexplained += 1
            arr[k], dep[k] = a - c, d - c
            if not np.isnan(tt):
                prev = tt - c
    st["arr"], st["dep"] = arr, dep
    print(f"  time repair: {fixed} day-slips removed, {unexplained} implausible gaps left")
    return st


def safe_id(key, raw):
    """Feed-prefixed id using only letters, digits and hyphens (safe in links)."""
    return f"{key}-" + re.sub(r"[^A-Za-z0-9]+", "-", str(raw)).strip("-")


REQUIRED_FEEDS = {"kcm", "st", "ct", "pt", "wsf"}


def _read_feed_zip(z, f, id_tag=None, min_date=None, max_date=None):
    key = f["key"]
    tag = id_tag or key
    names = set(z.namelist())

    def rd(name, **kw):
        if name not in names:
            return None
        return pd.read_csv(z.open(name), dtype=str, keep_default_na=False, encoding="utf-8-sig", **kw)

    p = lambda col: (lambda v: f"{tag}|{v}") if col else None  # noqa: E731
    pr = lambda v: f"{key}|{v}"  # noqa: E731
    routes = rd("routes.txt")
    if routes is None or not len(routes):
        return None
    if "agency_id" not in routes:
        routes["agency_id"] = ""
    for col in ["route_short_name", "route_long_name", "route_desc", "route_url", "route_color", "route_text_color"]:
        if col not in routes:
            routes[col] = ""
    if f.get("only"):
        routes = routes[routes.route_long_name.str.contains(f["only"], case=False)]
    for col in ["route_long_name", "route_desc"]:
        routes[col] = routes[col].map(tidy_route_name)
    routes["route_short_name"] = routes.route_short_name.map(tidy_route_name)
    ag = rd("agency.txt")
    feed_tz = MAP_TZ
    # the agency most of these routes belong to: Amtrak's feed lists a charter operator first, and the
    # map's list of sources read "Temporary Amtrak Chartered Vehicle"
    own = routes.agency_id.mode().iloc[0] if len(routes) else ""
    if ag is not None and "agency_timezone" in ag and len(ag):
        mine = ag[ag.agency_id.isin(set(routes.agency_id))] if "agency_id" in ag and routes.agency_id.ne("").any() else ag
        feed_tz = (mine if len(mine) else ag).agency_timezone.mode().iloc[0] or MAP_TZ
    routes["agency_id"] = routes.agency_id.map(lambda a: f["agency"].get(a, f["default"]) if a else f["default"])
    routes["raw_route_id"] = routes.route_id
    routes["route_id"] = routes.route_id.map(pr)
    trips = rd("trips.txt")
    for col in ["direction_id", "shape_id", "trip_headsign", "block_id"]:
        if col not in trips:
            trips[col] = ""
    trips = trips[["route_id", "trip_id", "service_id", "direction_id", "shape_id", "trip_headsign", "block_id"]].copy()
    trips["route_id"] = trips["route_id"].map(pr)
    for col in ["trip_id", "service_id", "shape_id"]:
        trips[col] = trips[col].map(p(1))
    trips["block_id"] = trips.block_id.map(lambda v: f"{tag}|{v}" if v else "")
    trips = trips[trips.route_id.isin(set(routes.route_id))].copy()
    cal = rd("calendar.txt")
    cal_dates = rd("calendar_dates.txt")
    if cal is not None:
        cal["service_id"] = cal.service_id.map(p(1))
    if cal_dates is not None:
        cal_dates["service_id"] = cal_dates.service_id.map(p(1))
    cal_dates = cancel_closed_days(cal, cal_dates, CLOSED.get(key, ()))
    if max_date is not None:
        if cal is not None and len(cal):
            cal["end_date"] = cal["end_date"].where(cal["end_date"] <= max_date, max_date)
            cal = cal[cal["start_date"] <= cal["end_date"]].copy()
        if cal_dates is not None and len(cal_dates):
            cal_dates = cal_dates[cal_dates["date"] <= max_date].copy()
        d0 = dt.datetime.strptime(min_date, "%Y%m%d").date()
        d1 = dt.datetime.strptime(max_date, "%Y%m%d").date()
        keep_svcs = set()
        for off in range(max(0, (d1 - d0).days + 1)):
            keep_svcs |= active_services(cal, cal_dates, (d0 + dt.timedelta(days=off)).strftime("%Y%m%d"))
        trips = trips[trips.service_id.isin(keep_svcs)].copy()
        if not len(trips):
            return None
        routes = routes[routes.route_id.isin(set(trips.route_id))].copy()
    stops = rd("stops.txt")
    stops["stop_name"] = stops.stop_name.map(tidy_name)
    for col in ["stop_code", "parent_station", "location_type"]:
        if col not in stops:
            stops[col] = ""
    stops["stop_id"] = stops.stop_id.map(lambda v: safe_id(key, v))
    stops["parent_station"] = stops.parent_station.map(lambda v: safe_id(key, v) if v else "")
    st_cols = ["trip_id", "stop_id", "arrival_time", "departure_time", "stop_sequence", "pickup_type", "drop_off_type", "timepoint"]
    have = set(pd.read_csv(z.open("stop_times.txt"), nrows=0, encoding="utf-8-sig").columns)
    st = pd.read_csv(z.open("stop_times.txt"), usecols=[c for c in st_cols if c in have],
                     dtype={"trip_id": str, "stop_id": str, "arrival_time": str, "departure_time": str,
                            "stop_sequence": int, "pickup_type": str, "drop_off_type": str, "timepoint": str},
                     keep_default_na=False, encoding="utf-8-sig")
    for col in ("pickup_type", "drop_off_type", "timepoint"):
        if col not in st:
            st[col] = ""
    st["trip_id"] = st.trip_id.map(p(1))
    st = st[st.trip_id.isin(set(trips.trip_id))].copy()
    st["stop_id"] = st.stop_id.map(lambda v: safe_id(key, v))
    if "arrival_time" not in st:
        st["arrival_time"] = ""
    shift = tz_shift_sec(feed_tz)
    st["dep"] = parse_times(st.departure_time.where(st.departure_time != "", st.arrival_time))
    st["arr"] = parse_times(st.arrival_time.where(st.arrival_time != "", st.departure_time))
    st = st.drop(columns=["departure_time", "arrival_time"])
    if shift:
        st["dep"] += shift
        st["arr"] += shift
        if id_tag is None:
            print(f"  {key}: times shifted {shift / 3600:+.0f} h to Seattle time")
    st = repair_time_jumps(st)
    for ymd, off in ROUTES_OFF.get(key, {}).items():
        trips, cal, cal_dates = cancel_routes(trips, cal, cal_dates, ymd, {pr(r) for r in off})
    for ymd, hours in SHORT_DAYS.get(key, {}).items():
        hours = (*hours[:2], *({pr(r): x for r, x in own.items()} for own in hours[2:]))
        trips, st, cal_dates = shorten_day(trips, st, cal, cal_dates, ymd, hours)
    transfers = None
    tx = rd("transfers.txt")
    if tx is not None and "min_transfer_time" in tx:
        tx = tx[tx.min_transfer_time.str.strip() != ""].copy()
        for c in ("from_stop_id", "to_stop_id"):
            if c not in tx:
                tx[c] = ""
        for c in ("from_route_id", "to_route_id"):
            tx[c] = tx[c].map(pr) if c in tx else ""
        tx["from_stop_id"] = tx.from_stop_id.map(lambda v: safe_id(key, v) if v else "")
        tx["to_stop_id"] = tx.to_stop_id.map(lambda v: safe_id(key, v) if v else "")
        tx["sec"] = tx.min_transfer_time.astype(float).astype(int)
        transfers = tx[["from_stop_id", "to_stop_id", "from_route_id", "to_route_id", "sec"]]
    shapes = None
    if "shapes.txt" in names:
        shp = pd.read_csv(z.open("shapes.txt"), usecols=["shape_id", "shape_pt_sequence", "shape_pt_lat", "shape_pt_lon"],
                          dtype={"shape_id": str, "shape_pt_sequence": int, "shape_pt_lat": float, "shape_pt_lon": float},
                          encoding="utf-8-sig")
        shp["shape_id"] = shp.shape_id.map(p(1))
        if max_date is not None:
            shp = shp[shp.shape_id.isin(set(trips.shape_id))].copy()
        shapes = shp
    fi = rd("feed_info.txt")
    name = key
    if ag is not None and len(ag):
        mine = ag[ag.agency_id == own] if "agency_id" in ag else ag
        name = (mine if len(mine) else ag).agency_name.iloc[0]
    ver = (fi.feed_version.iloc[0] if fi is not None and "feed_version" in fi and len(fi) else "")
    return {
        "routes": routes, "trips": trips, "cal": cal, "cal_dates": cal_dates,
        "stops": stops, "st": st, "transfers": transfers, "shapes": shapes,
        "agency_name": name, "version": ver,
    }


def _feed_window(tbl, today=None):
    cal, cal_dates = tbl["cal"], tbl["cal_dates"]
    used = set(tbl["trips"].service_id)
    starts = []
    if cal is not None and len(cal):
        c_used = cal[cal.service_id.isin(used) & (cal.start_date <= cal.end_date)]
        if len(c_used):
            starts.append(c_used.start_date.min())
    if cal_dates is not None and len(cal_dates):
        cd_used = cal_dates[cal_dates.service_id.isin(used) & (cal_dates.exception_type == "1")]
        if len(cd_used):
            starts.append(cd_used.date.min())
    cal_min = min(starts) if starts else None
    today = today or service_today()
    first_active = None
    for off in range(60):
        ymd = (today + dt.timedelta(days=off)).strftime("%Y%m%d")
        if active_services(cal, cal_dates, ymd) & used:
            first_active = ymd
            break
    return cal_min, first_active


def bridge_cutoff(cal_min, first_active, today):
    """Last date to take from the feed that runs now, when a newly published feed starts in the
    future (a pick change: Pierce Transit's December 2026 feed starts Sunday the 13th, the one
    before it ends Saturday the 12th). None when the feed already runs today.
    Dates are YYYYMMDD; `today` is a date."""
    today_ymd = today.strftime("%Y%m%d")
    if not (first_active is None or (first_active > today_ymd and (cal_min is None or cal_min > today_ymd))):
        return None
    cutoff = ((dt.datetime.strptime(first_active, "%Y%m%d").date() - dt.timedelta(days=1)).strftime("%Y%m%d")
              if first_active else (today + dt.timedelta(days=60)).strftime("%Y%m%d"))
    return cutoff if cutoff >= today_ymd else None


ENDED_WINDOW_DAYS = 28  # an ended feed's routes and stops are those that ran in its last four weeks


def ended_feeds(routes, trips, cal, cal_dates, today):
    """The feeds whose published calendars are over: nothing runs today or later, and no newer
    timetable has replaced them (Skagit Transit's stopped on January 3, 2027). Their routes stay
    on the map, drawn and filed from their last weeks, with no departures.

    {feed key: {"last": ymd of the last date with service,
                "days": {"weekday"/"saturday"/"sunday": services of the last such day},
                "weekdays": the services of each of its last weekdays,
                "window": services of the last ENDED_WINDOW_DAYS days}}

    A feed read from its fallback mirror is left out: a stale copy standing in for a download that
    failed must still fail the build, not pass for an ended timetable."""
    feed_of = lambda col: col.str.split("|").str[0]  # noqa: E731
    mirrored = set(feed_of(routes[routes.mirror.fillna(False).astype(bool)].route_id)) if "mirror" in routes else set()
    out = {}
    for key, tr in trips.groupby(feed_of(trips.route_id)):
        sids = set(tr.service_id)
        c = cal[cal.service_id.isin(sids)] if cal is not None and len(cal) else None
        cd = cal_dates[cal_dates.service_id.isin(sids)] if cal_dates is not None and len(cal_dates) else None
        ends = [c.end_date.max()] if c is not None and len(c) else []
        if cd is not None and (cd.exception_type == "1").any():
            ends.append(cd[cd.exception_type == "1"].date.max())
        if key in mirrored or not ends:
            continue
        on = lambda d: active_services(c, cd, d.strftime("%Y%m%d")) & sids  # noqa: E731, B023
        final = dt.datetime.strptime(max(ends), "%Y%m%d").date()
        if any(on(today + dt.timedelta(days=i)) for i in range((final - today).days + 1)):
            continue
        back = min(final, today - dt.timedelta(days=1))
        last = next((d for d in (back - dt.timedelta(days=i) for i in range(366)) if on(d)), None)
        if last is None:
            continue
        recent = [last - dt.timedelta(days=i) for i in range(ENDED_WINDOW_DAYS)]  # newest first
        days = {}
        for kind in ("weekday", "saturday", "sunday"):
            ran = [d for d in recent if day_type(d) == kind and on(d) and not is_holiday(d)]
            wednesdays = [d for d in ran if d.weekday() == 2]  # a weekday is a Wednesday, as in sample_days
            days[kind] = on((wednesdays or ran)[0]) if ran else set()
        weekdays = [on(d) for d in recent if day_type(d) == "weekday" and on(d) and not is_holiday(d)]
        out[key] = {"last": last.strftime("%Y%m%d"), "days": days, "weekdays": weekdays,
                    "window": set().union(*(on(d) for d in recent))}
    return out


def ended_agencies(routes):
    """{agency: last date} for the agencies whose every route has an ended timetable: there is no
    date in the horizon for timetable_ends to find them by."""
    by_agency = defaultdict(list)
    for r in routes:
        by_agency[r["id"].split("-")[0]].append(r.get("ends"))
    return {agency: max(last) for agency, last in by_agency.items() if all(last)}


# Slips in the agencies' own names: doubled and trailing spaces, "Sr 520", "Se 4th Ave", and misspelled
# places in Metro's route descriptions
NAME_SLIPS = [(re.compile(r"\bSr(?= \d)"), "SR"), (re.compile(r"\b(Ne|Nw|Se|Sw)\b"), lambda m: m[0].upper()),
              (re.compile(r"\bNorthgte\b"), "Northgate"), (re.compile(r"\bKirkand\b"), "Kirkland"),
              (re.compile(r"\bVillge\b"), "Village")]
# Routes only (a notice that cancels a trip names its stop the agency's way, and is matched by that name):
# run-together names, and separators with a space missing ("Fairhaven&Downtown", "Stanwood/ Camano
# Island", "Fremont -Seattle Center"). "P&R" and "Airport/Cordata" are right as they are.
ROUTE_SLIPS = [(re.compile(r"\bKingMountain\b"), "King Mountain"), (re.compile(r"\bLummiNation\b"), "Lummi Nation"),
               (re.compile(r"\bNaswi\b( Am\b| Pm\b)?"), lambda m: m[0].upper()),  # Naval Air Station Whidbey Island
               (re.compile(r"(?<=\w\w)&(?=[A-Z]\w)"), " & "), (re.compile(r"(?<=\w\w)/ (?=[A-Z])"), " / "),
               (re.compile(r"(?<=\w) -(?=[A-Z]\w)"), " - ")]
# hyphens that belong to a name, not between two places of a route
HYPHENATED = re.compile(r"\b(Tri-Area|Sedro-Woolley|Sea-Tac|Lacey-Olympia)\b")


def tidy_name(name, slips=NAME_SLIPS):
    name = re.sub(r"\s+", " ", name).strip()
    for wrong, right in slips:
        name = wrong.sub(right, name)
    return name


def tidy_route_name(name):
    """A route's name: also puts spaces around the hyphens of a list of three or more places
    ("Univ Dist-Montlake-Capitol Hill"), as nearly every other route has them. A single hyphen stays:
    it can be part of a name."""
    name = tidy_name(name, NAME_SLIPS + ROUTE_SLIPS)
    joint = re.compile(r"(?<=[\w.)])-(?=[A-Z])")
    kept = HYPHENATED.sub(lambda m: m[0].replace("-", "\0"), name)
    if " - " not in name and len(joint.findall(kept)) >= 2:
        kept = joint.sub(" - ", kept)
    return kept.replace("\0", "-")


# A new feed with less than this share of the trips of the last good copy (busiest day of each) is taken
# for a broken export, not a service cut; the copy is kept only while its own calendar still has trips.
FEW_TRIPS = 0.5


# a much smaller feed is believed once the agency has offered the very same one for this many days, or
# the mirror shows the same cut (two peaks within SAME_CUT of each other)
CUT_DAYS = 3
SAME_CUT = 0.1


def _last_day(tbl):
    """The last date a feed's calendar names, or None."""
    cal, cd = tbl["cal"], tbl["cal_dates"]
    ends = list(cal.end_date) if cal is not None and len(cal) else []
    if cd is not None and len(cd):
        ends += list(cd[cd.exception_type == "1"].date)
    return dt.datetime.strptime(max(ends), "%Y%m%d").date() if ends else None


def _busiest_day(tbl, today, until=None):
    """The most trips with stop times on any date of the next 60; past those, of the first date in the
    next year with any. 0: nothing runs from today on. until: look no further than this date."""
    trips = tbl["trips"]
    per_service = trips[trips.trip_id.isin(set(tbl["st"].trip_id))].service_id.value_counts().to_dict()
    best = 0
    for off in range(367):
        if (off >= 60 and best) or (until and today + dt.timedelta(days=off) > until):
            break
        on = active_services(tbl["cal"], tbl["cal_dates"], (today + dt.timedelta(days=off)).strftime("%Y%m%d"))
        best = max(best, sum(per_service.get(s, 0) for s in on))
    return best


def check_feed(path, f, today, kept=None):
    """Read one feed zip and say what is wrong with it: {"tbl", "problem", "peak"}. tbl is None when the
    file can't be used at all; with a tbl, a problem (no service left, far fewer trips than the `kept`
    copy has on the dates this one covers: "cut") means another copy is preferred."""
    bad = lambda why: {"tbl": None, "problem": why, "peak": 0, "cut": False}  # noqa: E731
    try:
        with zipfile.ZipFile(path) as z:
            missing = {"routes.txt", "trips.txt", "stops.txt", "stop_times.txt"} - set(z.namelist())
            if missing:
                return bad(f"has no {', '.join(sorted(missing))}")
            tbl = _read_feed_zip(z, f)
        if tbl is None or not len(tbl["routes"]):
            return bad("has no routes")
        for name, key in (("trips.txt", "trips"), ("stops.txt", "stops"), ("stop_times.txt", "st")):
            if not len(tbl[key]):
                return bad(f"has nothing usable in {name}")
        if all(tbl[k] is None or not len(tbl[k]) for k in ("cal", "cal_dates")):
            return bad("has no calendar")
        unknown = 1 - tbl["st"].stop_id.isin(set(tbl["stops"].stop_id)).mean()
        if unknown > 0.01:
            return bad(f"has stop times at stops missing from stops.txt ({unknown:.0%})")
        peak = _busiest_day(tbl, today)
        # a calendar that merely ends sooner is no cut: compare the two only up to where this one ends
        floor = FEW_TRIPS * _busiest_day(kept, today, _last_day(tbl)) if kept else 0
    except Exception as e:
        return bad(f"can't be read ({type(e).__name__})")
    problem, cut = None, False
    if not peak:
        problem = "has no service from today on"
    elif peak < floor:
        cut = True
        problem = f"has far fewer trips than the last good copy ({peak} on its busiest day)"
    return {"tbl": tbl, "problem": problem, "peak": peak, "cut": cut}


def last_good_path(key):
    """Where this feed's last good copy is kept between builds: $TRANSIT_LAST_GOOD/<key>.zip, or None."""
    folder = os.environ.get("TRANSIT_LAST_GOOD")
    return os.path.join(folder, f"{key}.zip") if folder else None


def choose_feed(f, path, today, fresh, seen=None):
    """The copy of a feed to build from, put at `path` (where the release checks read it): the agency's
    own download, else its mirror, the last good copy, or the previous download. The first with nothing
    wrong wins; failing that, the first that can be read (an ended timetable: see ended_feeds).
    Returns (check_feed's answer plus "source"), or None when no copy can be read. seen: what the last
    build noted about this feed; an own copy refused as a cut comes back under "refused" to be noted."""
    key, good = f["key"], last_good_path(f["key"])
    kept = check_feed(good, f, today) if good and os.path.exists(good) else None
    kept = kept and kept["tbl"]

    def download_to(url, dest, whose):
        try:
            fetch(url, dest)
            return dest
        except Exception as e:
            print(f"  ! {key}: the {whose} download failed ({type(e).__name__})")

    def copies():
        got = None
        if fresh or not os.path.exists(path):
            got = download_to(f["url"], path + ".own", "own")
        yield "own", got or (path if os.path.exists(path) else None)
        if f.get("fallback"):
            yield "mirror", download_to(f["fallback"], path + ".mirror", "mirror")
        yield "last-good", good
        yield "prev", path + ".prev"

    best = refused = None
    for source, src in copies():
        if not src or not os.path.exists(src):
            continue
        got = dict(check_feed(src, f, today, kept), source=source, path=src)
        if source == "own" and got["cut"]:
            digest, old = content_hash(src), (seen or {}).get("cut") or {}
            since = old["since"] if old.get("hash") == digest else today.isoformat()
            if (today - dt.date.fromisoformat(since)).days >= CUT_DAYS:
                print(f"::notice title=Service cut::{key}: the same smaller feed since {since}; taking it")
                got["problem"] = None
            else:
                refused = (got, {"hash": digest, "since": since})
        elif source == "mirror" and refused and got["cut"] and abs(got["peak"] - refused[0]["peak"]) <= SAME_CUT * refused[0]["peak"]:
            print(f"::notice title=Service cut::{key}: the mirror shows the same cut; taking the agency's feed")
            best = dict(refused[0], problem=None)
            break
        if got["problem"]:
            print(f"::warning title=Bad feed::{key}: the {source} copy {got['problem']}")
        if got["tbl"] is not None and (best is None or not got["problem"]):
            best = got
            if not got["problem"]:
                break
    if best and best["path"] != path:
        if best["source"] == "last-good":
            shutil.copyfile(best["path"], path)
        else:
            os.replace(best["path"], path)
    for extra in (path + ".own", path + ".mirror"):
        if os.path.exists(extra):
            os.remove(extra)
    if best and best["source"] in ("last-good", "prev"):
        print(f"::warning title=Stale feed::{key}: built from the {best['source']} timetable, not a new download")
    if best and refused and best["source"] != "own":
        best["refused"] = refused[1]
    return best


def load_feeds(feeds=None, today=None):
    """Read every feed in config.FEEDS into combined tables with feed-prefixed ids."""
    os.makedirs(FEED_DIR, exist_ok=True)
    parts = defaultdict(list)
    versions = {}
    today = today or service_today()
    today_ymd = today.strftime("%Y%m%d")
    fresh = bool(os.environ.get("FRESH_FEEDS"))
    # what this build took, for the daily check (tools/feeds_changed.py) and the refresh's report. Only the pass
    # that downloads writes it and the stored copies: a later read of the cache can't tell whose file is there
    record_path, noted = os.environ.get("TRANSIT_FEEDS_RECORD"), {}
    try:
        with open(record_path or "") as fh:
            before = json.load(fh)
    except (OSError, ValueError):
        before = {}
    for f in (FEEDS if feeds is None else feeds):
        key = f["key"]
        path = os.path.join(FEED_DIR, f"{key}.zip")
        prev_path = path + ".prev"
        if fresh and os.path.exists(path) and not os.path.exists(prev_path):
            os.replace(path, prev_path)
        got = choose_feed(f, path, today, fresh, before.get(key))
        # an outage must not pass for an ended timetable: a required agency's stored copy that has run out
        if got and key in REQUIRED_FEEDS and got["source"] in ("last-good", "prev") and not got["peak"]:
            raise RuntimeError(f"Required agency feed '{key}': only a stored copy that has run out: aborting.")
        if got is None:
            if key in REQUIRED_FEEDS:
                raise RuntimeError(f"Required agency feed '{key}' has no usable copy: aborting to protect dataset integrity.")
            print(f"::warning title=Agency missing::{key}: no usable feed and no good copy; it is left off this build")
            noted[key] = {"stand_in": "missing"}
            continue
        tbl, source = got["tbl"], got["source"]
        noted[key] = {"own": content_hash(path)} if source == "own" else {}
        if source in ("last-good", "prev"):
            noted[key]["stand_in"] = source
        if "refused" in got:
            noted[key]["cut"] = got["refused"]
        used_fallback, stale = source == "mirror", source == "prev"
        tbl["routes"]["mirror"] = used_fallback or stale  # a stand-in for the agency's own feed: see ended_feeds
        cal_min, first_active = _feed_window(tbl, today)
        # If a newly published feed starts in the future (pick change), bridge pre-pick active
        # service from the fallback or prior cached zip so today's routes stay live and routable.
        cutoff = bridge_cutoff(cal_min, first_active, today)
        if cutoff is not None:
            bridge = None
            bridge_src = None
            candidates = []
            if not used_fallback and f.get("fallback"):
                bpath = path + ".bridge"
                try:
                    fetch(f["fallback"], bpath)
                    candidates.append(("fallback", bpath))
                except Exception as e:
                    print(f"  ! {key}: bridge fallback failed ({type(e).__name__})")
            if os.path.exists(prev_path):
                candidates.append(("prev-cache", prev_path))
            good = last_good_path(key)
            if source != "last-good" and good and os.path.exists(good):
                candidates.append(("last-good", good))
            for label, bpath in candidates:
                try:
                    zb = zipfile.ZipFile(bpath)
                    bridge = _read_feed_zip(zb, f, id_tag=f"{key}~pre", min_date=today_ymd, max_date=cutoff)
                    if bridge is not None:
                        bridge_src = label
                        break
                except Exception as e:
                    print(f"  ! {key}: bridge {label} failed ({type(e).__name__})")
            if bridge is not None:
                tbl["routes"] = pd.concat([tbl["routes"], bridge["routes"]], ignore_index=True).drop_duplicates("route_id", keep="first")
                tbl["stops"] = pd.concat([tbl["stops"], bridge["stops"]], ignore_index=True).drop_duplicates("stop_id", keep="first")
                for k in ("trips", "cal", "cal_dates", "st", "transfers", "shapes"):
                    items = [x for x in (tbl[k], bridge[k]) if x is not None and len(x)]
                    tbl[k] = pd.concat(items, ignore_index=True) if items else None
                print(f"  {key}: bridged pre-pick active service ({today_ymd}..{cutoff}) from {bridge_src}")
        if os.path.exists(prev_path):
            os.remove(prev_path)
        # a timetable that starts later leaves the stored copy alone: it may be what bridges the days before
        good = last_good_path(key)
        if fresh and good and source == "own" and not got["problem"] and cutoff is None:
            os.makedirs(os.path.dirname(good), exist_ok=True)
            shutil.copyfile(path, good + ".new")
            os.replace(good + ".new", good)
        for k in ("routes", "trips", "cal", "cal_dates", "stops", "st", "transfers", "shapes"):
            if tbl[k] is not None and len(tbl[k]):
                parts[k].append(tbl[k])
        versions[tbl["agency_name"]] = tbl["version"]
        print(f"  {key}: {len(tbl['routes'])} routes, {len(tbl['trips'])} trips")
    if fresh and record_path:
        with open(record_path, "w") as fh:
            json.dump(noted, fh, sort_keys=True, separators=(",", ":"))
    out = {k: pd.concat(v, ignore_index=True) for k, v in parts.items()}
    return out, versions


def to_sec(t):
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def fmt_time(sec):
    h, m = divmod(sec // 60, 60)
    h24 = h % 24
    ap = "AM" if h24 < 12 else "PM"
    h12 = h24 % 12 or 12
    return f"{h12}:{m:02d} {ap}"


def active_services(cal, cal_dates, ymd):
    d = dt.date(int(ymd[:4]), int(ymd[4:6]), int(ymd[6:]))
    wd = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"][d.weekday()]
    on = set(cal[(cal[wd] == "1") & (cal.start_date <= ymd) & (cal.end_date >= ymd)].service_id) if cal is not None and len(cal) else set()
    if cal_dates is not None and len(cal_dates):
        cd = cal_dates[cal_dates.date == ymd]
        on |= set(cd[cd.exception_type == "1"].service_id)
        on -= set(cd[cd.exception_type == "2"].service_id)
    return on


def renamed_ids(ours, theirs):
    """({route id: live route id}, {stop id: live stop id}) where OneBusAway's copy of a feed names a route or
    stop differently from the agency's own. Each argument is that feed's (routes, stops) tables. A route is
    the same by its number, a stop by the number on its sign, within 60 m."""
    label = lambda r: r.route_short_name.where(r.route_short_name != "", r.route_long_name).str.strip()  # noqa: E731
    (r1, s1), (r2, s2) = ours, theirs
    a, b = dict(zip(r1.route_id, label(r1))), dict(zip(r2.route_id, label(r2)))
    named = defaultdict(list)
    for i, name in b.items():
        named[name].append(i)
    routes = {i: named[name][0] for i, name in a.items() if b.get(i) != name and len(named[name]) == 1}
    place = lambda s: {i: (float(x) * 75000, float(y) * 111000) for i, x, y in zip(s.stop_id, s.stop_lon, s.stop_lat) if x and y}  # noqa: E731
    pa, pb = place(s1), place(s2)
    near = lambda i, j: math.hypot(pa[i][0] - pb[j][0], pa[i][1] - pb[j][1]) <= 60  # noqa: E731
    signed = defaultdict(list)
    for j, code in zip(s2.stop_id, s2.stop_code):
        if code and j in pb:
            signed[code].append(j)
    stops = {}
    for i, code in zip(s1.stop_id, s1.stop_code):
        if i not in pa or (i in pb and near(i, i)):
            continue
        same = [j for j in signed.get(code, ()) if near(i, j)]
        if len(same) == 1:
            stops[i] = same[0]
    return routes, stops


def live_ids(feeds=None):
    """({"97_19": ["97_4"]}, {"et-30342": "97_336"}): the ids live data uses where they aren't the map's own.
    Everett renumbered its routes and stops and OneBusAway didn't, so its buses, arrivals and closed stops
    matched nothing on the map (Dec 23, 2026). Nor did Sounder's stations, whose ids safe_id changes
    ("S_KE_SB"), or Metro's notices about Sound Transit routes it runs, filed under Metro ("1_100236")."""
    routes, stops = {}, {}
    with_live = {str(a) for a in OBA_AGENCIES} | {x["agency"] for x in LIVE_FEEDS}
    for f in FEEDS if feeds is None else feeds:
        own, copy = (os.path.join(FEED_DIR, f"{f['key']}{x}.zip") for x in ("", "_live"))
        if f["default"] not in with_live or not os.path.exists(own):
            continue
        try:
            if f.get("fallback") and (not os.path.exists(copy) or os.environ.get("FRESH_FEEDS")):
                fetch(f["fallback"], copy)
            both = []
            for path in (own, copy if f.get("fallback") else own):
                z = zipfile.ZipFile(path)
                tables = [pd.read_csv(z.open(n), dtype=str, keep_default_na=False, encoding="utf-8-sig") for n in ("routes.txt", "stops.txt")]
                for t, cols in zip(tables, (("route_short_name", "route_long_name"), ("stop_code",))):
                    for c in cols:
                        if c not in t:
                            t[c] = ""
                both.append(tables)
            r, s = renamed_ids(*both)
        except Exception as e:
            print(f"::warning title=Live ids::{f['key']}: could not compare its ids with OneBusAway's ({type(e).__name__})")
            continue
        agency = dict(zip(both[0][0].route_id, both[0][0].get("agency_id", pd.Series("", both[0][0].index))))
        for i in agency:
            ag = f["agency"].get(agency[i], f["default"])
            names = {f"{a}_{j}" for a in (ag, f["default"]) for j in (i, r.get(i, i))} - {f"{ag}_{i}"}
            if names:
                routes[f"{ag}_{i}"] = sorted(names)
        for i in both[0][1].stop_id:
            mine, live = safe_id(f["key"], i), f"{f['default']}_{s.get(i, i)}"
            if mine != f"{f['key']}-{s.get(i, i)}":
                stops[mine] = live
        if r or s:
            print(f"  {f['key']}: live data names {len(r)} routes and {len(s)} stops differently")
    return routes, stops


JUMP_M = 2500       # a straight piece of a bus shape at least this long is a jump, not a street ...
JUMP_SHARE = 0.4    # ... and a shape made of them to this share is no path at all


def is_path(coords):
    """Whether a bus shape says where the bus drives. Kitsap's TA "task" trips are two stops joined by a
    ruler, or a single point. A jump or two in a drawn path (Everett 18, 2.7 of 17 km; Island 412) is
    fine: match_shapes finds the streets there. Dropping those left both routes off the map."""
    seg = [math.hypot((b[0] - a[0]) * 75000, (b[1] - a[1]) * 111000) for a, b in zip(coords, coords[1:])]
    return sum(seg) > 50 and sum(x for x in seg if x >= JUMP_M) < JUMP_SHARE * sum(seg)


def cancel_closed_days(cal, cal_dates, dates):
    """calendar_dates.txt with every service taken off the days the agency says it is closed (config.CLOSED)."""
    rows = [{"service_id": sid, "date": ymd, "exception_type": "2"}
            for ymd in dates for sid in sorted(active_services(cal, cal_dates, ymd))]
    if not rows:
        return cal_dates
    return pd.concat([x for x in (cal_dates, pd.DataFrame(rows)) if x is not None and len(x)], ignore_index=True)


def cancel_routes(trips, cal, cal_dates, ymd, routes):
    """Those routes taken off that date (config.ROUTES_OFF). Their trips move to services of their own, which
    run on the same dates as before except that one, so whatever shares a service with them is untouched."""
    lost = set(routes) - set(trips.route_id)
    if lost:
        print(f"::warning title=Route off::{ymd}: no route {', '.join(sorted(lost))} in the feed any more (config.ROUTES_OFF)")
    theirs = trips.route_id.isin(routes) & trips.service_id.isin(active_services(cal, cal_dates, ymd))
    if not theirs.any():
        return trips, cal, cal_dates
    tag, sids = f"~off{ymd}", set(trips.service_id[theirs])
    trips = trips.assign(service_id=trips.service_id.where(~theirs, trips.service_id + tag))
    def with_own(table):
        if table is None or not len(table):
            return table
        rows = table[table.service_id.isin(sids)]
        return pd.concat([table, rows.assign(service_id=rows.service_id + tag)], ignore_index=True)
    cal, cal_dates = with_own(cal), with_own(cal_dates)
    if cal_dates is not None and len(cal_dates):
        cal_dates = cal_dates[~(cal_dates.service_id.isin({s + tag for s in sids}) & (cal_dates.date == ymd))]
    stop = pd.DataFrame([{"service_id": s + tag, "date": ymd, "exception_type": "2"} for s in sorted(sids)])
    return trips, cal, pd.concat([x for x in (cal_dates, stop) if x is not None and len(x)], ignore_index=True)


def shorten_day(trips, st, cal, cal_dates, ymd, hours):
    """The day's service cut to the hours the agency gives (config.SHORT_DAYS): the trips that leave
    inside them run that date as a service of its own, and the ordinary services don't. hours: (first,
    last) or (first, last, {route id: its own last})."""
    running = active_services(cal, cal_dates, ymd)
    secs = lambda x: int(x.split(":")[0]) * 3600 + int(x.split(":")[1]) * 60
    own = {r: secs(x) for r, x in (hours[2] if len(hours) > 2 else {}).items()}
    lost = set(own) - set(trips.route_id)
    if lost:
        print(f"::warning title=Short day::{ymd}: no route {', '.join(sorted(lost))} in the feed any more (config.SHORT_DAYS)")
    leaves = trips.trip_id.map(st.sort_values("stop_sequence").groupby("trip_id").dep.first())
    last = trips.route_id.map(own).fillna(secs(hours[1]))
    keep = trips[trips.service_id.isin(running) & (leaves >= secs(hours[0])) & (leaves <= last)]
    if not len(keep):
        return trips, st, cal_dates
    tag = f"~{ymd}"
    calls = st[st.trip_id.isin(set(keep.trip_id))]
    sid = keep.service_id.iloc[0] + tag
    trips = pd.concat([trips, keep.assign(trip_id=keep.trip_id + tag, service_id=sid)], ignore_index=True)
    st = pd.concat([st, calls.assign(trip_id=calls.trip_id + tag)], ignore_index=True)
    cal_dates = cancel_closed_days(cal, cal_dates, [ymd])
    return trips, st, pd.concat([cal_dates, pd.DataFrame([{"service_id": sid, "date": ymd, "exception_type": "1"}])], ignore_index=True)


def holiday_doubts(services, horizon, cal):
    """[(agency, YYYYMMDD)] major holidays the agency's feed treats as any other day of the week: more often
    forgotten than true, so worth a look at its holiday page. services: {agency: service ids of its routes}."""
    out = []
    for ymd, _, running in horizon:
        d = dt.datetime.strptime(ymd, "%Y%m%d").date()
        if ymd[4:] in ("1225", "0101") or (d.month == 11 and d.weekday() == 3 and 22 <= d.day <= 28):
            weekly = active_services(cal, None, ymd)
            out += [(ag, ymd) for ag, sids in sorted(services.items())
                    if ag not in EVERY_DAY and sids & running and sids & running == sids & weekly]
    return out


def slugify(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def main():
    print("reading feeds ...")
    T, versions = load_feeds()
    routes, trips, cal, cal_dates, stops, st = T["routes"], T["trips"], T["cal"], T["cal_dates"], T["stops"], T["st"]
    st = st.sort_values(["trip_id", "stop_sequence"])
    first = st.groupby("trip_id", sort=False).first()
    trips = trips.merge(first[["dep"]].rename(columns={"dep": "dep_s"}), left_on="trip_id", right_index=True, how="inner")
    trips["dep_s"] = trips.dep_s.fillna(-1).astype(int)

    day_services = {k: active_services(cal, cal_dates, v) for k, v in DAYS.items()}
    # Every date the planner can look at (a route that runs only on some dates, like Metro's
    # 98x school trips or WTA's 14S, still has to be on the map and in the planner)
    horizon = horizon_services(cal, cal_dates)
    horizon_svc = set().union(*(sv for _, _, sv in horizon)) if horizon else set()
    wk_horizon = [(ymd, sv) for ymd, wkey, sv in horizon[:30] if wkey == "weekday" and not is_holiday(ymd)]

    dart_ids = set()
    dart_path = os.path.join(EXT, "dart_areas.geojson")
    if os.path.exists(dart_path):
        with open(dart_path) as f:
            for feat in json.load(f)["features"]:
                dart_ids.add(str(feat["properties"]["ROUTE_ID"]))

    over = ended_feeds(routes, trips, cal, cal_dates, service_today())
    for key, e in sorted(over.items()):
        print(f"  ! {key}: published timetable ended {e['last']}; its routes stay on the map with no departures")
    idle = set().union(*(e["window"] for e in over.values()))  # services that draw them but never run

    shp = T["shapes"].sort_values(["shape_id", "shape_pt_sequence"])
    shapes = {sid: list(zip(g.shape_pt_lon.round(6), g.shape_pt_lat.round(6))) for sid, g in shp.groupby("shape_id", sort=False)}

    region = box(REGION["west"], REGION["south"], REGION["east"], REGION["north"])
    stops = stops.drop_duplicates("stop_id")
    stops_idx = stops.set_index("stop_id")

    out_routes, route_shapes, used_slugs = [], {}, set()
    route_stops = defaultdict(set)
    trips_by_route = dict(tuple(trips.groupby("route_id")))
    trip_len = st.groupby("trip_id").size()

    groups = {}
    for _, r in routes.iterrows():
        key = r.route_id
        if r.route_type == "4" and r.agency_id in ("95", "20"):
            ends = re.split(r" - | to ", re.sub(r" Fast Ferry$", "", r.route_long_name.strip()))
            key = "ferry:" + r.agency_id + ":" + "|".join(sorted(e.strip() for e in ends))
        groups.setdefault(key, []).append(r)

    for gkey, members in groups.items():
        r = members[0]
        rid, aid = r.route_id, r.agency_id
        raw = r.raw_route_id
        parts = []
        for i, m in enumerate(members):
            t = trips_by_route.get(m.route_id)
            if t is not None:
                t = t.copy()
                if len(members) > 1:
                    t["direction_id"] = str(i)
                parts.append(t)
        tr = pd.concat(parts) if parts else None
        if tr is None or aid not in AGENCY:
            continue
        # Which days does it run? (an ended timetable: which days did it, at the end)
        old = over.get(r.route_id.split("|")[0])
        per_day = {d: tr[tr.service_id.isin(s)] for d, s in (old["days"] if old else day_services).items()}
        any_date = tr[tr.service_id.isin(old["window"] if old else horizon_svc)]
        if all(len(v) == 0 for v in per_day.values()) and not len(any_date):
            continue
        # the busiest sample day stands for the route; a route none of the three sample days
        # runs on is drawn from its trips on the other dates
        sample_days_with_trips = [v for v in per_day.values() if len(v)]
        wk = (per_day["weekday"] if len(per_day["weekday"])
              else max(sample_days_with_trips, key=len) if sample_days_with_trips else any_date)

        # Representative shapes: busiest shape per direction, plus variants carrying
        # at least 15% of the route's trips (covers branches and one-way couplets). Amtrak
        # keeps every shape that runs: the Cascades line has a few long-distance variants (to
        # Vancouver, to Eugene) of two or three trips each, and each one reaches track the
        # others don't.
        sc = Counter(zip(wk.shape_id, wk.direction_id))
        total = sum(sc.values())
        chosen, best_dir = [], {}
        for (sid, d), n in sc.most_common():
            if sid not in shapes:
                continue
            if d not in best_dir:
                best_dir[d] = sid
                chosen.append((sid, n))
            elif (n >= 0.15 * total or aid == "51" or r.route_type == "4") and sid not in [c[0] for c in chosen]:
                chosen.append((sid, n))
        geoms = [shapes[s] for s, _ in chosen if len(shapes[s]) > 1]
        if r.route_type == "3":
            geoms = [g for g in geoms if is_path(g)]
        if not geoms or not any(LineString(g).intersects(region) for g in geoms):
            continue

        short = r.route_short_name or r.route_long_name
        long_name = r.route_long_name if r.route_short_name else ""
        desc = (r.route_desc or long_name) if aid == "1" else (long_name or r.route_desc)
        rtype = r.route_type

        # Frequency: departures per period in the busiest direction
        def summarize_day(t):
            row = {}
            for key, _, h0, h1 in PERIODS:
                m = t[(t.dep_s >= h0 * 3600) & (t.dep_s < h1 * 3600)]
                c = m.groupby("direction_id").size().max() if len(m) else 0
                row[key] = round((h1 - h0) * 60 / c) if c else None
                row[key + "_n"] = int(c)
            row["first"] = fmt_time(int(t.dep_s.min()))
            row["last"] = fmt_time(int(t.dep_s.max()))
            row["span_h"] = round((int(t.dep_s.max()) - int(t.dep_s.min())) / 3600, 1)
            row["trips"] = int(len(t))
            return row

        sched = {}
        for d, t in per_day.items():
            sched[d] = summarize_day(t) if len(t) else None
        wsched = sched["weekday"] or {}
        if not sched["weekday"]:
            # If the sample weekday fell outside this agency's active pick, evaluate weekday
            # service level from the busiest non-holiday weekday in the upcoming window rather
            # than misclassifying all-day routes as rush-hour/peak.
            alt_rows = []
            for sv in old["weekdays"] if old else [sv for _, sv in wk_horizon]:
                t_alt = tr[tr.service_id.isin(sv)]
                if len(t_alt):
                    alt_rows.append((len(t_alt), summarize_day(t_alt)))
            if alt_rows:
                wsched = max(alt_rows, key=lambda x: x[0])[1]
            elif aid in RURAL_AGENCIES:
                # Skagit's feed had no trips at all on the sample weekday, so every Skagit route
                # was filed as rush-hour (hidden by default); judge such a route by its busiest day
                wsched = max((sched[d] for d in ("saturday", "sunday") if sched[d]),
                             key=lambda row: row.get("mid_n", 0), default={})
        mid_hw = wsched.get("mid")
        mid_n = wsched.get("mid_n", 0)
        runs_midday = mid_n >= 3  # at least every two hours through the middle of the day
        if aid in RURAL_AGENCIES and not runs_midday:
            # a rural route every 3-6 hours from morning to evening is its town's all-day
            # service, not a commute route (Jefferson 1, Clallam 10, Island 411C)
            runs_midday = (mid_n >= 1 and wsched.get("am_n", 0) >= 1 and wsched.get("pm_n", 0) >= 1
                           and wsched.get("span_h", 0) >= 8)

        # Category
        name_l = short.lower()
        if aid == "40" and rtype == "0":
            cat = "link"
        elif aid == "40" and rtype == "2":
            cat = "sounder"
        elif aid == "51":
            cat = "amtrak"
        elif aid == "96":
            cat = "monorail"
        elif aid == "23":
            cat = "streetcar"
        elif rtype == "4" and aid == "1":
            cat = "watertaxi"
        elif rtype == "4":
            cat = "ferry"
        elif aid == "1" and name_l.endswith(" line"):
            cat = "rapidride"
        elif name_l.startswith("swift"):
            cat = "swift"
        elif "shuttle" in raw.lower() and aid == "40":
            cat = "shuttle"
        elif aid == "1" and short in dart_ids:
            cat = "dart"
        elif aid == "1" and short.startswith("98"):
            cat = "peak"  # school-day trips
        elif not runs_midday:
            cat = "peak"
        elif mid_hw is not None and mid_hw <= 15:
            cat = "frequent"
        else:
            cat = "local"

        agency_full, agency_short = AGENCY[aid]
        if cat == "rapidride":
            label = short.replace(" Line", "")
        elif cat == "link":
            label = short.replace(" Line", "")
        elif cat == "sounder":
            label = short.replace(" Line", "")
        elif cat == "streetcar":
            label = "SLU" if "South Lake" in short else "FH"
        elif cat == "monorail":
            label = "M"
        elif cat == "swift":
            label = short.replace("Swift ", "")
        elif cat == "shuttle":
            label = short.replace(" Shuttle Bus", "")
        elif cat == "ferry":
            label = "Ferry" if aid == "95" else "Fast ferry"
        else:
            label = short
        if cat == "ferry":
            ends = gkey.split(":")[-1].split("|") if gkey.startswith("ferry:") else [r.route_long_name]
            ends.sort(key=lambda e: (e != "Seattle", e))
            short = " – ".join(ends)
            desc = ("Washington State Ferries" if aid == "95" else "Kitsap Transit fast ferry") + ": " + short
        if cat in ("watertaxi",):
            label = short

        color = (r.route_color or "").upper()
        text_color = (r.route_text_color or "").upper()
        slug_base = slugify(f"{agency_short}-{short}")
        slug = slug_base
        i = 2
        while slug in used_slugs:
            slug = f"{slug_base}-{i}"
            i += 1
        used_slugs.add(slug)

        # Stop sequence for the main pattern in each direction
        patterns = []
        for d, sid in sorted(best_dir.items()):
            cand = wk[(wk.shape_id == sid) & (wk.direction_id == d)]
            if not len(cand):
                continue
            tid = trip_len.reindex(cand.trip_id).idxmax()
            patterns.append({"dir": d, "trip": tid, "headsign": cand.trip_headsign.mode().iloc[0] if len(cand.trip_headsign.mode()) else ""})

        if old:  # drawn and filed by how it ran, but there is no timetable to show
            sched, mid_hw = dict.fromkeys(sched), None

        out_routes.append({
            **({"ends": old["last"]} if old else {}),
            "id": slug, "gtfs": [m.route_id for m in members], "rt": [f"{m.agency_id}_{m.raw_route_id}" for m in members],
            "agency": agency_full, "agencyShort": agency_short,
            "short": short, "label": label, "name": desc, "cat": cat, "type": rtype,
            "color": color, "textColor": text_color, "url": r.route_url,
            "sched": sched, "midHeadway": mid_hw, "patterns": patterns,
        })
        route_shapes[slug] = {"cat": cat, "weights": [n for s, n in chosen if len(shapes[s]) > 1], "lines": geoms}

    # Stop sequences + stops served (all three day types)
    pattern_trips = {p["trip"]: (r["id"], p) for r in out_routes for p in r["patterns"]}
    pst = st[st.trip_id.isin(pattern_trips)]
    for tid, g in pst.groupby("trip_id"):
        slug, p = pattern_trips[tid]
        p["stops"] = g.stop_id.tolist()
        del p["trip"]
    for r in out_routes:
        for p in r["patterns"]:
            p.pop("trip", None)

    all_services = set().union(*day_services.values()) | horizon_svc | idle
    gtfs_to_slug = {g: r["id"] for r in out_routes for g in r["gtfs"]}
    day_trips = trips[trips.service_id.isin(all_services) & trips.route_id.isin(gtfs_to_slug)]
    served = st[st.trip_id.isin(day_trips.trip_id)][["trip_id", "stop_id"]].drop_duplicates()
    served = served.merge(day_trips[["trip_id", "route_id"]], on="trip_id")[["stop_id", "route_id"]].drop_duplicates()
    # by the route-id prefix, which is how the release check counts an agency's trips
    agency_services = day_trips.service_id.groupby(day_trips.route_id.map(gtfs_to_slug).str.split("-").str[0]).agg(set)
    ends = {**timetable_ends(agency_services.to_dict(), horizon), **ended_agencies(out_routes)}
    off = days_off(agency_services.to_dict(), horizon, cal)
    live_routes, live_stops = live_ids()
    taken = {k for r in out_routes for k in r["rt"]}
    for r in out_routes:  # live data looks a route up by any of these
        r["rt"] += sorted({x for k in r["rt"] for x in live_routes.get(k, ())} - taken)
    for ag, ymd in holiday_doubts(agency_services.to_dict(), horizon, cal):
        print(f"::warning title=Holiday service::{ag}: the feed has ordinary service on {ymd}; "
              "check the agency's holiday page, and add the date to config.CLOSED if it runs none")

    pat_stops_by_slug = {r["id"]: set(sid for p in r.get("patterns", []) for sid in p.get("stops", [])) for r in out_routes}
    KX, KY = 75000.0, 111000.0
    seg_by_slug = {}
    for slug, rs in route_shapes.items():
        segs = [np.array(line, dtype=float) for line in rs.get("lines", []) if len(line) >= 2]
        if segs:
            a = np.vstack([s[:-1] for s in segs])
            b = np.vstack([s[1:] for s in segs])
            ax, ay, bx, by = a[:, 0] * KX, a[:, 1] * KY, b[:, 0] * KX, b[:, 1] * KY
            dx, dy = bx - ax, by - ay
            L2 = np.maximum(dx * dx + dy * dy, 1e-9)
            seg_by_slug[slug] = (ax, ay, dx, dy, L2)

    for sid, rid in served.itertuples(index=False):
        slug = gtfs_to_slug[rid]
        if sid in pat_stops_by_slug.get(slug, set()):
            route_stops[sid].add(slug)
        elif sid in stops_idx.index:
            seg = seg_by_slug.get(slug)
            if seg is not None:
                ax, ay, dx, dy, L2 = seg
                s_lon = float(stops_idx.loc[sid].stop_lon) * KX
                s_lat = float(stops_idx.loc[sid].stop_lat) * KY
                t = np.clip(((s_lon - ax) * dx + (s_lat - ay) * dy) / L2, 0.0, 1.0)
                min_d = float(np.hypot(s_lon - (ax + t * dx), s_lat - (ay + t * dy)).min())
                if min_d <= 150.0:
                    route_stops[sid].add(slug)
            else:
                route_stops[sid].add(slug)

    cat_of = {r["id"]: r["cat"] for r in out_routes}
    rank_of = {r["id"]: (CAT_RANK[r["cat"]], natural_key(r["short"])) for r in out_routes}
    rail_cats = {"link", "sounder", "amtrak", "streetcar", "monorail"}
    # a stop outside the map area has no line to sit on (the network is clipped at REGION), so none is
    # kept: with a margin, WTA's 26, 27 and 71X had stops 450-835 m past the end of their drawn line
    pad = 0.0
    out_stops, stations = [], {}
    for sid, rset in route_stops.items():
        if sid not in stops_idx.index:
            continue
        s = stops_idx.loc[sid]
        lon, lat = float(s.stop_lon), float(s.stop_lat)
        rl = sorted(rset, key=lambda x: rank_of[x])
        cats = {cat_of[x] for x in rl}
        inside = REGION["west"] - pad <= lon <= REGION["east"] + pad and REGION["south"] - pad <= lat <= REGION["north"] + pad
        # the Cascades line's stations carry on past the map's edge (to Mount Vernon and Chehalis)
        if not inside and "amtrak" in cats:
            inside = RAIL_REGION["west"] <= lon <= RAIL_REGION["east"] and RAIL_REGION["south"] <= lat <= RAIL_REGION["north"]
        if not inside:
            continue
        parent = s.parent_station
        if cats & rail_cats or cats & {"ferry", "watertaxi"}:
            kind = "rail" if cats & rail_cats else "ferry"
            key = parent if parent else sid
            if key in stops_idx.index:
                ps = stops_idx.loc[key]
                name, plon, plat = ps.stop_name, float(ps.stop_lon), float(ps.stop_lat)
            else:
                name, plon, plat = s.stop_name, lon, lat
            if kind == "rail" and cats & {"link"}:
                name = re.sub(r"\s+Station$", "", name)
            stn = stations.setdefault(key, {"id": slugify(f"{name}-{key}"), "name": name, "lon": plon, "lat": plat,
                                            "kind": kind, "routes": set(), "stops": [], "at": []})
            stn["routes"] |= {x for x in rl if cat_of[x] in rail_cats | {"ferry", "watertaxi"}}
            stn["stops"].append(sid)
            stn["at"].append([round(lon, 6), round(lat, 6)])  # where that platform is, for walks to and from it
            bus = [x for x in rl if cat_of[x] not in rail_cats | {"ferry", "watertaxi"}]
            if not bus:
                continue
            rl = bus
        out_stops.append({"id": sid, "name": s.stop_name, "lon": round(lon, 6), "lat": round(lat, 6),
                          "code": s.stop_code, "routes": rl})

    # The same physical stop can appear in two agencies' feeds: merge stops with the same
    # name within ~30 m, keeping the other ids as aliases so links still resolve.
    by_name = defaultdict(list)
    for s_ in out_stops:
        by_name[s_["name"].strip().lower()].append(s_)
    kept = []
    for group in by_name.values():
        merged_here = []
        for s_ in group:
            hit = next((m for m in merged_here if abs(m["lat"] - s_["lat"]) * 111e3 < 30 and abs(m["lon"] - s_["lon"]) * 75e3 < 30), None)
            if hit:
                hit["routes"] = sorted(set(hit["routes"]) | set(s_["routes"]), key=lambda x: rank_of[x])
                hit.setdefault("alias", []).append(s_["id"])
            else:
                merged_here.append(s_)
        kept += merged_here
    out_stops = kept

    # Clearer names for terminals whose GTFS names are ambiguous ("Seattle" x2 ...)
    for st_ in stations.values():
        fix = NAME_FIX.get((st_["name"], st_["kind"]))
        if fix:
            st_["name"] = fix
    # Merge stations of one kind that share a name (platforms, Amtrak + Sounder, ...)
    merged = {}
    for st_ in sorted(stations.values(), key=lambda x: -len(x["routes"])):
        k = (st_["name"], st_["kind"])
        if k in merged:
            merged[k]["routes"] |= st_["routes"]
            merged[k]["stops"] += st_["stops"]
            merged[k]["at"] += st_["at"]
        else:
            merged[k] = st_
    out_stations = []
    for s in merged.values():
        s["routes"] = sorted(s["routes"], key=lambda x: rank_of[x])
        s["lon"], s["lat"] = round(s["lon"], 6), round(s["lat"], 6)
        out_stations.append(s)

    # Stop names used by route stop sequences (for the route card)
    names = {}
    for r in out_routes:
        for p in r["patterns"]:
            for sid in p.get("stops", []):
                if sid in stops_idx.index:
                    names[sid] = stops_idx.loc[sid].stop_name

    # every stop id the page can look up, so a pattern ending somewhere it can't (Portland, for
    # the Cascades) carries its destination's name itself
    known_stops = ({s_["id"] for s_ in out_stops} | {a for s_ in out_stops for a in s_.get("alias", [])}
                   | {sid for st_ in out_stations for sid in st_["stops"]})
    out_routes.sort(key=lambda r: rank_of[r["id"]])
    slug_index = {r["id"]: i for i, r in enumerate(out_routes)}
    exact_tp_slugs = {r["id"] for r in out_routes if r["cat"] in rail_cats or r["cat"] in {"ferry", "watertaxi"}}
    used_sched_stops = export_schedule(
        trips, st, stops_idx, shapes, day_services, gtfs_to_slug, slug_index,
        os.path.join(DATA, "schedule.json"), horizon=horizon, transfers=T.get("transfers"),
        known_stops=known_stops, exact_tp_slugs=exact_tp_slugs, ends=ends, off=off, idle=idle,
    )
    # Retain lightweight stub stop records (ext: true) for out-of-REGION pattern stops
    # (Amtrak Cascades to Portland/Vancouver BC, Clallam/WTA outer terminals) so UI stop lookups
    # never hit undefined while map dots/search skip ext stubs.
    pat_sids = used_sched_stops | {sid for r in out_routes for p in r.get("patterns", []) for sid in p.get("stops", [])}
    for sid in sorted(pat_sids - known_stops):
        if sid not in stops_idx.index:
            continue
        s = stops_idx.loc[sid]
        out_stops.append({
            "id": sid, "name": s.stop_name,
            "lon": round(float(s.stop_lon), 6), "lat": round(float(s.stop_lat), 6),
            "routes": [], "ext": True,
        })
    os.makedirs(DATA, exist_ok=True)
    meta = {
        "built": service_today().isoformat(),
        "days": DAYS,
        "periods": [[k, label, h0, h1] for k, label, h0, h1 in PERIODS],
        "categories": CATEGORIES,
        "feeds": versions,
        "region": REGION,
        "rail_region": RAIL_REGION,
    }
    # Validation checks to protect against partial/degraded builds
    if len(out_routes) < 330:
        raise ValueError(f"Build failed validation: only {len(out_routes)} routes found (expected >= 330)")
    if len(out_stops) < 10000:
        raise ValueError(f"Build failed validation: only {len(out_stops)} stops found (expected >= 10000)")

    with open(os.path.join(DATA, "routes.json"), "w") as f:
        json.dump({"meta": meta, "routes": out_routes, "stopNames": names}, f, separators=(",", ":"))
    with open(os.path.join(DATA, "stops.json"), "w") as f:
        # "live": stop ids live data names differently (see live_ids)
        json.dump({"stops": out_stops, "stations": out_stations, **({"live": live_stops} if live_stops else {})}, f, separators=(",", ":"))
    with open(os.path.join(CACHE, "route_shapes.json"), "w") as f:
        json.dump(route_shapes, f)
    c = Counter(r["cat"] for r in out_routes)
    print(f"{len(out_routes)} routes in region:", dict(c))
    print(f"{len(out_stops)} stops, {len(out_stations)} stations")


SPECIAL_HORIZON_DAYS = 90  # matches the 90-day trip planner and datepicker window


def horizon_services(cal, cal_dates):
    """[(yyyymmdd, day type, services running)] for every date the planner can look at."""
    if cal is None:
        return []
    today = service_today()
    out = []
    for i in range(SPECIAL_HORIZON_DAYS):
        d = today + dt.timedelta(days=i)
        ymd = d.strftime("%Y%m%d")
        out.append((ymd, day_type(d), active_services(cal, cal_dates, ymd)))
    return out


def timetable_ends(services, horizon):
    """{agency: YYYYMMDD of its last date with a trip}, for agencies whose published calendars run
    out inside the planner's window (no trip in its last week; a gap that service comes back from
    is not an end). There is no timetable to show after that date until the agency publishes its
    next one, and the release check is told so. services: {agency: service ids of its routes}."""
    out = {}
    for agency, sids in services.items():
        dates = [ymd for ymd, _, running in horizon if running & sids]
        if dates and len(horizon) > 7 and dates[-1] < horizon[-7][0]:
            out[agency] = dates[-1]
    return out


def days_off(services, horizon, cal):
    """{agency: [YYYYMMDD]} dates in the planner's window that the agency's own calendar cancels:
    its weekly calendar (calendar.txt) would run service that day and none runs, so
    calendar_dates.txt took all of it away (Jefferson Transit on Veterans Day). A date that is
    only empty (trips lost, a new pick not started) has no such service and isn't listed. The release
    check is told these. services: {agency: service ids of its routes}."""
    out = {}
    for ymd, _, running in horizon:
        weekly = active_services(cal, None, ymd)
        for agency, sids in services.items():
            if sids & weekly and not sids & running:
                out.setdefault(agency, []).append(ymd)
    return out


def day_type(d):
    return "saturday" if d.weekday() == 5 else "sunday" if d.weekday() == 6 else "weekday"


def special_days(recs, pat_route, day_services, horizon_services):
    """Dates whose service is not their sample day's: holidays (Thanksgiving runs a Sunday
    timetable, Sounder doesn't run), a feed's next service change, or a feed that has run out.

    Each date gets a variant: the sample day it is closest to ("base"), the routes whose trips
    differ from that day ("drop"), and those routes' real trips that date ("add"). The page builds
    the date's timetable from it, so the planner never offers a trip that doesn't run that day.
    Returns ({yyyymmdd: variant index}, [variants])."""
    by_sid = defaultdict(list)
    for pi, s0, du, sid in recs:
        by_sid[sid].append((pi, s0, du))

    def per_route(sids):
        out = defaultdict(set)
        for sid in sids:
            for t in by_sid.get(sid, ()):
                out[pat_route[t[0]]].add(t)
        return out

    base = {k: per_route(sv) for k, sv in day_services.items()}
    dates, variants, seen, seen_sig = {}, [], {}, {}
    for ymd, wkey, sv in horizon_services:
        if sv == day_services[wkey]:
            continue
        key = frozenset(sv)
        if key not in seen:
            tr = per_route(sv)
            best = None
            for k, b in base.items():
                drop = sorted(r for r in b if tr.get(r) != b[r])
                add = sorted((t for r in tr if tr[r] != b.get(r) for t in tr[r]), key=lambda x: (x[1], x[0]))
                cost = len(add) + sum(len(b[r]) for r in drop)
                if best is None or cost < best[0] or (cost == best[0] and k == wkey):
                    best = (cost, k, drop, add)
            if best[0] == 0 and best[1] == wkey:
                seen[key] = None
            else:
                sig = (best[1], tuple(best[2]), tuple(best[3]))
                if sig not in seen_sig:
                    seen_sig[sig] = len(variants)
                    variants.append({"base": best[1], "drop": best[2], "add": [list(t) for t in best[3]]})
                seen[key] = seen_sig[sig]
        if seen[key] is not None:
            dates[ymd] = seen[key]
    return dates, variants


PROFILE_TOL_SEC = 45  # trips whose non-timepoint stops stay within this of a pattern's profile share it
TIMEPOINT_TOL_SEC = 18  # keep official GTFS timepoints exact to their published minute without splitting patterns on sub-20s drift
MAX_TRIP_SEC = 16 * 3600  # longest trip we believe (Cascades to Vancouver BC is under ten hours)
THROUGH_MAX_GAP_SEC = 15 * 60  # a bus waiting this long at the end of a trip still "stays on"
THROUGH_MAX_WALK_M = 150  # ...if the next trip starts at (or right beside) the stop the last ended at


def stay_aboard_links(meta, coord):
    """[[pattern, start, next pattern, next start], ...]: trips of one vehicle block that go on as a
    different route from where the first one ended (Metro's 5 -> 21 through Downtown, say). The
    agency's own block_id says it is the same bus, so a rider can stay on; two routes that merely
    meet at a stop (different blocks) are an ordinary transfer however the routes are paired."""
    by_block = defaultdict(list)
    for blk, svc, rix, pi, t0, t1, s0, s1 in meta:
        by_block[(blk, svc)].append((t0, t1, rix, pi, s0, s1))
    links = set()
    for trips in by_block.values():
        trips.sort()
        for (a0, a1, ar, api, _, alast), (b0, b1, br, bpi, bfirst, _) in zip(trips, trips[1:]):
            if ar == br or not (-60 <= b0 - a1 <= THROUGH_MAX_GAP_SEC):
                continue
            if alast != bfirst:
                ca, cb = coord.get(alast), coord.get(bfirst)
                if not ca or not cb or math.hypot(ca[0] - cb[0], ca[1] - cb[1]) > THROUGH_MAX_WALK_M:
                    continue
            links.add((api, a0, bpi, b0))
    return [list(x) for x in sorted(links)]


def transfer_rules(tx, gtfs_to_slug, slug_index):
    """The agencies' minimum transfer times (transfers.txt, type 2): [from stop, to stop, from route,
    to route, seconds]; a stop or route left blank in the feed is "" / -1 (any)."""
    if tx is None or not len(tx):
        return []
    out = set()
    for r in tx.itertuples(index=False):
        if r.sec <= 0:
            continue
        ra = slug_index.get(gtfs_to_slug.get(r.from_route_id)) if r.from_route_id else -1
        rb = slug_index.get(gtfs_to_slug.get(r.to_route_id)) if r.to_route_id else -1
        if ra is None or rb is None:
            continue
        out.add((r.from_stop_id, r.to_stop_id, ra, rb, int(r.sec)))
    return [list(x) for x in sorted(out)]


def stops_along(pts, stops):
    """How far along a path (points in meters) each of these stops is, in order, and how far off it."""
    pts = np.asarray(pts, float)
    a, b = pts[:-1], pts[1:]
    ab = b - a
    L = np.hypot(ab[:, 0], ab[:, 1])
    cum = np.concatenate([[0], np.cumsum(L)])
    d, off, last = [], [], 0.0
    for p in stops:
        t = np.clip(((np.asarray(p) - a) * ab).sum(1) / np.maximum(L ** 2, 1e-9), 0, 1)
        dist = np.hypot(*(a + ab * t[:, None] - p).T)
        along = cum[:-1] + t * L
        okm = along >= last - 1
        if not okm.any():
            d.append(last)
            off.append(float(math.dist(pts[-1], p)))
            continue
        best = dist[okm].min()
        i = np.where(okm & (dist <= best + 20))[0][0]  # earliest good match, so loops don't skip ahead
        last = max(last, float(along[i]))
        d.append(last)
        off.append(float(best))
    return d, off


def export_schedule(trips, st, stops_idx, shapes, day_services, gtfs_to_slug, slug_index, path, horizon=(), transfers=None, known_stops=None, exact_tp_slugs=None, ends=None, off=None, idle=frozenset()):
    """Timetable for estimated vehicle positions.

    idle: services of ended timetables. Their trips give their routes' paths and stops (live
    vehicles ride those) and are listed on no date.

    patterns: one per (shape, stop list): a simplified path, its stops, each stop's distance along it
              (meters), and the typical share of the trip's running time at each stop.
    days:     per sample day, every trip as [pattern, start second, duration seconds].
    The page places each running trip along its pattern by the time of day.
    """
    LAT0, LON0 = 47.61, -122.33  # same flat projection as the page uses
    KX, KY = 111320 * math.cos(math.radians(LAT0)), 110574
    all_sv = set().union(*day_services.values(), *(sv for _, _, sv in horizon))
    act = trips[trips.service_id.isin(all_sv | idle) & trips.route_id.isin(gtfs_to_slug.keys()) & trips.shape_id.isin(shapes.keys())]
    sub = st[st.trip_id.isin(set(act.trip_id))].copy()
    sub = sub.sort_values(["trip_id", "stop_sequence"], kind="stable")
    sub["t"], sub["ta"] = sub.dep, sub.arr
    if "timepoint" not in sub:
        sub["timepoint"] = ""
    sub["_tp"] = sub.timepoint.astype(str).str.strip() == "1"
    g = sub.groupby("trip_id", sort=False)
    stop_lists, time_lists, arr_lists = g.stop_id.agg(tuple).to_dict(), g.t.agg(list).to_dict(), g.ta.agg(list).to_dict()
    tp_lists = g._tp.agg(tuple).to_dict()
    trip_tp_flag = g._tp.any().to_dict()
    route_has_tp = {rix: False for rix in slug_index.values()}
    for tr in act.itertuples(index=False):
        if trip_tp_flag.get(tr.trip_id):
            route_has_tp[slug_index[gtfs_to_slug[tr.route_id]]] = True
    exact_tp_rix = {slug_index[s] for s in (exact_tp_slugs or ()) if s in slug_index}
    # pickup_type / drop_off_type 1 = none, so the planner never boards or leaves there
    nb_lists = g.pickup_type.agg(lambda v: tuple(i for i, x in enumerate(v) if str(x).strip() == "1")).to_dict()
    na_lists = g.drop_off_type.agg(lambda v: tuple(i for i, x in enumerate(v) if str(x).strip() == "1")).to_dict()
    coord = {sid: ((float(r.stop_lon) - LON0) * KX, (float(r.stop_lat) - LAT0) * KY) for sid, r in stops_idx.iterrows()}

    pat_index, pat_out, pat_d, pat_fracs, recs = {}, [], [], defaultdict(list), []
    pat_dwell = defaultdict(list)
    pat_tp = {}
    pat_head, pat_last = defaultdict(Counter), {}
    trip_meta = []  # (block, service, route, pattern, start, end, first stop, last stop) for stay-aboard links
    n_long = 0
    prof_reps = defaultdict(list)
    geo_base = {}
    for tr in act.itertuples(index=False):
        stops_t, times = stop_lists.get(tr.trip_id), time_lists.get(tr.trip_id)
        if not stops_t or len(stops_t) < 2 or any(sid not in coord for sid in stops_t):
            continue
        nb_t, na_t = nb_lists.get(tr.trip_id, ()), na_lists.get(tr.trip_id, ())
        rix = slug_index[gtfs_to_slug[tr.route_id]]
        # trips that share stops but run on materially different timings (an express run, a
        # pad at a terminal, or even a 1-min shift at an official timepoint) get their own
        # pattern: one median profile would put a timed stop off its real departure
        tarr = np.array(times, dtype=float)
        tok = ~np.isnan(tarr)
        raw_tp = np.array(tp_lists.get(tr.trip_id, ()), dtype=bool)
        if len(raw_tp) != len(stops_t):
            raw_tp = np.zeros(len(stops_t), dtype=bool)
        if raw_tp.any():
            tp_mask = raw_tp
        elif rix in exact_tp_rix and tok.any() and np.all(tarr[tok] % 60 == 0):
            tp_mask = tok.copy()  # a stop with no time in the feed is a guess, never a timepoint
        elif not route_has_tp.get(rix):
            tp_mask = np.array([(not np.isnan(v)) and (v % 60 == 0) for v in times], dtype=bool)
        else:
            tp_mask = np.zeros(len(stops_t), dtype=bool)
        offs = None
        if tok.sum() >= 2:
            tarr = np.interp(np.arange(len(tarr)), np.where(tok)[0], tarr[tok])
            offs = tarr - tarr[0]
        prof = 0
        if offs is not None and offs[-1] > 0:
            reps = prof_reps[(rix, tr.shape_id, stops_t, nb_t, na_t)]
            for ci, (rep, rep_tp) in enumerate(reps):
                diff = np.abs(rep * offs[-1] - offs)
                mask = rep_tp | tp_mask
                if diff.max() <= PROFILE_TOL_SEC and (not mask.any() or diff[mask].max() <= TIMEPOINT_TOL_SEC):
                    rep_tp |= tp_mask
                    prof = ci
                    break
            else:
                prof = len(reps)
                reps.append([offs / offs[-1], tp_mask.copy()])
        # a route's trips keep that route's identity even when another route shares their path
        # and stops (Jefferson's shuttle 11 and route 7 do): only the geometry is shared
        key = (rix, tr.shape_id, stops_t, nb_t, na_t, prof)
        gkey = (tr.shape_id, stops_t)
        if key not in pat_index and gkey in geo_base:
            # same path and stops, different timing: only its own timing profile is stored; the
            # path, distances and stop list come from the first pattern ("b")
            bi = geo_base[gkey]
            if bi is None:
                pat_index[key] = None
            else:
                pat_index[key] = len(pat_out)
                entry = {"r": rix, "b": bi}
                if nb_t:
                    entry["nb"] = list(nb_t)
                if na_t:
                    entry["na"] = list(na_t)
                pat_out.append(entry)
                pat_d.append(pat_d[bi])
        elif key not in pat_index:
            xy = np.array([((lon - LON0) * KX, (lat - LAT0) * KY) for lon, lat in shapes[tr.shape_id]])
            pts = np.array(LineString(xy).simplify(5).coords)
            if len(pts) < 2:
                pat_index[key] = None
                geo_base[gkey] = None
                continue
            d, _ = stops_along(pts, [coord[sid] for sid in stops_t])
            lonlat = [[round(x / KX + LON0, 5), round(y / KY + LAT0, 5)] for x, y in pts]
            pat_index[key] = len(pat_out)
            geo_base[gkey] = len(pat_out)
            # s: the stops themselves, so the page can list a stop's next departures
            entry = {"r": rix, "c": lonlat, "d": [round(v, 1) for v in d], "s": list(stops_t)}
            if nb_t:
                entry["nb"] = list(nb_t)
            if na_t:
                entry["na"] = list(na_t)
            pat_out.append(entry)
            pat_d.append(np.array(d))
        pi = pat_index[key]
        if pi is None:
            continue
        tt = np.array(times, dtype=float)
        ok = ~np.isnan(tt)
        if ok.sum() < 2:
            continue
        dd = pat_d[pi]
        tt = np.interp(np.arange(len(tt)), np.where(ok)[0], tt[ok])  # fill skipped (non-timepoint) times
        start, dur = tt[0], tt[-1] - tt[0]
        if dur <= 0 or dd[-1] <= 0:
            continue
        if dur > MAX_TRIP_SEC:  # a day-long "trip" is a feed error; never plan on it
            n_long += 1
            continue
        pat_fracs[pi].append((tt - start) / dur)
        # time waiting at each stop (arrival to departure), for getting off before the bus leaves
        ta = np.array(arr_lists.get(tr.trip_id, times), dtype=float)
        raw = np.array(times, dtype=float)
        dw = np.where(np.isnan(ta) | np.isnan(raw), 0.0, np.maximum(raw - ta, 0.0))
        pat_dwell[pi].append(dw)
        pat_tp[pi] = tp_mask.copy() if pi not in pat_tp else (pat_tp[pi] | tp_mask)
        pat_head[pi][str(getattr(tr, "trip_headsign", "") or "").strip()] += 1
        pat_last[pi] = stops_t[-1]
        recs.append((pi, int(start), int(dur), tr.service_id))
        blk = getattr(tr, "block_id", "")
        if blk and tr.service_id in all_sv:
            trip_meta.append((blk, tr.service_id, rix, pi, int(start), int(start + dur), stops_t[0], stops_t[-1]))
    for pi, fr in pat_fracs.items():
        f = np.maximum.accumulate(np.clip(np.median(np.vstack(fr), axis=0), 0, 1))
        f[0], f[-1] = 0, 1
        pat_out[pi]["f"] = [round(float(v), 5) for v in f]
    for pi, tm in pat_tp.items():
        tp_val = 1 if tm.all() else [i for i, v in enumerate(tm) if v]
        b = pat_out[pi].get("b")
        if b is None:
            if tp_val:
                pat_out[pi]["tp"] = tp_val
        elif pat_out[b].get("tp") != tp_val and (tp_val or "tp" in pat_out[b]):
            pat_out[pi]["tp"] = tp_val
    for pi, ws in pat_dwell.items():
        w = np.median(np.vstack(ws), axis=0)
        w = np.where(w >= 30, np.round(w / 15) * 15, 0).astype(int)
        if w.max() >= 60:
            pat_out[pi]["w"] = w.tolist()
    # what the vehicle's sign says: the trip headsign (mode), kept only where it says more than the
    # last stop's own name, or where the page has no such stop (a pattern running past the map)
    norm = lambda x: re.sub(r"[^a-z0-9]", "", str(x).lower())  # noqa: E731
    for pi, last in pat_last.items():
        head = next((h for h, _ in pat_head[pi].most_common() if h), "")
        last_name = stops_idx.loc[last].stop_name if last in stops_idx.index else ""
        known = known_stops is None or last in known_stops
        base = re.sub(r"\s*[-–]\s*Bay\s*\w+$|\s+Bay\s+\w+$", "", last_name, flags=re.I)
        if head and norm(head) != norm(base):
            pat_out[pi]["h"] = head
        elif not known and last_name:
            pat_out[pi]["h"] = last_name
    for p in pat_out:
        n_stops = len(p["d"] if "d" in p else pat_out[p["b"]]["d"])
        p.setdefault("f", [round(i / (n_stops - 1), 4) for i in range(n_stops)])
    days = {}
    for k, sv in day_services.items():
        days[k] = sorted([[pi, s0, du] for pi, s0, du, sid in recs if sid in sv], key=lambda x: x[1])
    special, variants = special_days(recs, [p["r"] for p in pat_out], day_services, horizon)
    through = stay_aboard_links(trip_meta, coord)
    xfer = transfer_rules(transfers, gtfs_to_slug, slug_index)
    out = {"dates": DAYS, "patterns": pat_out, "days": days, "special": special, "variants": variants}
    if horizon:  # the dates the special-date search covered (the gate in check_schedule_release reads it)
        out["horizon"] = [horizon[0][0], len(horizon)]
    if ends:  # agencies whose published timetable runs out inside it (see timetable_ends)
        out["ends"] = ends
        print("schedule: published timetables end " + ", ".join(f"{a} {d}" for a, d in sorted(ends.items())))
    if off:  # dates an agency's own calendar cancels all of its service (see days_off)
        out["off"] = off
        print("schedule: days off " + ", ".join(f"{a} {' '.join(d)}" for a, d in sorted(off.items())))
    if through:
        out["through"] = through
    if xfer:
        out["xfer"] = xfer
    with open(path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"schedule: {len(through)} stay-aboard trip pairs, {len(xfer)} minimum-transfer rules, "
          f"{n_long} trips over {MAX_TRIP_SEC // 3600} h dropped")
    print(f"schedule: {len(special)} dates differ from their sample day ({len(variants)} variants, "
          f"{sum(len(v['add']) for v in variants)} extra trips)")
    print(f"schedule: {len(pat_out)} patterns, trips " + ", ".join(f"{k} {len(v)}" for k, v in days.items())
          + f"; {os.path.getsize(path)/1e6:.2f} MB")
    return {sid for p in pat_out if "s" in p for sid in p["s"]}


def natural_key(s):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s)]


if __name__ == "__main__":
    main()
