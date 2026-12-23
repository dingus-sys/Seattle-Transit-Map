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


TESTS = ['browser_check.js', 'corridor_check.js', 'geometry_check.js', 'mobile_check.js', 'ribbon_check.js', 'route_check.js', 'strandorder.js', 'stress_test_routing.js', 'sweep.js', 'test_audit_browser.js', 'test_audit_planner.js', 'test_bikes.js', 'test_click_hovered_route.js', 'test_dark_mode_toggle.js', 'test_dashed_routes.js', 'test_ferry_labels.js', 'test_ferry_routing.js', 'test_hover_bold_no_dim.js', 'test_hover_cards.js', 'test_hover_dim.js', 'test_hover_reach.js', 'test_hover_release.js', 'test_hover_trace.js', 'test_hover_whole_route.js', 'test_legend_icon.js', 'test_live_proxy.mjs', 'test_live_tracking.js', 'test_offline_sw.js', 'test_overflow_tag_corridor.js', 'test_perf_eval.js', 'test_planner_edges.js', 'test_poi_interaction.js', 'test_rider_audit.js', 'test_route_departures_eta.js', 'test_routing_engine.js', 'test_selected_route_hover_lock.js', 'test_small_agency_live.js', 'test_stale_subtitle.js', 'test_theme_switch_panels.js', 'test_through_routes_hover.js', 'test_train_bearing_alignment.js', 'test_transit_hub_icons.js', 'test_ui_layout.js', 'zoom_check.js']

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
    # the browser tests CI runs: checks that can pass without testing anything
    "tests": [dict(r, id=r["id"].replace("audit-", "tests-"), prompt_file=T + "tests_prompt.md")
              for f in TESTS for r in slices(f.split(".")[0].replace("_", ""), "tools/" + f, 400, 20)],
    "a11y": [{"id": "a11y-page", "prompt_file": T + "a11y_prompt.md", "files": ["web/page.html"]}],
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
