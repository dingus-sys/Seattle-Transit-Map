"""Give the timetable's trips the street paths match_shapes.py found (site/data/schedule.json, in place).

Everett Transit's shapes are its stops joined by straight lines. The map draws those routes along the
streets match_shapes found, but the timetable is written before that, with the straight lines: live
buses, which ride their trip's path, cut across the blocks. Here such a trip takes the matched path of
its own route that passes all its stops, and its stops their places along that."""
import json
import math
import os

from shapely.geometry import LineString
from shapely.ops import substring

from config import CACHE
from process_gtfs import DATA, stops_along

NEAR = 60.0  # every stop of the trip lies this close to the matched path
LAT0, LON0 = 47.61, -122.33
KX, KY = 111320 * math.cos(math.radians(LAT0)), 110574


def to_m(c):
    return [((x - LON0) * KX, (y - LAT0) * KY) for x, y, *_ in c]


def street_paths(patterns, slugs, matched, where={}):
    """where: each stop's own place, {id: (lon, lat)}. Repath the patterns whose route has guessed lines; returns (how many were, how many of those could be)."""
    lines = {slug: [LineString(to_m(c)) for c, n in zip(s["lines"], s["guessed"]) if n]
             for slug, s in matched.items() if any(s.get("guessed") or ())}
    done = total = 0
    for p in patterns:
        if "c" not in p or slugs[p["r"]] not in lines:
            continue
        total += 1
        old = LineString(to_m(p["c"]))
        stops = [to_m([where[sid]])[0] if sid in where else old.interpolate(d).coords[0] for sid, d in zip(p["s"], p["d"])]
        ruler = sum(math.dist(a, b) for a, b in zip(stops, stops[1:]))  # no way along streets is shorter
        best = None
        for line in lines[slugs[p["r"]]]:
            d, off = stops_along(line.coords, stops)
            if max(off) <= NEAR and d[-1] - d[0] > 0.9 * ruler and (best is None or max(off) < best[0]):
                best = max(off), line, d
        if best is None:
            continue
        _, line, d = best
        path = substring(line, d[0], d[-1]).simplify(5)
        d, _ = stops_along(path.coords, stops)
        p["c"] = [[round(x / KX + LON0, 5), round(y / KY + LAT0, 5)] for x, y in path.coords]
        p["d"] = [round(v, 1) for v in d]
        done += 1
    return done, total


def main():
    path = os.path.join(DATA, "schedule.json")
    with open(path) as f:
        sched = json.load(f)
    with open(os.path.join(DATA, "routes.json")) as f:
        slugs = [r["id"] for r in json.load(f)["routes"]]
    with open(os.path.join(CACHE, "route_shapes_matched.json")) as f:
        matched = json.load(f)
    with open(os.path.join(DATA, "stops.json")) as f:
        where = {i: (s["lon"], s["lat"]) for s in json.load(f)["stops"] for i in (s["id"],)}
    done, total = street_paths(sched["patterns"], slugs, matched, where)
    with open(path, "w") as f:
        json.dump(sched, f, separators=(",", ":"))
    print(f"timetable paths: {done} of {total} drawn as straight lines between stops now follow the streets")


if __name__ == "__main__":
    main()
