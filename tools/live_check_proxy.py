"""Asks the live-data proxy (the transit-proxy Worker) for current vehicle positions, the way the
published page does, and prints how many vehicles each feed has and how old its newest fix is.
Sends "proxy" in place of every key, so this script never holds or prints a key.
Usage: python3 tools/live_check_proxy.py [--json out.json]"""
import json, sys, time, urllib.request, urllib.error

BASE = "https://transit-proxy.kaparulin95.workers.dev"
HDR = {"Origin": "https://dingus-sys.github.io", "Referer": "https://dingus-sys.github.io/Seattle-Transit-Map/",
       "User-Agent": "transit-map-live-check"}
FEEDS = [("King County Metro", "/oba/api/gtfs_realtime/vehicle-positions-for-agency/1.pb?key=proxy"),
         ("Sound Transit", "/oba/api/gtfs_realtime/vehicle-positions-for-agency/40.pb?key=proxy"),
         ("Skagit Transit", "/skagit/GTFS/GTFS_VehiclePositions.pb")]


def get(path, origin=True):
    h = dict(HDR) if origin else {"User-Agent": HDR["User-Agent"]}
    try:
        with urllib.request.urlopen(urllib.request.Request(BASE + path, headers=h), timeout=30) as f:
            return f.status, f.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def varint(b, i):
    s = v = 0
    while True:
        x = b[i]; i += 1; v |= (x & 0x7F) << s; s += 7
        if x < 0x80:
            return v, i


def fields(b):
    i = 0
    while i < len(b):
        k, i = varint(b, i); f, t = k >> 3, k & 7
        if t == 0:
            v, i = varint(b, i); yield f, v
        elif t == 2:
            n, i = varint(b, i); yield f, b[i:i + n]; i += n
        elif t == 1:
            yield f, b[i:i + 8]; i += 8
        elif t == 5:
            yield f, b[i:i + 4]; i += 4
        else:
            raise ValueError("wire type %d" % t)


def gtfs_rt(b):
    header_ts, n, newest = None, 0, 0
    for f, v in fields(b):
        if f == 1:
            for g, w in fields(v):
                if g == 3:
                    header_ts = w
        elif f == 2:
            for g, w in fields(v):
                if g == 4:
                    n += 1
                    for h, x in fields(w):
                        if h == 5:
                            newest = max(newest, x)
    return n, header_ts, newest


def main():
    now = time.time(); out = []
    for name, path in FEEDS:
        st, b = get(path)
        row = {"feed": name, "http": st}
        if st == 200:
            n, hts, newest = gtfs_rt(b)
            t = newest or hts
            row.update(vehicles=n, newest_fix_age_s=round(now - t) if t else None)
        out.append(row)
    st, b = get("/oba/api/where/vehicles-for-agency/95.json?key=proxy")
    row = {"feed": "WSF ferries (OneBusAway)", "http": st}
    if st == 200:
        lst = json.loads(b).get("data", {}).get("list", [])
        ts = [v.get("lastLocationUpdateTime") or v.get("lastUpdateTime") or 0 for v in lst]
        row.update(vehicles=len(lst), on_a_trip=sum(1 for v in lst if (v.get("tripStatus") or {}).get("activeTripId")),
                   newest_fix_age_s=round(now - max(ts) / 1000) if ts and max(ts) else None)
    out.append(row)
    st, b = get("/wsdot/ferries/api/vessels/rest/vessellocations?apiaccesscode=proxy")
    row = {"feed": "WSF vessel locations (WSDOT)", "http": st}
    if st == 200:
        lst = json.loads(b)
        row.update(vehicles=len(lst), in_service=sum(1 for v in lst if v.get("InService")))
    out.append(row)
    # the Worker must still refuse a request from another site
    st, _ = get("/oba/api/gtfs_realtime/vehicle-positions-for-agency/1.pb?key=proxy", origin=False)
    out.append({"feed": "Request with no allowed origin (should be refused)", "http": st})
    for r in out:
        print(json.dumps(r))
    if "--json" in sys.argv:
        json.dump({"checked_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)), "feeds": out},
                  open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)


if __name__ == "__main__":
    main()
