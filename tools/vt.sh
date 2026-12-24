#!/bin/bash
# run vitest from the current worktree when one of 2 shared slots is free
for i in $(seq 1 600); do for s in 1 2; do exec 9>${TMPDIR:-/tmp}/wf.slot$s
if flock -n 9; then PGHOST=/var/run/postgresql PGUSER=root exec node_modules/.bin/vitest run "$@"; fi; done; sleep 2; done; echo "no slot"; exit 97
