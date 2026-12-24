#!/usr/bin/env python3
"""Run Codex CLI jobs one at a time, each shut inside its own throwaway copy of this repo.

  python3 tools/codex/run.py tasks/x.jsonl     one JSON object a line: {"id", "prompt", "mode": "read"|"write",
                                               "rev": commit (default HEAD), "minutes": 15,
                                               "model": "gpt-6.2-sol", "effort": "medium"}

Each job gets a fresh clone with no remote. Codex can read that clone (and write it in "write" mode), the system
and Homebrew, nothing else: not the home folder, other checkouts or keys, and no network. The user's Codex
settings are not loaded (they allow full access and add MCP servers and plugins); only the ChatGPT sign-in is used.
Answers: results/<id>.md; a write job's changes: results/<id>.diff. Nothing is committed or pushed.
Every job adds a row to results/ledger.csv; fill in "verdict" once its answer has been checked.
Two queues never run at once. A usage limit stops the queue; run it again later and finished jobs are skipped."""
import csv, fcntl, json, os, re, shutil, signal, subprocess, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
RES, WORK = os.path.join(HERE, "results"), os.path.expanduser("~/Claude/stm-codex-jobs")
OFF = ["apps", "plugins", "remote_plugin", "computer_use", "browser_use", "browser_use_external", "in_app_browser", "memories",
       "hooks", "multi_agent", "image_generation", "goals", "worktrees", "skill_mcp_dependency_install"]
RULES = ("You are in a throwaway copy of a public repository. Work only inside it; everything else on this computer is "
         "off limits and blocked. No network. Don't commit. Be brief: the answer is read by a reviewer.\n\n")


MODELS = {"gpt-6-luna", "gpt-6.2-sol", "gpt-6.3-astra"}
EFFORTS = {"low", "medium", "high"}


def command(mode, out, model, effort):
    access = "write" if mode == "write" else "read"
    fs = '{":minimal"="read",":project_roots"={"."="%s"},"/opt/homebrew"="read"%s}' % (access, ',":tmpdir"="write"' if mode == "write" else "")
    cmd = ["codex", "exec", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--no-subagents", "--color", "never",
           "-m", model, "--effort", effort, "-o", out,
           "-c", 'default_permissions="map"', "-c", f"permissions.map.filesystem={fs}", "-c", "permissions.map.network.enabled=false",
           "-c", 'approval_policy="never"', "-c", 'web_search="disabled"']
    for f in OFF:
        cmd += ["--disable", f]
    return cmd + ["-"]


def run(job):
    jid, mode = job["id"], job.get("mode", "read")
    model, effort = job.get("model", "gpt-6.2-sol"), job.get("effort", "medium")
    assert re.fullmatch(r"[\w.-]+", jid) and mode in ("read", "write") and model in MODELS and effort in EFFORTS, job
    out, log, tree = os.path.join(RES, jid + ".md"), os.path.join(RES, jid + ".log"), os.path.join(WORK, jid)
    if os.path.exists(out):
        return "done before"
    shutil.rmtree(tree, ignore_errors=True)
    git = lambda *a: subprocess.run(["git", *a], cwd=tree, check=True, capture_output=True, text=True).stdout
    subprocess.run(["git", "clone", "-q", "--no-hardlinks", "--no-tags", REPO, tree], check=True)
    git("remote", "remove", "origin")
    git("checkout", "-q", "--detach", subprocess.run(["git", "rev-parse", job.get("rev", "HEAD")], cwd=REPO, check=True, capture_output=True, text=True).stdout.strip())
    keep = ("HOME", "USER", "LANG", "TMPDIR", "SHELL")
    env = {k: os.environ[k] for k in keep if k in os.environ} | {"PATH": "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin", "GIT_CONFIG_GLOBAL": "/dev/null"}
    t0 = time.time()
    with open(log, "w") as fh:
        p = subprocess.Popen(command(mode, out + ".part", model, effort), cwd=tree, stdin=subprocess.PIPE, stdout=fh, stderr=subprocess.STDOUT,
                             env=env, text=True, start_new_session=True)
        try:
            p.communicate(RULES + job["prompt"], timeout=60 * job.get("minutes", 15))
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL); p.wait()
            shutil.rmtree(tree); return "timed out"
    text = open(log, errors="replace").read()
    if mode == "write":
        git("add", "-A", "-N")
        open(os.path.join(RES, jid + ".diff"), "w").write(git("diff"))
    shutil.rmtree(tree)
    if p.returncode or not os.path.exists(out + ".part"):
        return "USAGE LIMIT" if re.search(r"usage limit|rate.?limit reached|quota", text[-3000:], re.I) else f"failed, exit {p.returncode}"
    os.replace(out + ".part", out)
    used = re.findall(r"tokens used\s*([\d,]+)", text)
    return f"ok, {time.time() - t0:.0f}s, {used[-1] if used else '?'} tokens"


os.makedirs(RES, exist_ok=True); os.makedirs(WORK, exist_ok=True)
LEDGER = os.path.join(RES, "ledger.csv")
lock = open(os.path.join(WORK, ".lock"), "w")
fcntl.flock(lock, fcntl.LOCK_EX)  # waits for a queue that is already running
for line in open(sys.argv[1]):
    if line.strip():
        job = json.loads(line); state = run(job)
        print(job["id"], state, flush=True)
        if state != "done before":
            new = not os.path.exists(LEDGER)
            with open(LEDGER, "a", newline="") as fh:
                w = csv.writer(fh)
                if new:
                    w.writerow(["job", "mode", "model", "effort", "result", "verdict"])
                w.writerow([job["id"], job.get("mode", "read"), job.get("model", "gpt-6.2-sol"), job.get("effort", "medium"), state, ""])
        if state == "USAGE LIMIT":
            sys.exit(2)
