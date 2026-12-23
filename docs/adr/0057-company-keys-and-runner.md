# ADR-0057: Each company's own AI key, and one runner for the four departments' agents

**Status:** Implemented with stand-ins and made-up data only (2026-12-23). No real model has been called. Code: migration 0048_company_keys_and_runner, `src/workspace/runner.ts`, `runner-*.ts`, `agent-info.ts`, `domains/*/src/workspace-adapter.ts`, `apps/workspace-agents.ts`, `apps/agent-adapters.ts`, `apps/workspace-up.ts`. On ADR-0042, ADR-0043, ADR-0045, ADR-0051, ADR-0054 and ADR-0055.

## Context
Finance, Sales, Reports and Front desk agents were written and tested but nothing started them. Each company pays for its own AI with its own Anthropic key (product plan, decision 9).

## Decisions
1. **The key.** A company admin types it into a password field on **AI key**, after a fresh "it is you" check. The site seals it with the company's data key (AES-256-GCM, its own purpose, bound to the company and key version) and can show only the last four characters and the date. No function of the site's database login returns it. It is replaced or removed; removal cannot be undone.
2. **Who opens it.** Only the runner (role `wf_runner`), for a job of that company that it holds, in memory, for that job. The runner drops `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from its environment: there is no other key to fall back to. A provider error that quotes the key is replaced before anything can keep it. Jobs keep a reason code, never an error's text.
3. **The owner's switch** `WF_AGENTS_REAL_AI=1` allows the real provider; off by default. The site and the runner refuse to start with it on while the gate `spend_caps` only observes, and the runner checks again each round. Off: every job runs with a scripted stand-in, no key is opened for it, and every result says "Test result made without real AI" in the list, on its page, in downloads and in copied text.
4. **Jobs.** "Ask for work", and so regular work, in the four departments makes a job. A question about a result does not (it would run the whole job again). Other departments say no agent is connected.
5. **One program for all companies.** One working job per company; the company served longest ago goes first; two companies at once. A job is held by a lease with a fence number; after a crash another claim takes it, three tries at most. Run locks of the pipelines last no longer than the job's lease.
6. **Exactly once.** Finished work goes to Outcome the way it already did (check-up reports and sales drafts by their triggers, shop reports as a verified stored report, Front desk as the answer to the request). The job is linked to that work in the transaction that stores it, so a restart does not make it again. Sales skips leads that already have a draft.
7. **Stop, caps, pauses.** A stopped company's job is not claimed, and one under way goes back without using a try; nothing finished is stored while stopped. Model calls pass the monthly cap (ADR-0045) and each agent's run cap. Late-payment and refund pauses concern made agents, which do not run here yet: `wf._wr_paused` is where they will be asked.
8. **The pipelines are not rewritten.** Each has a small adapter:

| Department | Works from | Returns | How it is run |
|---|---|---|---|
| Finance | chosen CSV, XLSX or PDF files, kind of business | a business check-up report | `DiagnosisPipeline` |
| Sales | a lead list CSV; the company's name, city and services | a checked draft per lead, 20 at most per request | `SalesPipeline`; no web reader, so no website is read |
| Reports | a Shopify orders export (CSV) | weekly numbers of its newest whole week | the console test run's draft agent, checks and tools (nothing can send) |
| Front desk | the company's own information; the pasted message | a draft reply, or why a person should answer | the inbound responder; no channel |

9. **Sales leads.** The console no longer offers it for a company with a site, so its admin can mark a lead "do not contact" or remove it (the ADR-0040 deletion) on the company site.
10. **Nothing is sent.** "Accept" in Outcome records a check; the page says that no sender is connected.
11. **The owner** sees only whether a company's key is set and whether it works.
12. **Made agents** (ADR-0052) do not run here: their definitions, rights and practice runs need their own adapter. Error codes WF270 to WF274.

## Limits
- No real model has run. The Reports draft agent was written for test runs: with a real model it may fail its checks. The stand-in's results say nothing about quality.
- The site process holds the master key (it encrypts files), so someone who controls both that process and the database could open an AI key. The site's database login alone cannot.
- A check-up counts everything that earlier check-ups of the company read, not only the files chosen now. Diagnosis data is deleted from the console (ADR-0041).
- Stand-in runs are priced like real ones in the usage records, so the Costs page shows amounts that were never billed, and they count against the monthly cap.
- A removed lead's row in your list file is not stored again, but the file itself still holds it.
- Sales services are written without the website checks they would fix, so a draft that speaks of booking, prices or WhatsApp is flagged "check failed" for a person.
- Files the agents read must be in one of the four departments; the Courier brings them there.

## Tests
`test/db/workspace-runner.test.ts`, `workspace-runner-keys.test.ts`, `workspace-runner-departments.test.ts`, `apps/test/db/workspace-runner-http.test.ts`, `test/unit/workspace-ai-key.test.ts`, the function and route tables of `workspace.test.ts` and `workspace-http.test.ts`. 33 deliberate breaks were made one at a time; one went unnoticed at first (claiming while stopped), its test was added and it was then caught.
