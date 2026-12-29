"""What a bus says on its front at each stop. Many change it on the way: a 2 to Madrona Park says "Downtown Seattle" until it
has been there. The timetable's own trip name keeps the first sign, so after downtown it points people the wrong way.

    signs_of(folder, lines, index) -> {(line, stops): {trip sign: [[from which stop, sign], ...]}}      lines: {(feed, route id): line}; index: {stop id: stop}
"""
import collections, csv, io, zipfile
from pathlib import Path

FEEDS = {"kcm", "wta", "ct"}                                 # Kitsap's and Mason's later signs are abbreviations ("Stc", "Loop"), worse than the first


def rows(z, name):
    try: f = z.open(name)
    except KeyError: return iter(())
    return csv.DictReader(io.TextIOWrapper(f, "utf-8-sig"))


def signs_of(folder, lines, index):
    out = collections.defaultdict(dict)
    for feed in sorted({f for f, _ in lines} & FEEDS):
        path = Path(folder, f"{feed}.zip")
        if not path.exists(): continue
        with zipfile.ZipFile(path) as z:
            head = next(csv.reader(io.TextIOWrapper(z.open("stop_times.txt"), "utf-8-sig")))
            if "stop_headsign" not in head: continue
            trips = {t["trip_id"]: (lines[feed, t["route_id"]], (t.get("trip_headsign") or "").strip()) for t in rows(z, "trips.txt") if (feed, t["route_id"]) in lines}; seq = collections.defaultdict(list)
            for s in rows(z, "stop_times.txt"):
                if s["trip_id"] in trips: seq[s["trip_id"]].append((int(s["stop_sequence"]), s["stop_id"], (s["stop_headsign"] or "").strip()))
        votes = collections.defaultdict(collections.Counter)
        for t, stops in seq.items():
            line, sign = trips[t]; stops.sort(); known = [(index[f"{feed}-{i}"], x or sign) for _, i, x in stops if f"{feed}-{i}" in index]; turns = []
            for n, (_, x) in enumerate(known):
                if x and (not turns or turns[-1][1] != x): turns.append((n, x))
            if len(turns) > 1 or turns and turns[0][1] != sign and turns[0][1].startswith(sign): votes[line, tuple(i for i, _ in known), sign][tuple(turns)] += 1
            else: votes[line, tuple(i for i, _ in known), sign][()] += 1
        for (line, stops, sign), v in votes.items():
            best = v.most_common(1)[0][0]
            if best: out[line, stops][sign] = [list(t) for t in best]
    return out
