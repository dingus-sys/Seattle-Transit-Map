#!/usr/bin/env python3
"""Filter a language model's code-review findings before a person reads them.
Usage: sift.py SPEC.jsonl [--results DIR] [--out FILE]
A finding is dropped when its quote is not in the source the request was given, or is not
near the line it names; what survives is de-duplicated and written as JSON lines."""
import argparse, difflib, json, math, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
NEAR_LINE = 5      # the quote may be this many lines from "line"
NEAR_DUP = 3       # duplicates are at most this many lines apart
SIMILAR = 0.6      # issue texts alike above this difflib ratio
REASONS = ("unreadable", "no quote", "quote not in source", "wrong line")


def squash(text):
    return "".join(text.split())


def number(x):
    return type(x) in (int, float) and math.isfinite(x)


def index(numbered_lines):
    """[(line number, text)] -> (text with no whitespace, the line number of each character)."""
    parts, at = [], []
    for n, line in numbered_lines:
        s = squash(line)
        parts.append(s)
        at += [n] * len(s)
    return "".join(parts), at


def source(entry):
    """A spec's "path" or "path:LO-HI" -> {path, diff, given, whole}; "given" is what the model saw."""
    path, _, rng = entry.partition(":")
    if not os.path.isfile(os.path.join(ROOT, path)) and os.path.isfile(os.path.join(ROOT, entry)):
        path, rng = entry, ""
    try:
        with open(os.path.join(ROOT, path), errors="replace") as fh:
            lines = fh.read().split("\n")
    except OSError:
        print(f"sift: cannot read {path}", file=sys.stderr)
        lines = []
    all_lines = list(enumerate(lines, 1))
    if path.endswith(".diff"):
        # both sides together, then the new and the old side alone, so a quote may span either
        views = [[(n, l[1:] if l[:1] in ("+", "-", " ") else l) for n, l in all_lines if l[:1] != skip]
                 for skip in (None, "-", "+")]
        return {"path": path, "diff": True, "given": [index(v) for v in views], "whole": []}
    given = all_lines
    m = re.fullmatch(r"(\d+)-(\d+)", rng)
    if m:
        given = all_lines[max(int(m[1]) - 1, 0):int(m[2])]
    return {"path": path, "diff": False, "given": [index(given)], "whole": [index(all_lines)]}


def forms(quote):
    """The ways to read a quote, most literal first: as is, cut short, line numbers removed."""
    unnumbered = "\n".join(re.sub(r"^\s*\d+(?::| *\|) ?", "", l) for l in quote.split("\n"))
    out = []
    for q in (quote, unnumbered):
        q = q.strip()
        for form in (q, re.sub(r"(\.\.\.|…)$", "", q)):
            s = squash(form) if form.strip(".… \n") else ""
            if s and s not in out:
                out.append(s)
    return out


def find(quote, sources):
    """Where the quote is: {(source number, first line, last line)}. The lines the model was
    given come first; the rest of those files only if it is not there (the file has moved on)."""
    for part in ("given", "whole"):
        for q in forms(quote):
            hits = set()
            for k, src in enumerate(sources):
                for text, at in src[part]:
                    i = text.find(q)
                    while i >= 0:
                        hits.add((k, at[i], at[i + len(q) - 1]))
                        i = text.find(q, i + 1)
            if hits:
                return hits
    return set()


def check(finding, sources):
    """-> (reason to drop or None, the finding with "file" set, whether "line" was corrected)."""
    quote = finding.get("quote") if isinstance(finding, dict) else None
    if not isinstance(quote, str) or not forms(quote):
        return "no quote", None, False
    hits = find(quote, sources)
    if not hits:
        return "quote not in source", None, False
    line = finding.get("line")
    off = lambda h: max(h[1] - line, line - h[2], 0) if number(line) else math.inf
    best = min(sorted(hits), key=off)
    src = sources[best[0]]
    out = dict(finding, file=src["path"])
    if src["diff"] or off(best) <= NEAR_LINE:
        return None, out, False
    if len(hits) == 1:
        out["line"] = best[1]
        return None, out, True
    return "wrong line", None, False


def issue_text(f):
    return str(f.get("issue") or f.get("problem") or "")


def same(a, b):
    if a["file"] != b["file"]:
        return False
    quotes = squash(a["quote"]) == squash(b["quote"])
    x, y = a.get("line"), b.get("line")
    if not (number(x) and number(y)):
        return quotes and x == y
    if abs(x - y) > NEAR_DUP:
        return False
    words = [re.findall(r"\w+", issue_text(f).lower()) for f in (a, b)]
    return quotes or difflib.SequenceMatcher(None, *words, autojunk=False).ratio() > SIMILAR


def dedupe(findings):
    """Longest issue text first, so the one kept is the longest of those like it."""
    kept = []
    for f in sorted(findings, key=lambda f: -len(issue_text(f))):
        for k in kept:
            if same(k, f):
                if f["id"] != k["id"] and f["id"] not in k["also"]:
                    k["also"].append(f["id"])
                break
        else:
            kept.append(f)
    return kept


def parse(answer):
    """The JSON array in an answer, or None."""
    body = re.sub(r"\n\[[^\n]*\b\d+ in, \d+ out\b[^\n]*\]?[^\n]*\s*$", "", "\n" + answer.strip()).strip()
    body = re.sub(r"\A```\w*|```\Z", "", body).strip()
    try:
        items = json.loads(body, strict=False)
    except (ValueError, RecursionError):
        return None
    return items if isinstance(items, list) else None


def sift(spec, results):
    counts = dict.fromkeys(("requests", "missing answers", "findings read", *REASONS,
                            "line corrected", "duplicates", "kept"), 0)
    survivors, cache = [], {}
    with open(spec) as fh:
        requests = [json.loads(l) for l in fh if l.strip()]
    for req in requests:
        counts["requests"] += 1
        try:
            with open(os.path.join(results, req["id"] + ".md"), errors="replace") as fh:
                items = parse(fh.read())
        except FileNotFoundError:
            counts["missing answers"] += 1
            continue
        if items is None:
            counts["unreadable"] += 1
            continue
        sources = [cache.get(e) or cache.setdefault(e, source(e)) for e in req.get("files", [])]
        for item in items:
            counts["findings read"] += 1
            reason, f, corrected = check(item, sources)
            if reason:
                counts[reason] += 1
                continue
            counts["line corrected"] += corrected
            for key in ("id", "also"):  # the model's own keys of these names are kept aside
                if key in f:
                    f["model_" + key] = f[key]
            f.update(issue=issue_text(f), id=req["id"], also=[])
            survivors.append(f)
    kept = dedupe(survivors)
    counts["duplicates"] = len(survivors) - len(kept)
    counts["kept"] = len(kept)
    kept.sort(key=lambda f: (f["file"], not number(f.get("line")),
                             f["line"] if number(f.get("line")) else 0, f["id"]))
    first = ("file", "line", "quote", "issue", "id", "also")
    return [{**{k: f.get(k) for k in first}, **f} for f in kept], counts


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("spec")
    ap.add_argument("--results", default=os.path.join(HERE, "results"))
    ap.add_argument("--out")
    a = ap.parse_args(argv)
    name = os.path.splitext(os.path.basename(a.spec))[0]
    out = a.out or os.path.join(a.results, name + "-sifted.jsonl")
    kept, counts = sift(a.spec, a.results)
    with open(out, "w") as fh:
        fh.writelines(json.dumps(f) + "\n" for f in kept)
    for key, n in counts.items():
        print(f"{key:<20}{n:>6}")
    print("written:", out)


if __name__ == "__main__":
    main()
