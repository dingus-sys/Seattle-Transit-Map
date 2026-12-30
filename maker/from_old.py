"""Today's data (site/data) in the new format. Lets the page be built before the builder is finished, and is the way out if the new data isn't better.

    python3 -m maker.from_old app/data

Streets and lines keep the places they have today; what is new is worked out here: each line's exact way, where it starts
and ends, the order of the rows, every date's own timetable, and names split into destination and way.
"""
import collections, datetime, hashlib, json, math, os, re, sys, time
from pathlib import Path

from .check import KX, KY, along, check, follow, turn
from .curb import curb
from .order import order
from .pack import flat, pack
from .route import Finder, nearest
from .sides import two_sides
from .signs import signs_of
from .tags import tags
from .water import water as wet
from .words import Splitter, at_station, called, tidy

sys.path.insert(0, str(Path(__file__).parent.parent / "pipeline")); from config import FEEDS, REGION                       # noqa: E402  (which agency number the live service gives each feed)
ROOT = Path(__file__).parent.parent; OLD = ROOT / "site" / "data"
KINDS = ["ferry", "wsf", "watertaxi", "dart", "shuttle", "peak", "local", "frequent", "swiftGN", "swiftBL", "swiftOR", "rapidride", "monorail", "streetcar", "sounder", "linkT", "link2", "link1"]   # drawn in this order
LIKE_SHAPE = .3                                             # how much a point of the agency's shape counts beside a stop when a way is looked for: tried .1 to .8, this strays from those shapes the least
LEFT_DOORS = {"metro-g-line"}                               # its buses open on the left too: its stops stand in the middle of Madison Street
BOATS = {"ferry", "wsf", "watertaxi"}; TRACKS = {"sounder", "linkT", "link2", "link1"}; RAILS = TRACKS | {"monorail", "streetcar"}     # streetcars run on the street, with the buses
CACHE = Path(os.environ.get("TRANSIT_CACHE") or Path(__file__).parent.parent / ".cache")       # the agencies' own files, as the old builder downloaded them
MIN_PIECE = 25                                              # don't cut a street closer than this to its end (meters)


def kind(r):
    c = r["cat"]
    if c == "link": return {"1": "link1", "T": "linkT"}.get(r["label"], "link2")
    if c == "swift": return next((k for w, k in (("Orange", "swiftOR"), ("Blue", "swiftBL"), ("Green", "swiftGN")) if w in r["label"] + r["short"] + r["name"]), "swiftBL")
    return "wsf" if c == "ferry" and r["agencyShort"] == "WSF" else "sounder" if c == "amtrak" else c


def spread(work, n):
    """[work(0), ..., work(n - 1)], done by half of this computer's cores where it can split itself in two; one after the other elsewhere."""
    import multiprocessing, threading
    if "fork" not in multiprocessing.get_all_start_methods() or threading.active_count() > 1 or (os.cpu_count() or 1) < 4: return [work(i) for i in range(n)]
    global _work; _work = work
    with multiprocessing.get_context("fork").Pool(max(2, os.cpu_count() // 2)) as pool: return pool.map(_one, range(n), chunksize=4)


def _one(i): return _work(i)


def dates(sched):
    first, days = sched["horizon"]; d = datetime.date(int(first[:4]), int(first[4:6]), int(first[6:])); return [d + datetime.timedelta(i) for i in range(days)]


def day_trips(sched, d):
    """Every (pattern, start, length) that runs on a date: the same rule as schedDayKey in today's page."""
    ymd, base = d.strftime("%Y%m%d"), "saturday" if d.weekday() == 5 else "sunday" if d.weekday() == 6 else "weekday"
    v = sched["special"].get(ymd)
    if v is None: return sched["days"][base]
    v = sched["variants"][v]; drop = set(v["drop"]); return [t for t in sched["days"][v["base"]] if sched["patterns"][t[0]]["r"] not in drop] + v["add"]


def known_roads(roads_of, lines):
    """The roads near these lines: [(line in meters, class, one way?)]. Reading them out of the tiles takes a minute, so the answer is kept until the lines or the tiles change."""
    import pickle, shapely
    where = roads_of.tile_dir()
    if not where: return []
    tiles = sorted((str(p.relative_to(where)), p.stat().st_size) for p in Path(where).glob("*/*.pbf"))
    key = hashlib.sha1(json.dumps([tiles, [g.wkb_hex for g in lines]]).encode()).hexdigest()[:16]; kept = ROOT / ".cache" / f"roads-{key}.pickle"
    if kept.exists(): return pickle.loads(kept.read_bytes())
    roads = [(g, p["class"], bool(p.get("oneway"))) for g, p, *_ in roads_of.load_roads(shapely.STRtree(lines))]; kept.parent.mkdir(exist_ok=True)
    for old in kept.parent.glob("roads-*.pickle"): old.unlink()
    kept.write_bytes(pickle.dumps(roads)); return roads


def tie_bikes(net, routes):
    """Bike lanes hold on to streets by number: after streets were joined they are tied to them again."""
    import build_bikes, tempfile
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "data").mkdir()
        for name, x in (("network", net), ("routes", {"routes": routes})): (Path(d) / "data" / f"{name}.json").write_text(json.dumps(x))
        was, build_bikes.SITE = build_bikes.SITE, d
        try: build_bikes.main()
        finally: build_bikes.SITE = was
        return json.loads((Path(d) / "data" / "bikes.json").read_text())


def path_part(c, at, lo, hi):
    """The agency's shape between its first and last stop."""
    part = [q for q, m in zip(c, at) if lo - 1 <= m <= hi + 1]; return part if len(part) > 1 else c


def driven(path, places, streets, lengths):
    """The way as points, from the first stop to the last."""
    ps = follow(path, streets); at = along(ps); before = sum(lengths[abs(x) - 1][-1] for x in path[:places[-1][0]]); return path_part(ps, at, places[0][1], before + places[-1][1])


def stray(mine, theirs, near=45, step=15):
    """Meters drawn away from the agency's shape, and meters of that shape left out."""
    import numpy as np, shapely
    a, b = shapely.LineString(mine), shapely.LineString(theirs); out = []
    for x, y in ((a, b), (b, a)):
        p = shapely.line_interpolate_point(x, np.arange(0, x.length, step)); out.append(round(int((shapely.distance(p, y) > near).sum()) * step))
    return out


def known_shapes(lines):
    """{line's number: its ways as the agency gives them, laid on the streets by the old builder}"""
    try: d = json.loads((CACHE / "route_shapes_matched.json").read_text())
    except OSError: return {}
    return {i: d[l]["lines"] for i, l in enumerate(lines) if l in d}


def straighten(net, kinds, serves, say):
    """Takes the sideways steps out of the lines on streets (smooth.py). Needs the road tiles the old builder downloads; without them the lines stay as they are, and it says so."""
    try: import numpy as np, shapely, match_shapes as roads_of; from .join import join; from .sea import sea, shore; from .settle import settle; from .smooth import smooth, unhook; from .tracks import tracks
    except ImportError as e: return say(f"lines not smoothed: {e}")
    bus = [i for i, e in enumerate(net["edges"]) if any(kinds[net["lines"][l]] not in BOATS | TRACKS for l in e["l"])]; edges = [net["edges"][i] for i in bus]; f = roads_of.fwd.transform
    roads = known_roads(roads_of, [shapely.LineString(np.column_stack(f(*np.asarray(e["c"], float).T[:2]))) for e in edges])
    if len(roads) < len(edges): return say("lines not smoothed: no road tiles here (set TRANSIT_CACHE)")
    shapes = known_shapes(net["lines"]); edges, done = join(edges, roads, f, roads_of.inv.transform, shapes, {l: at for l, at in serves.items() if l in shapes and kinds[net["lines"][l]] not in BOATS | TRACKS}); say("streets joined", done)
    edges, done = settle(edges, roads, f, roads_of.inv.transform); say("lines put on their roadways", done)
    new, done = smooth(edges, roads, f, roads_of.inv.transform); say("lines smoothed", {k: v for k, v in done.items() if isinstance(v, int)}); new = [{**e, "c": unhook(e["c"])} for e in new]
    kind_of = lambda e: {kinds[net["lines"][l]] for l in e["l"]}; meters = lambda e: {**e, "c": np.column_stack(f(*np.asarray(e["c"], float).T[:2])).tolist()}; rail = [i for i, e in enumerate(net["edges"]) if kind_of(e) <= TRACKS]
    beside, done = tracks([{**meters(net["edges"][i]), "ends": (net["edges"][i]["c"][0], net["edges"][i]["c"][-1])} for i in rail], [{**meters(e), "bands": len(kind_of(e))} for e in new]); say("tracks", done)
    for e in beside:
        ends = {tuple(f(*q)): list(q) for q in e.pop("ends")}; e["c"] = [ends.get(tuple(q)) or [round(float(v), 6) for v in roads_of.inv.transform(*q)] for q in e["c"]]
    wet = [i for i, e in enumerate(net["edges"]) if kind_of(e) <= BOATS]; boats, done = sea([{"p": np.column_stack(f(*np.asarray(net["edges"][i]["c"], float).T[:2])), "l": net["edges"][i]["l"]} for i in wet], shore(OLD / "water.json", roads_of.inv.transform), lambda e: (kinds[net["lines"][e["l"][0]]] != "wsf", -shapely.LineString(e["p"]).length)); say("boats side by side", done)
    boats = [{"c": np.round(np.column_stack(roads_of.inv.transform(*e["p"].T)), 6).tolist(), "l": e["l"], "d": e["d"]} for e in boats]
    gone = {*bus, *rail, *wet}; net["edges"] = [e for i, e in enumerate(net["edges"]) if i not in gone] + boats + beside + new; return True


def apart(ways, stops):
    """Two directions with one name can't be chosen between: then each is named by the stop it ends at, and one that comes back to where it began by a stop on the way."""
    first = {d: next(w for w in ways if w["dir"] == d) for d in {w["dir"] for w in ways}}
    if len(first) < 2 or len({w["to"] for w in first.values()}) > 1: return
    named = {d: stops[w["stops"][-1][0]]["name"] for d, w in first.items()}; short = lambda s: re.sub(r"( Transit Center| Station)? (Gate|Bay) \w+$", r"\1", s)[:40].strip()
    if len({short(n) for n in named.values()}) > 1:
        for w in ways:
            to, start = (short(stops[w["stops"][n][0]]["name"]) for n in (-1, 0)); w["via"] = w["via"] if start.lower().startswith(w["to"].lower()) else w["to"] if to.lower() not in w["to"].lower() and w["to"].lower() not in to.lower() else w["via"]; w["to"] = to
    else:
        for w in ways: w["via"] = short(stops[w["stops"][len(w["stops"]) // 2][0]]["name"])


def main(out):
    t0 = time.time(); say = lambda *a: print(f"{time.time() - t0:6.1f}s", *a)
    load = lambda n: json.loads((OLD / n).read_text())
    R, net, sched, old, bikes = load("routes.json"), load("network.json"), load("schedule.json"), load("stops.json"), load("bikes.json"); routes = R["routes"]; old["stops"], n = two_sides(old["stops"], CACHE / "gtfs" / "feeds"); say(f"{n} stops across the street from another one get their own place back")
    kinds = [kind(r) for r in routes]; counts = collections.Counter()
    where = {i: (s["lon"], s["lat"]) for s in old["stops"] if not s.get("ext") for i in [s["id"], *s.get("alias", [])]}; number_of = {l: n for n, l in enumerate(net["lines"])}; serves = collections.defaultdict(dict)
    for p in sched["patterns"]:
        for i in sched["patterns"][p["b"]]["s"] if "b" in p else p["s"]:
            if i in where and routes[p["r"]]["id"] in number_of: serves[number_of[routes[p["r"]]["id"]]][where[i]] = 1
    if straighten(net, {r["id"]: k for r, k in zip(routes, kinds)}, {l: list(at) for l, at in serves.items()}, say): bikes = tie_bikes(net, routes)

    # ---- stops ----
    index, stops = {}, []; number = {f["key"]: f["default"] for f in FEEDS}
    alive = lambda ids: list(dict.fromkeys(old["live"].get(i) or f"{number[i.split('-')[0]]}_{i.split('-', 1)[1]}" for i in ids))   # a stop that stands for several answers to each of their numbers
    rare = set()                                                                                   # stops that only a few trips use, away from the lines as drawn: you can still travel to them
    for s in old["stops"]:
        if s.get("ext"):
            if not (REGION["west"] < s["lon"] < REGION["east"] and REGION["south"] < s["lat"] < REGION["north"]): continue
            rare.add(s["id"])
        for i in [s["id"], *s.get("alias", [])]: index[i] = len(stops)
        bay = re.search(r"\s*[-–]?\s*\bBay\s+(\w{1,3})$", s["name"]); name = tidy(s["name"][:bay.start()] if bay else s["name"])
        stops.append({"id": s["id"], "was": s.get("alias", []), "name": name, "code": s.get("code"), "bay": bay[1] if bay else None, "kind": "bus", "at": [s["lon"], s["lat"]], "place": None, "live": alive([s["id"], *s.get("alias", [])])})
    for p in old["stations"]:                                                                      # platforms and docks are only listed with their station
        for i, at in zip(p["stops"], p["at"]):
            if i not in index: index[i] = len(stops); stops.append({"id": i, "was": [], "name": tidy(p["name"]), "code": None, "bay": None, "kind": "rail", "at": at, "place": None, "live": alive([i])})
    xy = [(s["at"][0] * KX, s["at"][1] * KY) for s in stops]
    spots = []
    for p in old["stations"]:
        on = sorted({index[i] for i in p["stops"] if i in index})
        for i in on: stops[i]["place"] = len(spots)
        spots.append({"id": p["id"], "name": tidy(p["name"]), "kind": "boat" if p["kind"] == "ferry" else "rail", "at": [p["lon"], p["lat"]], "stops": on})

    # ---- where each line goes: patterns, the busiest first ----
    pats = sched["patterns"]
    for p in pats:
        if "b" in p: p.update({k: pats[p["b"]][k] for k in ("s", "c", "d")}); p.setdefault("tp", pats[p["b"]].get("tp"))
        p["all"] = [i for i, s in enumerate(p["s"]) if s in index]; p["known"] = [i for i in p["all"] if p["s"][i] not in rare]     # a line may run on past the map
    all_days = dates(sched); trips = [day_trips(sched, d) for d in all_days]
    busy = collections.Counter(t[0] for day in trips for t in day)
    metro_set = {i for i, r in enumerate(routes) if r["agencyShort"] == "Metro"}
    turning = signs_of(CACHE / "gtfs" / "feeds", {tuple(g.split("|", 1)): i for i, r in enumerate(routes) for g in r["gtfs"]}, index); say(f"{len(turning)} ways on which the sign changes")
    turns = lambda p: (lambda t: t.get(p.get("h") or "") or (next(iter(t.values())) if len(t) == 1 else None) or [[0, p.get("h") or ""]])(turning.get((p["r"], tuple(index[p["s"][i]] for i in p["all"])), {}))
    signs = {p["h"] for p in pats if p["r"] in metro_set and p.get("h")}; pairs = {(a[1], b[1]) for p in pats for t in [turns(p)] for a, b in zip(t, t[1:])}
    parts = {x for i in metro_set for x in re.split(r" - | / ", routes[i]["name"]) if len(x) > 4 and "&" not in x and not re.search(r"\d|\.", x)}                                             # "Bitter Lake - Roosevelt - University District": names of places
    learn = Splitter(signs, {p["name"] for p in spots} | {s["name"] for s in stops if s["id"].startswith("kcm-") and "&" not in s["name"]} | parts, pairs); plain = Splitter([], [], [[re.sub(r"^\w+ ", "", x) if x[:1].isdigit() else x for x in pair] for pair in pairs])
    station = lambda i: spots[stops[i]["place"]]["name"] if stops[i]["place"] is not None and kinds_at[i] <= RAILS | BOATS else stops[i]["name"]
    kinds_at = collections.defaultdict(set)
    for p in pats:
        for i in p["all"]: kinds_at[index[p["s"][i]]].add(kinds[p["r"]])
    for i, ks in kinds_at.items(): stops[i]["kind"] = "boat" if ks <= BOATS else "rail" if ks <= RAILS else "bus"
    def words(p):
        """What the bus says on the way: [[from which stop, to, via], ...]."""
        out = []
        for n, sign in turns(p):
            to, via = read(p, sign)
            if not out or out[-1][1:] != [to, via]: out.append([n, to, via])
        return out
    def ends(p, back):
        """Where a way of a line goes, for someone choosing a direction: the last sign, and what it said before. back: the last sign of the other direction, which some put up before they are there."""
        said = words(p)
        if len(said) > 1 and said[-1][1] == back: said.pop()
        to, via = said[-1][1:]; first = said[0]; return to, via or (first[2] if first[1] == to else first[1])
    def read(p, sign):
        r = routes[p["r"]]; last = index[p["s"][p["all"][-1]]] if p["all"] else None
        if r["agencyShort"] == "Island" or not sign: return (station(last) if last is not None else r["name"])[:40].strip(), None
        sign = re.sub(rf"^{re.escape(r['short'])}[A-Z]? ", "", sign); to, via = (learn if p["r"] in metro_set else plain).split(sign, r["short"])
        if len(to) > 40: to = station(last)[:40].strip() if last is not None else to.split(" / ")[0][:40].strip()
        return to, via or None

    # ---- streets ----
    lonlat = [[tuple(c) for c in e["c"]] for e in net["edges"]]; meters = [[(x * KX, y * KY) for x, y in c] for c in lonlat]; lengths = [along(m) for m in meters]
    where = {r["id"]: i for i, r in enumerate(routes)}; line_of = [where[i] for i in net["lines"]]
    usable = collections.defaultdict(dict); layer = {}
    for i, e in enumerate(net["edges"]):
        ks = {kinds[line_of[l]] for l in e["l"]}; layer[i] = "water" if ks <= BOATS else "rail" if ks <= TRACKS else "street"
        for l, d in zip(e["l"], e.get("d") or [0] * len(e["l"])): usable[line_of[l]][i] = {0: 0, 1: 1, 2: -1}[d]
    cells = collections.defaultdict(set)
    for i, m in enumerate(meters):
        for x, y in m: cells[(round(x / 400), round(y / 400), layer[i])].add(i)

    pairs = [[({(index.get(a), index.get(b)) for a, b in zip(q["stops"], q["stops"][1:])}, int(q["dir"])) for q in r["patterns"]] for r in routes]
    def heading(p):                                                                                 # 0 or 1: which of the line's two directions a pattern belongs to
        mine = {(index[p["s"][a]], index[p["s"][b]]) for a, b in zip(p["known"], p["known"][1:])}; return max(pairs[p["r"]], key=lambda q: len(q[0] & mine), default=(0, 0))[1]
    for p in pats: p["dir"] = heading(p)
    chosen = collections.defaultdict(list); lost = []                                                # line -> [(pattern, path, places)]
    def through(r):
        """All ways of one line: ([(pattern, path, places)], what went wrong, holes filled)"""
        mine, out, strays, wrong, filled = {}, [], [], [], 0
        for k, p in enumerate(pats):
            if p["r"] == r and busy[k] and len(p["known"]) > 1: mine.setdefault((p["dir"], tuple(index[p["s"][i]] for i in p["known"])), []).append(k)
        mine = sorted(mine.items(), key=lambda t: -sum(busy[k] for k in t[1])); side = kinds[r] not in RAILS | BOATS; done, seen = {}, set(); finder = Finder(meters, lengths, usable[r])
        for (way, ids), ks in mine[:40]:
            p = pats[ks[0]]; c = [(x * KX, y * KY) for x, y in p["c"]]; at = [0.0]
            for (x0, y0), (x1, y1) in zip(p["c"], p["c"][1:]): at.append(at[-1] + math.hypot((x1 - x0) * 111320 * math.cos(math.radians((y0 + y1) / 2)), (y1 - y0) * 111195))   # as today's builder measured
            points = [(p["d"][i], *xy[n], side, 1) for i, n in zip(p["known"], ids)]        # its stops, and between them the shape the agency gives
            lo, hi = points[0][0], points[-1][0]; points += [(m, *q, False, LIKE_SHAPE) for m, q in shape(c, at) if lo < m < hi and min(abs(m - t[0]) for t in points[:len(ids)]) > 120]; points.sort(key=lambda q: (q[0], -q[4]))
            found = finder.way([q[1:] for q in points])
            if not found:                                                                          # a hole in today's data: allow the streets around
                near = {j for i in ids for a in (-1, 0, 1) for b in (-1, 0, 1) for j in cells[(round(xy[i][0] / 400) + a, round(xy[i][1] / 400) + b, layer[next(iter(usable[r]))])]} - set(usable[r])
                found = Finder(meters, lengths, usable[r], near).way([q[1:] for q in points]); filled += bool(found)
            if not found: wrong.append(f"{routes[r]['id']}: no way through for {sum(busy[k] for k in ks)} trips"); continue
            path, places = found; places = [q for q, n in zip(places, points) if n[4] == 1]
            if way in seen:                                                                         # a variant: only if it adds a stretch, and really runs on the streets drawn
                if max(off(meters, lengths, path, q, xy[n]) for q, n in zip(places, ids)) > 60: continue
                if sum(new for *_, new in spans(path, places, lengths, done)) < 150: continue
            for i, a, b, _ in spans(path, places, lengths, done): done[i] = (min(a, done.get(i, (a, b))[0]), max(b, done.get(i, (a, b))[1]))
            seen.add(way); out.append((ks[0], path, places)); strays.append((*stray(driven(path, places, meters, lengths), path_part(c, at, lo, hi)), way, ids[0], ids[-1]))
        return out, strays, wrong + ([] if out else [f"{routes[r]['id']}: nothing drawn"]), filled
    beyond = []
    for r, (got, strays, wrong, filled) in enumerate(spread(through, len(routes))):                         # the slow part: several lines at a time
        if got: chosen[r] = got
        lost += wrong; counts["filled holes"] += filled; beyond += [(m, n, routes[r]["id"], d, stops[a]["name"], stops[b]["name"]) for m, n, d, a, b in strays]
    say(f"{sum(map(len, chosen.values()))} ways for {len(chosen)} lines;", dict(counts), len(lost), "not found"); [print("       ", x) for x in lost[:25]]

    beyond.sort(key=lambda t: -t[0] - t[1]); say("ways against the agencies' shapes:", f"{sum(t[0] for t in beyond) / 1000:.1f} km drawn where the agency has none, {sum(t[1] for t in beyond) / 1000:.1f} km of theirs left out"); [print("       ", *t) for t in beyond[:int(os.environ.get("STRAYS", 0))]]

    # ---- cut the streets where a line begins or ends, then number them anew ----
    cuts = collections.defaultdict(list)
    for ways in chosen.values():
        for _, path, places in ways:
            for (k, m) in (places[0], places[-1]):
                i = abs(path[k]) - 1; at = m if path[k] > 0 else lengths[i][-1] - m
                if MIN_PIECE < at < lengths[i][-1] - MIN_PIECE: cuts[i].append(at)
    pieces, streets, geo = {}, [], []                                                                # old street -> [(from, to, new street)]
    on = {abs(x) - 1 for ways in chosen.values() for _, path, places in ways for x in path[places[0][0]:places[-1][0] + 1]}
    for i in sorted(on):
        marks = [0.0]
        for c in sorted(cuts[i]):
            if c - marks[-1] > MIN_PIECE: marks.append(c)
        marks.append(lengths[i][-1]); pieces[i] = []
        for a, b in zip(marks, marks[1:]): pieces[i].append((a, b, len(streets))); geo.append(cut(lonlat[i], lengths[i], a, b)); streets.append([(x * KX, y * KY) for x, y in geo[-1]])
    size = [along(m)[-1] for m in streets]; lines = []
    for r, ro in enumerate(routes):
        ways = []; last = {}
        for k, *_ in reversed(chosen[r]): last[pats[k]["dir"]] = words(pats[k])[-1][1]
        for k, path, places in chosen[r]:
            new, start, at, stop_at = [], None, 0.0, []; (k0, m0), (k1, m1) = places[0], places[-1]; todo = list(places)
            for n, x in enumerate(path):
                if not k0 <= n <= k1: continue
                full = lengths[abs(x) - 1][-1]; row = pieces[abs(x) - 1] if x > 0 else [(full - b, full - a, s) for a, b, s in reversed(pieces[abs(x) - 1])]
                for a, b, s in row:
                    if n == k0 and b < m0 + MIN_PIECE * 1.01 and (b < full - .01 or k1 > k0) or n == k1 and a > m1 - MIN_PIECE * 1.01 and (a > .01 or k1 > k0) and new: continue
                    new.append((s + 1) * (1 if x > 0 else -1))
                    while todo and (todo[0][0] < n or todo[0][0] == n and todo[0][1] <= b): m = todo.pop(0); stop_at.append(at + max(0, min(size[s], m[1] - a)) if m[0] == n else at)
                    at += size[s]
            stop_at += [at] * len(todo); p = pats[k]; to, via = ends(p, last.get(1 - p["dir"]))
            if not new: lost.append(f"{ro['id']}: too short to draw"); continue
            for i in range(1, len(stop_at)): stop_at[i] = max(stop_at[i], stop_at[i - 1])
            ways.append({"dir": p["dir"], "to": to, "via": via, "path": new, "stops": [[index[p["s"][i]], round(m, 1)] for i, m in zip(p["known"], stop_at)]})
        ways.sort(key=lambda w: w["dir"]); apart(ways, stops); c = {"link1": "28813F", "link2": "007CAD", "linkT": "F18B21"}.get(kinds[r], ro["color"])
        lines.append({"id": ro["id"], "was": [], "feed": ro["gtfs"][0].split("|")[0], "agency": ro["agency"], **dict(zip(("label", "name"), called(ro["label"], ro["name"], kinds[r]))), "kind": kinds[r], "color": "#" + c.lower(), "live": ro.get("rt") or [], "url": ro.get("url"), "ways": ways})
    used = sorted({abs(x) - 1 for l in lines for w in l["ways"] for x in w["path"]}); number = {s: n for n, s in enumerate(used)}      # the ends that were cut off go
    streets, geo = [streets[s] for s in used], [geo[s] for s in used]
    pieces = {i: [(a, b, number.get(s)) for a, b, s in row] for i, row in pieces.items()}
    for l in lines:
        for w in l["ways"]: w["path"] = [(number[abs(x) - 1] + 1) * (1 if x > 0 else -1) for x in w["path"]]
    for l in lines:                                                                                  # two stops in a row with one name: tell them apart
        for w in l["ways"]:
            for (a, _), (b, _) in zip(w["stops"], w["stops"][1:]):
                if stops[a]["name"] == stops[b]["name"]:
                    for x in (a, b): stops[x]["note"] = f"bay {stops[x]['bay']}" if stops[x]["bay"] else f"stop {stops[x]['code'] or stops[x]['id'].split('-', 1)[1]}"

    here = [{"kind": s["kind"], "at": (s["at"][0] * KX, s["at"][1] * KY)} for s in stops]; island = {n for l in lines if l["id"] in LEFT_DOORS for w in l["ways"] for n, _ in w["stops"]}; say("stops", curb(lines, streets, here, island))
    for s, x in zip(stops, here): s["at"] = [round(x["at"][0] / KX, 6), round(x["at"][1] / KY, 6)]

    # ---- rows, sides and strokes ----
    say(f"{len(streets)} streets; ordering"); flows = [collections.defaultdict(set) for _ in streets]
    for i, l in enumerate(lines):
        for w in l["ways"]:
            for x in w["path"]: flows[abs(x) - 1][i].add(1 if x > 0 else -1)
    rows, strokes = order(streets, [(l["kind"], w["path"]) for l in lines for w in l["ways"]]); by_name = lambda i: [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", lines[i]["label"])] and (not lines[i]["label"][:1].isdigit(), [int(t) for t in re.findall(r"\d+", lines[i]["label"])], lines[i]["label"])
    def band(s, k):
        ls = sorted((i for i in flows[s] if lines[i]["kind"] == k), key=by_name); f = set().union(*(flows[s][i] for i in ls)); return [k, 0 if len(f) > 1 else f.pop(), ls]
    side = {s: net["edges"][i]["beside"] for i, row in pieces.items() if net["edges"][i].get("beside") for _, _, s in row if s is not None}
    def aside(s, row): right, bands = side.get(s, (0, 0)); return round(right * ((bands + 1.15 * len(row)) / 2 + .15), 2) if right and all(k in TRACKS for k in row) else 0
    network = {"kinds": KINDS, "streets": [{"p": flat(geo[s]), "row": [band(s, k) for k in row], "shift": aside(s, row)} for s, row in enumerate(rows)], "strokes": [list(s) for s in strokes]}
    network["simple"] = [{"below": z, "p": lighter(geo, streets, tol)} for z, tol in ((13.5, 2.5), (12, 7), (10.5, 20))]; network["tags"] = tags(lines, streets, network, KINDS, [(p["at"][0] * KX, p["at"][1] * KY) for p in spots])

    # ---- times: every date's own trips ----
    say("times"); runs = collections.Counter(); bit = [1 << (len(all_days) - 1 - n) for n in range(len(all_days))]
    for n, day in enumerate(trips):
        again = collections.Counter()
        for pi, s0, du in day: again[(pi, s0, du)] += 1; runs[(pi, s0, du, again[(pi, s0, du)])] |= bit[n]
    rides, where_ride, ride_of, calendars = [], {}, {}, {}
    for (pi, s0, du, _), days in sorted(runs.items()):
        p = pats[pi]; ids = [index[p["s"][i]] for i in p["all"]]
        if len(ids) < 2: counts["trips with no stop on the map"] += 1; continue
        if pi not in ride_of:
            said = words(p); pos = {i: n for n, i in enumerate(p["all"])}; on, no = ([pos[i] for i in p.get(k, []) if i in pos] for k in ("nb", "na")); waits = {str(pos[i]): w for i, w in enumerate(p.get("w", [])) if w and i in pos}
            key = json.dumps([p["r"], p["dir"], said, ids, on, no, waits])
            if key not in where_ride: where_ride[key] = len(rides); rides.append({"line": p["r"], "dir": p["dir"], "to": said[0][1], "via": said[0][2], "turns": said[1:], "stops": ids, "shapes": {}, "waits": waits, "noOn": on, "noOff": no, "runs": collections.defaultdict(list)})
            ride_of[pi] = where_ride[key]
        ride = rides[ride_of[pi]]; ex = p.get("tp"); sh = []
        for i in p["all"]:
            t = s0 + p["f"][i] * du; snap = round(t / 60) * 60; exact = ex == 1 or (i in ex if isinstance(ex, list) else i in (0, len(p["s"]) - 1)); sh.append((snap if exact and abs(t - snap) <= 22 else round(t)) - s0)   # as today's page does
        for i in range(1, len(sh)): sh[i] = max(sh[i], sh[i - 1])
        ride["runs"][(ride["shapes"].setdefault(tuple(sh), len(ride["shapes"])), calendars.setdefault(days, len(calendars)))].append(s0)
    for x in rides: x["shapes"] = [list(s) for s in x["shapes"]]; x["runs"] = [[a, b, *sorted(t)] for (a, b), t in x["runs"].items()]
    stay = [[ride_of[a], x, ride_of[b], y] for a, x, b, y in sched["through"] if a in ride_of and b in ride_of]
    change = [[index[a], index[b], x, y, t] for a, b, x, y, t in sched["xfer"] if a in index and b in index]
    times = {"calendars": [format(c, f"0{len(all_days)}b") for c in calendars], "rides": rides, "stay": stay, "change": change, "off": {f: list(x) for f, x in sched["off"].items()}}
    ends = dict(sched["ends"]); ymd = [d.strftime("%Y%m%d") for d in all_days]; ran = collections.defaultdict(int)
    for (pi, *_), days in runs.items(): ran[lines[pats[pi]["r"]]["feed"]] |= days
    for f, got in ran.items():
        served = [n for n in range(len(ymd)) if got & bit[n]]; ends[f] = min(ends.get(f, "99999999"), ymd[served[-1]])                             # its timetable stops here
        idle = set(range(7)) - {all_days[n].weekday() for n in served}; times["off"][f] = sorted({*times["off"].get(f, []), *(x for x, d in zip(ymd, all_days) if d.weekday() in idle and x <= ends[f])})   # never runs on Sundays

    # ---- bikes ----
    out_pieces = []
    for p in bikes["pieces"]:
        steps = []
        for st in p["s"]:
            if st[0] == -1: steps.append(flat(st[1:])); continue
            i, f0, f1, side = st[:4]; full = lengths[i][-1]; a, b = f0 * full, f1 * full; ahead = b >= a
            if i not in pieces: counts["bike steps off the streets"] += 1; steps.append(flat(cut(lonlat[i], lengths[i], *sorted((a, b)))[::1 if ahead else -1])); continue
            for lo, hi, s in pieces[i] if ahead else reversed(pieces[i]):
                x, y = max(lo, min(a, b)), min(hi, max(a, b))
                if s is None and y - x > .5: steps.append(flat(cut(lonlat[i], lengths[i], x, y)[::1 if ahead else -1]))
                elif y - x > .5: steps.append([(s + 1) * (1 if ahead else -1), *((round(x - lo, 1), round(y - lo, 1)) if ahead else (round(hi - y, 1), round(hi - x, 1))), side, *([abs(st[4])] if len(st) > 4 else [])])
        out_pieces.append({"route": p["b"], "name": tidy(bikes["props"][p["p"]].get("street") or bikes["props"][p["p"]]["name"]), "s": steps})
    for i, s in enumerate(stops):                                                                       # the buses outside a station belong to it: "Roosevelt Station" to Roosevelt
        if s["place"] is not None: continue
        near = [(fit, d, k) for k, p in enumerate(spots) if p["kind"] == "rail" and (d := math.hypot((p["at"][0] - s["at"][0]) * 74977, (p["at"][1] - s["at"][1]) * 111195)) < 400 and (fit := at_station(s["name"], p["name"])) is not None and (fit < 2 or d < 250)]
        if near: k = min(near)[2]; s["place"] = k; spots[k]["stops"].append(i)
    data = {"lines": {"lines": lines}, "network": network, "stops": {"stops": stops, "places": spots}, "times": times, "bikes": {"routes": [{"name": tidy(b["n"]), "kind": b["k"], "miles": round(b["km"] / 1.609344, 2)} for b in bikes["routes"]], "pieces": out_pieces}, "water": wet(OLD / "water.json"), "areas": {"areas": areas(load("areas.json"), {l["id"]: i for i, l in enumerate(lines)})}}
    names = {l["feed"]: l["agency"] for l in lines}
    noted = json.loads((ROOT / "pipeline/feeds_built.json").read_text()) if (ROOT / "pipeline/feeds_built.json").exists() else {}; last = ROOT / "app/data/manifest.json"; were = {f["id"]: f for f in json.loads(last.read_text())["feeds"]} if last.exists() else {}
    def told(f):                                                                                          # fresh from the agency, a kept copy (since when?), or none
        if f not in ran: return "ended", sched["horizon"][0]
        if "stand_in" not in noted.get(f, {}): return "fresh", sched["horizon"][0]
        return "kept", were[f]["since"] if were.get(f, {}).get("state") == "kept" else sched["horizon"][0]
    feeds = [{"id": f, "agency": n, "state": told(f)[0], "since": told(f)[1], "ends": ends.get(f, ymd[0])} for f, n in sorted(names.items())]
    files = pack(out, data, sched["horizon"][0], len(all_days), feeds)
    say(dict(counts), {n: f"{f['bytes'] / 1e6:.2f} MB" for n, f in files.items()}, len(rides), "rides,", len(calendars), "calendars"); [print("       ", x) for x in lost[:25]]
    report = check(out); shown = collections.Counter()
    for code, what in report.problems:
        shown[code] += 1
        if shown[code] <= 6: print(code, what)
    say("counted", report.counts); return data


def areas(old, line):
    """Where a bus comes when you ask: {kind: dart (one line leaves its street there) | flex (a van for anywhere inside) | access (rides for people who can't use the bus), at: where its name goes, shape: [[ring, ...], ...]}."""
    parts = lambda g: [[[[round(x, 5), round(y, 5)] for x, y in ring] for ring in p] for p in (g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]])]
    at = {f["properties"]["name"]: [round(x, 5) for x in f["geometry"]["coordinates"]] for f in old["flexLabels"]["features"]}; out = []
    for f in old["dart"]["features"]:
        i = line.get(f["properties"]["slug"]); same = next((a for a in out if a["line"] == i), None)
        if i is None: continue
        if same: same["shape"] += parts(f["geometry"])
        else: out.append({"kind": "dart", "line": i, "shape": parts(f["geometry"])})
    out += [{"kind": "flex", "name": p["name"], "hours": [p["weekdays"], p["saturday"], p["sunday"]], "at": at[p["name"]], "shape": parts(f["geometry"])} for f in old["flex"]["features"] for p in [f["properties"]]]
    return out + [{"kind": "access", "shape": parts(f["geometry"])} for f in old["access"]["features"]]


def shape(c, at, step=150):
    """A point every step meters along the agency's own shape."""
    out, k = [], 1
    for n in range(1, int(at[-1] // step) + 1):
        m = n * step
        while at[k] < m: k += 1
        t = (m - at[k - 1]) / (at[k] - at[k - 1]); out.append((m, (c[k - 1][0] + t * (c[k][0] - c[k - 1][0]), c[k - 1][1] + t * (c[k][1] - c[k - 1][1]))))
    return out
def cut(c, at, a, b):
    """The part of a line between two distances along it; both ends exact, no point twice."""
    def spot(m):
        k = next((k for k in range(1, len(at)) if at[k] >= m - .001), len(at) - 1); t = min(1, max(0, (m - at[k - 1]) / (at[k] - at[k - 1] or 1))); return tuple(round(c[k - 1][j] + t * (c[k][j] - c[k - 1][j]), 6) for j in (0, 1))
    out = [tuple(c[0]) if a <= .001 else spot(a)] + [tuple(p) for p, m in zip(c, at) if a + .3 < m < b - .3] + [tuple(c[-1]) if b >= at[-1] - .001 else spot(b)]
    return [p for i, p in enumerate(out) if not i or p != out[i - 1]] if len(set(out)) > 1 else out
def off(meters, lengths, path, place, q):
    x = path[place[0]]; i = abs(x) - 1; m = place[1] if x > 0 else lengths[i][-1] - place[1]; k = next((k for k in range(1, len(lengths[i])) if lengths[i][k] >= m), len(lengths[i]) - 1)
    a, b = meters[i][k - 1], meters[i][k]; t = (m - lengths[i][k - 1]) / (lengths[i][k] - lengths[i][k - 1] or 1); return math.dist(q, (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
def spans(path, places, lengths, done):
    """[(street, from, to, meters not drawn before)] for the part between the first and last stop."""
    out = []
    for n, x in enumerate(path):
        if not places[0][0] <= n <= places[-1][0]: continue
        full = lengths[abs(x) - 1][-1]; a = places[0][1] if n == places[0][0] else 0; b = places[-1][1] if n == places[-1][0] else full
        if x < 0: a, b = full - b, full - a
        lo, hi = done.get(abs(x) - 1, (a, a)); out.append((abs(x) - 1, a, b, max(0, lo - a) + max(0, b - hi)))
    return out
def lighter(geo, streets, tol):
    """Streets with fewer points for zoomed-out views, only those that get lighter."""
    out = {}
    for i, ps in enumerate(streets):
        if len(ps) < 3: continue
        keep, todo = {0, len(ps) - 1}, [(0, len(ps) - 1)]
        while todo:
            a, b = todo.pop(); (x0, y0), (x1, y1) = ps[a], ps[b]; n = math.dist(ps[a], ps[b]); far, at = 0, None
            for k in range(a + 1, b):
                d = abs((x1 - x0) * (ps[k][1] - y0) - (y1 - y0) * (ps[k][0] - x0)) / n if n else math.dist(ps[k], ps[a])
                if d > far: far, at = d, k
            if far > tol: keep.add(at); todo += [(a, at), (at, b)]
        if len(keep) < len(ps): out[str(i)] = flat([geo[i][k] for k in sorted(keep)])
    return out


if __name__ == "__main__": main(sys.argv[1])
