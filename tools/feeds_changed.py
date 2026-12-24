#!/usr/bin/env python3
"""The daily refresh's light check: is a rebuild worth it today?

    python3 tools/feeds_changed.py

Yes when the committed data is 7 days old or more, or when a feed's content at the agency's own
address differs from the file the last build took from there (pipeline/feeds_built.json, written by
process_gtfs.py and committed with the data). A feed that can't be downloaded doesn't count as a
change. A feed the build did not take from the agency (unreadable, refused) has no hash there, so it
counts as changed every day until the build takes it.

WSF and Amtrak only get the 7-day rebuild: they publish one-day services and dates that roll forward
every day, and telling a real change from that is not worth the code.

In a workflow it sets the step outputs build=true|false and degraded=true|false (the committed data
was built with a stored copy or without an agency). Only feed keys from config.py are ever written
out, never text from a feed.
"""
import datetime as dt
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
from feed_hash import content_hash  # noqa: E402

MAX_AGE_DAYS = 7
ROLLING = {"wsf", "amtrak"}


def changed_feeds(feeds, recorded, get):
    changed = []
    for f in feeds:
        key = f["key"]
        if key in ROLLING and "own" in (recorded.get(key) or {}):
            continue  # but one that was down when the data was built is asked again every day
        try:
            digest = content_hash(get(f["url"]))
        except Exception as e:
            print(f"::warning title=Feed check::{key}: the agency's address gave no timetable ({type(e).__name__})")
            continue
        if (recorded.get(key) or {}).get("own") != digest:
            changed.append(key)
    return changed


def age_days(path, today):
    """Days since the committed data was built, or None when that can't be read."""
    try:
        with open(path) as f:
            built = json.load(f)["meta"]["built"]
        return (today - dt.date.fromisoformat(built)).days
    except (OSError, ValueError, KeyError, TypeError):
        return None


def decide(feeds, record_path, data_path, today, get):
    """(build?, why, degraded?)."""
    try:
        with open(record_path) as f:
            recorded = json.load(f)
    except (OSError, ValueError):
        recorded = {}
    degraded = any("stand_in" in entry for entry in recorded.values())
    changed = changed_feeds(feeds, recorded, get)
    age = age_days(data_path, today)
    if changed:
        return True, f"changed: {', '.join(changed)}", degraded
    if age is None or not 0 <= age < MAX_AGE_DAYS:
        return True, f"no feed changed, but the data is {'of unknown age' if age is None else f'{age} days old'}", degraded
    return False, f"no feed changed and the data is {age} days old", degraded


def main():
    import process_gtfs as pg  # here: it needs pandas, the tests don't
    from config import FEEDS
    build, why, degraded = decide(FEEDS, os.path.join(ROOT, "pipeline", "feeds_built.json"),
                                  os.path.join(ROOT, "site", "data", "routes.json"),
                                  pg.service_today(), pg.download)
    print(f"{'Build' if build else 'Nothing to build'}: {why}")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"build={str(build).lower()}\ndegraded={str(degraded).lower()}\n")


if __name__ == "__main__":
    main()
