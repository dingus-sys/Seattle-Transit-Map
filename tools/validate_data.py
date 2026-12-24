"""Validate transit data files for publication safety.

Run before committing refreshed datasets to GitHub Pages:
    python tools/validate_data.py
"""
import json
import math
import os
import sys
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.path.join(ROOT, "site", "data")


def agency_errors(routes, patterns, days, ends, weekday, required):
    """Every key agency is on the map, with weekday trips unless its published timetable is over by
    the sample weekday (schedule.json "ends"; check_schedule_release holds that to the agency's
    feed), and no agency is filed as rush-hour only."""
    errors = []
    missing = required - {r.get("agencyShort") for r in routes}
    if missing:
        errors.append(f"Missing key agency feeds: {missing}")

    wd_by_route = defaultdict(int)
    for item in days.get("weekday", []):
        if item and item[0] < len(patterns):
            wd_by_route[patterns[item[0]]["r"]] += 1
    by_agency = defaultdict(list)
    for i, r in enumerate(routes):
        by_agency[r.get("agencyShort", r.get("agency", ""))].append((i, r))
    for ag, items in sorted(by_agency.items()):
        wd_trips = sum(wd_by_route[i] for i, _ in items)
        over = all(ends.get(r["id"].split("-")[0], weekday) < weekday for _, r in items)
        peak_only = sum(1 for _, r in items if r.get("cat") == "peak")
        if ag in required and wd_trips == 0 and not over:
            errors.append(f"Agency {ag} has 0 weekday trips")
        if len(items) > 3 and peak_only == len(items):
            errors.append(f"Agency {ag} misclassified as 100% peak ({peak_only}/{len(items)} routes)")
    return errors


def main():
    errors = []
    routes_file = os.path.join(DATA, "routes.json")
    stops_file = os.path.join(DATA, "stops.json")
    sched_file = os.path.join(DATA, "schedule.json")
    net_file = os.path.join(DATA, "network.json")

    for f in [routes_file, stops_file, sched_file, net_file]:
        if not os.path.exists(f):
            errors.append(f"Missing required data file: {os.path.basename(f)}")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        return 1

    with open(routes_file) as f:
        routes_data = json.load(f)
    with open(stops_file) as f:
        stops_data = json.load(f)
    with open(sched_file) as f:
        sched_data = json.load(f)
    with open(net_file) as f:
        net_data = json.load(f)

    routes = routes_data.get("routes", [])
    stops = stops_data.get("stops", [])
    stations = stops_data.get("stations", [])
    patterns = sched_data.get("patterns", [])
    days = sched_data.get("days", {})

    # 1. Route and stop counts
    if len(routes) < 340:
        errors.append(f"Route count drop anomaly: {len(routes)} routes (expected >= 340)")
    else:
        print(f"PASS: {len(routes)} routes verified")

    if len(stops) < 10000:
        errors.append(f"Stop count drop anomaly: {len(stops)} stops (expected >= 10000)")
    else:
        print(f"PASS: {len(stops)} stops, {len(stations)} stations verified")

    # 2. Key agencies representation + per-agency weekday/category integrity
    required_agencies = {"Metro", "Sound Transit", "CT", "PT", "WSF", "KT", "IT", "Everett", "WTA", "Skagit"}
    errors += agency_errors(routes, patterns, days, sched_data.get("ends", {}), sched_data["dates"]["weekday"],
                            required_agencies)
    agencies = {r.get("agencyShort") for r in routes if r.get("agencyShort")}
    if not required_agencies - agencies:
        print(f"PASS: Key transit agencies verified: {sorted(agencies & required_agencies)}")

    # 3. Timetable schedule integrity
    if len(patterns) < 900:
        errors.append(f"Schedule pattern count too low: {len(patterns)} (expected >= 900)")
    else:
        print(f"PASS: {len(patterns)} schedule patterns verified")

    for day in ["weekday", "saturday", "sunday"]:
        trip_count = len(days.get(day, []))
        if trip_count < 10000:
            errors.append(f"Schedule trip count too low for {day}: {trip_count} (expected >= 10000)")
        else:
            print(f"PASS: {trip_count} trips verified for {day}")

    # 4. Geometry & coordinate bounds
    for e in net_data.get("edges", []):
        for pt in e.get("c", []):
            if len(pt) < 2 or not math.isfinite(pt[0]) or not math.isfinite(pt[1]):
                errors.append(f"Invalid coordinate in network edge: {pt}")
                break

    # an empty or half-built network would pass every check below, which look only at what is there
    drawn = {li for e in net_data.get("edges", []) for li in e.get("l", [])}
    if len(net_data.get("lines", [])) < 340 or len(net_data.get("edges", [])) < 3000:
        errors.append(f"Network too small: {len(net_data.get('lines', []))} lines, {len(net_data.get('edges', []))} edges (expected >= 340 and >= 3000)")
    elif len(drawn) < 0.95 * len(net_data["lines"]):
        errors.append(f"Only {len(drawn)} of {len(net_data['lines'])} lines are drawn on any street")
    else:
        print(f"PASS: network has {len(net_data['lines'])} lines on {len(net_data['edges'])} edges")
    lost = [x.get("id") for x in stops + stations
            if not all(isinstance(x.get(k), (int, float)) and math.isfinite(x[k]) for k in ("lat", "lon"))]
    if lost:
        errors.append(f"Stops or stations without a place ({len(lost)}): {lost[:5]}")

    # 5. Stop-to-route segment alignment, unresolved pattern stops, station proximity & connectivity
    region = routes_data.get("meta", {}).get("region", {"west": -123.6, "east": -121.4, "south": 46.8, "north": 48.95})
    net_lines = net_data.get("lines", [])
    line_to_r = set(net_lines)
    r_to_segs = {r: [] for r in net_lines}
    edges_by_line = defaultdict(list)
    for e in net_data.get("edges", []):
        coords = e.get("c", [])
        for li in e.get("l", []):
            if li < len(net_lines):
                r_id = net_lines[li]
                r_to_segs[r_id].append(coords)
                edges_by_line[li].append(coords)

    def seg_dist_m(lon, lat, segs):
        kx = 111320.0 * math.cos(math.radians(lat))
        best = 1e9
        for coords in segs:
            for i in range(len(coords) - 1):
                ax, ay = (coords[i][0] - lon) * kx, (coords[i][1] - lat) * 110574.0
                bx, by = (coords[i + 1][0] - lon) * kx, (coords[i + 1][1] - lat) * 110574.0
                dx, dy = bx - ax, by - ay
                l2 = dx * dx + dy * dy
                t = max(0.0, min(1.0, -(ax * dx + ay * dy) / l2)) if l2 > 0 else 0.0
                d = math.hypot(ax + t * dx, ay + t * dy)
                if d < best:
                    best = d
        return best

    stop_ids = {s.get("id") for s in stops} | {st.get("id") for st in stations}
    for s in stops:
        stop_ids.update(s.get("alias", []))
    for st in stations:
        stop_ids.update(st.get("stops", []))
    unresolved_pats = [
        (r.get("id"), sid)
        for r in routes
        for p in r.get("patterns", [])
        for sid in p.get("stops", [])
        if sid not in stop_ids
    ]
    if unresolved_pats:
        errors.append(f"Unresolved pattern stop IDs ({len(unresolved_pats)}): {unresolved_pats[:5]}")
    else:
        print("PASS: All pattern stop IDs resolve cleanly")

    pat_stops_by_slug = {r.get("id"): set(sid for p in r.get("patterns", []) for sid in p.get("stops", [])) for r in routes}

    off_pattern_far = []
    for s in stops:
        if s.get("ext"):
            continue
        slat, slon = s.get("lat", 0), s.get("lon", 0)
        sid = s.get("id")
        for rid in s.get("routes", []):
            if rid == "amtrak-cascades" or rid not in line_to_r:
                continue
            if sid in pat_stops_by_slug.get(rid, set()):
                continue
            segs = r_to_segs.get(rid, [])
            if not segs:
                continue
            min_d = seg_dist_m(slon, slat, segs)
            if min_d > 250.0:
                off_pattern_far.append((min_d, sid, s.get("name"), rid))

    if off_pattern_far:
        off_pattern_far.sort(reverse=True)
        for d, sid, sname, rid in off_pattern_far[:10]:
            errors.append(f"Off-pattern stop > 250 m ({d:.1f} m): {sid} ({sname}) -> {rid}")
    else:
        print("PASS: All non-Amtrak off-pattern stops sit <= 250 m from their route")

    far_stations = []
    for st in stations:
        slon, slat = st.get("lon", 0), st.get("lat", 0)
        if not (region["west"] <= slon <= region["east"] and region["south"] <= slat <= region["north"]):
            continue
        segs = [c for rid in st.get("routes", []) for c in r_to_segs.get(rid, [])]
        if not segs:
            continue
        d = seg_dist_m(slon, slat, segs)
        if d > 60.0:
            far_stations.append((d, st.get("id"), st.get("name")))
    if far_stations:
        for d, stid, stname in far_stations[:10]:
            errors.append(f"Station > 60 m from served edges ({d:.1f} m): {stid} ({stname})")
    else:
        print(f"PASS: All in-region stations sit <= 60 m from served route edges")

    def node_key(pt):
        return (round(pt[0], 5), round(pt[1], 5))

    route_by_id = {r.get("id"): r for r in routes}
    disconnected_surface = []
    for li, rid in enumerate(net_lines):
        r = route_by_id.get(rid)
        if not r or r.get("cat") in {"ferry", "watertaxi", "amtrak", "sounder"}:
            continue
        segs = edges_by_line.get(li, [])
        if not segs:
            disconnected_surface.append((rid, 0))
            continue
        adj = defaultdict(set)
        for coords in segs:
            a, b = node_key(coords[0]), node_key(coords[-1])
            adj[a].add(b)
            adj[b].add(a)
        seen = set()
        comps = 0
        for a in adj:
            if a in seen:
                continue
            comps += 1
            stack = [a]
            seen.add(a)
            while stack:
                u = stack.pop()
                for v in adj[u]:
                    if v not in seen:
                        seen.add(v)
                        stack.append(v)
        if comps > 1:
            disconnected_surface.append((rid, comps))
    if disconnected_surface:
        for rid, comps in disconnected_surface[:10]:
            errors.append(f"Disconnected surface route {rid} ({comps} components)")
    else:
        print("PASS: Zero disconnected surface routes")

    # 6. Long skinny self-loop check (catches collapsed divided-highway/couplet lassos)
    skinny_loops = []
    long_loop_min_iq = None
    long_loop_count = 0
    total_loops = 0
    for idx, e in enumerate(net_data.get("edges", [])):
        coords = e.get("c", [])
        if len(coords) < 3:
            continue
        lat0 = coords[0][1]
        kx = 111320.0 * math.cos(math.radians(lat0))
        ky = 111320.0
        end_gap = math.hypot((coords[-1][0] - coords[0][0]) * kx, (coords[-1][1] - coords[0][1]) * ky)
        if end_gap >= 5.0:
            continue
        total_loops += 1
        pts_m = [((pt[0] - coords[0][0]) * kx, (pt[1] - coords[0][1]) * ky) for pt in coords]
        length_m = sum(
            math.hypot(pts_m[i + 1][0] - pts_m[i][0], pts_m[i + 1][1] - pts_m[i][1])
            for i in range(len(pts_m) - 1)
        )
        if length_m <= 400.0:
            continue
        area_m2 = 0.5 * abs(
            sum(
                pts_m[i][0] * pts_m[i + 1][1] - pts_m[i + 1][0] * pts_m[i][1]
                for i in range(len(pts_m) - 1)
            )
        )
        iq = (4.0 * math.pi * area_m2) / (length_m * length_m)
        long_loop_count += 1
        if long_loop_min_iq is None or iq < long_loop_min_iq:
            long_loop_min_iq = iq
        if iq < 0.15:
            r_names = [net_lines[li] for li in e.get("l", []) if li < len(net_lines)]
            skinny_loops.append((idx, length_m, iq, r_names))

    if skinny_loops:
        for idx, length_m, iq, r_names in skinny_loops[:10]:
            errors.append(
                f"Skinny self-loop edge {idx} ({length_m:.0f} m, iq={iq:.3f}) on {','.join(r_names)}"
            )
    else:
        min_iq_str = f"{long_loop_min_iq:.3f}" if long_loop_min_iq is not None else "n/a"
        print(
            f"PASS: Self-loop sanity check passed ({total_loops} closed loops, "
            f"{long_loop_count} > 400 m, min iq={min_iq_str})"
        )

    if errors:
        print("\nDATA VALIDATION FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("\nALL DATA INTEGRITY CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
