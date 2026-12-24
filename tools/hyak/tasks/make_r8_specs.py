#!/usr/bin/env python3
"""Round 8: rider-facing data (stop and route names) and a slow logic pass over the trip planner."""
import collections, json, os, re

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
T = "tools/hyak/tasks/"
D = T + "r8data/"
os.makedirs(os.path.join(REPO, D), exist_ok=True)
rows = []

stops = json.load(open(os.path.join(REPO, "site/data/stops.json"), encoding="utf-8"))["stops"]
by = collections.defaultdict(set)
for s in stops:
    by[s["id"].split("-")[0]].add(s["name"])
for ag, names in sorted(by.items()):
    names = sorted(names)
    for i in range(0, len(names), 500):
        f = f"{D}stops-{ag}-{i:05d}.txt"
        open(os.path.join(REPO, f), "w", encoding="utf-8").write("".join(f"{ag} | {n}\n" for n in names[i:i + 500]))
        rows.append({"id": f"r8-names-{ag}-{i:05d}", "prompt_file": T + "r8_names_prompt.md", "files": [f]})

routes = json.load(open(os.path.join(REPO, "site/data/routes.json"), encoding="utf-8"))["routes"]
lines = [f'{r["id"]} | {r.get("agencyShort", "")} | {r.get("short", "")} | {r.get("label", "")} | {r.get("name", "")} | {r.get("cat", "")}\n'
         for r in routes]
for i in range(0, len(lines), 160):
    f = f"{D}routes-{i:04d}.txt"
    open(os.path.join(REPO, f), "w", encoding="utf-8").write("".join(lines[i:i + 160]))
    rows.append({"id": f"r8-routes-{i:04d}", "prompt_file": T + "r8_routes_prompt.md", "files": [f]})

app = open(os.path.join(REPO, "web/app.js"), encoding="utf-8").read().split("\n")
def at(name):
    return next(i + 1 for i, l in enumerate(app) if re.search(rf"function {name}\(", l))
a, b = at("raptorNetwork"), at("planArriveBy")
spans = [(a, at("raptorSearch") - 1), (at("raptorSearch"), at("raptorEnds") - 1), (at("raptorEnds"), b + 130)]
for k, (lo, hi) in enumerate(spans):
    rows.append({"id": f"r8-plan-{k}", "prompt_file": T + "r8_plan_prompt.md", "think": "high",
                 "files": [f"web/app.js:{lo}-{hi}"]})
dep = at("buildDepIndex")
rows.append({"id": "r8-plan-depindex", "prompt_file": T + "r8_plan_prompt.md", "think": "high", "files": [f"web/app.js:{dep}-{dep + 160}"]})
g = at("groupTripRuns")
rows.append({"id": "r8-plan-group", "prompt_file": T + "r8_plan_prompt.md", "think": "high", "files": [f"web/app.js:{g}-{g + 120}"]})

with open(os.path.join(REPO, T, "r8.jsonl"), "w", encoding="utf-8") as fh:
    fh.write("".join(json.dumps(r) + "\n" for r in rows))
print("r8", len(rows), [r["files"][0] for r in rows if "plan" in r["id"]])
