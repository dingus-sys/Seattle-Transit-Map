# Model bake-off (Dec 16-17, 2026)

Three tasks from this repo, each with a known answer, the same for every model
(`bakeoff/`; queue them with `python3 tasks/make_specs.py && hyak queue tools/hyak/tasks/bake.jsonl`):

- **A, find planted bugs**: `a_code.js` is `schedDayKey`/`pacificAt` from `web/app.js` with two bugs put in
  (the previous day's timetable read with today's weekday; a variant's route filter inverted).
  `% 24` on the hour is correct and is a trap for false positives.
- **B, read a long file**: seven questions on `CLAUDE.md` (42 KB); the seventh (the API key) is not in it.
- **C, write code**: `split_polyline`, graded by `grade_c.py` (9 hidden tests).

Hardware: 2 x L40 (46 GB each) on `gpu-l40`, Ollama 0.40.23, 64K context, q8 KV cache.

| Model | Size | A | B | C | Speed | Notes |
|---|---|---|---|---|---|---|
| `flint-1.1:40b-a2b-q4_K_M` | 24 GB, one GPU | 5/5: both bugs, right fixes, no false alarms (379 s, 18.5K tokens mostly reasoning) | 7/7, "not found" for the key (19 s) | pending | ~49 tok/s | |
| `qwen4:35b-a3b-q4_K_M` | 37 GB, one GPU | pending | pending | pending | | |
| `laguna-s-2.1:q4_K_M` | 91 GB loaded | | | | GPUs at 0% | doesn't fit 2 x 46 GB: Ollama keeps 3 layers' experts on the CPU, and the CPU (8 cores, shared with another user's 30-core job) is the bottleneck. Try it on one H200 (`--partition ckpt-all`) if the others fall short |

The answers to the pending tasks are on Hyak in `~/llm/results/` (`hyak fetch` copies them here; grade C
with `python3 bakeoff/grade_c.py results/bake-<model>-c.md`).

**Default for now: Flint 1.1.** It fits one GPU with room for long context, answered A and B perfectly,
and the vendor's coding claims (SWE-bench Verified 76.6) are its own; C will tell.
