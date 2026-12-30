"""Puts every bus stop at the curb of the line that stops there.

    done = curb(lines, streets, stops)      streets: [[(x, y), ...], ...] in meters; stops: [{"kind", "at": meters}, ...], moved in place

Agencies give a stop's sign, a shelter or the middle of a parking lot: 2 to 40 m beside the street, now and then on its other
side. Where a stop is along its street stays as given; how far it stands beside it becomes a curb's distance, so that its dot
touches the line it belongs to at every zoom, on the side where the bus opens its doors.
"""
import collections, math

from .check import along, follow, spot

NEAREST, FARTHEST, FAR, CROSSED, ROOM = 4.5, 7.5, 45, 14, 8         # meters: a curb is this far from the middle of the street; a stop beyond FAR is left alone (a terminal's own ground); on the wrong side by less than this it was the street that was drawn off; between two stops


def curb(lines, streets, stops, still=()):
    ways, feet = collections.defaultdict(set), collections.defaultdict(list)
    for i, l in enumerate(lines):
        for w in l["ways"]:
            for x in w["path"]: ways[abs(x) - 1].add(x > 0)
    for l in lines:
        for w in l["ways"]:
            if not w["path"]: continue
            ps = follow(w["path"], streets); ds = along(ps)
            for n, (s, m) in enumerate(w["stops"]):
                if stops[s]["kind"] != "bus" or s in still: continue
                (x, y), (ux, uy) = spot(ps, ds, m); qx, qy = stops[s]["at"]; feet[s].append((math.dist((x, y), (qx, qy)), x, y, ux, uy, ux * (qy - y) - uy * (qx - x), 0 < n < len(w["stops"]) - 1))
    done, sides, new = 0, 0, {}
    for s, at in feet.items():
        off = min(at)[0]
        if off > FAR: continue
        off, x, y, ux, uy, left, passing = min([f for f in at if f[5] <= 0 and f[0] < off + 6] or at); side = 1 if left > 0 else -1     # served both ways: the way whose doors open there
        if side > 0 and left < CROSSED and passing: side = -1; sides += 1                                      # at its last stop a bus has often turned around already
        d = min(FARTHEST, max(NEAREST, abs(left))); new[s] = (x - uy * d * side, y + ux * d * side)
    grid = collections.defaultdict(list); cell = lambda p: (int(p[0] // ROOM), int(p[1] // ROOM))
    crowded = lambda p: any(math.dist(p, q) < ROOM for a in (-1, 0, 1) for b in (-1, 0, 1) for q in grid[(cell(p)[0] + a, cell(p)[1] + b)])
    for s, p in new.items():
        if crowded(p) and not crowded(stops[s]["at"]): p = tuple(stops[s]["at"])                                    # the bays of one terminal stay apart
        else: done += math.dist(p, stops[s]["at"]) > 1
        grid[cell(p)].append(p); stops[s]["at"] = p
    return {"stops brought to the curb": done, "put on the right side": sides, "left where they were": sum(min(f)[0] > FAR for f in feet.values())}
