"""Assemble the web page from web/ into site/.

  site/index.html     the website (GitHub Pages): a small page that links app.js, app.css,
                      geom.js (with ribbons.js inside) and logos/ as separate files, so browsers cache each one and a
                      code change only re-downloads what changed. Loads OpenFreeMap tiles
                      live and falls back to the bundled tiles.
  site/artifact.html  one self-contained file for the claude.ai artifact preview (bundled
                      tiles only, since the preview sandbox blocks outside map servers)

Everything this writes is build output and is not committed: the Pages workflow runs this
script on every deploy.
"""
import base64
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(__file__))
from config import (CACHE, FEEDS, LIVE_FEEDS, OBA_AGENCIES, OBA_ALERTS, OBA_BASE, OBA_DEPARTURES,  # noqa: E402
                    OBA_REST_POSITIONS, OBA_STATUS, ROOT, SITE, SITE_URL, WSF_API, WSDOT_ALERTS,
                    analytics_token, live_proxy, oba_key, wsf_code, wsdot_code)

KEY_PLACEHOLDER = "__OBA_API_KEY__"
WSF_PLACEHOLDER = "__WSF_ACCESS_CODE__"
WSDOT_PLACEHOLDER = "__WSDOT_ACCESS_CODE__"
LOGO_TYPES = {".svg": "image/svg+xml", ".png": "image/png"}
# fetched by the page as soon as it starts, so the browser can start downloading them
# while it is still loading the scripts
PRELOAD = ["data/network.json", "data/routes.json", "data/stops.json", "data/areas.json", "data/bikes.json"]


def preload_urls(js):
    """The exact URLs app.js fetches (with any ?v= it adds), so the browser reuses each preload
    instead of downloading the file a second time."""
    urls = []
    for u in PRELOAD:
        m = re.search(r'"(' + re.escape(u) + r'(?:\?[^"]*)?)"', js)
        urls.append(m.group(1) if m else u)
    return urls


def maplibre_css():
    """MapLibre's stylesheet (4.7.1), kept in web/vendor so a build needs no network. It must match
    the maplibre-gl.js version the page loads (web/page.html)."""
    with open(os.path.join(ROOT, "web", "vendor", "maplibre-gl.css")) as f:
        return f.read()


def version(data):
    """A short content hash, added to file URLs so browsers fetch a file again only when it changes."""
    return hashlib.sha1(data if isinstance(data, bytes) else data.encode()).hexdigest()[:10]


# The files a visitor's offline copy is made of. They are saved and replaced as one set, named
# by this hash, so an offline visit never pairs one release's network with another's timetable.
OFFLINE_DATA = ["routes.json", "network.json", "stops.json", "areas.json", "bikes.json", "water.json", "schedule.json"]


def data_version():
    h = hashlib.sha1()
    for name in OFFLINE_DATA + ["../tiles/manifest.json"]:
        path = os.path.join(SITE, "data", name)
        if os.path.exists(path):
            with open(path, "rb") as fp:
                h.update(name.encode() + b"\0" + fp.read())
    return h.hexdigest()[:10]


def sub(text, old, new):
    """Replace a placeholder in the page template, and fail loudly if the template lost it."""
    if old not in text:
        raise SystemExit(f"build_site: a web/ template no longer contains {old!r}")
    return text.replace(old, new)


def logo_files(web):
    """Agency and service logos in web/logos: (name, file name, bytes). Without the folder,
    route cards show agency names as text."""
    d = os.path.join(web, "logos")
    out = []
    if not os.path.isdir(d):
        return out
    for f in sorted(os.listdir(d)):
        name, ext = os.path.splitext(f)
        if ext in LOGO_TYPES:
            with open(os.path.join(d, f), "rb") as fp:
                out.append((name, f, fp.read()))
    return out


def logos_js(urls):
    return "window.ATLAS_LOGOS = " + json.dumps(urls, separators=(",", ":")) + ";"


def live_js(with_key):
    # The API key never goes into the repository: index.html carries a placeholder that the
    # GitHub Pages builds with --with-key and environment secrets; default builds use
    # placeholders. Local --with-key builds can also read pipeline/local_secrets.json.
    # With a live proxy (worker/live-proxy.js) no key is written at all, even with --with-key.
    proxy = live_proxy()
    if proxy:
        key, wsf, wsdot = KEY_PLACEHOLDER, WSF_PLACEHOLDER, WSDOT_PLACEHOLDER
    else:
        key = oba_key() if with_key else KEY_PLACEHOLDER
        wsf = (wsf_code() or "") if with_key else WSF_PLACEHOLDER
        wsdot = (wsdot_code() or "") if with_key else WSDOT_PLACEHOLDER
    return " window.ATLAS_LIVE = " + json.dumps({"key": key, **({"proxy": proxy} if proxy else {}), "base": OBA_BASE, "status": OBA_STATUS, "agencies": OBA_AGENCIES,
                                                 "feeds": LIVE_FEEDS, "alerts": OBA_ALERTS, "rest": OBA_REST_POSITIONS,
                                                 "deps": OBA_DEPARTURES,
                                                 # stop ids read "<feed>-<the agency's own id>"; OneBusAway calls the
                                                 # same stop "<agency number>_<the agency's own id>"
                                                 "stopAgency": {f["key"]: f["default"] for f in FEEDS},
                                                 "wsf": {"base": WSF_API, "code": wsf},
                                                 "wsdot": {"alerts": WSDOT_ALERTS, "code": wsdot}}).replace("<", "\\u003c") + ";"


def counter_html():
    """Cloudflare's visitor counter, or nothing without a token. It runs only on the real address (not on
    a local copy) and not for a browser that asks not to be tracked. Its script drops everything after "?"
    and "#" from the address, where a link's stops and trips are; "spa": false keeps it to one count a visit."""
    token = analytics_token()
    if not token:
        return ""
    host = json.dumps(urllib.parse.urlsplit(SITE_URL).hostname)
    return (f"<script>window.ATLAS_COUNTED = true;\n"
            f"if (location.hostname === {host} && !navigator.globalPrivacyControl) addEventListener(\"load\", () => {{\n"
            f"  const s = document.createElement(\"script\");\n"
            f"  s.src = \"https://static.cloudflareinsights.com/beacon.min.js\";\n"
            f"  s.dataset.cfBeacon = JSON.stringify({{ token: \"{token}\", spa: false }});\n"
            f"  document.head.append(s);\n}});</script>\n")


def build_artifact(page, css, js, geom, ribbons, logos):
    """One self-contained file: styles, scripts and logos inline (data: URIs)."""
    inline = {name: f"data:{LOGO_TYPES[os.path.splitext(f)[1]]};base64," + base64.b64encode(data).decode()
              for name, f, data in logos}
    body = sub(page, "/*MAPLIBRE_CSS*/", maplibre_css())
    body = sub(body, "/*APP_CSS*/", css)
    body = sub(body, "/*LOGOS*/", logos_js(inline))
    body = sub(body, "/*GEOM_JS*/", geom)
    body = sub(body, "/*RIBBONS_JS*/", ribbons)
    body = sub(body, "/*APP_JS*/", js)
    # The claude.ai preview can't reach outside servers, so only the website gets live data.
    return sub(sub(body, "/*MODE*/", "bundled"), "/*LIVE*/", "")


def without_comment_lines(js):
    """The script without its whole-line comments, a tenth of app.js that no visitor needs. The lines stay,
    empty, so an error's line number is still the one in web/. tools/test_build.py checks that none of
    them is text inside a template literal."""
    return re.sub(r"^[ \t]*//.*$", "", js, flags=re.M)


def build_website(page, css, js, geom, ribbons, logos, with_key):
    """index.html plus app.css, app.js, geom.js and logos/ beside it."""
    mlcss = maplibre_css()
    # ribbons.js goes into geom.js: the page and the layout worker each need both, and a worker's
    # importScripts of a second file was a second download of it in Check map's performance
    # suite (Dec 12); one file is one request on the page and none in the worker
    engine = without_comment_lines(ribbons.rstrip() + "\n" + geom)
    js = without_comment_lines(js)
    for name, text in (("app.css", css), ("app.js", js), ("geom.js", engine), ("maplibre-gl.css", mlcss)):
        with open(os.path.join(SITE, name), "w") as output:
            output.write(text)
    try:
        os.remove(os.path.join(SITE, "ribbons.js"))  # from a build before the two were one file
    except FileNotFoundError:
        pass
    logo_dir = os.path.join(SITE, "logos")
    shutil.rmtree(logo_dir, ignore_errors=True)
    os.makedirs(logo_dir)
    urls = {}
    for name, f, data in logos:
        with open(os.path.join(logo_dir, f), "wb") as fp:
            fp.write(data)
        urls[name] = f"logos/{f}?v={version(data)}"

    preload = "".join(f'<link rel="preload" href="{u}" as="fetch" crossorigin>\n' for u in preload_urls(js))
    body = sub(page, "<style>/*MAPLIBRE_CSS*/</style>", f'{preload}<link rel="stylesheet" href="maplibre-gl.css?v={version(mlcss)}">')
    body = sub(body, "<style>/*APP_CSS*/</style>", f'<link rel="stylesheet" href="app.css?v={version(css)}">')
    body = sub(body, "<script>/*LOGOS*/</script>", f"<script>{logos_js(urls)}</script>")
    # the geometry engine runs on the page and, from the same file, as a background worker
    body = sub(body, '<script id="geom-src">/*GEOM_JS*/</script>', f'<script id="geom-src" src="geom.js?v={version(engine)}"></script>')
    body = sub(body, '<script id="ribbons-src">/*RIBBONS_JS*/</script>\n', '')
    body = sub(body, "<script>/*APP_JS*/</script>", counter_html() + f'<script src="app.js?v={version(js)}"></script>')
    body = sub(sub(body, "/*MODE*/", "auto"), "/*LIVE*/", f" window.ATLAS_DATA = {json.dumps(data_version())};" + live_js(with_key))
    body = sub(body, '\n<div id="map"', '\n</head>\n<body>\n<div id="map"')
    return ("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n"
            + body + "</body>\n</html>\n")


def main():
    web = os.path.join(ROOT, "web")

    def read(name):
        with open(os.path.join(web, name)) as fp:
            return fp.read()

    page, css, js, geom, ribbons = sub(read("page.html"), "__SITE_URL__", SITE_URL), read("app.css"), read("app.js"), read("geom.js"), read("ribbons.js")
    logos = logo_files(web)

    artifact = build_artifact(page, css, js, geom, ribbons, logos)
    full = build_website(page, css, js, geom, ribbons, logos, "--with-key" in sys.argv)
    with open(os.path.join(SITE, "artifact.html"), "w") as fp:
        fp.write(artifact)
    with open(os.path.join(SITE, "index.html"), "w") as fp:
        fp.write(full)
    sw_hasher = hashlib.sha1()
    sw_template = read("sw.js")
    for chunk in (full, css, js, geom, ribbons, maplibre_css(), read("manifest.json"), sw_template):
        sw_hasher.update(chunk.encode())
    for extra in ("manifest.json", "logo-mark.svg", "icon-180.png", "icon-192.png", "icon-512.png", "share.jpg"):
        src = os.path.join(web, extra)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(SITE, extra))
            if extra.endswith((".svg", ".png")):
                with open(src, "rb") as fp:
                    sw_hasher.update(fp.read())
    for _, _, data in logos:
        sw_hasher.update(data)
    sw_ver = sw_hasher.hexdigest()[:10]
    sw_src = sub(sw_template, "/*SW_VERSION*/", sw_ver)
    with open(os.path.join(SITE, "sw.js"), "w") as fp:
        fp.write(sw_src)
    print(f"site/index.html {len(full)/1e3:.0f} KB (+ app.js {len(js)/1e3:.0f} KB, app.css {len(css)/1e3:.0f} KB, "
          f"geom.js {len(geom)/1e3:.0f} KB, {len(logos)} logos), site/artifact.html {len(artifact)/1e3:.0f} KB")


if __name__ == "__main__":
    main()
