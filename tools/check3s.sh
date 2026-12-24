#!/bin/bash
# full suite 3x, unit | db+chaos shard 1 | shard 2 side by side
S="${S:?set S to a folder with a checkout called chk}"; cd $S/chk; export PGHOST=/var/run/postgresql PGUSER=root
node_modules/.bin/tsc -p tsconfig.json --noEmit && echo TYPECHECK OK || exit 1
for i in 1 2 3; do
  node_modules/.bin/vitest run --project unit > $S/r$i-u.log 2>&1 & a=$!
  WF_TEST_TEMPLATE=wf_test_sh1 node_modules/.bin/vitest run --project db --project chaos --shard=1/2 > $S/r$i-1.log 2>&1 & b=$!
  WF_TEST_TEMPLATE=wf_test_sh2 node_modules/.bin/vitest run --project db --project chaos --shard=2/2 > $S/r$i-2.log 2>&1 & c=$!
  wait $a; ra=$?; wait $b; rb=$?; wait $c; rc=$?
  echo "run $i exits $ra $rb $rc" $(sed 's/\x1b\[[0-9;]*m//g' $S/r$i-*.log | grep -E "^ +Tests |×" | tr -s ' ')
done
echo "leftover dbs: $(psql -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datname LIKE 'wf_t%'") roles: $(psql -d postgres -Atc "SELECT count(*) FROM pg_roles WHERE rolname ~ '^(login_|chaos_worker_)'")"; echo ALLDONE
