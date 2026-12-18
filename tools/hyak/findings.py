#!/usr/bin/env python3
"""List the findings in fetched audit answers (results/audit-*.md), one line each, for review.
Usage: findings.py [glob]   e.g. findings.py 'audit-app-*'"""
import glob, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
for path in sorted(glob.glob(os.path.join(HERE, "results", (sys.argv[1] if len(sys.argv) > 1 else "audit-*") + ".md"))):
    text = re.sub(r"\n\[[^\]\n]*: \d+ in, \d+ out, \d+s\]\s*$", "", open(path).read()).strip()
    text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.M).strip()
    name = os.path.basename(path)[:-3]
    try:
        items = json.loads(text) if text else None
    except json.JSONDecodeError:
        print(f"{name}: unparsed answer ({len(text)} chars)"); continue
    if items is None:
        print(f"{name}: empty answer (ran out of context?)"); continue
    if not items:
        print(f"{name}: nothing found")
    for x in items:
        if "suggest" in x:  # a wording finding: the text, the rule, the suggested text
            print(f"{name} L{x.get('line')} [{x.get('rule', x.get('issue', ''))[:40]}] {x.get('quote', '')[:120]!r} -> {x.get('suggest', '')[:120]!r}")
        elif "issue" in x:
            print(f"{name} L{x.get('line')} {x.get('issue', '')[:160]} -> {x.get('fix', '')[:120]}")
        else:
            print(f"{name} L{x.get('line')} [{x.get('confidence')}] {x.get('problem', '')[:300]}")
