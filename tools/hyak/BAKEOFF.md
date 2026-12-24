# Model bake-off (Dec 16-17, 2026)

Three tasks from this repo, each with a known answer, the same for every model
(`bakeoff/`; queue them with `python3 tasks/make_specs.py && hyak queue tools/hyak/tasks/bake.jsonl`):

- **A, find planted bugs**: `a_code.js` is `schedDayKey`/`pacificAt` from `web/app.js` with two bugs put in
  (the previous day's timetable read with today's weekday; a variant's route filter inverted).
  `% 24` on the hour is correct and is a trap for false positives.
- **B, read a long file**: seven questions on `CLAUDE.md` (42 KB); the seventh (the API key) is not in it.
- **C, write code**: `split_polyline`, graded by `grade_c.py` (9 hidden tests).

Hardware: 2 x L40 (46 GB each) on `gpu-l40`, Ollama 0.40.23, 64K context, q8 KV cache.

| Model | Size | A: planted bugs | B: long file | C: code | Time A/B/C |
|---|---|---|---|---|---|
| `qwen4:35b-a3b-q4_K_M` | 24 GB loaded, one GPU | both bugs, right fixes, no false alarms | 7/7, "not found" for the key | 9/9 | 87 s / 26 s / 31 s |
| `flint-1.1:40b-a2b-q4_K_M` | 24 GB, one GPU | both bugs, right fixes, no false alarms | 7/7 | 9/9 | 379 s / 19 s / 90 s |
| `laguna-s-2.1:q4_K_M` | 91 GB loaded | found one bug, then reported the same line again as a "month boundary" bug (it isn't: `Date.UTC` rolls over) | 7/7 | 4/9 | 3.5 h / 1.3 h / 3.3 h |

Laguna doesn't fit 2 x 46 GB: Ollama keeps 3 layers' experts on the CPU, and the CPU (8 cores, shared
with another user's 30-core job) is the bottleneck: the GPUs sat at 0%. Bigger is not better here.

**Default: Qwen4 35B-A3B.** Same answers as Flint with a quarter of the tokens (Flint spent 18.5K tokens
thinking on task A; Qwen4 2.3K), so a sweep of the whole app runs about four times faster. Flint is the
second opinion: when the two disagree on a finding, that finding needs a closer look.

## Second comparison: telling real claims from false ones (Dec 24)

41 claims about this repo with known answers (14 real, 27 false; `bakeoff2/`, one run each, on an A100 80 GB, Ollama 0.40.25):

| Model | Real bugs kept | False alarms | Median / total time |
|---|---|---|---|
| `qwen4:35b-a3b-q4_K_M` | 7 of 14 | 1 of 27 | 19 s / 15 min |
| `muse-glimmer-1.5:30b-q4_K` | 12 of 14 | 2 of 27 | 23 s / 18 min |

Both answered all 41, with every quote and line right. The rule set beforehand was to switch only for clearly fewer false
alarms, no real bugs lost and similar speed. Glimmer has one more false alarm, so **the default stays Qwen4**. But Qwen4
drops half the real bugs when asked to disprove them (round 9: it threw out a real snow-notice bug), so Glimmer is the better
candidate for that second pass; tried there on round 9's 124 claims (`r9g-no`).
