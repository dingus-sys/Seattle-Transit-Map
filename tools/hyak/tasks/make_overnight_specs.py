#!/usr/bin/env python3
"""Generate updated overnight Hyak audit specs after web/ edits."""
import json
import os

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
T = "tools/hyak/tasks/"


def line_count(rel):
    with open(os.path.join(REPO, rel)) as fh:
        return sum(1 for _ in fh)


def make_slices(prefix, prompt, rel, step=500, overlap=25):
    n = line_count(rel)
    rows = []
    for lo in range(1, n + 1, step):
        hi = min(n, lo + step + overlap - 1)
        rows.append({
            "id": f"{prefix}-{lo:05d}",
            "prompt_file": T + prompt,
            "files": [f"{rel}:{lo}-{hi}"],
        })
    return rows


def write_spec(name, rows):
    out = os.path.join(REPO, T, f"{name}.jsonl")
    with open(out, "w") as fh:
        fh.write("".join(json.dumps(r) + "\n" for r in rows))
    print(f"{name}: {len(rows)} tasks -> {out}")


def main():
    write_spec("a11y_app", make_slices("a11y-app", "a11y_app_prompt.md", "web/app.js", 500, 25))
    write_spec(
        "inline_dark",
        make_slices("inline-app", "inline_dark_prompt.md", "web/app.js", 500, 25)
        + make_slices("inline-css", "inline_dark_prompt.md", "web/app.css", 500, 25),
    )
    write_spec(
        "audit2",
        make_slices("audit2-app", "audit_prompt.md", "web/app.js", 600, 30)
        + [{"id": "audit2-ribbons", "prompt_file": T + "audit_prompt.md", "files": ["web/ribbons.js"]}]
        + [{"id": "audit2-page", "prompt_file": T + "a11y_prompt.md", "files": ["web/page.html"]}],
    )
    write_spec("css2", make_slices("css2", "css_prompt.md", "web/app.css", 1400, 20))
    write_spec("words2", make_slices("words2-app", "words_prompt.md", "web/app.js", 500, 20))


if __name__ == "__main__":
    main()
