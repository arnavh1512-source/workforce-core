#!/usr/bin/env bash
# Add-on E: the Claude Code Stop hook for this repository (.claude/settings.json).
# Before an agent may stop, the typecheck and the unit tests must pass.
#   exit 0: passed (or the retry limit was reached; then the human is told what blocks).
#   exit 2: failed; Claude Code shows stderr to the agent and it keeps working.
# At most STOP_CHECK_MAX_RETRIES (default 3) failed attempts per session; after
# that the hook stops blocking and tells the human, so it can never loop forever.
set -u
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/..}" || exit 0

input="$(cat || true)"
session="$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).session_id||"default").replace(/[^A-Za-z0-9_-]/g,"").slice(0,80)||"default")}catch{process.stdout.write("default")}})' 2>/dev/null || echo default)"
max="${STOP_CHECK_MAX_RETRIES:-3}"
state_dir=".claude/.stop-check"
mkdir -p "$state_dir"
count_file="$state_dir/$session.count"
count="$(cat "$count_file" 2>/dev/null || echo 0)"

log="$state_dir/$session.log"
if pnpm -s typecheck >"$log" 2>&1 && pnpm -s test:unit >>"$log" 2>&1; then
  : >"$count_file"
  exit 0
fi

count=$((count + 1))
echo "$count" >"$count_file"
summary="$(grep -E 'error TS|FAIL|×|AssertionError|Error:' "$log" | head -20)"
if [ "$count" -ge "$max" ]; then
  : >"$count_file"
  msg="Stop check still failing after $count attempts; stopping anyway. A person needs to look. Blocking: ${summary:-see $log}"
  node -e 'process.stdout.write(JSON.stringify({systemMessage: process.argv[1].slice(0, 3000)}))' "$msg"
  exit 0
fi
{
  echo "Stop check failed (attempt $count of $max): typecheck and unit tests must pass before stopping."
  echo "${summary:-see $log}"
} >&2
exit 2
