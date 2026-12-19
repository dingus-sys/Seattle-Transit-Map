#!/usr/bin/env python3
"""Round 7: hot-path performance in web/*.js, and vacuous checks in the remaining test/check scripts."""
import json, os

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
T = "tools/hyak/tasks/"


def n_lines(path):
    with open(os.path.join(REPO, path), encoding="utf-8") as fh:
        return fh.read().count("\n") + 1


def slices(prefix, name, path, prompt, step, overlap=25):
    n = n_lines(path)
    return [{"id": f"{prefix}-{name}-{lo:05d}", "prompt_file": T + prompt,
             "files": [f"{path}:{lo}-{min(n, lo + step + overlap - 1)}"]}
            for lo in range(1, n + 1, step)]


P, Q = "r7_perf_prompt.md", "r7_tests_prompt.md"
rows = (slices("r7", "app", "web/app.js", P, 600)
        + slices("r7", "geom", "web/geom.js", P, 520)
        + slices("r7", "ribbons", "web/ribbons.js", P, 400))
for name, path in [("e2e", "tools/test_e2e_transit.py"), ("validate", "tools/validate_data.py"),
                   ("schedrel", "tools/check_schedule_release.py"), ("chkbikes", "tools/check_bikes.py"),
                   ("routing", "tools/test_routing_engine.js"), ("stress", "tools/stress_test_routing.js"),
                   ("perfbud", "tools/perf_budget.js"), ("perfeval", "tools/perf_eval.js"),
                   ("parallel", "tools/check_parallel_copies.py"), ("trailid", "tools/check_trail_identity.py"),
                   ("repairchk", "tools/check_repair.py"), ("stopcov", "tools/check_stop_coverage.py"),
                   ("merge_t", "tools/test_merge_parallel.py"), ("junction_t", "tools/test_junction_fixes.py"),
                   ("trainbear", "tools/test_train_bearing_alignment.js"), ("legend_t", "tools/test_legend_features.py"),
                   ("runbc", "tools/run_browser_check.js"), ("geomchk", "tools/geometry_check.js"),
                   ("hubicons", "tools/test_transit_hub_icons.js"), ("ferryrt", "tools/test_ferry_routing.js")]:
    rows += slices("r7t", name, path, Q, 330, 15)

with open(os.path.join(REPO, T, "r7.jsonl"), "w", encoding="utf-8") as fh:
    fh.write("".join(json.dumps(r) + "\n" for r in rows))
print("r7", len(rows))
