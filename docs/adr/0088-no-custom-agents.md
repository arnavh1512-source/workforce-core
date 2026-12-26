# ADR-0088: no custom agents any more

Date: 2026-12-25. Status: done. Withdraws [ADR-0052](0052-agent-maker.md). Decision 56 of the product plan.

## Why
The owner: "we are not doing custom agents anymore", "the ai agents will take this over". The agents every company has do the work, and repeated work is taken over by them ([ADR-0087](0087-agents-take-over-repeated-work.md)).

## What
- The Agent Maker's pages are gone from the company site and the owner's console; their addresses answer 404. So is its menu entry, its line in "Needs you", its fresh confirmations, and its place in the towns. Its character in the company town is a neighbour.
- Migration 0071 takes the right to call every `ws_maker_*` and `ws_owner_maker_*` function from every role. Nobody can ask, quote, accept, build or switch on.
- Stored requests, quotes, payments, agents and logs stay. Their tables, triggers and the refund rule stay.
- The owner's dashboard data keeps `agentRequests`, `agentFees` and `events`, always empty. A payment that carries an old quote's reference is listed as unmatched.

## Limits
- No agent ever worked: a company that had one switched on loses nothing but sees it no more.
- The library (`src/maker/`) is still in the code, used by the tests of the stored rules only. It can be deleted with them.
- Rolling back 0071 lets the functions be called again; the pages do not come back with it.

## Tests
`apps/test/db/workspace-maker-http.test.ts` (nowhere, 404), `test/db/repeats.test.ts` (no role can call), `test/db/workspace.test.ts` (withdrawn list).
