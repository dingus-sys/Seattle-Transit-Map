#!/usr/bin/env python3
"""Lets the Hyak model filter its own findings, so a person reads only those a running test has shown.

    loop.py disprove SPEC.jsonl      sift SPEC's answers, write tasks/<name>-no.jsonl (a second pass that disproves)
    loop.py prove <name>-no.jsonl    sift that pass, write tasks/<name>-yes.jsonl (one small test per survivor)
    loop.py run <name>-yes.jsonl     run each test in a throwaway copy, write results/<name>-report.md

Queue each new spec with `hyak queue` and fetch its answers before the next step. A test counts only if
it exits 1 and its last line starts with "BUG:". The report holds at most TOP findings and says how many
each step dropped. Tests are written by a model: they run in a clone without a remote, with no network,
no way to write outside it and none of the home folder in sight."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

import sift

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = sift.ROOT
TASKS, RESULTS = os.path.join(HERE, "tasks"), os.path.join(HERE, "results")
TOP = 10
EXAMPLE = "tools/test_run_days.js"
LIMIT_S = 60
AROUND = 350   # lines of a long file the test writer sees on each side of the claim


def base(spec):
    return re.sub(r"-(no|yes)$", "", os.path.splitext(os.path.basename(spec))[0])


def rel(path):
    return os.path.relpath(path, ROOT)


def write_lines(path, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        fh.writelines(json.dumps(r) + "\n" for r in rows)


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(data, fh, indent=1)


def read_json(path):
    with open(path) as fh:
        return json.load(fh)


def read_lines(path):
    with open(path) as fh:
        return [json.loads(x) for x in fh if x.strip()]


def note(name, step, counts):
    """Each step's numbers, kept beside the results for the report."""
    path = os.path.join(RESULTS, name + "-counts.json")
    have = read_json(path) if os.path.exists(path) else {}
    have[step] = counts
    write_json(path, have)


def disprove(spec):
    name = base(spec)
    kept, counts = sift.sift(spec, RESULTS)
    note(name, "first pass", counts)
    files = {r["id"]: r.get("files", []) for r in read_lines(spec)}
    by_request = {}
    for f in kept:
        by_request.setdefault(f["id"], []).append(f)
    rows = []
    for rid, claims in sorted(by_request.items()):
        data = os.path.join(TASKS, name + "-data", rid + ".json")
        write_json(data, [{"file": c["file"], "line": c.get("line"), "quote": c["quote"], "claim": c["issue"]} for c in claims])
        rows.append({"id": f"{name}-no-{rid}", "prompt_file": rel(os.path.join(HERE, "disprove_prompt.md")),
                     "files": [*files[rid], rel(data)]})
    out = os.path.join(TASKS, name + "-no.jsonl")
    write_lines(out, rows)
    print(f"{counts['findings read']} findings, {len(kept)} kept, {len(rows)} requests: {out}")


def excerpt(f):
    """The part of the claim's file the test writer sees, as "path:LO-HI"."""
    with open(os.path.join(ROOT, f["file"]), errors="replace") as fh:
        n = sum(1 for _ in fh)
    if n <= 2 * AROUND or not sift.number(f.get("line")):
        return f["file"]
    at = int(f["line"])
    return f"{f['file']}:{max(1, at - AROUND)}-{min(n, at + AROUND)}"


def prove(spec):
    name = base(spec)
    kept, counts = sift.sift(spec, RESULTS)
    note(name, "could not disprove", counts)
    kept = [f for f in kept if re.fullmatch(r"(web|pipeline|tools)/[\w./-]+\.(js|py)", f["file"])]
    rows = []
    for i, f in enumerate(kept):
        claim = {"file": f["file"], "line": f.get("line"), "quote": f["quote"], "claim": f["issue"], "input": f.get("input", "")}
        data = os.path.join(TASKS, name + "-data", f"claim-{i:03d}.json")
        write_json(data, claim)
        rows.append({"id": f"{name}-yes-{i:03d}", "prompt_file": rel(os.path.join(HERE, "prove_prompt.md")),
                     "files": [excerpt(f), EXAMPLE, rel(data)]})
    out = os.path.join(TASKS, name + "-yes.jsonl")
    write_lines(out, rows)
    print(f"{len(rows)} claims left to prove: {out}")


def script(answer):
    """(suffix, code) of the one fenced block in an answer, or None."""
    blocks = re.findall(r"^```(js|javascript|python|py)\s*\n(.*?)^```", answer, re.S | re.M)
    if len(blocks) != 1:
        return None
    return (".js" if blocks[0][0].startswith("j") else ".py"), blocks[0][1]


def fence(copy, python):
    """A macOS sandbox profile: no network, writes only in the copy, the home folder hidden. The copy's
    .git is read-only (git runs outside the sandbox afterwards and would obey a changed config), and
    other programs can't be asked to act for the test."""
    q = lambda p: json.dumps(os.path.realpath(p))
    home = os.path.expanduser("~")
    readable = {copy, os.path.dirname(os.path.dirname(python)),
                os.path.dirname(os.path.dirname(os.path.realpath(python)))}
    return "\n".join(["(version 1)", "(allow default)", "(deny network*)", "(deny mach-lookup)", "(deny appleevent-send)",
                      "(deny lsopen)", "(deny file-write*)",
                      f"(allow file-write* (subpath {q(copy)}) (literal \"/dev/null\"))",
                      f"(deny file-write* (subpath {q(os.path.join(copy, '.git'))}))",
                      f"(deny file-read-data (subpath {q(home)}))",
                      *(f"(allow file-read-data (subpath {q(p)}))" for p in sorted(readable))])


def verdict(code, output):
    last = ([x for x in output.splitlines() if x.strip()] or [""])[-1].strip()
    if code == 1 and last.startswith("BUG:"):
        return "proven", last
    if code == 0 and last.startswith("FINE:"):
        return "not a bug", last
    return "test did not work", last


def run_one(copy, python, suffix, code):
    path = os.path.join(copy, "tools", "_claim" + suffix)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        fh.write(code)
    cmd = ["node", path] if suffix == ".js" else [python, path]
    env = {"PATH": "/opt/homebrew/bin:/usr/bin:/bin", "HOME": copy, "TMPDIR": copy, "TZ": "America/Los_Angeles",
           "PYTHONPATH": os.path.join(copy, "pipeline")}
    try:
        r = subprocess.run(["sandbox-exec", "-p", fence(copy, python), *cmd], cwd=copy, env=env, timeout=LIMIT_S,
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
        return verdict(r.returncode, r.stdout)
    except subprocess.TimeoutExpired:
        return "test did not work", "too slow"
    finally:
        for tidy in (["reset", "-q", "--hard"], ["clean", "-fdxq"]):
            subprocess.run(["git", "-C", copy, *tidy], check=True)


def run(spec, python):
    if sys.platform != "darwin" or not shutil.which("sandbox-exec"):
        sys.exit("loop: model-written tests run only inside the macOS sandbox")
    name, rows = base(spec), read_lines(spec)
    counts, proven = {"claims": len(rows)}, []
    with tempfile.TemporaryDirectory(prefix="hyak-loop-") as tmp:
        copy = os.path.join(os.path.realpath(tmp), "copy")
        subprocess.run(["git", "clone", "-q", "--depth", "1", "file://" + ROOT, copy], check=True)
        subprocess.run(["git", "-C", copy, "remote", "remove", "origin"], check=True)
        for row in rows:
            try:
                with open(os.path.join(RESULTS, row["id"] + ".md"), errors="replace") as fh:
                    answer = fh.read()
            except FileNotFoundError:
                counts["no answer yet"] = counts.get("no answer yet", 0) + 1
                continue
            test = script(answer)
            what, last = run_one(copy, python, *test) if test else ("no test written", "")
            counts[what] = counts.get(what, 0) + 1
            if what == "proven":
                proven.append((read_json(os.path.join(ROOT, row["files"][-1])), last, *test))
    note(name, "tests", counts)
    out = os.path.join(RESULTS, name + "-report.md")
    with open(out, "w") as fh:
        fh.write(report(name, proven))
    print(json.dumps(counts), "\nwritten:", out)


def report(name, proven):
    steps = read_json(os.path.join(RESULTS, name + "-counts.json"))
    lines = [f"# {name}: {min(len(proven), TOP)} of {len(proven)} proven findings", ""]
    lines += [f"- {step}: " + ", ".join(f"{k} {v}" for k, v in c.items() if v) for step, c in steps.items()]
    for claim, last, suffix, code in proven[:TOP]:
        lines += ["", f"## {claim['file']}:{claim['line']}", "", claim["claim"], "", f"`{last}`", "",
                  "```" + suffix[1:], code.rstrip(), "```"]
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step", choices=("disprove", "prove", "run"))
    ap.add_argument("spec")
    ap.add_argument("--python", default=sys.executable)
    a = ap.parse_args(argv)
    if a.step == "run":
        run(a.spec, a.python)
    else:
        {"disprove": disprove, "prove": prove}[a.step](a.spec)


if __name__ == "__main__":
    main()
