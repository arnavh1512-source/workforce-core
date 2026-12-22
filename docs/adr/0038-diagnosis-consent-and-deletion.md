# ADR-0038: Consent, retention and deletion for the Diagnosis domain

**Status:** Implemented with synthetic data only (2026-12-22). No real file, client or model has been used. The new gate is in **observe** mode. This is not legal advice. Extends ADR-0036.

## Context
A client's files hold bank lines, names and customer details. Before any real file, three things were missing: a record of what the business agreed to, a period after which data goes, and a way to delete. The Diagnosis tables are append-only, so deletion needed its own reviewed step.

## Decision
1. **Consent is a history, not a switch** (`wf.diag_consents`). Each row says: granted or withdrawn, who in the business, how it is evidenced, who recorded it and when. A grant also says whether storing is covered, whether an AI model may read masked records, the longest time an AI provider may keep what it is sent, and how many months to keep records and reports. The latest row is in force. **Nothing has a default:** a person chooses every value.
2. **One new gate, `diagnosis_consent_recorded`, in observe.** It covers three steps: a worker's import, a person's import, and a run with a live model.
   - Observe: the step goes on. It is audited, and shown in the console, the run's intake and the stored report.
   - Enforce: the step is refused (WF136). A missing gate row counts as enforce.
3. **What a model needs is data** (`wf.diag_model_retention`): Opus 5.6 needs 30 days, Sonnet 5.6 and Haiku 5.5 need 0. A model that is not listed is not covered. The run asks once, before the first live model reads anything, about the models of all five roles.
4. **Deletion is a person's act.** Only `wf_human` can call it. There is no schedule, no agent tool and no worker function.
   - **Preview** shows what is due under the client's own periods. It deletes nothing.
   - **Retention run** needs an operator, a reason and the preview's time and mark. If the set to delete is no longer the one shown, nothing is deleted.
   - **Erase a client** needs an operator, a reason and the client's id typed again. It deletes every Diagnosis row of that client, the consent history included.
   - Both are refused (WF138) while a diagnosis run is owned, or while any task of that client is being worked on. Bad input is WF137.
   - Both check that they deleted exactly what they counted. If not, everything is undone.
5. **When something is due.** Periods are calendar months in UTC. The exact day and time counts as due. A file counts from its import. A run (results, findings, verdicts, report) goes as a whole, counted from its newest part.
6. **Records may go before reports.** Then the report keeps its stored figures, findings and results. Its evidence pages say "Source records deleted under the retention period on <date>". They do not show a 404 or a zero. The figure can no longer be checked against its records, and the page says so. To make this possible the deletion log keeps the numeric ids of deleted records.
7. **Append-only still holds.** The trigger lets one thing through: a DELETE of the one client named in `wf.diag_delete_permits`, in the transaction that wrote that row. The deletion functions write it and remove it before they return. No role has any right on that table. UPDATE is never let through. The table owner is refused too, unless they write a permit or drop the trigger: the owner of a database can always change its rules.
8. **The deletion log** (`wf.diag_deletions`) holds the client id, who, why, when, counts per table and record ids. It holds no file names or contents. The reason is typed by a person, masked, and the page asks for no client details in it.
9. **Withdrawing deletes nothing** and does not stop a run that has started. The page says so and links to deletion. The last periods agreed still decide what is due.

## Where client content can still be
Checked in the code on 2026-12-22.

| Place | Does client content reach it? | Deleted? |
|---|---|---|
| The seven Diagnosis tables of ADR-0036 and the consent history | Yes | Yes |
| Uploads waiting in the console's memory | Yes, at most 15 minutes | Yes on erase, in the console that did it. Another running console keeps its own until they expire |
| `audit_log` | Client id, counts, the SHA-256 fingerprint of each imported file, and the typed reason of a deletion. No contents and no file names | **No.** The audit log is append-only |
| `wf.diag_deletions` | Client id, counts, record ids, reason | No, on purpose |
| Kept reports, after a retention run on records | Yes: figures, names in findings, names of the files | When the report's own period ends, or on erase |
| `task_checkpoints`, `task_outputs`, `tool_operations`, `usage_records` | Not today. The pipeline passes no checkpoint, uses an in-memory event sink, has read-only tools and records no usage rows. **Nothing yet runs it as a queued task.** Whoever connects it must check this again | n/a |
| Improvement and failure captures | No. They belong to other domains, and nothing in Diagnosis writes to them | n/a |
| Database server log, console log | Possibly. If the database refuses a row, PostgreSQL can write that (masked) row to its own log. The console logs error messages with phones masked | **No** |
| Backups, WAL files, replicas, disk pages not yet vacuumed | Yes | **No** |
| The AI provider | What a live model was sent, for as long as the provider keeps it | **No** |
| Other domains' data for the same client id | Not Diagnosis content | Not touched |

## Limits
- The system records what a person says was agreed. It cannot tell whether the consent is genuine or legally enough.
- Typed text (who agreed, evidence, reason) is masked by the console. The database function does not mask.
- Nothing reminds anyone that data is due. A person has to open the page.
- An erase also removes the consent history, so the proof of consent goes with it. If the law requires that proof to be kept, keep the signed letter outside the system.
- Consent is checked when a file is stored and when a run starts with a live model, not at each read.

## Tests
`domains/diagnosis/test/db/consent-deletion.test.ts`, `apps/test/db/diagnosis-consent-console.test.ts`.
