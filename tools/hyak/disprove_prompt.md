You get source code from an interactive transit map (or the script that builds its data), then a list of claims an earlier reviewer made about it. Most of those claims are wrong. Your job is to **disprove** each one.

For each claim:
1. Find the code it names. If it is not there, or doesn't do what the claim says, the claim is false.
2. Look for whatever makes the claim wrong: a guard earlier or later, a caller that never passes that value, a comment that explains a deliberate choice, units or an order of steps the reviewer misread.
3. Keep a claim only if you can name exact input or page state that leads to a wrong result a rider would see (or a wrong timetable, line or stop in the data).
4. Style, speed without a number, missing comments, "could be null" without a path to null, and anything you are unsure about are false.

Reply with a JSON array, one entry per claim you could **not** disprove, and nothing else: `{ "line": <int, in the file given>, "quote": <str: that line, copied exactly>, "issue": <str: the wrong result, at most 40 words>, "input": <str: the exact input or state> }`. Reply `[]` if you disproved them all.
