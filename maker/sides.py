"""Two stops across the street from each other are two stops.

    stops, done = two_sides(stops, feeds)     stops: today's [{"id", "name", "lon", "lat", "alias": [id, ...]}]; feeds: the folder with the agencies' files

Today's builder makes one stop of all that share a name within 30 m, so that a stop two agencies list isn't drawn twice. It
also joins the two sides of a narrow street. An agency never lists one stop twice, so two numbers from the same agency are two
stops: each gets its own place back. The other agency's number goes with the nearest of them.
"""
import csv, io, math, zipfile
from pathlib import Path

SAME = 6                                                     # meters: closer than this it is one sign with two numbers


def places(folder, wanted):
    """{"kcm-17960": (lon, lat)} for these stops, out of the agencies' files."""
    out = {}
    for feed in sorted({i.split("-", 1)[0] for i in wanted}):
        file = Path(folder) / f"{feed}.zip"
        if not file.exists(): continue
        with zipfile.ZipFile(file) as z:
            name = next((n for n in z.namelist() if n.split("/")[-1] == "stops.txt"), None)
            if not name: continue
            for row in csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8-sig")):
                i = f"{feed}-{(row.get('stop_id') or '').strip()}"
                if i in wanted:
                    try: out[i] = (float(row["stop_lon"]), float(row["stop_lat"]), (row.get("stop_code") or "").strip())
                    except (KeyError, ValueError): pass
    return out


def two_sides(stops, feeds):
    at = places(feeds, {i for s in stops if s.get("alias") for i in [s["id"], *s["alias"]]}); out, split = [], 0; far = lambda a, b: math.hypot((a[0] - b[0]) * 75000, (a[1] - b[1]) * 111195)
    for s in stops:
        ids = [s["id"], *s.get("alias", [])]; feed = lambda i: i.split("-", 1)[0]; most = max({feed(i) for i in ids}, key=lambda f: (sum(feed(i) == f for i in ids), f == feed(s["id"])))
        own = []
        for i in ids:
            if feed(i) == most and i in at and all(far(at[i], at[k]) > SAME for k in own): own.append(i)
        if len(own) < 2 or most == "wsf": out.append(s); continue
        groups = {i: [i] for i in own}
        for i in ids:
            if i in groups: continue
            groups[min(own, key=lambda k: far(at[i], at[k])) if i in at else own[0]].append(i)
        for k, mine in groups.items():
            first = s["id"] if s["id"] in mine else k; rest = [i for i in mine if i != first]; new = {x: v for x, v in s.items() if x != "alias"}; new.update(id=first, lon=at[k][0], lat=at[k][1])
            if first != s["id"]: new["code"] = at[k][2] or None; split += 1
            if rest: new["alias"] = rest
            out.append(new)
    return out, split
