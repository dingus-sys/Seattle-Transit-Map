#!/usr/bin/env python3
"""Write the queue files in tasks/ (paths relative to the repository root). Then: hyak queue tasks/<name>.jsonl"""
import json, os

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
T = "tools/hyak/tasks/"
B = "tools/hyak/bakeoff/"


def lines(path):
    return open(os.path.join(REPO, path)).read().count("\n") + 1


def slices(name, path, step, overlap=30):
    n = lines(path)
    return [{"id": f"audit-{name}-{lo:05d}", "prompt_file": T + "audit_prompt.md",
             "files": [f"{path}:{lo}-{min(n, lo + step + overlap - 1)}"]}
            for lo in range(1, n + 1, step)]


specs = {
    "audit": slices("app", "web/app.js", 600) + slices("geom", "web/geom.js", 600) + slices("ribbons", "web/ribbons.js", 600),
    # geom.js is dense geometry: 600-line slices made the model think through its whole context and
    # answer nothing (Dec 17), so it gets 250-line slices
    "geom": slices("geom250", "web/geom.js", 250, 20),
    "pipe": [dict(r, prompt_file=T + "pipe_prompt.md") for r in
             slices("gtfs", "pipeline/process_gtfs.py", 320, 20) + slices("site", "pipeline/build_site.py", 400)
             + slices("proxy", "worker/live-proxy.js", 400) + slices("sw", "web/sw.js", 400)
             + slices("align", "pipeline/align_ferry_terminals.py", 400) + slices("areas", "pipeline/build_areas.py", 400)],
    "pipe2": [dict(r, prompt_file=T + "geo_prompt.md") for f, n in (
        ("build_graph", 320), ("tidy_junctions", 320), ("repair_network", 320), ("merge_parallel", 320),
        ("clean_bikes", 320), ("build_bikes", 320), ("match_shapes", 320))
        for r in slices(f.replace("_", ""), f"pipeline/{f}.py", n, 20)],
    "words": [dict(r, id=r["id"].replace("audit-app", "words-app"), prompt_file=T + "words_prompt.md")
              for r in slices("app", "web/app.js", 500, 20)],
    "css": [{"id": f"css-{lo:04d}", "prompt_file": T + "css_prompt.md", "files": [f"web/app.css:{lo}-{lo + 1419}"]}
            for lo in range(1, lines("web/app.css") - 100, 1400)],
    "bake": [{"id": f"bake-{m.split(':')[0]}-{k}", "model": m, "prompt_file": B + f"{k}_prompt.md", "files": f}
             for m in ("flint-1.1:40b-a2b-q4_K_M", "qwen4:35b-a3b-q4_K_M", "laguna-s-2.1:q4_K_M")
             for k, f in (("a", [B + "a_code.js"]), ("b", ["CLAUDE.md"]), ("c", []))],
}
for name, rows in specs.items():
    with open(os.path.join(REPO, T, name + ".jsonl"), "w") as fh:
        fh.write("".join(json.dumps(r) + "\n" for r in rows))
    print(name, len(rows))
