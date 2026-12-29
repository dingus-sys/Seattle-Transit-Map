"""Refuses data that breaks a rule of docs/rebuild/DATA.md.

    python3 -m maker.check <folder>          prints every broken rule; exit code 1 if there is one

Standard library only, so it runs anywhere, also in the step that publishes the site.
"""
import collections, hashlib, json, math, os, sys
from pathlib import Path

REGION = (-123.9, 46.5, -121.1, 49.15)                     # west, south, east, north: everything the map may draw
LIMITS = os.path.join(os.path.dirname(__file__), "limits.json")
WIDE = {"link", "link1", "link2", "linkT", "sounder", "amtrak", "streetcar", "monorail", "ferry", "wsf", "watertaxi"}   # platforms and docks lie farther from the line than a bus stop
NEAR, NEAR_WIDE, END, STEP = 25, 60, 60, 5                 # meters

# ---- the shape of every file ----
class Ref:                                                 # a position in another list
    def __init__(self, to): self.to = to
class Maybe:
    def __init__(self, of): self.of = of
class Row(tuple): pass                                     # a list with a fixed meaning for each place
class Map:                                                 # a dictionary with any keys
    def __init__(self, of): self.of = of
SIGNED = "signed"                                          # a street number plus 1, minus when driven backwards
KIND = "kind"
WAY = {"dir": int, "to": str, "via": Maybe(str), "path": [SIGNED], "stops": [Row((Ref("stops"), float))]}
SHAPE = {
    "lines": {"lines": [{"id": str, "was": [str], "feed": str, "agency": str, "label": str, "name": str, "kind": KIND, "color": str, "live": [str], "url": Maybe(str), "ways": [WAY]}]},
    "network": {"kinds": [str], "streets": [{"p": [int], "row": [Row((KIND, int, [Ref("lines")]))], "shift": float}], "strokes": [Row((KIND, [SIGNED]))],
                "simple": [{"below": float, "p": Map([int])}], "tags": [Row((Ref("streets"), float, float))]},
    "stops": {"stops": [{"id": str, "was": [str], "name": str, "code": Maybe(str), "bay": Maybe(str), "kind": str, "at": Row((float, float)), "place": Maybe(Ref("places")), "live": [str]}],
              "places": [{"id": str, "name": str, "kind": str, "at": Row((float, float)), "stops": [Ref("stops")]}]},
    "times": {"calendars": [str], "rides": [{"line": Ref("lines"), "dir": int, "to": str, "via": Maybe(str), "turns": [Row((int, str, Maybe(str)))], "stops": [Ref("stops")], "shapes": [[int]], "waits": Map(float), "noOn": [int], "noOff": [int], "runs": [[int]]}],
              "stay": [Row((Ref("rides"), int, Ref("rides"), int))], "change": [Row((Ref("stops"), Ref("stops"), int, int, int))], "off": Map([str])},
    "bikes": {"routes": [{"name": str, "kind": str, "miles": float}], "pieces": [{"route": Ref("routes"), "name": str, "s": [[float]]}]},
}


class Report:
    def __init__(self, limits): self.limits, self.found, self.counts, self.stops = limits, collections.defaultdict(list), {}, 0
    def add(self, code, what): self.found[code].append(what)
    def room(self, code):
        """How many are allowed. A limit under 1 is a share of all the stops on lines: a new timetable brings new ways, and a few more of what was there before is no reason to refuse it."""
        most = self.limits.get(code, 0); return int(most * self.stops) if 0 < most < 1 else most
    def done(self):
        self.counts = {c: len(w) for c, w in sorted(self.found.items())}
        self.problems = [(c, w) for c, ws in sorted(self.found.items()) if len(ws) > self.room(c) for w in ws]
        return self


def wrong(value, shape, size, kinds, where):
    """The first place where value doesn't have the shape, or None."""
    if isinstance(shape, Maybe): return None if value is None else wrong(value, shape.of, size, kinds, where)
    if isinstance(shape, Ref): return None if type(value) is int and 0 <= value < size[shape.to] else f"{where}: {value!r} points at nothing in {shape.to}"
    if shape == SIGNED: return None if type(value) is int and 0 < abs(value) <= size["streets"] else f"{where}: {value!r} is no street"
    if shape == KIND: return None if value in kinds else f"{where}: unknown kind {value!r}"
    if shape is float: return None if type(value) in (int, float) and math.isfinite(value) else f"{where}: {value!r} is no number"
    if isinstance(shape, type): return None if type(value) is shape else f"{where}: {value!r} should be {shape.__name__}"
    if isinstance(shape, Row):
        if type(value) is not list or len(value) != len(shape): return f"{where}: {str(value)[:60]} should have {len(shape)} parts"
        return next((w for i, s in enumerate(shape) if (w := wrong(value[i], s, size, kinds, f"{where}[{i}]"))), None)
    if isinstance(shape, Map):
        if type(value) is not dict: return f"{where}: should be a dictionary"
        return next((w for k, v in value.items() if (w := wrong(v, shape.of, size, kinds, f"{where}.{k}"))), None)
    if isinstance(shape, list):
        if type(value) is not list: return f"{where}: should be a list"
        return next((w for i, v in enumerate(value) if (w := wrong(v, shape[0], size, kinds, f"{where}[{i}]"))), None)
    if type(value) is not dict: return f"{where}: should be a dictionary"
    return next((f"{where}: no {k!r}" for k in shape if k not in value), None) or next((w for k, s in shape.items() if (w := wrong(value[k], s, size, kinds, f"{where}.{k}"))), None)


# ---- geometry, in meters around the middle of the region ----
KY = 111195.0; KX = KY * math.cos(math.radians(47.6))
def points(flat):
    x = y = 0; out = []
    for i in range(0, len(flat) - 1, 2):
        x, y = x + flat[i], y + flat[i + 1]; q = (x * 1e-6 * KX, y * 1e-6 * KY)
        if not out or q != out[-1]: out.append(q)
    return out
def meters(at): return at[0] * KX, at[1] * KY
def along(ps):
    d = [0.0]
    for a, b in zip(ps, ps[1:]): d.append(d[-1] + math.dist(a, b))
    return d
def follow(path, streets):
    out = []
    for s in path:
        ps = streets[abs(s) - 1]; ps = ps if s > 0 else ps[::-1]; out += ps[1:] if out and math.dist(out[-1], ps[0]) < .5 else ps
    return out
def gap(path, streets):
    """The two streets of a path that don't touch, or None."""
    end = lambda s, last: streets[abs(s) - 1][-1 if (s > 0) == last else 0]
    return next(((a, b) for a, b in zip(path, path[1:]) if math.dist(end(a, True), end(b, False)) > .5), None)
def spot(ps, ds, m):
    """The point m meters along, and the direction of travel there."""
    i = next((i for i in range(1, len(ds)) if ds[i] >= m), len(ds) - 1); a, b = ps[i - 1], ps[i]; n = ds[i] - ds[i - 1] or 1; t = min(1, max(0, (m - ds[i - 1]) / n))
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), ((b[0] - a[0]) / n, (b[1] - a[1]) / n)
def sidesteps(ps):
    """Places where a line moves over by more than STEP meters, keeps its direction, and moves back within 500 m."""
    runs, start = [], 0
    for i in range(1, len(ps)):                            # straight pieces: points that keep the direction within 8 degrees
        if i == len(ps) - 1 or turn(ps[start], ps[i], ps[i + 1]) > 8 or turn(ps[i - 1], ps[i], ps[i + 1]) > 8:
            if math.dist(ps[start], ps[i]) >= 15: runs.append((ps[start], ps[i]))
            start = i
    steps = []
    for (a, b), (c, d) in zip(runs, runs[1:]):
        n = math.dist(a, b); u = ((b[0] - a[0]) / n, (b[1] - a[1]) / n); m = math.dist(c, d); v = ((d[0] - c[0]) / m, (d[1] - c[1]) / m)
        side = u[0] * (c[1] - b[1]) - u[1] * (c[0] - b[0])
        if u[0] * v[0] + u[1] * v[1] > .97 and math.dist(b, c) < 40 and abs(side) > STEP: steps.append((b, side))
    return [p for (p, s), (q, t) in zip(steps, steps[1:]) if s * t < 0 and math.dist(p, q) < 500]
def turn(a, b, c):
    u, v = (b[0] - a[0], b[1] - a[1]), (c[0] - b[0], c[1] - b[1]); return abs(math.degrees(math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])))


def check(folder, limits=None):
    if limits is None: limits = json.loads(Path(LIMITS).read_text()) if os.path.exists(LIMITS) else {}
    r = Report(limits); d = {}
    # F1: the manifest and its files
    try: m = json.loads(Path(folder, "manifest.json").read_text())
    except (OSError, ValueError) as e: r.add("F1", f"manifest.json can't be read: {e}"); return r.done()
    if m.get("format") != 2: r.add("F1", f"format {m.get('format')!r}, expected 2"); return r.done()
    for name in [*SHAPE, *(n for n in m.get("files", {}) if n not in SHAPE)]:
        f = m.get("files", {}).get(name)
        try: raw = Path(folder, f["path"]).read_bytes()
        except (OSError, TypeError, KeyError): r.add("F1", f"{name}: file missing"); continue
        if len(raw) != f.get("bytes") or hashlib.sha256(raw).hexdigest() != f.get("sha256"): r.add("F1", f"{name}: changed since it was listed"); continue
        if name in SHAPE: d[name] = json.loads(raw)
    if r.found: return r.done()
    # F2: fields, types and references
    body = lambda n, k: len(d[n][k]) if type(d[n].get(k)) is list else 0
    size = {"lines": body("lines", "lines"), "streets": body("network", "streets"), "stops": body("stops", "stops"), "places": body("stops", "places"), "rides": body("times", "rides"), "routes": body("bikes", "routes")}
    for name, shape in SHAPE.items():
        if w := wrong(d[name], shape, size, d["network"].get("kinds") or [], name): r.add("F2", w)
    if r.found: return r.done()
    lines, net, stops, times = d["lines"]["lines"], d["network"], d["stops"]["stops"], d["times"]

    # M1, M2: streets and rows
    streets = [points(s["p"]) for s in net["streets"]]; w, s, e, n = REGION
    for i, ps in enumerate(streets):
        if len(ps) < 2 or not all(w * KX <= x <= e * KX and s * KY <= y <= n * KY for x, y in ps): r.add("M1", f"street {i}")
    if r.found: return r.done()
    for i, st in enumerate(net["streets"]):
        kinds, on = [b[0] for b in st["row"]], [l for b in st["row"] for l in b[2]]
        if not kinds or len(set(kinds)) < len(kinds) or len(set(on)) < len(on): r.add("M2", f"street {i}: {kinds}")
    # M3: strokes
    drawn = collections.Counter((k, abs(x) - 1) for k, path in net["strokes"] for x in path)
    for band in sorted({(b[0], i) for i, st in enumerate(net["streets"]) for b in st["row"]} | set(drawn)):
        have = any(b[0] == band[0] for b in net["streets"][band[1]]["row"])
        if drawn[band] != 1 or not have: r.add("M3", f"{band[0]} on street {band[1]} is drawn {drawn[band]} times" + ("" if have else " and isn't in its row"))
    for k, path in net["strokes"]:
        if g := gap(path, streets): r.add("M3", f"{k}: street {g[0]} doesn't touch street {g[1]}")
    # M4: paths
    bands = [{l: b[1] for b in st["row"] for l in b[2]} for st in net["streets"]]; used = set()
    for l in lines:
        if not l["ways"]: r.add("M7", f"{l['id']} is nowhere on the map")
        ends = {}
        for way in l["ways"]: ends.setdefault(way["dir"], (way["to"], way["via"]))
        if len(set(ends.values())) < len(ends): r.add("W3", f"{l['id']}: both directions say {next(iter(ends.values()))}")
    for i, l in enumerate(lines):
        for way in l["ways"]:
            if g := gap(way["path"], streets): r.add("M4", f"{l['id']} to {way['to']}: street {g[0]} doesn't touch street {g[1]}")
            for x in way["path"]:
                flow = bands[abs(x) - 1].get(i); used.add((abs(x) - 1, i))
                if flow is None: r.add("M4", f"{l['id']} runs on street {abs(x) - 1}, which doesn't list it")
                elif flow * x < 0: r.add("M4", f"{l['id']} runs against the direction of street {abs(x) - 1}")
    for i, b in enumerate(bands):
        for l in b:
            if (i, l) not in used: r.add("M4", f"street {i} lists {lines[l]['id']}, which never runs there")
    # M6: ways that go back and forth: a street driven more than once in the same direction, or turned around on more than twice
    for l in lines:
        for way in l["ways"]:
            twice = [x for x, n in collections.Counter(way["path"]).items() if n > 1]; back = sum(a == -b for a, b in zip(way["path"], way["path"][1:]))
            extra = sum(along(streets[abs(x) - 1])[-1] for x in twice)
            if extra > 1000 or back > 6: r.add("M6", f"{l['id']} to {way['to']}: {extra:.0f} m driven twice, {back} turns on the spot")
    # M5: sidesteps, one for each place
    seen = {}
    for k, path in net["strokes"]:
        for x, y in sidesteps(follow(path, streets)): seen.setdefault((round(x / 30), round(y / 30)), f"{k} at {x / KX:.5f},{y / KY:.5f}")
    for what in seen.values(): r.add("M5", what)

    # S: stops
    r.stops = sum(len(way["stops"]) for l in lines for way in l["ways"])
    for l in lines:
        for way in l["ways"]:
            if not way["path"] or not way["stops"]: continue
            name, at = f"{l['id']} to {way['to']}", [x for _, x in way["stops"]]
            for (a, _), (b, _) in zip(way["stops"], way["stops"][1:]):
                if stops[a]["name"] == stops[b]["name"] and not (stops[a].get("note") or stops[b].get("note")): r.add("S5", f"{name}: {stops[a]['name']} twice in a row")
            if any(b < a for a, b in zip(at, at[1:])): r.add("S2", name); continue
            ps = follow(way["path"], streets); ds = along(ps); wide = l["kind"] in WIDE
            if at[0] > END or at[-1] < ds[-1] - END: r.add("S3", f"{name}: {at[0]:.0f} m before the first stop, {ds[-1] - at[-1]:.0f} m after the last")
            for i, x in way["stops"]:
                (px, py), (ux, uy) = spot(ps, ds, x); q = meters(stops[i]["at"]); off = math.dist(q, (px, py)); left = ux * (q[1] - py) - uy * (q[0] - px)
                if off > (NEAR_WIDE if wide else NEAR): r.add("S1", f"{name}: {stops[i]['id']} {stops[i]['name']} is {off:.0f} m away")
                elif left > 2 and not wide: r.add("S4", f"{name}: {stops[i]['id']} {stops[i]['name']}")

    # W: words
    for who, to in [(l["id"], way["to"]) for l in lines for way in l["ways"]] + [(lines[x["line"]]["id"], to) for x in times["rides"] for to in [x["to"], *(t[1] for t in x["turns"])]]:
        if not to.strip() or " via " in f" {to.lower()} " or len(to) > 40: r.add("W1", f"{who}: {to!r}")
    for what in [x["name"] for x in stops + d["stops"]["places"]]:
        letters = [c for c in what if c.isalpha()]
        if "  " in what or what != what.strip() or len(letters) > 4 and all(c.isupper() for c in letters): r.add("W2", repr(what))

    # T: times
    days, cals = m["days"], times["calendars"]
    if days < 60: r.add("T1", f"only {days} days")
    for i, c in enumerate(cals):
        if len(c) != days or set(c) - {"0", "1"}: r.add("T1", f"calendar {i} has {len(c)} days")
    if "T1" in r.found: return r.done()
    runs = collections.defaultdict(int)                    # which days each line runs, as bits
    bits = [int(c, 2) for c in cals]
    for i, x in enumerate(times["rides"]):
        name = f"{lines[x['line']]['id']} to {x['to']} (ride {i})"
        if any(not 0 < b[0] < len(x["stops"]) for b in x["turns"]) or any(b[0] <= a[0] for a, b in zip(x["turns"], x["turns"][1:])): r.add("T2", f"{name}: its sign changes at no stop")
        if any(len(sh) != len(x["stops"]) or any(b < a for a, b in zip(sh, sh[1:])) for sh in x["shapes"]): r.add("T2", name)
        for run in x["runs"]:
            if len(run) < 3 or not (0 <= run[0] < len(x["shapes"]) and 0 <= run[1] < len(cals)) or not all(0 <= t < 32 * 3600 for t in run[2:]): r.add("T2", f"{name}: run {run[:4]}")
            else: runs[x["line"]] |= bits[run[1]]
    feeds = {f["id"]: f for f in m["feeds"]}; ran = collections.defaultdict(int)
    for i, l in enumerate(lines):
        ran[l["feed"]] |= runs[i]
        if not runs[i] and feeds.get(l["feed"], {}).get("state") != "ended": r.add("T3", l["id"])
    dates = calendar(m["from"], days)
    for f, got in ran.items():
        off = set(times["off"].get(f, [])); missing = [x for k, x in enumerate(dates) if not got >> (days - 1 - k) & 1 and x not in off and x <= feeds.get(f, {}).get("ends", "99999999")]
        if missing: r.add("T4", f"{f}: {', '.join(missing[:5])}" + (f" and {len(missing) - 5} more" if len(missing) > 5 else ""))
    return r.done()


def calendar(first, days):
    import datetime
    d = datetime.date(int(first[:4]), int(first[4:6]), int(first[6:])); return [(d + datetime.timedelta(i)).strftime("%Y%m%d") for i in range(days)]


if __name__ == "__main__":
    report = check(sys.argv[1]); shown = collections.Counter()
    for code, what in report.problems:
        shown[code] += 1
        if shown[code] <= 8: print(f"{code}  {what}")
    print("counted:", ", ".join(f"{c} {n} (limit {report.room(c)})" for c, n in report.counts.items()) or "nothing")
    print("REFUSED" if report.problems else "good"); sys.exit(1 if report.problems else 0)
