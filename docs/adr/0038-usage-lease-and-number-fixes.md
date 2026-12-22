# ADR-0038: Usage records, lease bounds and whole-number checks (from pull request #7)

**Status:** Implemented with fakes only (2026-12-22). Ported from draft pull request #7 onto ADR-0037, with its known defects fixed. Where both solved the same thing, ADR-0037 stands.

## Decisions
1. **Every reply is recorded before anything refuses it.** A reply from the wrong model is still refused, but its tokens and cost are recorded first.
2. **Usage without a verified price** goes to the audit log as `unpriced_provider_usage`, with tokens and no invented dollar amount. A worker's record names the lease that spent it. It is written even if that lease has been lost (`leaseHeld: false`), because the money was spent; the stale worker then stops. The database checks that the lease was issued to that worker (migration 0032).
3. **Dated model names** are the same model only with a real calendar date (`-20261217`). They use the requested model's price unless they have their own.
4. **A heartbeat may not extend a lease beyond 3,600 seconds**, the limit a claim has (migration 0031).
5. **Input token budget.** The next request is checked before it is sent. Request bytes alone never refuse it; only the provider's real count does. If counting fails, the call goes ahead under the spend guard.
6. **Retry waits.** If the next retry is due after the run's time limit, the run stops as `provider_exhausted` instead of sleeping until it times out.
7. **Prices.** Duplicate or malformed entries are refused at startup. The worst case covers every tier a prompt could fall in.
8. **Numbers in inbound replies** match a source as whole values with unit and sign (`src/core/numeric-facts.ts`), not as substrings. "₹120" no longer passes because of "₹1200". Ranges, Indian grouping, "40-minute" and "10:00 am" are read as people write them. A dash between a label and a value is punctuation. The same change for Sales drafts is written but waits for the owner: it edits the Sales checks.

## Not ported
- **Failing at once on a cut-off reply, or on one without a stop reason.** ADR-0037 asks again.
- **Refusing a finished result because its last reply went over the input budget.** It is already paid for; the next call is refused instead.
- **Refusing two `submit_result` calls in one reply.** The first valid one still counts.
- **The sign check in Shopify BI reports.** It changes an owner-only file.
- **The fixture dashboard and Vercel hosting.** Not needed here, and the dashboard has no login.

## Limits
- "Cleaning - ₹1,200" could mean a negative amount. It is read as punctuation; "-₹1,200" and "Balance: - ₹1,200" are read as negative.
- A number written without a unit ("1200") matches any cited number with that value.
- A process that crashes between the reply and the record still loses that record.
