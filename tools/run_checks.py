#!/usr/bin/env python3
"""Runs the checks listed in .github/workflows/checks.yml on this computer, a few at a time, then the
speed tests alone. The workflow file stays the only list, so nothing can be missed here.

    python3 tools/run_checks.py                  every check (site built, served on :8765 and :8766)
    python3 tools/run_checks.py --jobs 2         fewer at once on a busy computer (default 3)
    python3 tools/run_checks.py --only planner   the checks whose command contains "planner"
    python3 tools/run_checks.py --list           print them and stop

Logs go to ci-logs/local/. A check that fails is not run again: the result is the first one."""
import argparse
import concurrent.futures as cf
import os
import re
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ALONE = re.compile(r"bench\.js|perf_budget\.js|test_perf_eval\.js")
CHECK = re.compile(r"^(?:[A-Z_0-9]+=\S+ )*(?:node|python3) (?:--check |-m |tools/)")


def checks(text):
    """The check commands in the workflow, in order, without their comments."""
    lines = (re.sub(r"\s+#.*$", "", x).strip() for x in text.splitlines())
    return [x for x in lines if CHECK.match(x)]


def run(cmd, limit):
    name = re.sub(r"[^A-Za-z0-9_.-]+", "_", cmd.replace("tools/", ""))[:80]
    log = os.path.join(ROOT, "ci-logs", "local", name + ".log")
    t = time.time()
    with open(log, "w") as f:
        try:
            code = subprocess.run(["bash", "-c", cmd], cwd=ROOT, stdout=f, stderr=subprocess.STDOUT,
                                  stdin=subprocess.DEVNULL, timeout=limit).returncode
        except subprocess.TimeoutExpired:
            code = "too long"
    last = [x for x in open(log, errors="replace").read().splitlines() if x.strip()][-1:] or [""]
    print(f"{'ok  ' if code == 0 else 'FAIL'} {time.time() - t:5.0f}s  {cmd}  | {last[0][:110]}", flush=True)
    return cmd, code


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", type=int, default=3)
    ap.add_argument("--only", default="")
    ap.add_argument("--list", action="store_true")
    a = ap.parse_args()
    todo = [c for c in checks(open(os.path.join(ROOT, ".github/workflows/checks.yml")).read()) if a.only in c]
    if a.list:
        print("\n".join(todo))
        return 0
    os.makedirs(os.path.join(ROOT, "ci-logs", "local"), exist_ok=True)
    limit = int(os.environ.get("CHECK_TIMEOUT", 900))
    with cf.ThreadPoolExecutor(a.jobs) as pool:
        done = list(pool.map(lambda c: run(c, limit), [c for c in todo if not ALONE.search(c)]))
    done += [run(c, limit) for c in todo if ALONE.search(c)]
    bad = [c for c, code in done if code != 0]
    print(f"{len(done) - len(bad)}/{len(done)} passed" + "".join(f"\n  failed: {c}" for c in bad))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
