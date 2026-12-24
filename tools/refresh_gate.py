#!/usr/bin/env python3
"""The decisions of .github/workflows/refresh-data.yml that are more than a line of shell. Standard
library and the gh command only.

    mode      is this run to skip, check the feeds first, or build? (step output mode=)
    restore   put the stored last good feed copies into $TRANSIT_LAST_GOOD
    stood-in  what the build did without the agency's own feed (step output stood_in=)
    report    open, comment on or close the "Timetable update failed" issue
"""
import datetime as dt
import io
import json
import os
import subprocess
import sys
import zipfile

TITLE = "Timetable update failed"
LAST_CRON = "17 19 * * *"  # the day's last try, as in the workflow
BOTS = {"app/github-actions", "github-actions[bot]", "github-actions"}


def gh(*args):
    return subprocess.run(["gh", *args], check=True, stdout=subprocess.PIPE).stdout


def output(name, value):
    print(f"{name}={value}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"{name}={value}\n")


def mode(env, today=None):
    if env["EVENT"] != "schedule":
        return "full"
    today = today or dt.datetime.now(dt.timezone.utc).date().isoformat()
    try:
        runs = json.loads(gh("run", "list", "--workflow", "refresh-data.yml", "--event", "schedule", "--branch", "main",
                             "--limit", "20", "--json", "databaseId,status,conclusion,createdAt"))
    except (subprocess.CalledProcessError, ValueError):
        print("::warning::could not list today's earlier runs; checking the feeds instead")
        return "check"
    done = sorted((r for r in runs if r["status"] == "completed" and r["createdAt"].startswith(today)
                   and str(r["databaseId"]) != env.get("GITHUB_RUN_ID")), key=lambda r: r["createdAt"])
    if any(r["conclusion"] == "success" for r in done):
        return "skip"
    # no earlier run, or one that was cancelled: nothing is known to be wrong
    return "check" if not done or done[-1]["conclusion"] == "cancelled" else "full"


def restore(env):
    """The three newest artifacts from main, oldest first, so that the newest wins file by file and an
    agency missing from the newest still has its copy."""
    folder, repo = env["TRANSIT_LAST_GOOD"], env["GITHUB_REPOSITORY"]
    os.makedirs(folder, exist_ok=True)
    try:
        found = json.loads(gh("api", f"repos/{repo}/actions/artifacts?name=feeds-last-good&per_page=100"))["artifacts"]
    except (subprocess.CalledProcessError, ValueError, KeyError):
        print("::warning title=Last good feeds::could not list the stored copies; building without them")
        return
    # a fork's branch can be called main too
    ours = [a for a in found if not a["expired"] and a["workflow_run"]["head_branch"] == "main"
            and a["workflow_run"]["head_repository_id"] == a["workflow_run"]["repository_id"]]
    for a in sorted(ours, key=lambda a: a["created_at"])[-3:]:
        try:
            with zipfile.ZipFile(io.BytesIO(gh("api", f"repos/{repo}/actions/artifacts/{a['id']}/zip"))) as z:
                for name in z.namelist():
                    base = os.path.basename(name)
                    if base.endswith(".zip"):
                        data = z.read(name)
                        with open(os.path.join(folder, base), "wb") as f:
                            f.write(data)
        except Exception as e:
            print(f"::warning title=Last good feeds::artifact {a['id']} could not be restored ({type(e).__name__})")
    print(f"stored copies: {sorted(os.listdir(folder)) or 'none'}")


def stood_in(record):
    try:
        with open(record) as f:
            noted = json.load(f)
    except (OSError, ValueError):
        return ""
    return ", ".join(f"{key}: {e['stand_in']}" for key, e in sorted(noted.items()) if "stand_in" in e)


def report(env):
    check, refresh = env["CHECK_RESULT"], env["REFRESH_RESULT"]
    scheduled, why = env["EVENT"] == "schedule", None
    last_try = scheduled and env.get("CRON") == LAST_CRON
    # GitHub cancels a job that runs out of time; a person who cancels a run of their own knows
    if "failure" in (check, refresh) or (last_try and "cancelled" in (check, refresh)):
        if not scheduled or last_try:
            why = "The update failed before its data reached `main`."
    elif env.get("STOOD_IN"):
        why = f"The update ran, but not on every agency's own feed ({env['STOOD_IN']})."
    # close only when this run knows the data is whole: it built it, or checked that the committed
    # data was built without a stand-in
    close = (why is None and scheduled and check == "success" and env.get("MODE") != "skip"
             and (refresh == "success" or (refresh == "skipped" and env.get("DEGRADED") == "false")))
    if why is None and not close:
        return
    try:
        found = json.loads(gh("issue", "list", "--state", "open", "--limit", "500", "--json", "number,title,author"))
        mine = [i for i in found if i["title"] == TITLE]
    except (subprocess.CalledProcessError, ValueError):
        print("::warning::could not list the open issues")
        mine = []
    if why:
        body = f"{why} Run: {env['RUN_URL']}"
        if mine:
            gh("issue", "comment", str(mine[0]["number"]), "--body", body)
        else:
            gh("issue", "create", "--title", TITLE, "--body", body)
    else:
        for i in mine:
            if i["author"]["login"] in BOTS:
                gh("issue", "close", str(i["number"]), "--comment", f"A scheduled update succeeded. Run: {env['RUN_URL']}")


if __name__ == "__main__":
    what = sys.argv[1]
    if what == "mode":
        output("mode", mode(os.environ))
    elif what == "restore":
        restore(os.environ)
    elif what == "stood-in":
        output("stood_in", stood_in(os.environ.get("TRANSIT_FEEDS_RECORD") or ""))
    elif what == "report":
        report(os.environ)
    else:
        sys.exit(f"unknown command {what}")
