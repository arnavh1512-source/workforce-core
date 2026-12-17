# ADR-0003: Task state machine, enforced in the database

**Status:** Accepted, implemented (M0)

## Decision
The legal transitions are the specification's list plus the proposed additions (decision 4). They live in the static table `wf.task_transition_rules` (25 rows); a `BEFORE UPDATE` trigger on `wf.tasks` rejects any status change not in it (`WF000`) and applies per-transition guards:

| Transition | Guard |
|---|---|
| PENDING/BLOCKED → READY | all dependencies COMPLETED (`WF030`); never from `upstream_failed` (`WF031`) |
| READY → CLAIMED | fence token strictly greater than any before, lease in the future (`WF032`) |
| CLAIMED → IN_PROGRESS | same owner, lease live (`WF033`) |
| CLAIMED → READY | lease expired; +1 unstarted expiry, no task attempt (`WF034`); below the limit (`WF035`) |
| IN_PROGRESS → READY | exactly +1 task_attempt (`WF036`); below the limit (`WF035`) |
| IN_PROGRESS → REVIEW | lease still live, else stale write rejected (`WF037`) |
| REVIEW → READY | exactly +1 correction round (`WF038`); limit enforced by CHECK |
| → COMPLETED | completion kind consistent with verification method (`WF039`, ADR-0005) and approval (`WF040`, ADR-0010) |
| BLOCKED → COMPLETED | only escalated tasks accepted with caveats |
| any non-terminal → FAILED / CANCELLED | `failure` / `cancel_reason` required (CHECK) |

Also enforced: terminal rows never change (`WF001`); identity, scope, verification method and limits are immutable (`WF002`); counters never decrease (`WF003`); fence tokens never decrease and change only on claim (`WF004`); an expired lease cannot be extended (`WF006`); tasks are inserted PENDING only (`WF022`), in their objective's project (`WF020`); tasks cannot be deleted. Lease timing uses the database clock (`clock_timestamp()`), never worker clocks. Every insert and status change is written to the append-only `wf.task_events`.

## Tests
- Exhaustive illegal-transition test: all 47 illegal (from, to) pairs are attempted and rejected.
- Guard tests for each row above.
- Property test (fast-check, real PostgreSQL) of six invariants over random graphs and operation sequences, plus a mutation check showing the test fails when the dependency guard is removed.
