"""Shared settings for the build pipeline.

To change the map area, edit REGION and re-run `python3 pipeline/build_all.py`.
Everything downstream (routes, stops, the bundled network, the bundled base map)
is derived from it.
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
CACHE = os.environ.get("TRANSIT_CACHE", os.path.join(ROOT, ".cache"))

# Detailed map area: Everett, Mukilteo and Marysville in the north; Tacoma, Lakewood, Puyallup
# and Spanaway, and on to Olympia, Lacey and Tumwater in the south; Kitsap (Bremerton,
# Bainbridge, Port Orchard, Gig Harbor) in the west; the Eastside out to Monroe and North Bend.
REGION = {
    "name": "Puget Sound",
    "west": -123.50,
    "south": 46.80,
    "east": -121.60,
    "north": 48.85,
}

# The Amtrak Cascades line runs on past the map's edges, so it is kept out to here: well beyond
# where the map lets you pan (REGION plus 0.4 degrees east-west and 0.3 north-south), so the line
# runs off the edge of the screen instead of stopping in view. Nothing else is: the buses and the
# rest of the map stop at REGION as before.
RAIL_REGION = {"west": -123.20, "south": 46.50, "east": -121.70, "north": 48.50}

# Wider, low-detail context ring for the zoomed-out view.
CONTEXT = {"west": -123.90, "south": 46.50, "east": -121.10, "north": 49.15}

# Base-map zoom levels: context ring up to CONTEXT_MAXZOOM, detail area up to DETAIL_MAXZOOM.
CONTEXT_MAXZOOM = 10
DETAIL_MAXZOOM = 14

# Schedule feeds, one per agency (the consolidated Puget Sound file ends in January 2027).
#   key     short id used to keep ids from different feeds apart
#   url     the agency's own published feed where one exists (see mobilitydatabase.org)
#   agency  maps the feed's agency_id to the OneBusAway agency id used for live data
#   default agency for routes without an agency_id
#   only    optional filter on route_long_name (Amtrak's feed is national)
FEEDS = [
    {"key": "kcm", "url": "https://metro.kingcounty.gov/GTFS/google_transit.zip",
     "fallback": "https://gtfs.sound.obaweb.org/prod/1_gtfs.zip",
     "agency": {"1": "1", "23": "23", "40": "40", "6289": "6289"}, "default": "1"},
    {"key": "st", "url": "https://www.soundtransit.org/GTFS-rail/40_gtfs.zip",
     "fallback": "https://gtfs.sound.obaweb.org/prod/40_gtfs.zip",
     "agency": {"40": "40"}, "default": "40"},
    {"key": "ct", "url": "https://www.communitytransit.org/docs/default-source/open-data/gtfs/current.zip",
     "fallback": "https://gtfs.sound.obaweb.org/prod/29_gtfs.zip",
     "agency": {"29": "29", "40": "40"}, "default": "29"},
    {"key": "pt", "url": "https://prod.piercetransit.org/GTFS/gtfs.zip",
     "fallback": "https://gtfs.sound.obaweb.org/prod/3_gtfs.zip",
     "agency": {"3": "3", "40": "40"}, "default": "3"},
    {"key": "et", "url": "https://everett.mapstrat.com/current/google_transit.zip",
     "fallback": "https://gtfs.sound.obaweb.org/prod/97_gtfs.zip",
     "agency": {"1": "97"}, "default": "97"},
    {"key": "wsf", "url": "https://business.wsdot.wa.gov/Transit/csv_files/wsf/google_transit.zip",
     "fallback": "https://gtfs.sound.obaweb.org/prod/95_gtfs.zip",
     "agency": {"WSF": "95", "95": "95"}, "default": "95"},
    {"key": "kt", "url": "https://pride.kitsaptransit.com/gtfs/google_transit.zip",
     "fallback": "https://gtfs.sound.obaweb.org/prod/20_gtfs.zip",
     "agency": {"20": "20"}, "default": "20"},
    {"key": "it", "url": "https://its.rideralerts.com/InfoPoint/gtfs-zip.ashx",
     "fallback": "https://gtfs.sound.obaweb.org/prod/19_gtfs.zip",
     "agency": {"0": "19", "19": "19"}, "default": "19"},
    {"key": "mono", "url": "https://gtfs.sound.obaweb.org/prod/96_gtfs.zip",
     "agency": {"96": "96"}, "default": "96"},
    {"key": "amtrak", "url": "https://content.amtrak.com/content/gtfs/GTFS.zip",
     "agency": {"51": "51"}, "default": "51", "only": "Cascades"},
    {"key": "skagit", "url": "https://strweb.skagittransit.org/GTFS/google_transit.zip",
     "agency": {"e0e4541a-2714-487b-b30c-f5c6cb4a310f": "skagit"}, "default": "skagit"},
    {"key": "island", "url": "https://passio3.com/islandtransit/passioTransit/gtfs/google_transit.zip",
     "agency": {"5245": "island"}, "default": "island"},
    {"key": "clallam", "url": "https://irp.cdn-website.com/0eaf265e/files/uploaded/clallam_transit_gtfs.zip",
     "agency": {"CTS": "clallam"}, "default": "clallam"},
    {"key": "mason", "url": "http://data.trilliumtransit.com/gtfs/mason-wa-us/mason-wa-us.zip",
     "agency": {"480": "mason"}, "default": "mason"},
    {"key": "jefferson", "url": "http://mjcaction.com/MJC_GTFS_Public/jefferson_google_transit.zip",
     "agency": {"jta": "jefferson"}, "default": "jefferson"},
    {"key": "wta", "url": "https://github.com/whatcomtrans/publicwtadata/raw/master/GTFS/wta_gtfs_latest.zip",
     "agency": {"14": "wta"}, "default": "wta"},
]

# Days an agency says it runs no buses but its feed forgets to cancel (Dec 23, 2026: 1,403 trips of these
# four were listed on Christmas Day). By feed key; take a date only from the agency's own words, and
# leave it here once past: a build for another date still needs it. The build warns about an agency
# whose feed treats a major holiday as an ordinary day (process_gtfs.holiday_doubts).
#   et       rider alert of Dec 18, 2026: "Dec. 25 - There will be no bus service" (Jan 1 is in the feed)
#   clallam  clallamtransit.com/hours-of-operation, 2026 and 2027 holiday tables
#   island   islandtransit.org/Hours-of-Operation: no service New Year's Day, Memorial Day, Independence
#            Day, Labor Day, Thanksgiving, Christmas
#   mono     seattlemonorail.com, "Extended hours of operation" list: 12/25 closed
CLOSED = {
    "mono": ["20261225"],
    "et": ["20261225"],
    "clallam": ["20261225", "20270101"],
    "island": ["20261225", "20270101", "20270531", "20270705", "20270906", "20271125", "20271225"],
}
# Days it runs shorter hours than its feed says, {feed key: {date: (first, last departure)}}, from the same
# Monorail list: 12/24 "7:30AM - 6:00PM", 1/1 "10:00AM - 11:00PM". A later closing can't be made from the feed.
# A third part gives some routes an earlier last departure, by the feed's route id.
#   kt       kitsaptransit.com/service/holiday-schedule: on Christmas Eve buses "complete trips that start before
#            5:00 PM"; last fast ferries Kingston 3:25 PM, Southworth 3:55 PM, Bremerton 4:25 PM
SHORT_DAYS = {"mono": {"20261224": ("7:30", "18:00"), "20270101": ("10:00", "23:00")},
              "kt": {"20261224": ("0:00", "16:59", {"400": "16:25", "403": "16:25", "401": "15:25", "404": "15:25",
                                                     "402": "15:55", "405": "15:55"})}}
# Single routes that don't run on a day their feed says they do, {feed key: {date: [the feed's route ids]}}
#   kcm      Metro's post of Dec 22, 2026: on Christmas Day "No service: ... the South Lake Union Streetcar"
#            (100340; the feed gives it a full weekday)
ROUTES_OFF = {"kcm": {"20261225": ["100340"]}}
# These run every day of the year, by the timetable in their feeds
EVERY_DAY = {"wsf", "amtrak"}

# Live vehicle positions (OneBusAway Puget Sound, GTFS-realtime). The key is read from
# the OBA_API_KEY environment variable or pipeline/local_secrets.json at build time and
# ends up in the published page, as it must for a browser to call the API directly.
OBA_BASE = "https://api.pugetsound.onebusaway.org/api/gtfs_realtime/vehicle-positions-for-agency"
OBA_AGENCIES = ["1", "40", "29", "23", "3", "97", "95", "20"]  # the Monorail publishes no positions
# Vehicle status (schedule deviation: on time / late / early), polled one agency at a time
OBA_STATUS = "https://api.pugetsound.onebusaway.org/api/where/vehicles-for-agency"
# Real departures from a stop (what the agency now predicts, not the printed timetable),
# fetched for one stop at a time when a rider looks at it.
OBA_DEPARTURES = "https://api.pugetsound.onebusaway.org/api/where/arrivals-and-departures-for-stop"
# Agencies whose live positions aren't on OneBusAway but on their own open feed (no key needed).
# "agency" is the id their routes carry in routes.json ("rt": "19_<route id>").
LIVE_FEEDS = [
    {"agency": "19", "url": "https://its.rideralerts.com/InfoPoint/GTFS-Realtime.ashx?Type=VehiclePosition",  # Intercity Transit
     "alerts": "https://its.rideralerts.com/InfoPoint/GTFS-Realtime.ashx?Type=Alert"},
    # Island Transit (Passio) and Whatcom Transportation Authority: open feeds that allow
    # browser requests (CORS), no key.
    {"agency": "island", "url": "https://passio3.com/islandtransit/passioTransit/gtfs/realtime/vehiclePositions",
     "alerts": "https://passio3.com/islandtransit/passioTransit/gtfs/realtime/serviceAlerts"},
    {"agency": "wta", "url": "https://bustracker.ridewta.com/gtfsrt/vehicles",
     "alerts": "https://bustracker.ridewta.com/gtfsrt/alerts"},
    # Skagit Transit: open, no key, but its server doesn't allow browser requests, so the page
    # asks the live proxy (worker/live-proxy.js) for it; without a proxy this feed is skipped.
    {"agency": "skagit", "url": "https://strweb.skagittransit.org/GTFS/GTFS_VehiclePositions.pb",
     "alerts": "https://strweb.skagittransit.org/GTFS/GTFS_ServiceAlerts.pb", "proxy": True},
]
# Service alerts (detours, closed stops, canceled trips) per agency, as GTFS-realtime
OBA_ALERTS = "https://api.pugetsound.onebusaway.org/api/gtfs_realtime/alerts-for-agency"
# Agencies whose vehicles come from OneBusAway's REST feed instead of GTFS-realtime: Washington
# State Ferries' realtime feed leaves out which route a boat is on; the REST feed has it.
OBA_REST_POSITIONS = ["95"]
# Washington State Ferries' own API (vessel names, at dock / left dock, arrival estimates and
# ferry service bulletins). It needs a free WSDOT access code: the WSF_ACCESS_CODE repository
# secret, or "wsf_access_code" in pipeline/local_secrets.json. Without one, ferries still show
# live from OneBusAway, without the WSF bulletins.
WSF_API = "https://www.wsdot.wa.gov/ferries/api"
# The live-data proxy (worker/live-proxy.js on Cloudflare). Empty: the page uses keys built in
# with --with-key, as before. The LIVE_PROXY environment variable overrides it.
LIVE_PROXY = "https://transit-proxy.kaparulin95.workers.dev"
# The website's address, for its links and share picture. A new domain is this one line, plus
# ALLOWED_ORIGINS on the live proxy (worker/README.md): without that, live data stops.
SITE_URL = "https://dingus-sys.github.io/Seattle-Transit-Map/"
# Visitor counts by Cloudflare Web Analytics (no cookies): the site token from its dashboard. It is
# public, every visitor's page carries it. Empty: nothing is counted and nothing is loaded. The
# WEB_ANALYTICS_TOKEN environment variable (a repository variable) overrides it.
WEB_ANALYTICS_TOKEN = ""
WSDOT_ALERTS = "https://www.wsdot.wa.gov/traffic/api/HighwayAlerts/HighwayAlertsREST.svc/GetAlertsAsJson"

TILEJSON_URL = "https://tiles.openfreemap.org/planet"
FONTS_URL = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf"


def access_code(*names):
    for name in names:
        code = os.environ.get(name, "").strip()
        if code:
            return code
    path = os.path.join(os.path.dirname(__file__), "local_secrets.json")
    if os.path.exists(path):
        import json
        with open(path) as f:
            local = json.load(f)
        for name in names:
            value = local.get(name.lower(), "")
            code = value.strip() if isinstance(value, str) else ""
            if code:
                return code
    return ""


def wsf_code():
    # WSP_KEY is the ferry key's existing repository-secret name.
    return access_code("WSF_ACCESS_CODE", "WSF_KEY", "WSP_KEY", "WSDOT_KEY", "WSDOT_ACCESS_CODE")


def wsdot_code():
    return access_code("WSDOT_KEY", "WSDOT_ACCESS_CODE", "WSF_ACCESS_CODE", "WSF_KEY", "WSP_KEY")


def live_proxy():
    """Base URL of the Cloudflare Worker in worker/live-proxy.js. When set, the page carries no
    keys at all: it asks the Worker, which holds them as secrets. Not a secret itself."""
    return access_code("LIVE_PROXY") or LIVE_PROXY


def analytics_token():
    token = os.environ.get("WEB_ANALYTICS_TOKEN", "").strip() or WEB_ANALYTICS_TOKEN
    if token and not re.fullmatch(r"[0-9a-f]{32}", token):
        raise SystemExit("WEB_ANALYTICS_TOKEN is not a Cloudflare Web Analytics token (32 characters, 0-9 and a-f)")
    return token


def oba_key():
    return access_code("OBA_API_KEY")
