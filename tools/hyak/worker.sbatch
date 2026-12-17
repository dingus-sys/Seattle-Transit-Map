#!/bin/bash
# Hyak Klone: run an Ollama model server on GPU node(s) for Claude to send prompts to.
# Scratch (/gscratch/scrubbed, /gscratch/stf) was full in Dec 2026, so Ollama and the
# models live on the node's local disk and are downloaded at job start.
#SBATCH --job-name=llm-worker
#SBATCH --account=stf
#SBATCH --partition=gpu-l40
#SBATCH --gpus=2
#SBATCH --cpus-per-task=8
#SBATCH --mem=110G
#SBATCH --time=12:00:00
#SBATCH --output=llm/worker-%j.log
set -uo pipefail

MODELS=${MODELS:-"laguna-s-2.1:q4_K_M flint-1.1:40b-a2b-q4_K_M qwen4:35b-a3b-q4_K_M"}
STATE=$HOME/llm/worker.env
PORT=$((20000 + SLURM_JOB_ID % 20000))

echo "== $(date) job $SLURM_JOB_ID on $(hostname), port $PORT"
nvidia-smi --query-gpu=index,name,memory.total --format=csv,noheader
df -h /tmp /scr /src "${TMPDIR:-/tmp}" 2>/dev/null

# Pick the roomiest writable local disk.
BASE=""
best=0
for d in /scr /src "${TMPDIR:-}" /tmp; do
  [ -n "$d" ] && [ -d "$d" ] && [ -w "$d" ] || continue
  avail=$(df -Pk "$d" | awk 'NR==2{print $4}')
  if [ "${avail:-0}" -gt "$best" ]; then best=$avail; BASE=$d; fi
done
W=$BASE/ollama-$USER
mkdir -p "$W/models"
echo "== local disk: $W ($((best / 1024 / 1024)) GB free)"

if [ ! -x "$W/bin/ollama" ]; then
  echo "== downloading Ollama"
  curl -sSfL https://ollama.com/download/ollama-linux-amd64.tar.zst \
    | tar --use-compress-program=unzstd -xf - -C "$W" || { echo "Ollama download failed"; exit 1; }
fi
"$W/bin/ollama" --version

export OLLAMA_HOST=127.0.0.1:$PORT
export OLLAMA_MODELS=$W/models
export OLLAMA_FLASH_ATTENTION=1
export OLLAMA_KV_CACHE_TYPE=q8_0        # half-size context memory, near-lossless
export OLLAMA_CONTEXT_LENGTH=65536
export OLLAMA_KEEP_ALIVE=-1             # keep the model loaded between prompts
export OLLAMA_NUM_PARALLEL=1
export OLLAMA_MAX_LOADED_MODELS=1

"$W/bin/ollama" serve > "$HOME/llm/serve-$SLURM_JOB_ID.log" 2>&1 &
SERVE=$!
for i in $(seq 60); do curl -s --noproxy '*' "http://$OLLAMA_HOST/api/version" >/dev/null && break; sleep 2; done

write_state() {
  { echo "JOB=$SLURM_JOB_ID"; echo "NODE=$(hostname -s)"; echo "PORT=$PORT"
    echo "BIN=$W/bin/ollama"; echo "READY=\"$*\""; } > "$STATE.tmp" && mv "$STATE.tmp" "$STATE"
}
write_state ""

ready=""
for m in $MODELS; do
  echo "== $(date +%T) pulling $m"
  "$W/bin/ollama" pull "$m" > "$HOME/llm/pull-$SLURM_JOB_ID.log" 2>&1
  if "$W/bin/ollama" show "$m" > /dev/null 2>&1; then
    ready="$ready $m"; write_state $ready; echo "   ok"
    # The first ready model starts the queue runner: queued work goes on with no SSH connection.
    if [ -z "${RUNNER:-}" ] && [ -f "$HOME/llm/queue_runner.py" ]; then
      rm -f "$HOME/llm/queue/STOP"
      python3 "$HOME/llm/queue_runner.py" "$PORT" >> "$HOME/llm/queue-$SLURM_JOB_ID.log" 2>&1 &
      RUNNER=$!
    fi
  else
    echo "   failed:"; tr '\r' '\n' < "$HOME/llm/pull-$SLURM_JOB_ID.log" | grep -v '%' | tail -3
  fi
done
echo "== $(date +%T) ready:$ready"
"$W/bin/ollama" list

wait $SERVE
