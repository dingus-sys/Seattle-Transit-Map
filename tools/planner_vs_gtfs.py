#!/usr/bin/env python3
"""The trip planner against an independent answer.

A connection scan written from scratch over the agencies' raw GTFS files (nothing from pipeline/), and the
real planTransitTrip / planArriveBy from web/app.js on site/data (tools/planner_vs_gtfs_run.js).

  python3 tools/planner_vs_gtfs.py [--feeds DIR] [-n 150] [--seed 7] [--freshness-only] [--show ID] [--json FILE]

Run it with the Python that has Pillow. About 2-3 minutes for 150 trips; -n 20 is under a minute. NODE names node.

Shared inputs, on purpose: the water picture (data/water.json), the station groupings in stops.json
(what counts as "a station") and routes.json's gtfs ids (to name a map route's raw route).
"""
import argparse, base64, bisect, collections, csv, datetime as dt, io, json, math, os, random, re, subprocess, sys, tempfile, time, zipfile
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TZ = ZoneInfo("America/Los_Angeles")
KEYS = "kcm st ct pt et wsf kt it mono amtrak skagit island clallam mason jefferson wta".split()
BOX = (-123.50, 46.80, -121.60, 48.85)  # the map: nobody boards or leaves a vehicle outside it
RIDES, BUFFER, WALK, HUB_WALK, CIRC, MPM, WALK_ONLY = 4, 120, 360, 650, 1.2, 80, 2500

# What the agencies say and their feeds don't (copied by hand from the agencies' notices listed in
# pipeline/config.py): no service at all; only trips leaving inside these hours; one route off.
CLOSED = {"mono": ["20261225"], "et": ["20261225"], "clallam": ["20261225", "20270101"], "island": ["20261225", "20270101"]}
KT_EVE = {"400": "16:25", "403": "16:25", "401": "15:25", "404": "15:25", "402": "15:55", "405": "15:55"}
SHORT = {("mono", "20261224"): ("7:30", "18:00", {}), ("mono", "20270101"): ("10:00", "23:00", {}), ("kt", "20261224"): ("0:00", "16:59", KT_EVE)}
ROUTE_OFF = {("kcm", "20261225"): {"100340"}}


def load(name):
    with open(os.path.join(ROOT, "site/data", name)) as f:
        return json.load(f)


def hm(s):
    return int(s.split(":")[0]) * 3600 + int(s.split(":")[1]) * 60


def secs(s):
    p = s.strip().split(":")
    return int(p[0]) * 3600 + int(p[1]) * 60 + int(p[2]) if len(p) == 3 else None


def meters(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742000 * math.asin(math.sqrt(h))


def clock(s):
    s = int(round(s))
    d, s = divmod(s, 86400)
    return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}" + (f" ({d:+d}d)" if d else "")


class Water:
    def __init__(self):
        from PIL import Image
        d = load("water.json")
        self.meta = {k: d[k] for k in ("z", "x0", "y0", "px", "w", "h")}
        img = Image.open(io.BytesIO(base64.b64decode(d["png"]))).convert("RGBA")
        self.m = bytes(1 if r > 127 else 0 for r in img.tobytes()[0::4])

    def wet(self, la, lo):
        M, n, r = self.meta, 2 ** self.meta["z"], math.radians(la)
        x = math.floor(((lo + 180) / 360 * n - M["x0"]) * M["px"])
        y = math.floor(((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n - M["y0"]) * M["px"])
        return 0 <= x < M["w"] and 0 <= y < M["h"] and self.m[y * M["w"] + x] == 1

    def walkable(self, a, b, d):
        """A straight walk may not run over open water for more than 140 m at a stretch."""
        if d < 100:
            return True
        steps = max(4, math.ceil(d / 25))
        run = 0
        for i in range(steps + 1):
            t = i / steps
            run = run + d / steps if self.wet(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) else 0
            if run > 140:
                return False
        return True


# ------------------------------------------------------------------ the raw feeds
class Feeds:
    def __init__(self, folder, dates):
        self.folder = folder
        need = {d + dt.timedelta(days=i) for d in dates for i in (-1, 0, 1)}
        self.active = {d: set() for d in need}   # date -> {(key, service)}
        self.trips, self.stops, self.rules, self.info = {}, {}, collections.defaultdict(list), {}
        self.hub_stops, self.pickups = set(), collections.Counter()
        for key in KEYS:
            self.read(key, need)

    def read(self, key, need):
        path = os.path.join(self.folder, key + ".zip")
        z = zipfile.ZipFile(path)

        def rows(name):
            return csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8-sig"), skipinitialspace=True) if name in z.namelist() else []

        self.info[key] = dt.datetime.fromtimestamp(os.path.getmtime(path)).strftime("%b %d %H:%M")
        cal = list(rows("calendar.txt"))
        exc = collections.defaultdict(list)
        for r in rows("calendar_dates.txt"):
            exc[r["date"]].append(r)
        days = "monday tuesday wednesday thursday friday saturday sunday".split()
        for d in need:
            ymd = d.strftime("%Y%m%d")
            on = {r["service_id"] for r in cal if r[days[d.weekday()]] == "1" and r["start_date"] <= ymd <= r["end_date"]}
            for r in exc.get(ymd, []):
                (on.add if r["exception_type"] == "1" else on.discard)(r["service_id"])
            if ymd in CLOSED.get(key, ()):
                on = set()
            self.active[d] |= {(key, s) for s in on}
        routes = {r["route_id"]: r for r in rows("routes.txt")}
        if key == "amtrak":
            routes = {k: r for k, r in routes.items() if "Cascades" in r.get("route_long_name", "")}
        tz = next((r["agency_timezone"] for r in rows("agency.txt") if key != "amtrak" or r.get("agency_name") == "Amtrak"), "America/Los_Angeles")
        ref = dt.datetime(2026, 12, 24, 12)
        shift = -int((ZoneInfo(tz).utcoffset(ref) - TZ.utcoffset(ref)).total_seconds())
        sid = lambda v: f"{key}-" + re.sub(r"[^A-Za-z0-9]+", "-", str(v)).strip("-")  # noqa: E731
        for r in rows("stops.txt"):
            if r.get("stop_lat"):
                self.stops[sid(r["stop_id"])] = (float(r["stop_lat"]), float(r["stop_lon"]), r.get("stop_name", ""))
        wanted = set().union(*self.active.values())
        trips = {r["trip_id"]: r for r in rows("trips.txt") if r["route_id"] in routes and (key, r["service_id"]) in wanted}
        st = collections.defaultdict(list)
        for r in rows("stop_times.txt"):
            if r["trip_id"] in trips and r.get("stop_id"):
                a, d = secs(r.get("arrival_time", "")), secs(r.get("departure_time", ""))
                a, d = (a if a is not None else d), (d if d is not None else a)
                pu, do = (r.get("pickup_type") or "").strip(), (r.get("drop_off_type") or "").strip()
                if pu in ("2", "3") or do in ("2", "3"):
                    self.pickups[key] += 1
                st[r["trip_id"]].append([int(r["stop_sequence"]), sid(r["stop_id"]), a, d, pu != "1", do != "1"])
        for tid, t in trips.items():
            v = sorted(st.get(tid, []))
            if len(v) < 2 or any(x[1] not in self.stops for x in v):
                continue
            timed = [i for i, x in enumerate(v) if x[3] is not None]
            if len(timed) < 2:
                continue
            for i, j in zip(timed, timed[1:]):          # untimed stops: evenly between the timed ones
                for k in range(i + 1, j):
                    v[k][2] = v[k][3] = round(v[i][3] + (v[j][2] - v[i][3]) * (k - i) / (j - i))
            v = v[timed[0]:timed[-1] + 1]
            prev = None
            for x in v:                                  # a day added by mistake inside one trip (Amtrak)
                off = 0
                if prev is not None and x[3] - prev > 8 * 3600:
                    off = min((o for o in (86400, 82800, 90000) if 0 <= x[3] - o - prev <= 8 * 3600), key=lambda o: x[3] - o - prev, default=0)
                x[2] -= off
                x[3] -= off
                prev = x[3]
            for x in v:
                x[2] += shift
                x[3] += shift
            if not 0 < v[-1][3] - v[0][3] <= 16 * 3600:
                continue
            rt = routes[t["route_id"]]
            self.trips[(key, tid)] = {"key": key, "id": tid, "route": t["route_id"], "svc": (key, t["service_id"]),
                                      "block": (t.get("block_id") or "").strip(), "v": v,
                                      "name": rt.get("route_short_name") or rt.get("route_long_name")}
            typ, name = rt.get("route_type"), (rt.get("route_long_name", "") + " " + rt.get("route_short_name", ""))
            if typ in ("2", "4") or key == "mono" or (key == "st" and typ == "0" and "Streetcar" not in name):
                self.hub_stops.update(x[1] for x in v)
        for r in rows("transfers.txt"):
            if (r.get("min_transfer_time") or "").strip() and float(r["min_transfer_time"]) > 0:
                f, t = (sid(r[c]) if r.get(c) else "" for c in ("from_stop_id", "to_stop_id"))
                fr, to = ((key, r[c]) if r.get(c) else None for c in ("from_route_id", "to_route_id"))
                self.rules[(f, t)].append((fr, to, int(float(r["min_transfer_time"]))))

    def on_date(self, date):
        """[(offset, trip)] for the planned date: yesterday's (still running), today's, tomorrow morning's."""
        out = []
        for off, d in ((-86400, date - dt.timedelta(days=1)), (0, date), (86400, date + dt.timedelta(days=1))):
            ymd = d.strftime("%Y%m%d")
            on = self.active[d]
            for t in self.trips.values():
                if t["svc"] not in on or t["route"] in ROUTE_OFF.get((t["key"], ymd), ()):
                    continue
                short = SHORT.get((t["key"], ymd))
                if short and not hm(short[0]) <= t["v"][0][3] <= hm(short[2].get(t["route"], short[1])):
                    continue
                if (off < 0 and t["v"][-1][3] + off < -12 * 3600) or (off > 0 and t["v"][0][3] > 30 * 3600):
                    continue
                out.append((off, t))
        return out


# ------------------------------------------------------------------ the independent search
class Scan:
    def __init__(self, feeds, water, stations):
        self.F, self.water = feeds, water
        inbox = lambda s: BOX[0] <= self.F.stops[s][1] <= BOX[2] and BOX[1] <= self.F.stops[s][0] <= BOX[3]  # noqa: E731
        served = {x[1] for t in feeds.trips.values() for x in t["v"]}
        self.served = {s for s in served if inbox(s)}
        self.station = {}
        for st in stations:
            for s in st["stops"]:
                self.station[s] = st["id"]
        self.hub = {s for s in self.served if s in feeds.hub_stops or s in self.station}
        self.cell = collections.defaultdict(list)
        for s in self.served:
            self.cell[self.cellof(self.F.stops[s])].append(s)
        self.foot, self.days = {}, {}

    @staticmethod
    def cellof(p):
        return (int(p[0] // 0.01), int(p[1] // 0.015))

    def near(self, p, maxm):
        a, b = self.cellof(p)
        r = int(maxm // 1100) + 1
        for i in range(a - r, a + r + 1):
            for j in range(b - r, b + r + 1):
                for s in self.cell.get((i, j), ()):
                    d = meters(p, self.F.stops[s])
                    if d <= maxm:
                        yield s, d

    def footpaths(self, s):
        if s not in self.foot:
            out = {}
            if s in self.station:
                for q in self.served:
                    if q != s and self.station.get(q) == self.station[s]:
                        out[q] = 60
            p = self.F.stops[s]
            for q, d in self.near(p, HUB_WALK):
                if q == s or q in out:
                    continue
                if d * CIRC <= (HUB_WALK if s in self.hub or q in self.hub else WALK) and self.water.walkable(p, self.F.stops[q], d):
                    out[q] = max(60, round(d * CIRC / MPM * 60))
            self.foot[s] = out
        return self.foot[s]

    def ends(self, p, radii=(1000, 1800, 3500)):
        for R in radii:
            out = {s: d * CIRC / MPM * 60 for s, d in self.near(p, R) if self.water.walkable(p, self.F.stops[s], d)}
            if out:
                return out
        return {}

    def day(self, date):
        if date not in self.days:
            trips = self.F.on_date(date)
            conns = []
            for n, (off, t) in enumerate(trips):
                v = t["v"]
                for i in range(len(v) - 1):
                    u, w = v[i], v[i + 1]
                    conns.append((u[3] + off, n, i, w[2] + off, u[1], w[1], u[4] and u[1] in self.served, w[5] and w[1] in self.served))
            conns.sort()
            # the same vehicle goes on as another route (block_id): the rider may stay aboard
            blocks = collections.defaultdict(list)
            for n, (off, t) in enumerate(trips):
                if t["block"]:
                    blocks[(t["key"], t["block"], t["svc"][1], off)].append((t["v"][0][3], t["v"][-1][3], n))
            before = collections.defaultdict(list)
            for v in blocks.values():
                v.sort()
                for (_, end, a), (start, _, b) in zip(v, v[1:]):
                    ta, tb = trips[a][1], trips[b][1]
                    x, y = ta["v"][-1][1], tb["v"][0][1]
                    if ta["route"] != tb["route"] and -60 <= start - end <= 900 and (x == y or meters(self.F.stops[x], self.F.stops[y]) <= 150):
                        before[b].append(a)
            self.days[date] = (trips, conns, [c[0] for c in conns], before)
        return self.days[date]

    def earliest(self, date, t0, access, egress, limit=None, foot=True):
        """(arrival at the destination, legs) leaving the origin at t0; (inf, None) if none."""
        trips, conns, deps, before = self.day(date)
        rules = self.F.rules
        ready = [dict() for _ in range(RIDES)]   # ready[k][stop] = [(time there, from route, label)]
        best = [dict() for _ in range(RIDES + 1)]
        aboard, finished = {}, {}                # trip -> (rides, board stop, board time, label before)
        for s, w in access.items():
            ready[0][s] = [(t0 + w, None, None)]
        target, found = (limit if limit is not None else t0 + 30 * 3600), None

        def arrive(k, s, when, route, label):
            lst = ready[k].setdefault(s, [])
            for i, (w, r, _) in enumerate(lst):
                if r == route or (s, s) not in rules and ("", s) not in rules:
                    if when < w:
                        lst[i] = (when, route, label)
                    return
            lst.append((when, route, label))

        for c in range(bisect.bisect_left(deps, t0), len(conns)):
            dep, n, i, arr, u, v, can_on, can_off = conns[c]
            if dep >= target:
                break
            trip = trips[n][1]
            on = aboard.get(n)
            if i == 0 and n in before:
                for a in before[n]:
                    f = finished.get(a)
                    if f and f[0] < RIDES and (on is None or f[0] + 1 < on[0]):
                        on = aboard[n] = (f[0] + 1, u, dep, f[1])
            if can_on:
                route = (trip["key"], trip["route"])
                for k in range(RIDES if on is None else on[0] - 1):
                    for when, fr, label in ready[k].get(u, ()):
                        need = when
                        if fr is not None:
                            need += BUFFER
                            if rules:
                                for key in ((u, u), ("", u), (u, ""), ("", "")):
                                    for ra, rb, sec in rules.get(key, ()):
                                        if (ra is None or ra == fr) and (rb is None or rb == route):
                                            need = max(need, when + sec)
                        if need <= dep:
                            on = aboard[n] = (k + 1, u, dep, label)
                            break
                    if on is not None and on[0] == k + 1:
                        break
            if on is None:
                continue
            k = on[0]
            last = i == len(trip["v"]) - 2
            label = (n, on[1], on[2], v, arr, on[3])
            if last:
                if n not in finished or k < finished[n][0]:
                    finished[n] = (k, label)
            if not can_off or arr >= best[k].get(v, 1e18):
                continue
            best[k][v] = arr
            if v in egress and arr + egress[v] < target:
                target, found = arr + egress[v], label
            if k < RIDES:
                route = (trip["key"], trip["route"])
                arrive(k, v, arr, route, label)
                for q, w in (self.footpaths(v) if foot else {}).items():
                    arrive(k, q, arr + w, route, label)
        if found is None:
            return math.inf, None
        legs = []
        while found:
            n, u, dep, v, arr, found = found
            off, t = trips[n]
            legs.append({"trip": f"{t['key']}|{t['id']}", "route": t["name"], "from": u, "to": v, "dep": dep, "arr": arr})
        return target, legs[::-1]

    def latest(self, date, deadline, access, egress):
        """The latest time to leave the origin and arrive by the deadline (30 s grace, as a clock reads)."""
        limit = deadline + 30.5
        lo = deadline - 10 * 3600
        arr, legs = self.earliest(date, lo, access, egress, limit)
        if legs is None:
            return -math.inf, None
        hi = deadline
        while hi - lo > 15:
            mid = (lo + hi) / 2
            _, got = self.earliest(date, mid, access, egress, limit)
            if got:
                lo, legs = mid, got
            else:
                hi = mid
        leave = legs[0]["dep"] - access.get(legs[0]["from"], 0)
        return leave, legs


# ------------------------------------------------------------------ places and trips
PLACES = {  # name: (lat, lon, area)
    "Westlake": (47.6114, -122.3373, "sea"), "Capitol Hill": (47.6197, -122.3207, "sea"), "UW Red Square": (47.6560, -122.3094, "sea"),
    "Northgate": (47.7030, -122.3281, "sea"), "Ballard": (47.6687, -122.3845, "sea"), "Fremont": (47.6511, -122.3499, "sea"),
    "Green Lake": (47.6792, -122.3275, "sea"), "Seattle Center": (47.6219, -122.3517, "sea"), "Magnolia": (47.6394, -122.3992, "sea"),
    "Alaska Junction": (47.5612, -122.3868, "sea"), "Alki": (47.5793, -122.4103, "sea"), "Columbia City": (47.5598, -122.2867, "sea"),
    "Rainier Beach": (47.5224, -122.2794, "sea"), "Lake City": (47.7196, -122.2956, "sea"), "Greenwood": (47.6906, -122.3553, "sea"),
    "White Center": (47.5176, -122.3548, "sea"), "Harborview": (47.6043, -122.3238, "sea"), "Madison Park": (47.6345, -122.2790, "sea"),
    "Colman Dock": (47.6027, -122.3380, "sea"), "King Street Station": (47.5990, -122.3300, "sea"), "SeaTac Airport": (47.4441, -122.3016, "sea"),
    "Bellevue TC": (47.6155, -122.1950, "east"), "Redmond": (47.6740, -122.1215, "east"), "Kirkland": (47.6766, -122.2060, "east"),
    "Issaquah": (47.5350, -122.0370, "east"), "Snoqualmie": (47.5290, -121.8270, "east"), "North Bend": (47.4957, -121.7868, "east"),
    "Sammamish": (47.6163, -122.0356, "east"), "Duvall": (47.7423, -121.9857, "east"), "Woodinville": (47.7543, -122.1635, "east"),
    "Bothell": (47.7601, -122.2054, "east"), "Mercer Island": (47.5870, -122.2330, "east"), "Crossroads": (47.6180, -122.1310, "east"),
    "Renton": (47.4799, -122.2079, "south"), "Kent": (47.3840, -122.2350, "south"), "Auburn": (47.3073, -122.2285, "south"),
    "Federal Way": (47.3130, -122.3060, "south"), "Burien": (47.4700, -122.3389, "south"), "Enumclaw": (47.2043, -121.9915, "south"),
    "Maple Valley": (47.3670, -122.0440, "south"), "Puyallup": (47.1918, -122.2940, "south"), "Tacoma Dome": (47.2396, -122.4276, "south"),
    "Downtown Tacoma": (47.2529, -122.4443, "south"), "Tacoma Community College": (47.2445, -122.5158, "south"),
    "Lakewood": (47.1560, -122.5010, "south"), "PLU Parkland": (47.1450, -122.4420, "south"), "Gig Harbor": (47.3290, -122.5800, "south"),
    "Olympia": (47.0450, -122.8993, "oly"), "Lacey": (47.0430, -122.8230, "oly"), "Tumwater": (47.0073, -122.9093, "oly"),
    "Evergreen College": (47.0730, -122.9770, "oly"), "Yelm": (46.9421, -122.6060, "oly"),
    "Lynnwood": (47.8157, -122.2943, "north"), "Edmonds": (47.8110, -122.3830, "north"), "Everett Station": (47.9752, -122.1975, "north"),
    "Everett Mall": (47.9130, -122.2200, "north"), "Mountlake Terrace": (47.7850, -122.3147, "north"), "Marysville": (48.0518, -122.1771, "north"),
    "Arlington": (48.1990, -122.1250, "north"), "Stanwood": (48.2410, -122.3700, "north"), "Mukilteo": (47.9480, -122.3040, "north"),
    "Monroe": (47.8550, -121.9710, "north"), "Paine Field": (47.9230, -122.2730, "north"), "Aurora Village": (47.7745, -122.3430, "north"),
    "Mount Vernon": (48.4180, -122.3345, "skagit"), "Burlington": (48.4730, -122.3250, "skagit"), "Anacortes": (48.5126, -122.6127, "skagit"),
    "Sedro-Woolley": (48.5039, -122.2361, "skagit"),
    "Bellingham": (48.7500, -122.4770, "wta"), "WWU": (48.7340, -122.4866, "wta"), "Lynden": (48.8460, -122.4520, "wta"),
    "Ferndale": (48.8465, -122.5910, "wta"), "Fairhaven": (48.7200, -122.5030, "wta"), "Bellis Fair": (48.7860, -122.4890, "wta"),
    "Oak Harbor": (48.2932, -122.6432, "isl"), "Coupeville": (48.2199, -122.6857, "isl"), "Clinton": (47.9760, -122.3520, "isl"),
    "Langley": (48.0400, -122.4060, "isl"), "Freeland": (48.0100, -122.5260, "isl"),
    "Bremerton": (47.5650, -122.6270, "kit"), "Silverdale": (47.6500, -122.6940, "kit"), "Poulsbo": (47.7359, -122.6465, "kit"),
    "Winslow": (47.6250, -122.5200, "kit"), "Kingston": (47.7960, -122.4970, "kit"), "Port Orchard": (47.5400, -122.6370, "kit"),
    "Southworth": (47.5110, -122.4970, "kit"), "Belfair": (47.4500, -122.8280, "mason"), "Shelton": (47.2130, -123.1000, "mason"),
    "Vashon town": (47.4472, -122.4598, "vashon"), "Tahlequah": (47.3340, -122.5080, "vashon"),
    "Port Townsend": (48.1170, -122.7604, "pen"), "Port Ludlow": (47.9260, -122.6830, "pen"), "Port Angeles": (48.1181, -123.4307, "pen"),
    "Sequim": (48.0795, -123.1018, "pen"), "Friday Harbor": (48.5345, -123.0160, "sj"),
}
NEIGHBOURS = {"sea": "sea east north south vashon", "east": "east sea north south", "south": "south sea east oly",
              "oly": "oly south mason", "north": "north sea east skagit isl", "skagit": "skagit north wta isl",
              "wta": "wta skagit", "isl": "isl skagit north", "kit": "kit sea mason pen", "mason": "mason oly kit",
              "vashon": "vashon sea south kit", "pen": "pen kit isl", "sj": "skagit"}
FERRY = [("Colman Dock", "Winslow"), ("Westlake", "Poulsbo"), ("Bremerton", "Capitol Hill"), ("Winslow", "UW Red Square"),
         ("Kingston", "Edmonds"), ("Lynnwood", "Kingston"), ("Clinton", "Everett Station"), ("Mukilteo", "Langley"),
         ("Vashon town", "Alaska Junction"), ("Alaska Junction", "Vashon town"), ("Vashon town", "Westlake"), ("Tahlequah", "Downtown Tacoma"),
         ("Port Orchard", "Colman Dock"), ("Southworth", "SeaTac Airport"), ("Port Townsend", "Coupeville"), ("Friday Harbor", "Anacortes"),
         ("Anacortes", "Friday Harbor"), ("Columbia City", "Winslow"), ("Silverdale", "Bellevue TC"), ("Port Townsend", "Winslow")]
LONG = [("Olympia", "Westlake"), ("Everett Station", "Tacoma Dome"), ("Bellingham", "Westlake"), ("Mount Vernon", "UW Red Square"),
        ("SeaTac Airport", "Redmond"), ("Ballard", "SeaTac Airport"), ("North Bend", "Capitol Hill"), ("Enumclaw", "Bellevue TC"),
        ("Gig Harbor", "Westlake"), ("Oak Harbor", "Mount Vernon"), ("Bellingham", "Everett Station"), ("Lakewood", "Northgate"),
        ("Shelton", "Olympia"), ("Port Angeles", "Sequim"), ("Sequim", "Port Townsend"), ("Belfair", "Bremerton"),
        ("Stanwood", "Lynnwood"), ("Duvall", "Redmond"), ("Yelm", "Tacoma Dome"), ("King Street Station", "Bellingham"),
        ("Everett Station", "King Street Station"), ("Fairhaven", "WWU"), ("Puyallup", "Kirkland"), ("Monroe", "Ballard")]
WHEN = [("20261230", "weekday"), ("20261230", "weekday"), ("20261230", "weekday"), ("20261226", "saturday"), ("20261227", "sunday"),
        ("20261225", "christmas"), ("20270101", "newyear"), ("20261224", "eve"), ("20261231", "nye")]
TIMES = {"early": (4.3, 6.2), "morning": (6.5, 9), "midday": (10, 14.5), "pm": (15, 18.5), "evening": (19, 21.5), "late": (22, 23.4),
         "midnight": (23.55, 24.7)}


def queries(n, seed):
    rng = random.Random(seed)
    pairs = []
    areas = collections.defaultdict(list)
    for name, p in PLACES.items():
        areas[p[2]].append(name)
    for i, a in enumerate(rng.sample(list(PLACES), len(PLACES))):   # every place once as an origin
        others = [x for area in NEIGHBOURS[PLACES[a][2]].split() for x in areas[area] if x != a]
        own = [x for x in areas[PLACES[a][2]] if x != a]
        pairs.append((a, rng.choice(own if own and i % 2 else others)))
    pairs = FERRY + LONG + pairs
    while len(pairs) < n:
        a = rng.choice(list(PLACES))
        pairs.append((a, rng.choice([x for area in NEIGHBOURS[PLACES[a][2]].split() for x in areas[area] if x != a])))
    rng.shuffle(pairs)
    out = []
    bands = list(TIMES)
    for i, (a, b) in enumerate(pairs[:n]):
        ymd, kind = WHEN[i % len(WHEN)]
        if os.environ.get("PLANNER_DATES"):
            ymd = os.environ["PLANNER_DATES"].split(",")[i % len(os.environ["PLANNER_DATES"].split(","))]
        band = bands[(i // len(WHEN) + i) % len(bands)]
        t = int(rng.uniform(*TIMES[band]) * 60) * 60
        mode = "arrive" if i % 3 == 2 else "leave"
        if mode == "arrive":
            t += 3600
        date = dt.date(int(ymd[:4]), int(ymd[4:6]), int(ymd[6:]))
        wall = dt.datetime.combine(date, dt.time()) + dt.timedelta(seconds=t)   # "midnight" runs into the next date
        out.append({"id": i, "from": a, "to": b, "band": band, "mode": mode, "epochMs": int(wall.replace(tzinfo=TZ).timestamp() * 1000),
                    "date": wall.date().isoformat(), "secs": wall.hour * 3600 + wall.minute * 60,
                    "orig": {"lat": PLACES[a][0], "lon": PLACES[a][1], "name": a}, "dest": {"lat": PLACES[b][0], "lon": PLACES[b][1], "name": b}})
    return out


# ------------------------------------------------------------------ are the raw files the ones the map was built from?
def freshness(F, dates):
    """Every trip on those dates, by (route, first stop, leaves, last stop, ends): raw against schedule.json."""
    S, R = load("schedule.json"), load("routes.json")["routes"]
    for p in S["patterns"]:
        if "b" in p:
            p["s"] = S["patterns"][p["b"]]["s"]
    mapid = {g: r["id"] for r in R for g in r["gtfs"]}
    agency_of = {r["id"]: r["gtfs"][0].split("|")[0] for r in R}
    stats = collections.defaultdict(lambda: [0, 0, 0])   # agency -> same, only raw, only map
    examples = collections.defaultdict(list)
    for d in dates:
        ymd = d.strftime("%Y%m%d")
        base = "saturday" if d.weekday() == 5 else "sunday" if d.weekday() == 6 else "weekday"
        v = S["special"].get(ymd)
        if v is None:
            trips = S["days"][base]
        else:
            V = S["variants"][v]
            drop = set(V["drop"])
            trips = [t for t in S["days"][V["base"]] if S["patterns"][t[0]]["r"] not in drop] + V["add"]
        mine = collections.Counter()
        for pi, s0, du in trips:
            p = S["patterns"][pi]
            mine[(R[p["r"]]["id"], p["s"][0], s0, p["s"][-1], du)] += 1
        raw = collections.Counter()
        for off, t in F.on_date(d):
            if off:
                continue
            key = f"{t['key']}|{t['route']}"
            x = t["v"]
            raw[(mapid.get(key, "NOT ON MAP " + key), x[0][1], int(x[0][3]), x[-1][1], int(x[-1][3] - x[0][3]))] += 1
        for k, n in (mine & raw).items():
            stats[agency_of[k[0]]][0] += n
        for side, extra in ((1, raw - mine), (2, mine - raw)):
            for k, n in extra.items():
                ag = agency_of.get(k[0]) or k[0].split()[-1].split("|")[0]
                stats[ag][side] += n
                examples[(ag, side)].append((ymd, k, n))
    return stats, examples


# ------------------------------------------------------------------ compare
class MapTimes:
    """The map's own times for a stretch of a raw trip (schedule.json read as the page reads it), to explain a difference."""
    def __init__(self):
        self.S, R = load("schedule.json"), load("routes.json")["routes"]
        self.ids = [r["id"] for r in R]
        for p in self.S["patterns"]:
            if "b" in p:
                b = self.S["patterns"][p["b"]]
                p["s"] = b["s"]
                p.setdefault("tp", b.get("tp"))

    def find(self, date, route, u, v, dep):
        S, ymd = self.S, date.strftime("%Y%m%d")
        base = "saturday" if date.weekday() == 5 else "sunday" if date.weekday() == 6 else "weekday"
        k = S["special"].get(ymd)
        trips = S["days"][base]
        if k is not None:
            V = S["variants"][k]
            drop = set(V["drop"])
            trips = [t for t in S["days"][V["base"]] if S["patterns"][t[0]]["r"] not in drop] + V["add"]
        best = None
        for pi, s0, du in trips:
            p = S["patterns"][pi]
            if self.ids[p["r"]] != route or u not in p["s"]:
                continue
            i = p["s"].index(u)
            if v not in p["s"][i + 1:]:
                continue
            j = p["s"].index(v, i + 1)

            def at(n):
                raw, tp = s0 + p["f"][n] * du, p.get("tp")
                snap = round(raw / 60) * 60
                return snap if (tp == 1 or (tp and n in tp)) and abs(raw - snap) <= 22 else round(raw)
            got = (at(i), at(j) - (p["w"][j] if p.get("w") else 0))
            if best is None or abs(got[0] - dep) < abs(best[0] - dep):
                best = got
        return best


def verify(F, scan, q, opt, mapid):
    """Every leg of a trip the map offers, looked up in the raw files: that trip, that date, those stops, that order."""
    date = dt.date.fromisoformat(q["date"])
    trips = scan.day(date)[0]
    if not hasattr(scan, "index"):
        scan.index = {}
    if date not in scan.index:
        ix = scan.index[date] = collections.defaultdict(list)
        for off, t in trips:
            for i, x in enumerate(t["v"]):
                ix[(mapid.get(f"{t['key']}|{t['route']}"), x[1])].append((off, t, i))
    bad, prev = [], None
    for n, leg in enumerate(opt["legs"]):
        found = None
        # a stop two agencies share, or one with an older number, has several raw ids
        boards, alights = leg.get("boards") or [leg["board"]], leg.get("alights") or [leg["alight"]]
        for off, t, i in (y for b in boards for y in scan.index[date].get((leg["route"], b), ())):
            x = t["v"]
            if not x[i][4]:
                continue
            for j in range(i + 1, len(x)):
                if x[j][1] in alights and x[j][5]:
                    err = max(abs(x[i][3] + off - leg["dep"]), abs(x[j][2] + off - leg["arr"]))
                    if found is None or err < found[0]:
                        found = (err, x[i][3] + off, x[j][2] + off, f"{t['key']}|{t['id']}")
        if found is None:
            bad.append(f"leg {n + 1} {leg['route']} {leg['board']}>{leg['alight']} {clock(leg['dep'])}: no such trip in the raw file")
            prev = None
            continue
        err, rdep, rarr, tid = found
        # the map's own times between timepoints are typical ones (within 45 s); the rider's clock reads minutes
        if err > 75:
            bad.append(f"leg {n + 1} {leg['route']} {tid}: map {clock(leg['dep'])}-{clock(leg['arr'])}, raw {clock(rdep)}-{clock(rarr)}")
        if prev and not leg["stayOn"]:
            walk = max(60, round(leg["walk"] / MPM * 60)) if leg["walk"] else 0
            spare = rdep - prev[0] - walk
            if spare < BUFFER - 45:
                bad.append(f"change before leg {n + 1}: {spare} s spare in the raw times ({prev[1]} arrives {clock(prev[0])}, {tid} leaves {clock(rdep)}, walk {walk} s)")
        prev = (rarr, tid)
    return bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--feeds", default=os.path.join(ROOT, ".cache/gtfs/feeds"))
    ap.add_argument("-n", type=int, default=150)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--freshness-only", action="store_true")
    ap.add_argument("--show", type=int, action="append", default=[])
    ap.add_argument("--json")
    a = ap.parse_args()
    t0 = time.time()
    qs = queries(a.n, a.seed)
    dates = sorted({dt.date.fromisoformat(q["date"]) for q in qs})
    F = Feeds(a.feeds, dates)
    water = Water()
    stops = load("stops.json")
    scan = Scan(F, water, stops["stations"])
    print(f"raw feeds read in {time.time() - t0:.0f} s; downloaded " + ", ".join(f"{k} {v}" for k, v in F.info.items()))
    if F.pickups:
        print("stop times with pickup/drop-off by arrangement (boardable on both sides):", dict(F.pickups))
    stats, examples = freshness(F, dates)
    print(f"trips on {len(dates)} dates ({', '.join(d.strftime('%b %d') for d in dates)}), same / only raw / only map:")
    for ag, (same, r, m) in sorted(stats.items()):
        print(f"  {ag:10s} {same:7d} {r:6d} {m:6d}")
        if r or m:
            for side, word in ((1, "raw"), (2, "map")):
                ex = examples.get((ag, side), [])
                byroute = collections.Counter()
                for ymd, k, n in ex:
                    byroute[(k[0], ymd)] += n
                if ex:
                    print(f"      only {word}: " + "; ".join(f"{r_} {d} x{n}" for (r_, d), n in byroute.most_common(5))
                          + f"; e.g. {ex[0][1][1]} {clock(ex[0][1][2])} -> {ex[0][1][3]}")
    if a.freshness_only:
        return

    with tempfile.TemporaryDirectory() as tmp:
        qf, wf = os.path.join(tmp, "q.json"), os.path.join(tmp, "water.bin")
        now = int(dt.datetime(2026, 12, 1, tzinfo=TZ).timestamp() * 1000)
        json.dump({"queries": qs, "water": water.meta, "now": now}, open(qf, "w"))
        open(wf, "wb").write(water.m)
        node = os.environ.get("NODE") or ("/opt/homebrew/bin/node" if os.path.exists("/opt/homebrew/bin/node") else "node")
        res = subprocess.run([node, os.path.join(ROOT, os.environ.get("PLANNER_RUN", "tools/planner_vs_gtfs_run.js")), qf, wf], capture_output=True, text=True)
        if res.returncode:
            sys.exit(res.stderr[-3000:])
    answers = json.loads(res.stdout)
    print(f"map side done at {time.time() - t0:.0f} s; slowest plan {max(x['ms'] for x in answers)} ms")

    R = load("routes.json")["routes"]
    mapid = {g: r["id"] for r in R for g in r["gtfs"]}
    # (route, date) whose trips differ because the raw files and the map's are not the same download. Not these:
    # a route the map lacks, and the agencies' own days the committed data may not have yet.
    ours = lambda r_, ymd: r_.startswith("NOT ON MAP") or (ymd == "20261224" and r_.startswith("kt-")) or (ymd == "20261225" and "south-lake-union" in r_)  # noqa: E731
    changed = {(k[0], ymd) for ex in examples.values() for ymd, k, _ in ex if not ours(k[0], ymd)}
    print("left out where used (raw file and map data disagree):", ", ".join(sorted({r_ for r_, _ in changed})) or "nothing")
    feed_of = {r["id"]: r["gtfs"][0].split("|")[0] for r in R}
    raw_route = {f"{t['key']}|{t['id']}": t["route"] for t in F.trips.values()}
    tally, rides_hist, rows, legbad, used = collections.Counter(), collections.Counter(), [], [], collections.Counter()
    for q, m in zip(qs, answers):
        date = dt.date.fromisoformat(q["date"])
        o, d = (q["orig"]["lat"], q["orig"]["lon"]), (q["dest"]["lat"], q["dest"]["lon"])
        access, egress = scan.ends(o), scan.ends(d)
        direct = meters(o, d) * CIRC
        walk_s = round(direct / MPM) * 60 if direct <= WALK_ONLY and water.walkable(o, d, meters(o, d)) else None
        # walks to and from stops in whole minutes, as the map's cards count them
        eg = {s: round(w / 60) * 60 for s, w in egress.items()}
        ac = {s: round(w) for s, w in access.items()}
        if q["mode"] == "leave":
            val, legs = scan.earliest(date, q["secs"], ac, eg)
            # the map's "least walking" search: close stops first, no walk between stops. With the nearest
            # stop 800-1000 m off it reaches to 1500 m, further than the main search
            near = lambda p: scan.ends(p, (450, 800, 1500))  # noqa: E731, B023
            v2, l2 = scan.earliest(date, q["secs"], {s: round(w) for s, w in near(o).items()},
                                   {s: round(w / 60) * 60 for s, w in near(d).items()}, limit=None if math.isinf(val) else val, foot=False)
            if v2 < val:
                val, legs = v2, l2
            if walk_s is not None and q["secs"] + walk_s <= val:
                val, legs = q["secs"] + walk_s, []
            cands = [x["arrivalSec"] for x in m["options"]] + ([m["walk"]["arrivalSec"]] if m["walk"] else [])
            got = min(cands) if cands else math.inf
            worse = got - val          # > 0: the map arrives later than it could
        else:
            val, legs = scan.latest(date, q["secs"], ac, eg)
            if walk_s is not None and q["secs"] - walk_s >= val:
                val, legs = q["secs"] - walk_s, []
            cands = [x["departSec"] for x in m["options"]] + ([m["walk"]["departSec"]] if m["walk"] else [])
            got = max(cands) if cands else -math.inf
            worse = val - got          # > 0: the map says leave earlier than needed
        if math.isinf(val) and math.isinf(got):
            kind, worse = "exact", 0
            tally["neither finds a trip"] += 1
        else:
            kind = "exact" if abs(worse) <= 30 else "within 2 min" if abs(worse) <= 120 else "differ"
        best = (min(m["options"], key=lambda x: x["arrivalSec"]) if q["mode"] == "leave" else max(m["options"], key=lambda x: x["departSec"])) if m["options"] else None
        days = [(date + dt.timedelta(days=i)).strftime("%Y%m%d") for i in (-1, 0, 1)]
        named = {(mapid.get(f"{l['trip'].split('|')[0]}|{raw_route[l['trip']]}"), int((l["dep"] // 86400))) for l in legs or []}
        named |= {(l["route"], int(l["dep"] // 86400)) for l in (best or {}).get("legs", [])}
        if any((r_, days[off + 1]) in changed for r_, off in named if -1 <= off <= 1):
            tally["left out"] += 1
            continue
        used.update({l["trip"].split("|")[0] for l in legs or []} | {feed_of[l["route"]] for l in (best or {}).get("legs", [])})
        tally[kind] += 1
        rides_hist[len(best["legs"]) if best else 0] += 1
        for i, opt in enumerate(m["options"]):
            tally["map trips checked"] += 1
            bad = verify(F, scan, q, opt, mapid)
            if bad and not any((l["route"], (date + dt.timedelta(days=int(l["dep"] // 86400))).strftime("%Y%m%d")) in changed for l in opt["legs"]):
                legbad.append((q, i, bad))
        row = {"q": q, "kind": kind, "worse": worse, "ind": val, "map": got, "legs": legs, "best": best, "m": m, "access": ac, "egress": eg}
        if kind == "differ" or q["id"] in a.show:
            rows.append(row)
    print(f"done at {time.time() - t0:.0f} s")
    n = tally["exact"] + tally["within 2 min"] + tally["differ"]
    print(f"\n{n} trips compared: {tally['exact']} exact (30 s), {tally['within 2 min']} within 2 min, {tally['differ']} differ"
          f" ({tally['neither finds a trip']} of the exact: neither side finds one); {tally['left out']} left out")
    print("rides in the map's best trip:", dict(sorted(rides_hist.items())), "  feeds used:", dict(used.most_common()))
    print("modes:", dict(collections.Counter(q["mode"] for q in qs)), " bands:", dict(collections.Counter(q["band"] for q in qs)))

    times = MapTimes()

    def place(s):
        return f"{F.stops[s][2]} [{s}]" if s in F.stops else s

    for r in rows:
        q = r["q"]
        print(f"\n#{q['id']} {q['from']} -> {q['to']}, {q['date']} {q['mode']} {clock(q['secs'])} ({q['band']}): {r['kind']} {r['worse']:+.0f} s; "
              f"raw {clock(r['ind']) if not math.isinf(r['ind']) else 'none'}, map {clock(r['map']) if not math.isinf(r['map']) else 'none'}")
        date = dt.date.fromisoformat(q["date"])
        for l in r["legs"] or []:
            off = int(l["dep"] // 86400)
            mid = mapid.get(f"{l['trip'].split('|')[0]}|{raw_route[l['trip']]}")
            g = times.find(date + dt.timedelta(days=off), mid, l["from"], l["to"], l["dep"] - off * 86400)
            has = f"map's timetable {clock(g[0] + off * 86400)}-{clock(g[1] + off * 86400)}" if g else "NOT in map's timetable"
            print(f"    raw {l['route']:8s} {l['trip']:28s} {clock(l['dep'])} {place(l['from'])} -> {clock(l['arr'])} {place(l['to'])}; {has}")
        for l in (r["best"] or {}).get("legs", []):
            print(f"    map {l['route']:18s} {clock(l['dep'])} {place(l['board'])} -> {clock(l['arr'])} {place(l['alight'])}" + (f" walk {l['walk']}" if l["walk"] else ""))
    print(f"\nlegs the raw files don't bear out: {len(legbad)} of {tally['map trips checked']} map trips")
    for q, i, bad in legbad:
        print(f"  #{q['id']} {q['from']} -> {q['to']} {q['date']} option {i + 1}: " + " | ".join(bad))
    if a.json:
        json.dump([{k: v for k, v in r.items()} for r in rows], open(a.json, "w"), default=str)


if __name__ == "__main__":
    main()
