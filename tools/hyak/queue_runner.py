#!/usr/bin/env python3
"""Runs on the GPU node, inside the worker job: answers every request queued in ~/llm/queue/*.jsonl.

Each line is a ready Ollama /api/chat body plus "id". The answer goes to ~/llm/results/<id>.md
(content only, then a stats line) and the full reply to ~/llm/results/<id>.json. Requests already
answered are skipped, so it can be restarted at any time. Touch ~/llm/queue/STOP to end it.
"""
import glob, json, os, sys, time, urllib.request

HOME = os.path.expanduser("~/llm")
PORT = sys.argv[1]
URL = f"http://127.0.0.1:{PORT}/api/chat"
os.makedirs(f"{HOME}/results", exist_ok=True)
os.makedirs(f"{HOME}/queue/done", exist_ok=True)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never the web proxy


def ask(body):
    req = urllib.request.Request(URL, json.dumps(body).encode(), {"Content-Type": "application/json"})
    with opener.open(req, timeout=4 * 3600) as r:
        return json.loads(r.read())


while not os.path.exists(f"{HOME}/queue/STOP"):
    files = sorted(glob.glob(f"{HOME}/queue/*.jsonl"))
    if not files:
        time.sleep(15)
        continue
    for f in files:
        for line in open(f):
            if not line.strip():
                continue
            body = json.loads(line)
            rid = body.pop("id")
            out = f"{HOME}/results/{rid}"
            if os.path.exists(out + ".md"):
                continue
            t0 = time.time()
            try:
                r = ask(body)
                text = r.get("message", {}).get("content", "").strip()
                stats = (f"[{body['model']}: {r.get('prompt_eval_count', 0)} in, {r.get('eval_count', 0)} out, "
                         f"{time.time() - t0:.0f}s]")
            except Exception as e:  # keep going; the error is the result
                r, text, stats = {"error": str(e)}, f"ERROR: {e}", f"[{body.get('model')}: failed after {time.time() - t0:.0f}s]"
            json.dump(r, open(out + ".json", "w"))
            open(out + ".md", "w").write(f"{text}\n\n{stats}\n")
            print(time.strftime("%H:%M:%S"), rid, stats, flush=True)
        os.replace(f, f"{HOME}/queue/done/{os.path.basename(f)}")
