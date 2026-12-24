#!/usr/bin/env python3
"""The daily refresh's light check: is a rebuild worth it today?

    python3 tools/feeds_changed.py [--force]

Yes when the committed data is 7 days old or more, or when a feed's content differs from what the
servers gave at the build behind that data (pipeline/feeds_built.json, committed by the refresh
with the data). The content is hashed, not the zip file: some servers zip the same tables again
every day. A feed that can't be downloaded doesn't count as a change. --force says yes whatever it
finds (it only takes the note of what the servers give now).

In a workflow it sets the step outputs build=true|false and state=<what to record with the build>.
Only feed keys from config.py and hex digests are ever written out, never text from a feed.
"""
import argparse
import datetime as dt
import hashlib
import io
import json
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
MAX_AGE_DAYS = 7


def content_hash(data):
    h = hashlib.sha256()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for name in sorted(z.namelist()):
            h.update(hashlib.sha256(name.encode()).digest())
            h.update(hashlib.sha256(z.read(name)).digest())
    return h.hexdigest()


def look(feeds, recorded, get):
    """(keys of the changed feeds, new record). A record is {key: {"own" or "mirror": hash}}: the
    agency's own address, or the mirror while that one can't be had."""
    changed, state = [], {}
    for f in feeds:
        key = f["key"]
        old = recorded.get(key) or {}
        for source, url in (("own", f["url"]), ("mirror", f.get("fallback"))):
            if not url:
                continue
            try:
                digest = content_hash(get(url))
            except Exception as e:
                print(f"::warning title=Feed check::{key}: the {source} address gave no timetable ({type(e).__name__})")
                continue
            state[key] = {source: digest}
            # the mirror is only compared with the mirror: an outage of the agency's server is no news
            if old.get(source) != digest and (source == "own" or source in old):
                changed.append(key)
            break
        else:
            if old:
                state[key] = old
    return changed, state


def age_days(path, today):
    """Days since the committed data was built, or None when that can't be read."""
    try:
        with open(path) as f:
            built = json.load(f)["meta"]["built"]
        return (today - dt.date.fromisoformat(built)).days
    except (OSError, ValueError, KeyError, TypeError):
        return None


def decide(feeds, record_path, data_path, today, get, force=False):
    """(build?, why, new record)."""
    try:
        with open(record_path) as f:
            recorded = json.load(f)
        if not isinstance(recorded, dict):
            recorded = {}
    except (OSError, ValueError):
        recorded = {}
    changed, state = look(feeds, recorded, get)
    age = age_days(data_path, today)
    if force:
        why = "asked to build"
    elif changed:
        why = f"changed: {', '.join(changed)}"
    elif age is None or not 0 <= age < MAX_AGE_DAYS:
        why = f"no feed changed, but the data is {'of unknown age' if age is None else f'{age} days old'}"
    else:
        return False, f"no feed changed and the data is {age} days old", state
    return True, why, state


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args(argv)
    import process_gtfs as pg  # here: it needs pandas, the tests don't
    from config import FEEDS
    build, why, state = decide(FEEDS, os.path.join(ROOT, "pipeline", "feeds_built.json"),
                               os.path.join(ROOT, "site", "data", "routes.json"),
                               pg.service_today(), pg.download, args.force)
    print(f"{'Build' if build else 'Nothing to build'}: {why}")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"build={'true' if build else 'false'}\n")
            f.write(f"state={json.dumps(state, sort_keys=True, separators=(',', ':'))}\n")


if __name__ == "__main__":
    main()
