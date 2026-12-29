#!/bin/zsh
# Runs a command once this Mac has been quiet for a minute (another chat's tests make every timing wrong).
#   tools/v2/quiet.sh node tools/v2/speed.mjs ...
n=0
while (( n < 4 )); do
  busy=$(ps -Ao %cpu,comm | awk '/headless_shell|python|node$/ {s+=$1} END {print int(s)}')
  (( busy < 60 )) && n=$((n+1)) || n=0
  sleep 15
done
exec "$@"
