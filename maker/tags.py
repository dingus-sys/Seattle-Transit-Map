"""Where a line's number may stand, and from which zoom: chosen once, so no number moves or flickers when the map does.

Zoom by zoom, from far to near: the streets that matter most are asked first. A place is taken when it is clear of every
place already taken, and when at least one line there has no number yet within easy reach. A place once taken stays.
A long street offers a place every EVERY pixels, so a tunnel with one long piece between two stations still gets numbers.
No number stands on a station: where the station is in the way, the number moves along its street.
"""
import math

from .check import along, spot

EARTH = 40075016.686 * math.cos(math.radians(47.6))
ZOOMS = [10, 11, 12, 13, 14, 15, 16]
CLEAR, REACH, EVERY, AWAY = 64, 420, 220, 44                             # pixels: between any two places, between two numbers of one line, and from a station
LEADERS = {"link1", "link2", "linkT", "sounder", "streetcar", "monorail", "rapidride", "swiftOR", "swiftBL", "swiftGN", "ferry", "wsf", "watertaxi"}
FIRST = {"frequent": 12, "local": 13, "dart": 13, "shuttle": 13, "peak": 13}   # zoom from which a kind gets numbers


def tags(lines, streets, network, kinds, stations=()):
    rank = {k: i for i, k in enumerate(kinds)}; size = [along(s)[-1] for s in streets]; out, taken = [], []
    order = sorted(range(len(streets)), key=lambda i: (-max(rank[b[0]] for b in network["streets"][i]["row"]), -size[i]))
    runs = [along(s) for s in streets]
    for z in ZOOMS:
        px = EARTH / (512 * 2 ** z); clear, reach, away = CLEAR * px, REACH * px, AWAY * px; cell = reach; near, by_line, dots = {}, {}, {}
        for p in stations: dots.setdefault((int(p[0] // away), int(p[1] // away)), []).append(p)
        def put(p, on):
            near.setdefault((int(p[0] // clear), int(p[1] // clear)), []).append(p)
            for l in on: by_line.setdefault(l, {}).setdefault((int(p[0] // cell), int(p[1] // cell)), []).append(p)
        around = lambda grid, p, c: (q for a in (-1, 0, 1) for b in (-1, 0, 1) for q in grid.get((int(p[0] // c) + a, int(p[1] // c) + b), ()))
        for p, on in taken: put(p, on)
        for i in order:
            on = [l for k, _, ls in network["streets"][i]["row"] if k in LEADERS or z >= FIRST.get(k, 13) for l in ls]
            if not on or size[i] < 24 * px: continue
            n = max(1, round(size[i] / (EVERY * px))); places = sorted(((k + 0.5) / n for k in range(n)), key=lambda a: abs(a - 0.5)); beside = [a for k in (1, 2) for a in (0.5 - k * away * 1.05 / size[i], 0.5 + k * away * 1.05 / size[i]) if 0 < a < 1]
            for at in places:
                p = spot(streets[i], runs[i], size[i] * at)[0]
                if any(math.dist(p, q) < away for q in around(dots, p, away)):
                    places += beside; beside = []
                    continue
                if any(math.dist(p, q) < clear for q in around(near, p, clear)): continue
                if all(any(math.dist(p, q) < reach for q in around(by_line.get(l, {}), p, cell)) for l in on): continue
                taken.append((p, on)); put(p, on); out.append([i, round(size[i] * at, 1), z])
    return out
