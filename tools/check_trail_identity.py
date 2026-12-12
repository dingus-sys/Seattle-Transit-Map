#!/usr/bin/env python3
"""Trail identity and grouping gate (D-001, Dec 12).

Reads pipeline/bikes_clean.json (the routes as clean_bikes.py groups them; source geometry, before
build_bikes attaches them to transit edges) and checks, for the trail family (trail, unpaved):

  merges   a route holds pieces of two trails (two identities by clean_bikes.ident, which folds
           TRAIL_ALIAS: e.g. "Cross Kirkland Corridor" is Eastrail). Must be none.
  splits   one trail identity on more than one route. Allowed only for the cases in SPLIT_OK, each a
           different trail that shares a name or a section with no source evidence of continuity.
  parts    a route drawn in pieces that do not touch (proximity groups at TOUCH_M). Every gap must be
           between pieces of the same identity and within the reach clean_bikes allows
           (TRAIL_GAP_M, or TRAIL_SECTIONS_M for a trail built in signed sections). The street kinds'
           routes are counted too (their parts are one street across a crossing: STREET_GAP_M).
  anchors  named trails that must keep their identity: Snoqualmie Valley Trail and Palouse to
           Cascades meet at Rattlesnake Lake but are two routes; SR 520, Bill Dawson and Sammamish
           River are three; Burke-Gilman, Centennial (Snohomish County), Lake to Sound are each one
           route with their whole length.

Prints stable, sorted diagnostics (route name, pieces, km, gap metres and coordinates).
Usage: python3 tools/check_trail_identity.py [--json out.json]
"""
import json
import math
import os
import sys
from collections import Counter, defaultdict

import shapely
import shapely.ops
from pyproj import Transformer
from shapely.geometry import LineString

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import clean_bikes as cb  # noqa: E402

TOUCH_M = 0.5
TRAILF = {"trail", "unpaved"}
T = Transformer.from_crs(4326, 32610, always_xy=True)
TI = Transformer.from_crs(32610, 4326, always_xy=True)

# one name, more than one route: each a different trail (or a section with no evidence it continues)
SPLIT_OK = {
    "centennial": "Snohomish County's Centennial Trail and the City of Snoqualmie's Centennial Trail (40 km apart)",
    "interurban (north)": "King County's 170 m on-street link over the Fremont Bridge, 8 km from the rest; "
                          "Seattle's own map has no Interurban there",
    "pipeline": "Tacoma's Pipeline Trail and a Pierce County piece by the Nathan Chapman Trail, 8 km apart",
    "lake washington": "a Renton section and a Bellevue section, 5.5 km apart",
    "west sammamish river": "Redmond's unpaved trail and a 200 m Bothell piece, 7 km apart",
    "burke gilman access": "two access spurs to the Burke-Gilman, in Ravenna and Lake City",
}
# (identity of a piece on each side) pairs that must never be one route
NEVER_ONE = [("snoqualmie valley", "palouse to cascades state park"), ("520", "sammamish river"),
             ("520", "bill dawson"), ("bill dawson", "sammamish river"), ("interurban (north)", "interurban (south)"),
             ("interurban (south)", "interurban (milton)"), ("lake to sound", "westside"),
             ("redmond central connector", "bear creek"), ("east lake sammamish", "rainier")]
# identities that must each be one whole route of at least this many km
WHOLE = {"burke gilman": 30.0, "snoqualmie valley": 45.0, "lake to sound": 7.0, "eastrail": 25.0,
         "i 90 (mountains to sound)": 18.0, "520": 17.0, "sammamish river": 15.0}


def load(path):
    d = json.load(open(path))
    by = defaultdict(list)
    for f in d["features"]:
        p = f["properties"]
        c = [T.transform(*xy) for xy in f["geometry"]["coordinates"]]
        by[p["b"]].append({"p": p, "line": LineString(c), "id": cb.ident(p.get("name")) if p["k"] in TRAILF else ""})
    return by


def groups(items):
    lines = [it["line"] for it in items]
    par = list(range(len(lines)))

    def fd(x):
        while par[x] != x:
            par[x] = par[par[x]]
            x = par[x]
        return x
    tree = shapely.STRtree(lines)
    for i, ln in enumerate(lines):
        for j in tree.query(ln, predicate="dwithin", distance=TOUCH_M):
            par[fd(i)] = fd(int(j))
    g = defaultdict(list)
    for i in range(len(lines)):
        g[fd(i)].append(i)
    return list(g.values())


def ll(pt):
    x, y = TI.transform(pt.x, pt.y)
    return [round(x, 6), round(y, 6)]


def main():
    out_json = sys.argv[sys.argv.index("--json") + 1] if "--json" in sys.argv else None
    by = load(os.path.join(ROOT, "pipeline", "bikes_clean.json"))
    fails, report = [], {"merges": [], "splits": [], "parts": []}
    id_routes = defaultdict(set)
    for b, items in sorted(by.items()):
        ids = Counter()
        for it in items:
            if it["id"]:
                ids[it["id"]] += it["line"].length
                id_routes[it["id"]].add(b)
        name = items[0]["p"]["bn"]
        if len(ids) > 1:
            report["merges"].append({"route": b, "name": name, "ids": {k: round(v / 1000, 2) for k, v in ids.most_common()}})
            fails.append(f"route {b} ({name}) is several trails: {dict(ids)}")
        gs = groups(items)
        if len(gs) > 1:
            # the gap that joins each part to the nearest other part
            merged = [shapely.union_all([items[i]["line"] for i in g]) for g in gs]
            gaps = []
            for x in range(len(merged)):
                d, y = min((merged[x].distance(merged[y]), y) for y in range(len(merged)) if y != x)
                a, c = shapely.ops.nearest_points(merged[x], merged[y])
                gaps.append((round(d, 1), ll(a), ll(c)))
            worst = max(gaps)
            trail = items[0]["p"].get("bk") in TRAILF
            report["parts"].append({"route": b, "name": name, "kind": items[0]["p"].get("bk"), "parts": len(gs),
                                    "km": round(sum(it["line"].length for it in items) / 1000, 2),
                                    "largest_gap_m": worst[0], "at": [worst[1], worst[2]]})
            reach = max([cb.TRAIL_GAP_M, *[cb.TRAIL_SECTIONS_M.get(i, 0) for i in ids]]) if trail else cb.STREET_GAP_M + cb.NODE_M
            if worst[0] > reach + 1:
                fails.append(f"route {b} ({name}) has a part {worst[0]} m from the rest (limit {reach} m) at {worst[1]}")
    for i, bs in sorted(id_routes.items()):
        if len(bs) > 1:
            report["splits"].append({"id": i, "routes": sorted(bs), "allowed": SPLIT_OK.get(i)})
            if i not in SPLIT_OK:
                fails.append(f"trail '{i}' is split over routes {sorted(bs)}")
    for a, c in NEVER_ONE:
        common = id_routes.get(a, set()) & id_routes.get(c, set())
        if common:
            fails.append(f"'{a}' and '{c}' are one route ({sorted(common)})")
    for i, km in WHOLE.items():
        bs = id_routes.get(i, set())
        tot = sum(it["line"].length for b in bs for it in by[b] if it["id"] == i) / 1000
        if len(bs) != 1 or tot < km:
            fails.append(f"'{i}' should be one route of >= {km} km: routes {sorted(bs)}, {tot:.1f} km")
    trail_parts = [r for r in report["parts"] if r["kind"] in TRAILF]
    print(f"{len(by)} bike routes; trail merges {len(report['merges'])}; trail names on more than one route "
          f"{len(report['splits'])} (allowed {sum(1 for s in report['splits'] if s['allowed'])}); routes drawn in "
          f"parts {len(report['parts'])} (trails {len(trail_parts)}, streets {len(report['parts']) - len(trail_parts)})")
    for s in report["splits"]:
        print(f"  split  {s['id']}: routes {s['routes']} - {s['allowed'] or 'NOT ALLOWED'}")
    for r in sorted(trail_parts, key=lambda r: -r["largest_gap_m"]):
        print(f"  parts  b{r['route']} {r['name']} [{r['kind']}] {r['parts']} parts, {r['km']} km, largest gap {r['largest_gap_m']} m at {r['at'][0]}")
    if out_json:
        json.dump(report, open(out_json, "w"), indent=1, sort_keys=True)
    for f in fails:
        print("FAIL:", f)
    print("trail identity:", "FAIL" if fails else "ok")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
