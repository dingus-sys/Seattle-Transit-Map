#!/usr/bin/env python3
"""Generate Round 6 docs, CI, remaining pipeline, and test-script audit specs for Hyak."""
import json
import os

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
T = "tools/hyak/tasks/"
PROMPT = T + "r6_prompt.md"


def count_lines(path):
    with open(os.path.join(REPO, path), encoding="utf-8") as fh:
        return fh.read().count("\n") + 1


def slices(name, path, step, overlap=20):
    full = os.path.join(REPO, path)
    if not os.path.exists(full):
        return []
    n = count_lines(path)
    return [
        {
            "id": f"r6-{name}-{lo:05d}",
            "prompt_file": PROMPT,
            "files": [f"{path}:{lo}-{min(n, lo + step + overlap - 1)}"],
        }
        for lo in range(1, n + 1, step)
    ]


rows = (
    slices("checks", ".github/workflows/checks.yml", 300, 20)
    + slices("style_doc", "docs/STYLE.md", 250, 15)
    + slices("readme", "README.md", 250, 15)
    + slices("claude", "CLAUDE.md", 250, 15)
    + slices("worker_rd", "worker/README.md", 250, 15)
    + slices("site", "pipeline/build_site.py", 350, 20)
    + slices("align", "pipeline/align_ferry_terminals.py", 300, 20)
    + slices("match", "pipeline/match_shapes.py", 450, 25)
    + slices("merge", "pipeline/merge_parallel.py", 450, 25)
    + slices("repair", "pipeline/repair_network.py", 450, 25)
    + slices("tidy", "pipeline/tidy_junctions.py", 450, 25)
    + slices("buildbike", "pipeline/build_bikes.py", 450, 25)
    + slices("basemap", "pipeline/build_basemap.py", 350, 20)
    + slices("areas", "pipeline/build_areas.py", 350, 20)
    + slices("water", "pipeline/build_water.py", 350, 20)
    + slices("t_style", "tools/test_style_consistency.py", 250, 15)
    + slices("t_legend", "tools/test_legend_features.py", 250, 15)
    + slices("t_ui", "tools/test_ui_layout.js", 250, 15)
    + slices("t_rider", "tools/test_rider_audit.js", 250, 15)
    + slices("t_run", "tools/run_browser_check.js", 250, 15)
)

out_path = os.path.join(REPO, T, "r6.jsonl")
with open(out_path, "w", encoding="utf-8") as fh:
    fh.write("".join(json.dumps(r) + "\n" for r in rows))
print("r6", len(rows))