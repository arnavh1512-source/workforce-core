# ADR-0034: The Sales domain (draft-only outreach)

**Status:** Accepted. Built with fakes only (Sales batches 0–9). Nothing is ever sent to a real person. Code: `domains/sales/`, migrations 0027–0029, `src/queue/queue.ts` (`domainCall`), `apps/`.

## Context
The owner runs a small freelance business selling websites, booking pages and WhatsApp buttons to local businesses in Ahmedabad: dental clinics, cafes, restaurants and hotels. The engine should help find suitable businesses, check their public websites, and prepare honest first messages.

The risks:
- messaging people who said no;
- claiming things about a business that are not true;
- pretending a personal connection;
- pressure tactics;
- scraping where it is not allowed;
- leaking one client's leads to another;
- an agent sending anything by itself.

## Decision
1. **Draft-only outreach.**
   - The system writes drafts.
   - A person approves the exact text: approval is bound to its hash.
   - The person sends it themselves, outside the system, and then presses "I sent it manually".
   - No tool in the domain sends, approves, or marks anything sent.
   - Approving and marking sent are database functions that only `wf_human` can call.
2. **The send gate is off by default** (migration 0029).
   - Until a person switches sending on for a client (with a reason; audited), a manual send cannot even be recorded.
   - Always enforced: the draft must be approved, and the lead must not be on the do-not-contact list.
   - The daily cap and quiet hours (local time) are the gate `sales_send_limits`, in **observe** mode: a breach is recorded and shown; it is refused only after a person promotes the gate.
   - Marks for one client run one at a time, under a per-client lock, so the count cannot race.
3. **Four draft checks** in `domains/sales/src/verification/checks.ts`. They are deterministic and use no model:
   - `sales.claims_supported`:
     - statements about the business must rest on its audit or a stored fact;
     - the owner's work, prices, discounts and "free" must rest on the owner's offer;
     - no promised results.
   - `sales.no_fake_personalisation`: no pretended visits, referrals, meetings or names.
   - `sales.no_fake_urgency`.
   - `sales.has_opt_out_line`.

   Each has a gate in **observe** mode (migration 0028). A failed check is stored with the draft, shown, and recorded as `checks_observed` when the draft is approved anyway. A failed check with no gate counts as enforced (fail closed).

   **Limit:** these are patterns. A draft can mislead in words they do not know, or be written to satisfy them. A person reads every draft, and the check code is owner-controlled (see the report's deny-rule and CODEOWNERS lines).
4. **Reading the web politely** (`web.ts`). Every outside source sits behind an interface with a recorded-fixture fake: `PageSource` and `BusinessDirectory`. The rules:
   - http(s) only;
   - no credentials, IP addresses or internal hosts;
   - **no Google Maps**;
   - no login or checkout pages, and no page with a password field;
   - robots.txt is honoured (our own group, then `*`; the longest rule wins); an unreadable robots.txt means no fetch;
   - only ports 80 and 443; internal names (with or without a trailing dot), IP addresses and names known to point inside are refused;
   - for a lead, only the home page of its own domain and links exactly as code found them on that domain's pages (`LeadSite`), so a page cannot make an agent put data into a URL. The tool takes the lead from the task's id, never from the model. A page can still offer many links, and which one is fetched tells its server a little;
   - a real `PageSource` must pass every resolved address and every redirect to the `FetchGuard` it is given and connect only to a checked address. The fetcher refuses answers for hops that were not checked, but cannot see where an adapter really connects, so each adapter needs a review. The name lists cannot know every public name that points inside: the address check is the real one;
   - one shared fetch budget, plus one per host, through the allocator (ADR-0029);
   - hidden text is dropped;
   - page text is **untrusted** (ADR-0007), and contacts in it are masked before an agent sees it.
5. **Contacts are never stored in full.**
   - Phones and emails are kept as keyed hashes (HMAC-SHA-256, for do-not-contact matching), plus the last 4 digits or the domain (for display).
   - The key is `WF_SALES_CONTACT_KEY`: at least 32 random bytes in hex (`openssl rand -hex 32`), read by `contactSecretFromEnv` and passed in. There is no default, and Sales cannot add leads or make a do-not-contact key without it. It is never stored in the database, printed or logged. Without the key, hashes cannot be tested against guessed numbers; with both the key and the database they can, so keep the key out of database backups.
   - **Existing hashes need re-keying.** Hashes made before this change were plain SHA-256 and match nothing now. Only invented data exists, so delete it and import again. The same holds for a changed or lost key: do-not-contact entries by phone or email would silently stop matching, so once real leads exist the key must be backed up (apart from the database) and never changed without re-keying from the original contacts.
   - Facts are masked before they are stored, whatever an agent wrote. So are business names, cities and audit evidence; and every string a page wrote (text, title, links, description) is masked before a model sees it, also in `tel:`, `mailto:` and WhatsApp links and percent-encoded.
   - One gap: the owner's own CSV, kept as the project document `sales_import`, still holds the raw numbers until it is deleted.
   - Do-not-contact works by phone, email or domain. It is append-only and per client, and it marks matching leads at once.
6. **The store** (migration 0027) follows ADR-0013 and ADR-0024:
   - Workers reach it only through `wf.d_sales_*` functions.
   - **Domain functions:** the engine's `TaskServices.domain.call` runs only functions named `wf.d_<name>`. It passes the task, worker, fence and write trust first, so the function takes the client from the task, and a tool can never name another client's lead (WF120 for both "missing" and "someone else's").
   - Facts need a source URL and a fetch time (a constraint).
   - Events, facts and do-not-contact entries are append-only.
   - Draft text never changes; its status moves only draft → approved → sent_manually (or rejected).
7. **Roles** (`pipeline.ts`): six roles, each with at most two tools, all read-only.
   - The **researcher, drafter, reviewer and follow-up planner** use a model.
   - The **auditor and scorer** are deterministic and run without a model: the fold test says a model adds nothing there.
   - Agents read and submit. Code records results as untrusted, because an agent that read a page may not write (the taint rule).
   - Up to 6 leads run at once per client. One owner per lead (`wf.ownerships`), and its steps run in order.
   - Facts are kept only if they cite a page that was actually fetched.
   - At most two drafts per lead. A failed check always means another attempt, whatever the reviewer says; then the owner decides.
   - Follow-ups: only after a manual send, at least 4 days apart, at most twice, never after a reply or a stop.
8. **The audit and score are deterministic, with evidence.** Twelve checks on the lead's own pages, each pass, fail or unknown, with the page, its fetch time and a masked quote. Unknown is never counted as a failure. The score is fit plus need, and every point carries its reason and basis. The weights are the owner's config.
9. **The console** has pages registered per domain (ADR-0033):
   - a pipeline board;
   - lead detail;
   - the draft view with approve, reject and "I sent it manually";
   - send settings;
   - a weekly digest.

   `apps/` is the composition root that wires Sales pages into the console.
10. **Compliance** (TRAI, DPDP, WhatsApp Business policy) is **assumed and flagged, not legal advice**: see `docs/compliance-assumptions.md`.

## Not done, deliberately
- **No real sending, ever, in this domain.** An adapter that sends would be a separate decision with its own ADR and approval path.
- **No real crawler, directory or model.** The interfaces are ready; M1 decides the adapters. The reference tools are listed in the Sales report as design hints only.
- **No browser agents** (out of scope).
- **The checks do not understand meaning.** A person reads every draft.

## Tests
- `domains/sales/test/unit/*`, `domains/sales/test/db/*`, `apps/test/db/*`, `test/unit/boundaries.test.ts`, `test/unit/console-pages.test.ts`, `test/unit/ingest.test.ts`.
- Mutation results per batch are in `docs/milestones/sales-report.md`.
