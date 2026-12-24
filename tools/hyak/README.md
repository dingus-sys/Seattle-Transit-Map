# Hyak worker: an open-source model on UW's GPUs that does Claude's bulk reading

Claude (the manager) writes short task prompts; a free model on Hyak Klone answers them; Claude
checks every answer before anything changes in the repo. It saves Claude tokens on long reading
(code slices, logs, stylesheets), not on judgment.

## Once per session (about 8 hours)

```bash
ssh klone          # password + Duo; the connection is then shared for 8 hours
```

`~/.ssh/config` has `Host klone` with `ControlMaster auto` and `ControlPersist 8h`. Hyak allows no
SSH keys for login, so this step is always yours.

## Commands (`tools/hyak/hyak`)

| | |
|---|---|
| `hyak up [--models "a b"] [--partition gpu-l40s] [--gpus 1]` | submit `worker.sbatch`: downloads Ollama and the models to the node's local disk, then serves them |
| `hyak status` | job, node, ready models, last log lines |
| `hyak ask [-m M] [-s system.md] [FILE or FILE:120-480 ...] < prompt` | one question; only the answer is printed, stats to stderr |
| `hyak queue tasks/x.jsonl` then `hyak runner` | many questions, answered on the node unattended into `~/llm/results/` |
| `hyak fetch` | copy answers to `tools/hyak/results/` |
| `hyak down` | cancel the job |

`FILE:120-480` sends those lines numbered, so answers can cite them. A queue line is
`{"id", "prompt" or "prompt_file", "files", "system", "model", "think", "ctx"}`.

## Facts that shaped this (Dec 2026)

- Account `stf`: `gpu-l40` and `gpu-l40s` (48 GB each, 3-day limit, shared by all STF students).
  `ckpt-all` has idle A100/H200s but preempts every 8-9 h (`--partition ckpt-all` adds `--requeue`).
- `/gscratch/scrubbed` and `/gscratch/stf` were full ("Disk quota exceeded" after ~50 MB), so Ollama
  and the models go on the node's `/scr` (2.8 TB NVMe) and download at job start (~120 MB/s).
  `hyak-support-email.txt` asks UW for space.
- Hyak's own Ollama container is from 2024, too old for current models; the job downloads the newest.
- Compute nodes reach the web through a proxy; local requests use `--noproxy '*'`.
- Login nodes are for Slurm and file copies only: nothing heavy runs there.

Bake-off results and the chosen model: `BAKEOFF.md`.

## Waiting for answers

Use `hyak wait 'words-app-*' 27` to wait for a batch. It checks the shared connection before every
poll and stops when it is gone. Never poll with a loop of plain `ssh klone ...`: when the connection
drops, each call is a failed login, and enough of them get logins refused for a while.

## The loop: the model checks itself before a person reads anything

A review pass gives hundreds of findings and most are wrong. `loop.py` narrows them down:

```bash
python3 tools/hyak/loop.py disprove tools/hyak/tasks/r10.jsonl     # drop invented quotes; a second pass tries to disprove the rest
python3 tools/hyak/loop.py prove tools/hyak/tasks/r10-no.jsonl     # what survived: one small test each
python3 tools/hyak/loop.py run tools/hyak/tasks/r10-yes.jsonl      # run the tests; results/r10-report.md has at most 10 findings
```

Queue the new spec with `hyak queue` and fetch its answers between the steps. A finding counts only when its
test exits 1 with a last line `BUG: ...`. The tests are written by a model, so they run in a throwaway clone inside
the macOS sandbox: no network, no home folder, nothing written outside the clone (`tools/test_hyak_loop.py`).
The report says how many findings each step dropped.
