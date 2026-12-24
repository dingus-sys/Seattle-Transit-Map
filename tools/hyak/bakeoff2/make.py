#!/usr/bin/env python3
"""Second model comparison: claims about this repo's code whose answers are known (see BAKEOFF.md).
Each verified bug is asked twice: on the code before its fix (real) and after it (false).
Writes tasks/bake2.jsonl (no answers in it) and bakeoff2/answers.json."""
import json, os, random, re, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
MODELS = {"qwen": "qwen4:35b-a3b-q4_K_M", "glimmer": "muse-glimmer-1.5:30b-q4_K"}


def show(rev, path):
    return subprocess.run(["git", "show", f"{rev}:{path}"], cwd=REPO, capture_output=True, text=True, check=True).stdout.splitlines()


def hunk(commit, path, side):
    """Middle line of the commit's largest change, on its before (0) or after (1) side."""
    d = subprocess.run(["git", "show", "--format=", "-U0", commit, "--", path], cwd=REPO, capture_output=True, text=True, check=True).stdout
    best = max(re.findall(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", d, re.M), key=lambda h: int(h[1] or 1) + int(h[3] or 1))
    return int(best[2 * side])


APP = "web/app.js"
# (name, fix commit, file, claim): each has a regression test that failed before the fix and passes after it
FIXED = [
    ("tapveh", "51a4ceb", APP, "A tap right on a vehicle badge that is drawn over a park, school or other place opens the place's card: the place lookup returns before any vehicle under the finger is tried."),
    ("vehcard", "1ab1aba", APP, "When the feed gives an arrival time but no next stop, the computed minutes are thrown away: the time is only printed inside the \"Next stop\" paragraph."),
    ("gpsorigin", "13c1e1c", APP, "If the rider picks a different start while the GPS request is pending, the late GPS reply overwrites the start they chose."),
    ("running", "c719dd7", APP, "With some vehicles live and others estimated from the timetable, the \"N running now\" text does not say that part of the count is only estimated."),
    ("ferryretry", "7246c37", APP, "When both ferry terminal requests fail, the attempt time stays set, so no new request is made for the next 30 seconds."),
    ("firstfix", "8d95107", APP, "If another feature already stored the rider's position, the first fix after tapping Locate is not treated as the first one, so the map does not move to the rider."),
    ("curloc", "d03a9a2", APP, "A late \"Your current location\" reply fills in the trip end even if the rider has since closed the planner or typed another place there."),
    ("chipsdst", "5ab2b73", APP, "The quick date chips add multiples of 24 hours, so across the autumn clock change a chip can land on the day before the one it names."),
    ("timedrop", "683b265", APP, "When the chosen minute is not a multiple of five, the minute dropdown shows a rounded value instead, so the time shown is not the one planned for."),
    ("nearcancel", "90aabd3", APP, "The nearby departures list counts down to a trip that the agency has cancelled, because the row is built without looking at the cancellation."),
]
# batch 5's two fixes share one commit; found by the text they change
B5 = "e542d26"
FIXED5 = [
    ("nearclosed", 'let depsHTML = "";', "The nearby departures cards list upcoming buses at a stop that a service notice has closed; nothing here checks whether the stop is closed."),
    ("plannow", 'if (q === "now") {', "Choosing \"now\" sets the hour and minute but keeps the date already selected, so when the selected date is tomorrow the trip is planned for tomorrow at this time."),
]
BG, RN, TJ = "pipeline/build_graph.py", "pipeline/repair_network.py", "pipeline/tidy_junctions.py"
DEC17 = "e11e6d9"
# worker claims from Dec 17, each checked by hand then (REPORT-2026-12-17.md): (name, result file, index, file)
OLD_FALSE = [("bg-tuple", "buildgraph-00001", 0, BG), ("bg-pop", "buildgraph-00001", 1, BG), ("bg-merge", "buildgraph-00321", 0, BG),
             ("bg-split", "buildgraph-00321", 1, BG), ("bg-geoms1", "buildgraph-00321", 3, BG), ("bg-degrees", "buildgraph-00641", 0, BG),
             ("bg-probe", "buildgraph-00641", 1, BG), ("bg-geoms2", "buildgraph-00641", 2, BG), ("bg-order", "buildgraph-01281", 0, BG),
             ("bg-geoms3", "buildgraph-01281", 1, BG), ("bg-canon", "buildgraph-01281", 2, BG), ("rn-geoms", "repairnetwork-00001", 1, RN),
             ("rn-degrees", "repairnetwork-00321", 2, RN), ("tj-indent", "tidyjunctions-00321", 0, TJ), ("tj-round", "tidyjunctions-00321", 1, TJ)]
OLD_REAL = [("bg-maxgap", "buildgraph-00961", 0, BG), ("rn-empty", "repairnetwork-00001", 0, RN)]


def old_claim(stem, i):
    t = open(os.path.join(HERE, "..", "results", f"audit-{stem}.md"), encoding="utf-8").read()
    t = re.sub(r"\n\[[^\]\n]*: \d+ in.*$", "", t, flags=re.S).strip()
    return json.loads(re.sub(r"^```(?:json)?|```$", "", t, flags=re.M).strip())[i]["problem"]


cases = []   # name, answer, file, lines, claim
for name, c, path, claim in FIXED:
    for side, rev, ans in ((0, c + "~1", "real"), (1, c, "false")):
        L, at = show(rev, path), hunk(c, path, side)
        cases.append((f"{name}-{'ab'[side]}", ans, path, L[max(0, at - 130):at + 130], claim))
for name, anchor, claim in FIXED5:
    for side, rev, ans in ((0, B5 + "~1", "real"), (1, B5, "false")):
        L = show(rev, APP)
        hits = [i for i, x in enumerate(L) if anchor in x]
        near = [i for i in hits if any("nearby-deps" in y for y in L[i:i + 8])] if name == "nearclosed" else hits[:1]  # the second is the same button, further down
        assert len(near) == 1, (name, hits)
        cases.append((f"{name}-{'ab'[side]}", ans, APP, L[near[0] - 130:near[0] + 130], claim))
for ans, group in (("false", OLD_FALSE), ("real", OLD_REAL)):
    for name, stem, i, path in group:
        cases.append((name, ans, path, show(DEC17, path), old_claim(stem, i)))

random.Random(7).shuffle(cases)
os.makedirs(os.path.join(HERE, "src"), exist_ok=True)
rows, answers = [], {}
base = open(os.path.join(HERE, "prompt.md"), encoding="utf-8").read()
for n, (name, ans, path, lines, claim) in enumerate(cases):
    f = f"tools/hyak/bakeoff2/src/{n:02d}-{os.path.basename(path)}"
    with open(os.path.join(REPO, f), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    answers[f"{n:02d}"] = {"name": name, "answer": ans, "src": f}
    for tag, model in MODELS.items():
        rows.append({"id": f"b2-{tag}-{n:02d}", "model": model, "prompt": f"{base}\n**Claim:** {claim}\n", "files": [f"{f}:1-{len(lines)}"]})
rows.sort(key=lambda r: r["id"])
with open(os.path.join(HERE, "..", "tasks", "bake2.jsonl"), "w", encoding="utf-8") as fh:
    fh.write("".join(json.dumps(r) + "\n" for r in rows))
json.dump(answers, open(os.path.join(HERE, "answers.json"), "w"), indent=1)
print(len(cases), "cases:", sum(c[1] == "real" for c in cases), "real,", sum(c[1] == "false" for c in cases), "false;", len(rows), "requests")
