#!/bin/sh
# Every check in one go: small tests, then the pages in Chrome and in Zen beside each other.   sh tools/v2/check-all.sh [address]
# The words and numbers come out in check-logs/; the last lines say what is wrong.
cd "$(dirname "$0")/../.." || exit 1; export SITE="${1:-http://localhost:8765/}"; out=check-logs; rm -rf $out; mkdir -p $out
node --test tests/*.test.mjs > $out/node.txt 2>&1; ${PYTHON:-python3} -m unittest $(ls tests/test_*.py | sed 's|/|.|; s|.py$||') > $out/python.txt 2>&1; node tools/v2/check-facts.mjs > $out/facts.txt 2>&1
pages() { for t in page more trip table every found issues; do node tools/v2/check-$t.mjs "$1" > "$out/$t-$1.txt" 2>&1; done; }
pages chrome & pages zen & wait
grep -hE "^(#|ℹ) (pass|fail) " $out/node.txt; grep -hE "^(Ran|OK|FAILED)" $out/python.txt; tail -qn 1 $out/facts.txt $out/*-chrome.txt $out/*-zen.txt; echo; grep -HE "^BAD" $out/*.txt | cut -c1-400
