"""The smallest data that keeps every rule in docs/rebuild/DATA.md: two streets, one bus line both ways, a train beside it, a bike lane."""
import hashlib, json, os
from pathlib import Path

LON, LAT = -122313500, 47661200          # NE 45th St and University Way
def flat(*points): return [v for i, p in enumerate(points) for v in (p if not i else (p[0] - points[i - 1][0], p[1] - points[i - 1][1]))]
A, B, C = (LON, LAT), (LON, LAT + 900), (LON, LAT + 1800)          # about 100 m apart, going north

def data():
    stop = lambda id, name, x, y, **k: {"id": id, "was": [], "name": name, "code": id, "bay": None, "kind": "bus", "at": [x / 1e6, y / 1e6], "place": None, "live": [], **k}
    way = lambda d, to, path, stops: {"dir": d, "to": to, "via": "Wallingford" if d == 0 else None, "path": path, "stops": stops}
    line = lambda id, kind, ways, **k: {"id": id, "was": [], "feed": "kcm", "agency": "King County Metro", "label": id[-2:], "name": id, "kind": kind, "color": "#1d4ed8", "live": [], "url": None, "ways": ways, **k}
    return {
        "lines": {"lines": [
            line("metro-44", "frequent", [way(0, "Ballard", [1, 2], [[0, 0], [1, 200]]), way(1, "Montlake", [-2, -1], [[2, 0], [3, 200]])]),
            line("st-1", "link", [way(0, "Lynnwood", [1], [[4, 0], [5, 100]])])]},
        "network": {"kinds": ["frequent", "link"], "streets": [
            {"p": flat(A, B), "row": [["frequent", 0, [0]], ["link", 1, [1]]], "shift": 0},
            {"p": flat(B, C), "row": [["frequent", 0, [0]]], "shift": 0}],
            "strokes": [["frequent", [1, 2]], ["link", [1]]], "simple": [{"below": 12, "p": {"0": flat(A, B)}}], "tags": [[0, 50, 13]]},
        "stops": {"stops": [stop("a", "45th St", LON + 60, LAT), stop("b", "47th St", LON + 60, LAT + 1800), stop("c", "47th St", LON - 60, LAT + 1800), stop("d", "45th St", LON - 60, LAT),
                            stop("e", "U District", LON, LAT, kind="link", place=0), stop("f", "Roosevelt", LON, LAT + 900, kind="link")],
                  "places": [{"id": "u-district", "name": "U District", "kind": "link", "at": [LON / 1e6, LAT / 1e6], "stops": [4]}]},
        "times": {"calendars": ["1" * 60, "1" * 30 + "0" * 30], "rides": [
            {"line": 0, "dir": 0, "to": "Ballard", "via": "Wallingford", "stops": [0, 1], "shapes": [[0, 95]], "turns": [], "waits": {}, "noOn": [], "noOff": [], "runs": [[0, 0, 18000, 19200]]},
            {"line": 0, "dir": 1, "to": "Montlake", "via": None, "stops": [2, 3], "shapes": [[0, 95]], "turns": [], "waits": {}, "noOn": [], "noOff": [], "runs": [[0, 1, 18600]]},
            {"line": 1, "dir": 0, "to": "Lynnwood", "via": None, "stops": [4, 5], "shapes": [[0, 60]], "turns": [], "waits": {}, "noOn": [], "noOff": [], "runs": [[0, 0, 88000]]}],
            "stay": [], "change": [], "off": {}},
        "bikes": {"routes": [{"name": "University Way", "kind": "lane", "miles": 0.1}], "pieces": [{"route": 0, "name": "University Way", "s": [[1, 0, 100, 1], flat(B, (LON + 40, LAT + 990), (LON + 90, LAT + 1100))]}]}}

def write(folder, d, **manifest):
    os.makedirs(folder, exist_ok=True); files = {}
    for name, body in d.items():
        raw = json.dumps(body, separators=(",", ":")).encode(); h = hashlib.sha256(raw).hexdigest(); path = f"{name}.{h[:8]}.json"
        Path(folder, path).write_bytes(raw); files[name] = {"path": path, "bytes": len(raw), "sha256": h}
    m = {"format": 2, "built": "2026-12-28T10:00:00Z", "from": "20261228", "days": 60, "files": files, "feeds": [{"id": "kcm", "agency": "King County Metro", "state": "fresh", "since": "20261227", "ends": "20270326"}], **manifest}
    Path(folder, "manifest.json").write_text(json.dumps(m)); return folder
