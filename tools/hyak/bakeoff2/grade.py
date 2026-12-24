#!/usr/bin/env python3
"""Score results/b2-<model>-NN.md against answers.json: real bugs kept, false alarms, quotes, lines, time."""
import json, os, re, statistics, sys
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
RES = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "results")
A = json.load(open(os.path.join(HERE, "answers.json")))
squash = lambda s: re.sub(r"\s+", "", str(s))
for tag in ("qwen", "glimmer"):
    kept = real = alarms = false = badq = badl = broken = missing = 0
    secs, wrong = [], []
    for n, a in A.items():
        real += a["answer"] == "real"; false += a["answer"] == "false"
        p = os.path.join(RES, f"b2-{tag}-{n}.md")
        if not os.path.exists(p):
            missing += 1; continue
        t = open(p, encoding="utf-8").read()
        m = re.search(r"\[[^\]\n]*: \d+ in, \d+ out, (\d+)s\]\s*$", t)
        if m: secs.append(int(m[1])); t = t[:m.start()]
        try:
            r = json.loads(re.search(r"\{.*\}", t, re.S)[0]); v = r["verdict"]; assert v in ("real", "false")
        except Exception:
            broken += 1; wrong.append(a["name"] + " (no answer)"); continue
        kept += v == a["answer"] == "real"; alarms += v == "real" and a["answer"] == "false"
        if v != a["answer"]: wrong.append(f"{a['name']} ({v})")
        L = open(os.path.join(REPO, a["src"]), encoding="utf-8").read().splitlines()
        q = squash(r.get("quote", ""))
        if not q or q not in squash("\n".join(L)): badq += 1
        elif not any(q in squash("\n".join(L[i:i + 6])) and squash(L[i]) and squash(L[i])[:12] in q[:200] for i in range(max(0, int(r.get("line") or 0) - 3), min(len(L), int(r.get("line") or 0) + 2))): badl += 1
    s = statistics.median(secs) if secs else 0
    print(f"{tag}: real kept {kept}/{real}, false alarms {alarms}/{false}, no answer {broken}, missing {missing}, wrong quote {badq}, wrong line {badl}, median {s:.0f}s, total {sum(secs) / 60:.0f} min")
    print("   wrong:", ", ".join(wrong) or "none")
