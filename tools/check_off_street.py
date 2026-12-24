"""Bus lines that cut across city blocks: drawn stretches with no street under them.

    python3 tools/check_off_street.py [--network f] [--shapes f] [--bbox w,s,e,n] [--top N]
                                      [--json out.json] [--max-km X]

Walks every bus and streetcar edge of network.json in 5 m steps and measures how far each step is
from (a) the nearest street in the bundled map tiles (site/tiles) and (b) the nearest of the
agency's own shapes for the routes on that edge (route_shapes.json in TRANSIT_CACHE; without it,
only the streets count). A step follows a street (or a shape) when one runs its way within OFF_M:
within ANGLE of its direction, or any direction within TOUCH_M, so a corner counts but a line
crossing block after block at a slant does not count each time it passes over a street. A step is
off when it follows neither: a bus in a transit center's own lanes is off the streets but on its
shape, and a one-way pair drawn on one of its two streets is off a shape but on a street. Freeways
get FWY_OFF_M, since their two carriageways are drawn as one line down the middle. Stretches of
at least MIN_RUN_M are listed longest first.
Some agencies' shapes are only the stops joined by straight lines (Everett Transit's): where that
is more than GUESS_SHARE of a route, those straight pieces are no evidence of where it goes.
--max-km makes it a gate: more kilometres off than that fails.
"""
import argparse
import base64
import gzip
import json
import math
import os
import struct
import sys
import time

import mapbox_vector_tile
import numpy as np
import shapely
from pyproj import Transformer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
CACHE = os.environ.get("TRANSIT_CACHE", os.path.join(ROOT, ".cache"))
Z = 14
STEP = 5.0
OFF_M = 15.0       # a lane or two beside the centre line is still that street
FWY_OFF_M = 40.0   # as wide as build_graph folds a freeway's carriageways (R_FWY)
TOUCH_M = 5.0      # this close is on it, whichever way it runs (corners, junctions)
ANGLE = 30.0       # degrees between a line and the street it follows
MIN_RUN_M = 20.0
GUESS_MIN_M = 60.0  # a straight piece this long that follows no street may be a line between stops
GUESS_SHARE = 0.1
FAR_M = 500.0      # distances beyond this read as this
NOT_BUS = {"link", "sounder", "amtrak", "monorail", "ferry", "watertaxi"}
NOT_STREET = {"rail", "transit", "ferry", "path", "track", "pier", "aerialway"}

fwd = Transformer.from_crs(4326, 32610, always_xy=True)
inv = Transformer.from_crs(32610, 4326, always_xy=True)


def lines_of(geometry):
    kind, c = geometry["type"], geometry["coordinates"]
    return [c] if kind == "LineString" else c if kind == "MultiLineString" else []


def load_streets(folder, bbox=None):
    """(streets, freeways) in meters from the z14 tiles packed in site/tiles."""
    streets, freeways, n = [], [], 2 ** Z
    for name in sorted(os.listdir(folder)):
        if not name.startswith("d-"):
            continue
        with open(os.path.join(folder, name)) as fp:
            blob = base64.b64decode(fp.read())
        size = struct.unpack("<I", blob[:4])[0]
        for key, (at, length) in json.loads(blob[4:4 + size]).items():
            z, tx, ty = map(int, key.split("/"))
            if z != Z:
                continue
            if bbox:
                west, east = tx / n * 360 - 180, (tx + 1) / n * 360 - 180
                north, south = (math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n)))) for y in (ty, ty + 1))
                if east < bbox[0] or west > bbox[2] or north < bbox[1] or south > bbox[3]:
                    continue
            raw = gzip.decompress(blob[4 + size + at:4 + size + at + length])
            layer = mapbox_vector_tile.decode(raw, default_options={"y_coord_down": True}).get("transportation")
            if not layer:
                continue
            ext = layer["extent"]
            for f in layer["features"]:
                cls = f["properties"].get("class")
                if cls in NOT_STREET:
                    continue
                for part in lines_of(f["geometry"]):
                    if len(part) < 2:
                        continue
                    c = np.asarray(part, float)
                    lon = (tx + c[:, 0] / ext) / n * 360 - 180
                    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (ty + c[:, 1] / ext) / n))))
                    line = shapely.linestrings(np.column_stack(fwd.transform(lon, lat)))
                    (freeways if cls == "motorway" else streets).append(line)
    return streets, freeways


def nearest(points, geoms):
    out = np.full(len(points), FAR_M)
    if len(geoms) and len(points):
        (i, _), d = shapely.STRtree(geoms).query_nearest(points, max_distance=FAR_M, return_distance=True, all_matches=False)
        out[i] = d
    return out


def segments(lines):
    """Every straight piece of `lines` as (n, 4): x0, y0, x1, y1."""
    xy, of = shapely.get_coordinates(lines, return_index=True)
    same = of[1:] == of[:-1]
    seg = np.hstack([xy[:-1][same], xy[1:][same]])
    return seg[np.hypot(seg[:, 2] - seg[:, 0], seg[:, 3] - seg[:, 1]) > 0.01]


def follows(xy, heading, lines, reach):
    """Which points, moving along unit vectors `heading`, have a line of `lines` running their way."""
    ok = np.zeros(len(xy), bool)
    if not len(lines) or not len(xy):
        return ok
    seg = segments(lines)
    tree = shapely.STRtree(shapely.linestrings(seg.reshape(-1, 2, 2)))
    for at in range(0, len(xy), 200000):
        p, h = xy[at:at + 200000], heading[at:at + 200000]
        i, j = tree.query(shapely.points(p), predicate="dwithin", distance=reach)
        a, v = seg[j, :2], seg[j, 2:] - seg[j, :2]
        size = np.hypot(*v.T)
        t = np.clip(((p[i] - a) * v).sum(1) / size ** 2, 0, 1)
        near = np.hypot(*(a + v * t[:, None] - p[i]).T) <= TOUCH_M
        along = np.abs((h[i] * v).sum(1)) / size >= math.cos(math.radians(ANGLE))
        ok[at + np.unique(i[near | along])] = True
    return ok


def measure(net, cats, streets, freeways, shapes, bbox=None):
    """Off-street stretches of the drawn bus network, and how much of it was walked
    (with a bbox, whole edges that touch it, but only stretches inside it count as off)."""
    pts, heading, edge_of, ends = [], [], [], []
    for k, e in enumerate(net["edges"]):
        if cats.get(net["lines"][e["l"][0]]) in NOT_BUS:
            continue
        c = np.asarray(e["c"], float)
        if bbox and (c[:, 0].max() < bbox[0] or c[:, 0].min() > bbox[2] or c[:, 1].max() < bbox[1] or c[:, 1].min() > bbox[3]):
            continue
        line = shapely.linestrings(np.column_stack(fwd.transform(c[:, 0], c[:, 1])))
        n = max(1, int(round(line.length / STEP)))
        cuts = shapely.get_coordinates(shapely.line_interpolate_point(line, np.arange(n + 1) * line.length / n))
        pts.append((cuts[1:] + cuts[:-1]) / 2)
        heading.append(cuts[1:] - cuts[:-1])
        ends.append((k, len(edge_of), len(edge_of) + n, line.length / n))
        edge_of += [k] * n
    if not pts:
        return {"km": 0.0, "off_km": 0.0, "route_off_km": 0.0, "routes": [], "runs": []}
    pts, heading, edge_of = np.concatenate(pts), np.concatenate(heading), np.asarray(edge_of)
    heading /= np.maximum(np.hypot(*heading.T), 1e-9)[:, None]
    off = ~follows(pts, heading, streets, OFF_M)
    if bbox:  # an edge can run on past the box, where no streets were read
        lon, lat = inv.transform(*pts.T)
        off &= (lon >= bbox[0]) & (lon <= bbox[2]) & (lat >= bbox[1]) & (lat <= bbox[3])
    rest = np.flatnonzero(off)
    off[rest[follows(pts[rest], heading[rest], freeways, FWY_OFF_M)]] = False
    # what follows no street may still follow the shape of a route on its edge
    rest, by_route = np.flatnonzero(off), {}
    for i in rest:
        for r in net["edges"][edge_of[i]]["l"]:
            by_route.setdefault(net["lines"][r], []).append(i)
    street, shape = np.full(len(pts), FAR_M), np.full(len(pts), FAR_M)
    street[rest] = nearest(shapely.points(pts[rest]), streets + freeways)
    for slug, idx in by_route.items():
        if shapes.get(slug):
            idx = np.asarray(idx)
            off[idx[follows(pts[idx], heading[idx], shapes[slug], OFF_M)]] = False
            shape[idx] = np.minimum(shape[idx], nearest(shapely.points(pts[idx]), shapes[slug]))
    runs, off_m, total, route_off = [], 0.0, 0.0, 0.0
    for k, a, b, step in ends:
        total += (b - a) * step
        routes = [net["lines"][r] for r in net["edges"][k]["l"]]
        i = a
        while i < b:
            if not off[i]:
                i += 1
                continue
            j = i
            while j < b and off[j]:
                j += 1
            m = (j - i) * step
            if m >= MIN_RUN_M:
                off_m += m
                route_off += m * len(routes)
                lon, lat = inv.transform(*pts[(i + j) // 2])
                runs.append({"m": round(m), "street_m": round(float(street[i:j].max())), "shape_m": round(float(shape[i:j].max())),
                             "at": [round(lon, 5), round(lat, 5)], "routes": routes, "edge": k})
            i = j
    runs.sort(key=lambda r: -r["m"])
    return {"km": round(total / 1000, 1), "off_km": round(off_m / 1000, 2), "route_off_km": round(route_off / 1000, 2),
            "routes": sorted({s for r in runs for s in r["routes"]}), "runs": runs}


def drop_guesses(shapes, streets, freeways):
    """Take the straight lines between stops out of the shapes made of them; returns their routes."""
    slugs = sorted(s for s in shapes if shapes[s])
    seg = [segments(shapes[s]) for s in slugs]
    of, seg = np.repeat(np.arange(len(slugs)), [len(x) for x in seg]), np.concatenate(seg)
    d = seg[:, 2:] - seg[:, :2]
    # beyond the map's own tiles there are no streets to compare with
    known = nearest(shapely.points(seg[:, :2] + d / 2), streets + freeways) < FAR_M
    size = np.hypot(*d.T) * known
    long = np.flatnonzero(size >= GUESS_MIN_M)
    n = np.maximum(2, size[long] // 10).astype(int)
    k = np.repeat(long, n)
    t = np.concatenate([(np.arange(m) + 0.5) / m for m in n])
    p, h = seg[k, :2] + d[k] * t[:, None], d[k] / size[k][:, None]
    on = follows(p, h, streets, OFF_M) | follows(p, h, freeways, FWY_OFF_M)
    off = np.bincount(k, ~on, len(seg)) / np.maximum(np.bincount(k, minlength=len(seg)), 1) * size
    guess = off > 40
    share = np.bincount(of, size * guess, len(slugs)) / np.maximum(np.bincount(of, size, len(slugs)), 1)
    out = []
    for i in np.flatnonzero(share > GUESS_SHARE):
        keep = seg[(of == i) & ~guess]
        shapes[slugs[i]] = list(shapely.linestrings(keep.reshape(-1, 2, 2)))
        out.append(slugs[i])
    return out


def load_shapes(path):
    with open(path) as fp:
        data = json.load(fp)
    out = {}
    for slug, s in data.items():
        if s.get("cat") in NOT_BUS:
            continue
        out[slug] = [shapely.linestrings(np.column_stack(fwd.transform(*np.asarray(c, float)[:, :2].T))) for c in s["lines"] if len(c) > 1]
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--network", default=os.path.join(SITE, "data", "network.json"))
    ap.add_argument("--shapes", default=os.path.join(CACHE, "route_shapes.json"))
    ap.add_argument("--bbox", help="west,south,east,north")
    ap.add_argument("--top", type=int, default=30)
    ap.add_argument("--json")
    ap.add_argument("--max-km", type=float)
    args = ap.parse_args()
    t0 = time.time()
    bbox = [float(x) for x in args.bbox.split(",")] if args.bbox else None
    with open(args.network) as fp:
        net = json.load(fp)
    with open(os.path.join(SITE, "data", "routes.json")) as fp:
        cats = {r["id"]: r["cat"] for r in json.load(fp)["routes"]}
    shapes = load_shapes(args.shapes) if os.path.exists(args.shapes) else {}
    if not shapes:
        print(f"no agency shapes at {args.shapes}: judged by the streets alone (bus lanes inside stations will show)")
    streets, freeways = load_streets(os.path.join(SITE, "tiles"), bbox)
    if shapes:
        guessed = drop_guesses(shapes, streets, freeways)
        print(f"shapes that are only straight lines between stops: {', '.join(guessed) or 'none'}")
    res = measure(net, cats, streets, freeways, shapes, bbox)
    for r in res["runs"][:args.top]:
        print(f"{r['m']:5} m  {r['street_m']:3} m from a street, {r['shape_m']:3} m from its routes' shapes  "
              f"{r['at'][0]:.5f},{r['at'][1]:.5f}  {', '.join(r['routes'][:8])}{' ...' if len(r['routes']) > 8 else ''}")
    print(f"{res['off_km']} km of {res['km']} km drawn is off the streets and off its routes' shapes: "
          f"{len(res['runs'])} stretches, {res['route_off_km']} route-km, {len(res['routes'])} routes ({time.time() - t0:.0f}s)")
    if args.json:
        with open(args.json, "w") as fp:
            json.dump(res, fp)
    if args.max_km is not None and res["off_km"] > args.max_km:
        print(f"FAIL: more than {args.max_km} km")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
