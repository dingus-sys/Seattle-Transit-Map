"""How far each route's drawn line is from the path its agency publishes.

    python3 tools/check_route_accuracy.py [--json out.json] [--max-bad N]

For every route on the map, against the agencies' own feeds (downloaded to TRANSIT_CACHE by
process_gtfs.load_feeds; reused when they are already there):
  missing  the longest stretch of a main path (the busiest each way, and any with 15% of the
           day's trips) more than FAR_M from the route's drawn line
  extra    the longest stretch of drawn line more than FAR_M from every path the route has
  pieces   the drawn line is in more than one piece, with a gap over GAP_M
A route folded onto the next street over (one-way pairs) may be up to PAIR_M off.
check_stop_coverage.py does the same for stops, and validate_data.py for the data's shape.
"""
import argparse
import json
import os
import sys
from collections import Counter

import numpy as np
import shapely
from shapely.geometry import LineString, box

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import process_gtfs as gtfs  # noqa: E402
from config import REGION  # noqa: E402

DATA = os.path.join(ROOT, "site", "data")
KX, KY = 75000.0, 111000.0  # metres per degree at this latitude (the validators use the same)
FAR_M, PAIR_M, GAP_M, STEP = 60, 130, 60, 20
RUN_M = 300  # a stretch this long off its street is worth a look


def metres(pts):
    return np.asarray(pts, float) * (KX, KY)


def samples(line):
    """Points every STEP metres along a line (n,2)."""
    n = max(1, int(line.length // STEP))
    return shapely.line_interpolate_point(line, np.linspace(0, line.length, n + 1))


def runs(points, dist, limit):
    """The longest stretch of consecutive samples past `limit`: (metres, worst distance, [lon, lat] of its middle)."""
    best, i, bad = (0, 0, None), 0, dist > limit
    while i < len(bad):
        if not bad[i]:
            i += 1
            continue
        j = i
        while j < len(bad) and bad[j]:
            j += 1
        if (j - i) * STEP > best[0]:
            m = points[(i + j) // 2]
            best = ((j - i) * STEP, round(float(dist[i:j].max())), [round(m.x / KX, 5), round(m.y / KY, 5)])
        i = j
    return best


def nearest(points, lines):
    """Distance from each point to the nearest of `lines`."""
    tree = shapely.STRtree(lines)
    return tree.query_nearest(points, return_distance=True, all_matches=False)[1]


def pieces(lines):
    """The gaps, in metres, between the separate pieces of a drawing (none when it is whole)."""
    merged = shapely.union_all(shapely.buffer(np.array(lines, object), 1.0))
    parts = list(getattr(merged, "geoms", [merged]))
    if len(parts) < 2:
        return []
    parts.sort(key=lambda p: -p.area)
    whole, rest, gaps = parts[0], parts[1:], []
    while rest:
        k = min(range(len(rest)), key=lambda i: whole.distance(rest[i]))
        gaps.append(round(whole.distance(rest[k])))
        whole = whole.union(rest.pop(k))
    return sorted(gaps, reverse=True)


def main_shapes(trips, ferry):
    """The shapes a route is drawn from, chosen as process_gtfs.main does, and every shape it has."""
    count = Counter(zip(trips.shape_id, trips.direction_id))
    total, seen, main = sum(count.values()), set(), {}
    for (sid, d), n in count.most_common():
        if d not in seen or ferry or n >= 0.15 * total:
            main[sid] = main.get(sid, 0) + n
        seen.add(d)
    return main


def check(net, meta, T):
    region = box(REGION["west"] * KX, REGION["south"] * KY, REGION["east"] * KX, REGION["north"] * KY)
    index = {line: i for i, line in enumerate(net["lines"])}
    drawn = {}
    for e in net["edges"]:
        if len(e["c"]) > 1:
            line = LineString(metres(e["c"]))
            for li in e["l"]:
                drawn.setdefault(li, []).append(line)
    shp = T["shapes"].sort_values(["shape_id", "shape_pt_sequence"])
    shapes = {}
    for sid, g in shp.groupby("shape_id", sort=False):
        pts = metres(g[["shape_pt_lon", "shape_pt_lat"]].to_numpy())
        keep = np.r_[True, np.any(np.diff(pts, axis=0) != 0, axis=1)]
        if keep.sum() > 1:
            shapes[sid] = LineString(pts[keep])
    days = [gtfs.active_services(T["cal"], T["cal_dates"], ymd) for ymd in meta["meta"]["days"].values()]
    by_route = dict(tuple(T["trips"].groupby("route_id")))
    out = []
    for r in meta["routes"]:
        row = {"id": r["id"], "cat": r["cat"]}
        out.append(row)
        lines = drawn.get(index.get(r["id"]))
        if not lines:
            row["error"] = "not drawn"
            continue
        parts = [by_route[g] for g in r["gtfs"] if g in by_route]
        if not parts:
            row["error"] = "not in the agency's feed"
            continue
        trips = parts[0] if len(parts) == 1 else __import__("pandas").concat(parts)
        # the first sample day with trips draws the route; one that runs on none is drawn from the rest
        day = next((t for t in (trips[trips.service_id.isin(d)] for d in days) if len(t)), trips)
        main = [shapes[s] for s in main_shapes(day, r["type"] == "4") if s in shapes]
        every = [shapes[s] for s in set(trips.shape_id) if s in shapes]
        if not main:
            row["error"] = "its trips have no path in the feed"
            continue
        row["missing"] = max((runs(p, nearest(p, lines), FAR_M) for p in
                              (np.array([q for q in samples(m) if region.contains(q)]) for m in main) if len(p)), default=(0, 0, None))
        row["extra"] = max((runs(p, nearest(p, every), FAR_M) for p in map(samples, lines)), default=(0, 0, None))
        row["gaps"] = [g for g in pieces(lines) if g > GAP_M]
    return out


def verdict(row):
    """Why this route needs a look ('' when it is where its agency says it goes)."""
    if row.get("error"):
        return row["error"]
    why = []
    for key in ("missing", "extra"):
        length, far, _ = row[key]
        if length >= RUN_M and far > PAIR_M:
            why.append(f"{key} {length} m, up to {far} m off")
    if row["gaps"]:
        why.append("in pieces, gaps " + ", ".join(f"{g} m" for g in row["gaps"][:4]))
    return "; ".join(why)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    ap.add_argument("--max-bad", type=int, default=None)
    a = ap.parse_args()
    with open(os.path.join(DATA, "network.json")) as f:
        net = json.load(f)
    with open(os.path.join(DATA, "routes.json")) as f:
        meta = json.load(f)
    T, _ = gtfs.load_feeds()
    rows = check(net, meta, T)
    bad = [(r, w) for r in rows if (w := verdict(r))]
    for r, w in bad:
        at = next((r[k][2] for k in ("missing", "extra") if r.get(k) and r[k][0] >= RUN_M and r[k][1] > PAIR_M), "")
        print(f"  {r['id']} ({r['cat']}): {w} {at}")
    print(f"{len(rows) - len(bad)}/{len(rows)} routes are drawn where their agency says they go")
    if a.json:
        with open(a.json, "w") as f:
            json.dump(rows, f)
    return 1 if a.max_bad is not None and len(bad) > a.max_bad else 0


if __name__ == "__main__":
    sys.exit(main())
