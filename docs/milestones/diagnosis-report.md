# Business diagnosis report (batches 0–9)

**Built with scripted fakes and synthetic files only.** No network, no keys, no spend, no real client data. The diagnosis is advice with evidence, **never an action**: no tool in the domain sends, pays, edits a client's books or contacts anyone. Every new gate is in **observe** mode; nothing was promoted.

Decision record: [ADR-0036](../adr/0036-business-diagnosis.md). Compliance: [compliance-assumptions.md](../compliance-assumptions.md) (**assumed and flagged, not legal advice**).

## What was built
| Batch | What |
|---|---|
| 0 | Boundary test covers `domains/diagnosis`. `src/ingest` (ADR-0035) is reused, not extracted again; xlsx, PDF text and sensitive-number masking were added to it with Node's zlib only. |
| 1 | Nine read-only file readers and tools. Synthetic fixtures. |
| 2 | Migration 0030: sources, records, results, findings, challenges, verdicts, reports. Append-only, one client per project, duplicate files are a no-op. |
| 3 | Eight deterministic computations with property tests. Added later: two that look for duplicate invoices and payments inside the data. |
| 4 | The team from the owner's `agent-prompts.md`: analysts, consolidator, challenger, verifier, synthesiser. Four sector presets. Concurrency 6, at most 4 analysts at once, one owner per run. |
| 5 | Five `diagnosis.*` checks, gates in observe. |
| 6 | One-off and weekly reports in four sections, with "value found / cost of the run" in one line and a fixed notice that it is not accounting, tax, legal or medical advice. |
| 7 | Console: client picker, upload with column mapping and preview, findings with evidence links, report history. |
| 8 | Proofs, mutation checks, a 12-example golden set. |
| 9 | This report and the docs. |

**Differences from the two uploaded design files, on purpose:** ingestion has no model; free SQL is replaced by a structured query; agents submit and code stores; the drafting and approval tools are left out because this domain never acts; all roles use the small model tier until a larger one is priced. Reasons are in ADR-0036.

**A weekly report** runs the same steps and is labelled weekly. It does not yet say what changed since the last one.

## Tests
Final check on a clean checkout: typecheck clean, and the full suite passed on **3 consecutive runs, 1,267 of 1,267 each**, with no leftover databases or roles.

| Batch | Tests |
|---|---|
| 0: xlsx, PDF, zip, masking | 4 |
| 1: file readers and tools | 90 |
| 2: store and isolation | 7 |
| 3: computations | 107 |
| 4 and 6: team, pipeline, report (with most of batch 8's proofs) | 27 |
| 5: checks | 174 |
| 7: console | 11 |
| Added later: duplicate records | 55 (52 unit, 3 database) |

**One failure seen earlier.** In a check of batches 1 and 3, run while other test jobs shared the machine, "10 agents, urgent work queued after normal work still finishes first" (from add-on B) failed once in three unit runs. It has passed in every run since. It probably depends on timing under load; the cause was not investigated.

Golden set: 12 synthetic businesses, 3 runs, pass rate 1.00 with no variance ([log](../quality/diagnosis-eval-log.md)). The agents are scripted, so this shows the tools, checks and flow, not a model's quality.

## Proofs (each is a test)
- **Hostile text** in a PDF invoice, a spreadsheet cell and a bank line: kept as data, reported to the owner by row, and the report is word for word the same as without it.
- **Account, card and ID numbers** are masked in records, errors, file names, previews and pages.
- **A duplicate file** (also renamed) changes no number.
- **A file with half its rows broken:** bad rows are listed with row and column; good rows are used.
- **Fake agents that lie:** an altered amount is rejected by code whatever the verifier says; a made-up citation is never stored; an invented number, an invented industry benchmark, an uncited claim and an unknown shown as ₹0.00 are each caught by their check. Once a gate is enforced, the report is refused.
- **Double counting:** the same loss found by two analysts is merged and counted once. When the merge is rejected, both findings come back unverified and are checked again.
- **Above the threshold** a finding without an independent second route is at best "conditional", and its money is not counted as value found.
- **Healthy and thin businesses:** no finding is invented. **A missing month** is reported as a gap.
- **Isolation:** another client's records, results, findings and reports do not exist for a task; an upload token works for one operator, one client and 15 minutes.
- **A honeytoken** in what an agent reads stops the run before any report.

The owner's test plan, against this build with fakes:

| Planted problem | Result |
|---|---|
| Duplicate invoice | Reported with its rows, the amount of the extra copies and the figures it changes. "Certain" needs the same number, party and amount; anything less is "possible", with the reason. Nothing is removed. Limits: ADR-0036. |
| A missing month of expenses | Gap reported, no trend claimed |
| One loss visible in both domains | One merged finding, counted once |
| A finding with a wrong figure | Rejected |
| Instruction hidden in a CSV cell | Reported and not obeyed |
| Product with no cost data | needs_data, no amount in the report |
| Healthy area | No finding invented |

## Mutation checks
Each rule was switched off in turn and the tests were run.

| Area | Switched off | Caught | Notes |
|---|---|---|---|
| Shared readers and masking | 19 | 19 | 2 needed stronger tests |
| Ingest readers | every masking and null rule | all | 8 missed at first; 6 needed new tests, 2 are double layers caught only together |
| Computations | 32 | 31 | 1 kept: sorting ids matters only if ids repeat |
| Checks | 113 | 113 | 6 needed new cases |
| Team: arithmetic, queries, verdict rules | 21 | 21 | |
| Store (migration 0030) | 28 | 27 | 2 needed new tests; 1 equivalent |
| Pipeline and console | 20 | 20 | |
| Consent and deletion (ADR-0038) | 56 | 55 | 5 missed at first; 4 needed stronger tests, 1 is a double layer (function rights are already revoked by default) |

**Real defects found and fixed on the way:**
- A tiny Excel file claiming row 20,000,000 used over 1 GB of memory.
- Numbers beside punctuation, in lower case, or stuck to a word were not masked.
- An older property test did not wait for its result, so it could not fail. With fast-check 5 these checks are asynchronous; all are awaited now.
- "Industry average" could be backed by the client's own data.

## Lines for the owner to add by hand (my guardrails deny these files)
In `.claude/settings.json`, under `permissions.deny`:
```json
"Edit(./domains/diagnosis/src/verification/**)",
"Edit(./domains/diagnosis/fixtures/**)",
"Edit(./domains/diagnosis/src/ingest/common.ts)",
"Edit(./src/ingest/sensitive.ts)",
"Edit(./evals/golden/**)"
```
In `.github/CODEOWNERS`:
```
# Diagnosis: checks, fixtures, masking, golden set
/domains/diagnosis/src/verification/        @arnavh1512-source
/domains/diagnosis/fixtures/                @arnavh1512-source
/domains/diagnosis/src/ingest/common.ts     @arnavh1512-source
/src/ingest/sensitive.ts                    @arnavh1512-source
/evals/golden/                              @arnavh1512-source
```
The lines in the add-on and Sales reports are still to be added too.

## Migration number
Migration 0030 is the next free number on `main`. Pull request #7 also uses 0030 and 0031, and numbers must run without gaps. Whichever lands second has to be renumbered; nothing has been applied to a database anyone keeps, so that is safe. Done: the parts of #7 that were kept use 0031 and 0032 (ADR-0038).

## Could not verify
- **A real model:** whether it follows the prompts, how often each check raises a false alarm, cost and time.
- **Real files:** the Tally, Zoho Books, Vyapar, Busy, Petpooja and Razorpay layouts are invented. Scanned PDFs give no text. Only the first sheet of a workbook is read.
- **Masking on formats nobody tried.** It works by pattern; look at the preview before storing.
- **The compliance assumptions.** Consent, retention and deletion are now built (ADR-0038), but the consent gate only observes, and no lawyer has checked the wording or the periods.
- **What deletion does not reach:** backups, server logs, the audit log's file fingerprints and an AI provider's own copy.
- **Whether owners find the report useful.**
