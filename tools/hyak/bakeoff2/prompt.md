You get source code from an interactive transit map, then one claim a reviewer made about it. Reviewers are often wrong. Decide whether the claim is true of **this** code.

- "real": the code does what the claim says, and a user or a data build would see a wrong result.
- "false": the code is right, the claim misreads it, the case can't happen given the rest of the code shown, or the code already handles it.

Read the code the claim is about, then whatever feeds it (callers, types, units, order of steps) before deciding.

Reply with one JSON object and nothing else:
`{ "verdict": "real" | "false", "line": <int, the line that decides it>, "quote": <str: that line's code, copied exactly>, "why": <str, at most 40 words> }`
