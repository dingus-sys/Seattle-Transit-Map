"""What a rider can see wrong in the drawn lines and stops, at street scale.

    TRANSIT_CACHE=<cache with tiles_raw> python3 tools/v2/street_audit.py [--net network.json] [--stops stops.json]
           [--schedule schedule.json] [--json out.json]

The older checks allow a line 60 m off its path (130 m for pairs) and a stop 250 m from its line, so a line one
carriageway or one block-width off passes. This measures metres:
  off_street  drawn surface line with no street within OFF_M, in stretches of RUN_M or more
  steps       a route that steps sideways and goes on the same way within 60 m, where the street does not
  doubles     two drawn lines side by side on the same street, 6-40 m apart, for 80 m or more
  ends        a route drawn past its last stop, or stopping short of it
  stop_far    stops by distance from their own route's line
  stop_side   bus stops on the left of the way the bus goes (this country drives on the right)
"""
import argparse, json, math, os, sys
from collections import defaultdict
import numpy as np
import shapely
from shapely.geometry import LineString, Point

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import match_shapes as ms  # noqa: E402
D = os.path.join(ROOT, "site", "data")
ap = argparse.ArgumentParser()
for n in ("net", "stops", "schedule", "routes"):
    ap.add_argument("--" + n, default=os.path.join(D, {"net": "network"}.get(n, n) + ".json"))
ap.add_argument("--json")
ap.add_argument("--data", help="a folder of the new data (docs/rebuild/DATA.md): its lines are measured in place of --net")
A = ap.parse_args()
OFF_M, RUN_M, STEP = 9, 40, 10
RAIL = {"link", "sounder", "amtrak", "monorail", "ferry", "watertaxi", "streetcar", "wsf"}

net, stops, sched = (json.load(open(p)) for p in (A.net, A.stops, A.schedule))
if A.data:
    from itertools import accumulate
    files = json.load(open(os.path.join(A.data, "manifest.json")))["files"]; new, lines = (json.load(open(os.path.join(A.data, files[n]["path"]))) for n in ("network", "lines"))
    net = {"lines": [l["id"] for l in lines["lines"]], "edges": [{"c": [[x / 1e6, y / 1e6] for x, y in zip(accumulate(t["p"][::2]), accumulate(t["p"][1::2]))], "l": [i for band in t["row"] for i in band[2]]} for t in new["streets"]]}
routes = {r["id"]: r for r in json.load(open(A.routes))["routes"]}
cat = [routes[i]["cat"] if i in routes else "" for i in net["lines"]]
xy = lambda c: np.column_stack(ms.fwd.transform(*np.asarray(c, float).T[:2]))
ll = lambda x, y: [round(v, 5) for v in ms.inv.transform(x, y)]
E = [{"g": LineString(xy(e["c"])), "l": e["l"], "bus": any(cat[i] not in RAIL for i in e["l"])} for e in net["edges"]]
bus = [e for e in E if e["bus"]]
tree = shapely.STRtree([e["g"] for e in bus])
print(f"{len(E)} edges, {len(bus)} on streets, {sum(e['g'].length for e in bus)/1000:.0f} km", flush=True)
roads = ms.load_roads(tree)
rtree = shapely.STRtree([r[0] for r in roads])
out = {}

# -- off the street
bad, km_far, km = [], 0, 0
for e in bus:
    n = max(1, int(e["g"].length // STEP)); pts = shapely.line_interpolate_point(e["g"], np.linspace(0, e["g"].length, n + 1))
    i, d = rtree.query_nearest(pts, return_distance=True, all_matches=False)
    far = np.zeros(len(pts)); far[i[0]] = d
    km += e["g"].length / 1000; km_far += (far > OFF_M).mean() * e["g"].length / 1000
    k = 0
    while k < len(far):
        if far[k] <= OFF_M: k += 1; continue
        j = k
        while j < len(far) and far[j] > OFF_M: j += 1
        if (j - k) * STEP >= RUN_M:
            m = pts[(j + k) // 2]; bad.append({"m": (j - k) * STEP, "off": round(float(far[k:j].max())), "at": ll(m.x, m.y), "routes": [net["lines"][x] for x in e["l"]][:6]})
        k = j
bad.sort(key=lambda b: -b["m"])
out["off_street"] = {"share_pct": round(100 * km_far / km, 2), "stretches": len(bad), "km": round(sum(b["m"] for b in bad) / 1000, 1), "list": bad}

# -- a route's whole drawn paths: chain edges at nodes with exactly two ends of the route
key = lambda p: (round(p[0], 1), round(p[1], 1))
byroute = defaultdict(list)
for e in bus:
    for i in e["l"]:
        if cat[i] not in RAIL: byroute[i].append(np.asarray(e["g"].coords))
def chains(parts):
    at = defaultdict(list)
    for n, p in enumerate(parts): at[key(p[0])].append(n); at[key(p[-1])].append(n)
    used, res = set(), []
    for s in range(len(parts)):
        if s in used: continue
        used.add(s); c = list(map(tuple, parts[s]))
        for _ in range(2):
            while True:
                k = key(c[-1]); nx = [n for n in at[k] if n not in used]
                if len(at[k]) != 2 or not nx: break
                p = list(map(tuple, parts[nx[0]])); used.add(nx[0]); c += (p if key(p[0]) == k else p[::-1])[1:]
            c.reverse()
        res.append(np.array(c))
    return res, at
steps, seen = [], []
ends = []
for i, parts in byroute.items():
    ch, at = chains(parts)
    for c in ch:
        g = LineString(c)
        if g.length < 160: continue
        s = np.arange(0, g.length - 130, 5.0)
        if not len(s): continue
        P = lambda o: shapely.get_coordinates(shapely.line_interpolate_point(g, s + o))
        a, b, c1, d = P(0), P(35), P(95), P(130)
        u, v = b - a, d - c1
        lu, lv = np.hypot(*u.T), np.hypot(*v.T); ok = (lu > 33) & (lv > 33)
        cos = (u * v).sum(1) / np.maximum(lu * lv, 1e-9); w = c1 - b
        side = np.abs(u[:, 0] * w[:, 1] - u[:, 1] * w[:, 0]) / np.maximum(lu, 1e-9)
        # what a gentle curve or slant gives over the same length is not a step
        hit = np.where(ok & (cos > .992) & (side > 6) & (side < 40))[0]
        for h in hit:
            mid = (b[h] + c1[h]) / 2
            if any(math.hypot(mid[0] - q[0], mid[1] - q[1]) < 70 for q in seen): continue
            box = Point(mid).buffer(18)
            # does a street itself make this step? a road within 18 m that has the same sideways move
            same = False
            for r in rtree.query(box, predicate="intersects"):
                rg = roads[r][0]
                if rg.length > 20 and rg.distance(Point(b[h])) < 7 and rg.distance(Point(c1[h])) < 7 and rg.distance(Point(mid)) < 5: same = True; break
            if same: continue
            seen.append(mid); steps.append({"side": round(float(side[h]), 1), "at": ll(*mid), "route": net["lines"][i]})
steps.sort(key=lambda x: -x["side"])
out["steps"] = {"count": len(steps), "list": steps}

# -- doubles: samples of one edge with another edge parallel 6-40 m away sharing a street
dbl, seen = [], set()
for n, e in enumerate(bus):
    if e["g"].length < 80: continue
    for m in tree.query(e["g"].buffer(40)):
        if m <= n or bus[m]["g"].length < 80 or (n, m) in seen: continue
        o = bus[m]["g"]; k = int(e["g"].length // STEP); pts = shapely.line_interpolate_point(e["g"], np.arange(k + 1) * STEP)
        dist = shapely.distance(pts, o); near = (dist > 6) & (dist < 40)
        run = best = 0; at_ = None
        for q, z in enumerate(near):
            run = run + 1 if z else 0
            if run > best: best, at_ = run, q - run // 2
        if best * STEP < 80: continue
        mid = pts[at_]
        # parallel, not merely close
        a1, b1 = e["g"].interpolate(max(0, at_ * STEP - 30)), e["g"].interpolate(min(e["g"].length, at_ * STEP + 30))
        t = o.project(mid); a2, b2 = o.interpolate(max(0, t - 30)), o.interpolate(min(o.length, t + 30))
        v1, v2 = np.array([b1.x - a1.x, b1.y - a1.y]), np.array([b2.x - a2.x, b2.y - a2.y])
        if abs(v1 @ v2) / (np.linalg.norm(v1) * np.linalg.norm(v2) + 1e-9) < .97: continue
        # two carriageways or two streets each with its own road are real; one road under both is a double
        p2 = o.interpolate(t); r1 = rtree.query_nearest(mid, all_matches=False); r2 = rtree.query_nearest(p2, all_matches=False)
        g1, g2 = roads[int(r1[0])], roads[int(r2[0])]
        cl = g1[1].get("class")
        real = g1[0].distance(mid) < 7 and g2[0].distance(p2) < 7 and g1[0].distance(p2) > 6
        dbl.append({"m": best * STEP, "apart": round(float(np.median(dist[near]))), "at": ll(mid.x, mid.y), "class": cl, "two_roads": bool(real), "shared": len(set(e["l"]) & set(bus[m]["l"])),
                    "routes": [net["lines"][x] for x in (e["l"][:3] + bus[m]["l"][:3])]})
        seen.add((n, m))
dbl.sort(key=lambda x: -x["m"])
out["doubles"] = {"count": len(dbl), "one_road_under_both": sum(not d["two_roads"] for d in dbl), "km": round(sum(d["m"] for d in dbl) / 1000, 1), "list": dbl}

# -- stops: distance and side, from each route's own patterns
S = {s["id"]: s for s in stops["stops"]}
geo = {i: shapely.union_all([LineString(p) for p in parts]) for i, parts in byroute.items()}
far, worst, side = [], [], [0, 0, 0]; wrong = []
line_of = {r: n for n, r in enumerate(net["lines"])}
for rid, n in line_of.items():
    if n not in geo: continue
    for p in routes.get(rid, {}).get("patterns", []):
        q = [S[s] for s in p["stops"] if s in S]
        if len(q) < 3: continue
        P = xy([[s["lon"], s["lat"]] for s in q])
        d = shapely.distance(shapely.points(P), geo[n]); far += d.tolist()
        worst += [{"off": round(float(x)), "stop": s["name"], "id": s["id"], "route": rid, "at": [s["lon"], s["lat"]]} for x, s in zip(d, q) if x > 30]
        for k in range(1, len(q) - 1):
            pt = Point(P[k]); near = shapely.ops.nearest_points(geo[n], pt)[0]
            if not 2 < d[k] < 40: side[2] += 1; continue
            t = P[k + 1] - P[k - 1]
            # the line's own direction here, turned the way the bus goes
            circ = shapely.intersection(geo[n], near.buffer(12)); c = shapely.get_coordinates(circ)
            if len(c) < 2: continue
            v = c[-1] - c[0]
            if np.linalg.norm(v) < 5 or np.linalg.norm(t) < 60: continue
            cos = (v @ t) / (np.linalg.norm(v) * np.linalg.norm(t))
            if abs(cos) < .8: side[2] += 1; continue
            v = v * np.sign(cos); w = P[k] - np.array([near.x, near.y]); right = v[0] * w[1] - v[1] * w[0] < 0
            side[0 if right else 1] += 1
            if not right: wrong.append({"off": round(float(d[k]), 1), "stop": q[k]["name"], "id": q[k]["id"], "route": rid, "at": [q[k]["lon"], q[k]["lat"]]})
far = np.array(far)
uniq = {}
for w in sorted(worst, key=lambda x: -x["off"]): uniq.setdefault((w["id"], w["route"]), w)
out["stop_far"] = {"visits": len(far), "median": round(float(np.median(far)), 1), "p95": round(float(np.percentile(far, 95)), 1), **{f"over_{k}": int((far > k).sum()) for k in (15, 20, 30, 60, 120)}, "list": list(uniq.values())}
uw = {}
for w in sorted(wrong, key=lambda x: -x["off"]): uw.setdefault(w["id"], w)
out["stop_side"] = {"right": side[0], "left": side[1], "unclear": side[2], "left_stops": len(uw), "list": list(uw.values())}

# -- ends: free ends of a route's drawing against its first and last stops
for i, parts in byroute.items():
    pats = routes.get(net["lines"][i], {}).get("patterns", [])
    tip = [S[p["stops"][k]] for p in pats for k in (0, -1) if p["stops"][k] in S]
    allst = [S[s] for p in pats for s in p["stops"] if s in S]
    if not allst: continue
    A_ = xy([[s["lon"], s["lat"]] for s in allst])
    _, at = chains(parts)
    for k, v in at.items():
        if len(v) != 1: continue
        c = parts[v[0]]; g = LineString(c if key(c[0]) == k else c[::-1])
        # distance along the line from the free end to the first stop beside it
        t = np.array([g.project(Point(p)) if g.distance(Point(p)) < 45 else 1e9 for p in A_]).min()
        if 45 < t < 1e9: ends.append({"past_m": round(float(t)), "at": ll(*k), "route": net["lines"][i]})
        elif t >= 1e9 and g.length > 45: ends.append({"past_m": round(g.length), "at": ll(*k), "route": net["lines"][i], "no_stop_on_piece": True})
ends.sort(key=lambda x: -x["past_m"])
out["ends"] = {"count": len(ends), "over_100": sum(e["past_m"] > 100 for e in ends), "list": ends}

for k, v in out.items(): print(k, {a: b for a, b in v.items() if a != "list"}); [print("   ", x) for x in v["list"][:7]]
if A.json: json.dump(out, open(A.json, "w"))
