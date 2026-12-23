Audit this slice for **concrete, real bugs, stale docs, or brittle code**.

Check specifically for:
1. **Docs & CI workflows (`.md`, `.yml`):**
   - Outdated commands, flags, file paths, or test counts that don't match current reality.
   - CI steps missing error propagation, quoting bugs, or wrong ordering.
2. **Pipeline scripts (`pipeline/*.py`):**
   - Unvalidated external feed data, silent drops, division by zero, coordinate bugs, unclosed file handles, missing `encoding="utf-8"`, or non-atomic writes.
3. **Test scripts (`tools/*`):**
   - Unclosed files (`ResourceWarning`), vacuous assertions that pass on empty/missing data, missing `process.exit(1)`, or flaky timing assumptions.

Rules:
- Only report concrete issues directly visible in this slice. Skip theoretical nitpicks.
- Reply as a JSON array of `{ "line": <int>, "quote": <str>, "issue": <str>, "suggest": <str> }`, or `[]` if none.
