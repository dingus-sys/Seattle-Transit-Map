"""The decisions behind the daily update (.github/workflows/rebuild-data.yml): is there anything to build, and is there anything only a person can do?

    python3 -m maker.daily changed        sets build=true or false: has an agency put out a new timetable since the last build, or is that a week old?
    python3 -m maker.daily tell           opens, updates or closes the one issue "The map needs you"      UNDONE=1 when the newest version had to be taken down

You hear from it only when something needs a person. Everything else is in the run's own log.
"""
import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent; MANIFEST = ROOT / "app/data/manifest.json"; RECORD = ROOT / "pipeline/feeds_built.json"
TITLE = "The map needs you"; SOON = 14; OLD_COPY = 7; FAILING = 3; EVERY = 7                # days
BOTS = {"app/github-actions", "github-actions[bot]", "github-actions"}


def day(text): return dt.date(int(text[:4]), int(text[4:6]), int(text[6:8]))
def said(d): return f"{d:%B} {d.day}"


def reasons(manifest, today, undone=False, failing=0):
    """What a person has to look at: {what it is about: one line in plain words}."""
    out, last = {}, day(manifest["from"]) + dt.timedelta(manifest["days"] - 1)
    for f in manifest["feeds"]:
        ends, since = day(f["ends"]), day(f["since"])
        if f["state"] == "ended": out["ended " + f["id"]] = f"**{f['agency']}** has no timetable any more. Its lines are off the map until it puts out a new one. Look on its website: it may have moved the file."
        elif ends < last and (ends - today).days <= SOON: out["ends " + f["id"]] = f"**{f['agency']}**'s timetable {'ends' if ends >= today else 'ended'} on {said(ends)} and there is no newer one yet. Usually one comes out in time. If not, the agency may have moved the file."
        if f["state"] == "kept" and (today - since).days >= OLD_COPY: out["kept " + f["id"]] = f"**{f['agency']}**'s own file hasn't been readable since {said(since)}. The map uses the last good copy. The agency may have moved the file."
    if undone: out["undone"] = "The newest version of the map didn't work on the real site, so the one before it is back up. Riders see a working map, but nothing new is published until this is fixed."
    if failing >= FAILING: out["failing"] = f"The daily update hasn't worked for {failing} days. The map shows the last timetables that were good."
    return out


def body(found, run):
    return "\n".join([f"- {text} <!--{key}-->" for key, text in sorted(found.items())]) + f"\n\nThis list updates itself, and closes when nothing is left. To have it looked into, give a Claude chat the link to this page.\n\nLast run: {run}"


def step(found, issue, run):
    """What to do with the issue (None when there is none open): [(command, ...)] for gh. A comment, which sends an email, only for something new."""
    if not found: return [("close", issue["number"], "Nothing needs you any more.")] if issue else []
    if not issue: return [("create", TITLE, body(found, run))]
    new = [text for key, text in sorted(found.items()) if f"<!--{key}-->" not in issue["body"]]; out = [("edit", issue["number"], body(found, run))]
    return out + ([("comment", issue["number"], "New:\n\n" + "\n".join("- " + t for t in new))] if new else [])


def gh(*args): return subprocess.run(["gh", *args], check=True, stdout=subprocess.PIPE).stdout


def failing_days(runs, today):
    """Whole days since the update last worked, 0 when nothing is known to be wrong."""
    done = sorted((r for r in runs if r["conclusion"] in ("success", "failure")), key=lambda r: r["createdAt"]); good = [r for r in done if r["conclusion"] == "success"]
    if not done or done[-1]["conclusion"] == "success": return 0
    return (today - dt.date.fromisoformat((good[-1] if good else done[0])["createdAt"][:10])).days


def changed(today):
    sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "pipeline")]; import feeds_changed, process_gtfs; from config import FEEDS                                             # noqa: E401
    recorded = json.loads(RECORD.read_text()) if RECORD.exists() else {}; new = feeds_changed.changed_feeds(FEEDS, recorded, process_gtfs.download); age = (today - dt.date.fromisoformat(json.loads(MANIFEST.read_text())["built"][:10])).days if MANIFEST.exists() else EVERY
    build = bool(new) or age >= EVERY; print(f"{'Build' if build else 'Nothing to build'}: {'new from ' + ', '.join(new) if new else f'no agency changed anything, and the last build is {age} days old'}"); return build


def main(what):
    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=-8))).date()
    if what == "changed":
        line = f"build={str(changed(today)).lower()}\n"; print(line, end="")
        if os.environ.get("GITHUB_OUTPUT"): open(os.environ["GITHUB_OUTPUT"], "a").write(line)
        return
    runs = json.loads(gh("run", "list", "--workflow", "rebuild-data.yml", "--branch", "main", "--limit", "30", "--json", "conclusion,createdAt"))
    found = reasons(json.loads(MANIFEST.read_text()), today, os.environ.get("UNDONE") == "1", failing_days(runs, today))
    open_ = [i for i in json.loads(gh("issue", "list", "--state", "open", "--limit", "200", "--json", "number,title,author,body")) if i["title"] == TITLE and i["author"]["login"] in BOTS]
    for act, *rest in step(found, open_[0] if open_ else None, os.environ.get("RUN_URL", "")):
        if act == "create": gh("issue", "create", "--title", rest[0], "--body", rest[1])
        elif act == "edit": gh("issue", "edit", str(rest[0]), "--body", rest[1])
        elif act == "comment": gh("issue", "comment", str(rest[0]), "--body", rest[1])
        else: gh("issue", "close", str(rest[0]), "--comment", rest[1])
    print("\n".join(found.values()) or "Nothing needs a person.")


if __name__ == "__main__": main(sys.argv[1])
