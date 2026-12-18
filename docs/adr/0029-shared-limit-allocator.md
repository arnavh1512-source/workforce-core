# ADR-0029: One allocator for shared limits

**Status:** Accepted. Built with fakes (add-on batch B). Code: `src/core/allocator.ts`, `src/testing/rate-limited.ts`, `src/cli/allocator-sim.ts`. Log: `docs/quality/allocator-log.md`.

## Context
Agents share outside limits: the model API's requests per minute, page fetches, and the polite rate per fetched domain. If each agent retries on its own, they compete. The busiest agent takes everything, urgent work waits behind routine work, and the provider answers with 429s.

## Decision
1. **One allocator per process.** It keeps a token bucket per resource: `model_api`, `page_fetch`, and `fetch:<host>` created from a template per host. An unknown resource is an error, not "unlimited".
2. **Order of grants:**
   - **Urgent first.** Urgent requests may use a reserve that normal requests cannot touch.
   - **Normal requests take turns between agents** (round-robin). Each agent is capped at a share (`agentShare`) of the bucket, so no agent starves the others.
   - **Promotion.** A normal request that waits longer than `promoteAfterMs` is promoted, so nothing waits forever.
3. **Counting:** each request that had to wait counts once as a limit hit. `report()` gives grants, limit hits and the hit rate per resource.
4. **The runtime takes a `model_api` slot before every `generate`.** The engine passes the allocator and the task's priority (from `queue.taskPriority`).
5. **The limits are placeholders** (`DEFAULT_SHARED_LIMITS`). M1 replaces them with the provider's real, measured limits.

## Results (fakes)
`pnpm allocator:sim`: 10 agents, 200 model requests against a fake provider that returns 429 above its limit.
- 154 requests waited (a 77% limit-hit rate, by design: the demand is far above the limit).
- 0 requests were rejected with a 429.
- Urgent requests were served first.

## Not done, deliberately
- **The allocator is not shared across processes.** One runner process is the deployment for now. A multi-process allocator would need the database or Redis, and nothing needs it yet.
- **No adaptive limits** from response headers (M1).

## Tests
- `test/unit/allocator.test.ts` (6 tests): 10 agents, fairness, the urgent reserve, no starvation, promotion, and the unknown-resource error.
- A runtime test in `agents.runtime.test.ts`: the model call waits for the allocator.
- 9 mutants caught.
