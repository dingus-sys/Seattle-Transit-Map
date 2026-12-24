#!/usr/bin/env python3
"""Round 9: disprove round 7's claims about the test scripts with each whole file in view, and read the code changed since Dec 19."""
import collections, glob, json, os, re, subprocess

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
T, D = "tools/hyak/tasks/", "tools/hyak/tasks/r9data/"
os.makedirs(os.path.join(REPO, D), exist_ok=True)
rows = []


def answers(path):
    text = re.sub(r"\n\[[^\]\n]*: \d+ in.*$", "", open(path, encoding="utf-8").read(), flags=re.S).strip()
    text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.M).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return []


r7 = {json.loads(l)["id"]: json.loads(l) for l in open(os.path.join(REPO, T, "r7.jsonl"), encoding="utf-8")}
claims = collections.defaultdict(list)
for rid, spec in r7.items():
    if rid.startswith("r7t-"):
        claims[spec["files"][0].split(":")[0]] += answers(os.path.join(REPO, "tools/hyak/results", rid + ".md"))
for path, items in sorted(claims.items()):
    if not items or not os.path.exists(os.path.join(REPO, path)):
        continue
    name = re.sub(r"\W+", "", os.path.basename(path).rsplit(".", 1)[0])
    for i in range(0, len(items), 12):
        f = f"{D}claims-{name}-{i:03d}.json"
        with open(os.path.join(REPO, f), "w", encoding="utf-8") as fh:
            json.dump([{k: x.get(k) for k in ("line", "quote", "issue")} for x in items[i:i + 12]], fh, indent=1)
        rows.append({"id": f"r9t-{name}-{i:03d}", "prompt_file": T + "r9_refute_prompt.md", "files": [path, f]})

for path in ("web/app.js", "web/geom.js", "web/sw.js", "worker/live-proxy.js", "pipeline/process_gtfs.py", "pipeline/build_graph.py",
             "pipeline/match_shapes.py", "pipeline/align_ferry_terminals.py", "tools/check_schedule_release.py"):
    diff = subprocess.run(["git", "diff", "-U25", "00327fe", "397a181", "--", path], cwd=REPO, capture_output=True, text=True, check=True).stdout
    hunks, part, size = re.split(r"(?m)^(?=@@ )", diff)[1:], [], 0
    parts = []
    for h in hunks:
        if part and size + len(h) > 26000:
            parts.append(part); part, size = [], 0
        part.append(h); size += len(h)
    if part:
        parts.append(part)
    for i, p in enumerate(parts):
        name = re.sub(r"\W+", "", os.path.basename(path).rsplit(".", 1)[0])
        f = f"{D}diff-{name}-{i:02d}.diff"
        with open(os.path.join(REPO, f), "w", encoding="utf-8") as fh:
            fh.write(f"file: {path}\n" + "".join(p))
        rows.append({"id": f"r9n-{name}-{i:02d}", "prompt_file": T + "r9_new_prompt.md", "files": [f]})

with open(os.path.join(REPO, T, "r9.jsonl"), "w", encoding="utf-8") as fh:
    fh.write("".join(json.dumps(r) + "\n" for r in rows))
print("r9", len(rows), collections.Counter(r["id"].split("-")[0] for r in rows))
