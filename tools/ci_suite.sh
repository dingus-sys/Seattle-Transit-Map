#!/usr/bin/env bash
# Runs a list of check commands one after another and keeps going when one fails, so a
# single failure doesn't hide the result of every check after it (Dec 11: the layout test
# failed and zoom, corridor, mobile, browser and route checks never ran). Each command's
# output goes to ci-logs/<suite>/<n>-<name>.log and to a collapsed group in the job log;
# the table of results goes to the job summary. Exits 1 if any command failed.
#
# Usage: tools/ci_suite.sh <suite-name> <<'EOF'
#   node tools/sweep.js
#   python3 tools/check_bikes.py
# EOF
# Blank lines and lines starting with # are skipped; a trailing "# comment" is kept in the log.
set -u
suite="${1:?suite name}"
logdir="ci-logs/$suite"
mkdir -p "$logdir"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
pass=0; fail=0; failed=()
n=0
{
  echo "### $suite"
  echo
  echo "| | Check | Time | Last line |"
  echo "|---|---|---|---|"
} >> "$summary"
while IFS= read -r line || [ -n "$line" ]; do
  cmd="${line%%#*}"; cmd="$(echo "$cmd" | sed 's/[[:space:]]*$//; s/^[[:space:]]*//')"
  [ -z "$cmd" ] && continue
  n=$((n + 1))
  name="$(echo "$cmd" | sed -E 's#.*tools/##; s#[^A-Za-z0-9_.-]+#_#g' | cut -c1-60)"
  log="$logdir/$(printf '%02d' "$n")-$name.log"
  echo "::group::$cmd"
  start=$(date +%s)
  # each check gets its own time limit so one hang can't eat the whole job
  timeout --kill-after=30 "${CHECK_TIMEOUT:-900}" bash -c "$cmd" > "$log" 2>&1 < /dev/null
  code=$?
  secs=$(( $(date +%s) - start ))
  cat "$log"
  echo "::endgroup::"
  last="$(grep -v '^[[:space:]]*$' "$log" | tail -1 | cut -c1-120 | sed 's/|/\\|/g')"
  if [ "$code" = 0 ]; then
    pass=$((pass + 1)); mark="✅"
    echo "PASS ($secs s): $cmd"
  else
    fail=$((fail + 1)); failed+=("$cmd"); mark="❌"
    [ "$code" = 124 ] && last="timed out after ${CHECK_TIMEOUT:-900} s"
    echo "::error title=$suite check failed::$cmd (exit $code) $last"
    echo "FAIL ($secs s, exit $code): $cmd"
  fi
  echo "| $mark | \`$cmd\` | ${secs}s | $last |" >> "$summary"
done
echo >> "$summary"
echo "$suite: $pass passed, $fail failed"
echo "**$suite: $pass passed, $fail failed**" >> "$summary"
if [ "$n" = 0 ]; then echo "::error::$suite ran no checks"; exit 1; fi
if [ "$fail" -gt 0 ]; then
  printf 'failed: %s\n' "${failed[@]}"
  exit 1
fi
