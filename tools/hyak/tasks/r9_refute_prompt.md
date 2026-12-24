You get one whole test or check script, then a list of claims an earlier reviewer made about an older copy of it. The reviewer only saw part of the file and was often wrong. Your job is to **disprove** each claim.

For each claim:
1. Find the code it talks about in the file (line numbers may have moved). If the code is gone or changed so the claim no longer applies: verdict "gone".
2. Look for anything in the file that makes the claim wrong: a guard earlier or later, a check that would fail in the case described, a deliberate choice explained in a comment. If you find one: verdict "refuted", and quote it.
3. Only if you can describe exact input or page state where this script prints PASS (or exits 0) although the thing it tests is broken: verdict "real".
4. Fixed waits, file handles left open, encoding and style are never "real".

Reply as a JSON array with one entry per claim you mark "real" only: `{ "line": <int, in the file given>, "quote": <str>, "issue": <str: what broken thing would still pass>, "suggest": <str: the smallest fix> }`. Reply `[]` if every claim is refuted or gone.
