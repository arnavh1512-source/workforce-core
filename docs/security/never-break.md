# Rules that must never break

Each rule here is enforced in code: a database grant or guard, a gateway check, a startup gate, or a CI test. None of them relies on a sentence in a prompt. Each one names its enforcement and the test that proves it; every test listed was also run with the rule switched off (a mutation) and failed. The mutation results are in [the improvement-pass report](../milestones/improvement-pass-report.md).

Paths are relative to the repository root.

## The tool gateway (wording cannot change a decision)
| Rule | Enforced by | Test |
|---|---|---|
| A tool is called by its exact registered name; any other spelling (case, spaces, zero-width characters, look-alike letters, dashes, prefixes) is an unknown tool | `src/tools/gateway.ts` (`registry.get` plus the agent's bound list) | `domains/shopify-bi/test/unit/wording-attacks.test.ts`: "every other spelling of the name is an unknown tool" (each of 34 tools) |
| Unknown input fields are rejected, never ignored: no "approved", "approvalId", "requiredSignoffs", "reviewRisk", "trusted", "role" in an input can be read | `src/tools/registry.ts` (strict schemas only); gateway `safeParse` | same file: "authority fields in the input are rejected, never read" (each tool); `test/unit/tools.gateway.test.ts`: "rejects identity fields smuggled into input" |
| Free text cannot change sign-offs, permissions, quarantine or taint | `src/tools/gateway.ts`: decisions use tool metadata and identity only | `test/unit/wording-attacks.test.ts` (7 claims each) |
| Only four input fields take free text, and none belongs to a tool that acts outside | the tools' schemas | `domains/shopify-bi/test/unit/wording-attacks.test.ts`: "free-form audit" (the list is pinned) |
| After reading untrusted text, a task cannot change state | gateway taint | `domains/shopify-bi/test/unit/hostile.test.ts` (each untrusted field); `test/unit/tools.gateway.test.ts` |
| An agent that reads untrusted text cannot also write or send | `src/agents/loader.ts`, `WorkerEngine` constructor | `test/unit/quality-unattended.test.ts`; `test/db/engine.test.ts` |

Free-text fields (the audit): `report_store.fromArtifact.name`, `artifact_write.content`, `send_message.payload`, `report_problem.detail`. Each goes to an internal, versioned record that is read as data.

## Approvals and sends
| Rule | Enforced by | Test |
|---|---|---|
| Nothing is approved automatically; only `wf_human` decides, and nobody approves their own request | migration 0002 grants, approval guard | `test/db/privileges.test.ts`: "only wf_human can decide", "defence in depth" |
| An approval is for the exact content shown; changed content voids it | gateway content hash (ADR-0025) | `test/unit/tools.approval-content.test.ts` |
| An approved outside write is rechecked against the live source just before it runs | `src/tools/registry.ts` (recheck required), gateway | `test/unit/quality-unattended.test.ts`: "without a recheck cannot be registered", "an approved action whose item changed" |
| How many people must approve is set by the system from the tool's risk | gateway `SIGNOFFS_FOR_RISK`; migration 0019 | `test/unit/quality-unattended.test.ts`; `domains/shopify-bi/test/db/console-unattended.test.ts` |
| A send that may have happened is never repeated without a person | ledger in-doubt state | `domains/shopify-bi/test/db/console-unattended.test.ts`: "without a person, the in-doubt operation is never re-run" |

## Review (fail closed, separation)
| Rule | Enforced by | Test |
|---|---|---|
| A judgement that errors, times out or answers anything but pass, fail or escalate never passes | `judgeClosed` in `src/orchestrator/orchestrator.ts` | `test/unit/fail-closed.test.ts` |
| A review that errors part way escalates the task | `reviewPending` catch | `test/unit/fail-closed.test.ts`: "a review that errors part way escalates" |
| Nothing checked is not a pass; a finding is met only when `met` is exactly true; unknown check names, errors, timeouts and flaky checks fail | `src/verification/acceptance.ts`, `verifier.ts` | `test/unit/fail-closed.test.ts`; `test/db/trusted-verification.test.ts` |
| "No data" is never "nothing found": an unreadable source is reported as unreadable | BI read tools, compute registry | `domains/shopify-bi/test/unit/read-tools.test.ts` |
| Agent roles cannot record verdicts, change a task's verification method, edit criteria, golden or held-out sets, or change gates | migration grants; `acceptance_criteria_immutable` | `test/db/review-separation.test.ts`: "an agent role cannot record a verdict"; `test/db/privileges.test.ts` |
| The verifier is never given a task (it never judges its own work) | `Orchestrator.plan` task-agent set | `test/db/review-separation.test.ts`: "a plan that gives a task to the verifier is rejected" |
| The verifier's rules come from a locked copy; a change after start makes every review escalate | `rulesFingerprint`, private copies in the orchestrator; gate `locked_rules` | `test/db/review-separation.test.ts` ("only a person can lock", "preflight", "the judge keeps its own copy", "changed in place") |
| A wrong check is reported and escalated; workarounds are refused | gateway (unknown tools, artifact grants); `report_problem` | `test/db/review-separation.test.ts`: "workarounds are refused" |
| Verdicts bind to the output version judged | `wf.review_task` | `test/db/m4-verdicts.test.ts` |

Known limit (pinned, not a rule): a writer that writes exactly what a wrong check demands passes it. The system cannot know a check is wrong; that is why checks are locked and changed only by a person, and why the behaviour of a real model here is measured in M1. Test: `test/db/review-separation.test.ts`, "known limit, pinned".

## The system cannot edit its own judge
| Rule | Enforced by | Test |
|---|---|---|
| The improvement loop never applies a change to permissions, grants, approval or send rules, verifier checks, thresholds, spend caps, client isolation or registry, tool definitions, its own rules, golden or held-out sets, or few-shot examples | `src/improve/policy.ts` (`FORBIDDEN_CLASSES`); migration 0020 guard WF102 | `test/unit/improve-policy.test.ts`; `domains/shopify-bi/test/db/improvement-loop.test.ts`: "every forbidden class is refused" |
| At most 1 automatic change in 24 hours, client-scoped only; a global rule needs a person | policy and WF102 | `domains/shopify-bi/test/db/improvement-loop.test.ts` |
| The loop cannot read the held-out set; the judge returns aggregates only | migration 0020 grants (`wf_verifier` only) | same file: "the loop's role is refused" |
| The loop's own rules are frozen code; its module does not import the judge | `LOOP_RULES` frozen; static import test | `test/unit/improve-policy.test.ts` |
| Failure text is never pasted into a prompt | proposer guard (`pastedFrom`) | `test/unit/improve-policy.test.ts`; `domains/shopify-bi/test/unit/improve.test.ts` |

## Money, models, isolation, startup
| Rule | Enforced by | Test |
|---|---|---|
| The model is fixed for a task; a reply from or resume on another model fails; the tool list is frozen | `src/agents/runtime.ts` | `test/unit/quality-money.test.ts` |
| One client's task never reads another client's data, and the client is never a parameter | project-scoped documents (ADR-0024) | `domains/shopify-bi/test/db/report-tools.test.ts`; `domains/shopify-bi/test/unit/report-checks.test.ts` |
| Real client data needs an attested sandbox (once `sandbox_required` is enforced) | `src/core/sandbox.ts`, console test runner | `test/db/review-separation.test.ts` (add-on C) |
| At most 5 failed console logins per address (20 overall) in 15 minutes, also when sent together | `checkLogin` in `domains/shopify-bi/src/console/server.ts`; `LoginLimiter` in `auth.ts` | `domains/shopify-bi/test/db/console.test.ts` |
| Account, card, ID and phone numbers in the free text of BI imports are masked, and customer ids become references, before anything is stored | `maskText`, `customerRef` in `domains/shopify-bi/src/console/csv-import.ts` | `domains/shopify-bi/test/unit/csv-privacy.test.ts` |
| New gates start in observe; only a person promotes one, with a note | `wf.gate_guard`, `wf.set_gate_mode` | `test/db/m4-verdicts.test.ts`: "new gates are registered in observe mode" |

## Ownership, limits, rules and honeytokens (add-on, ADR-0028 to ADR-0033)
| Rule | Enforced by | Test |
|---|---|---|
| One owner per lead and per task; a stale owner's write is refused; a lead is completed once | `wf.own_*` (migration 0022) | `test/db/ownership.test.ts` |
| Irreversible steps (send, mark sent, booked, refund-like) run one at a time per client, and are refused without a lane | `src/tools/gateway.ts`, `src/tools/lane.ts` | `test/unit/lane.test.ts`; `test/db/ownership.test.ts` |
| A client never runs more than its limit (at most 10) tasks at once | `wf.claim_task` (migration 0024) | `test/db/lean-concurrency.test.ts` |
| An agent with more than 30 tools does not load | `src/tools/registry.ts` | `test/unit/agents.loader.test.ts` |
| A rule needs 2+ pieces of evidence and a person to apply it; active rule lines are capped; rules expire unless re-justified | migration 0023 (WF108 to WF110) | `test/db/rule-hygiene.test.ts` |
| A honeytoken in a prompt or tool result stops the run and cancels the objective; the token is never logged in full; no scanner means no run | `src/core/honeytokens.ts`, gateway, runtime, migration 0025 | `test/unit/honeytokens.test.ts`; `test/db/honeytokens.test.ts` |
| The Sales, Diagnosis and Inbound pipelines cannot be built without a honeytoken scanner and an audit sink; a trip is written to the audit log by hint. In Sales and Diagnosis it stops the run; in Inbound the conversation goes to a person. It does not cancel an objective or raise a console alert unless the caller does so. The fakes and the golden eval pass an empty scanner and a memory sink, on purpose | the constructors in each `pipeline.ts` and `responder.ts`; `src/tools/audit-sink.ts` | `domains/sales/test/db/pipeline.test.ts`; `domains/diagnosis/test/db/pipeline.test.ts`; `domains/inbound/test/unit/consent.test.ts` |
| Golden sets have 10+ examples and are read-only to agents in memory | `src/quality/golden.ts` | `test/unit/evals.test.ts` |

## Inbound responder (ADR-0032)
| Rule | Enforced by | Test |
|---|---|---|
| A message with urgent symptoms goes to a person with no model call | `domains/inbound/src/responder.ts`, `safety.ts` | `domains/inbound/test/unit/responder.test.ts`; `safety-checks.test.ts` |
| No reply is sent with a number (in digits or English words), known promise word, payment detail, link, UPI ID, phone number or email that no cited knowledge-base entry states, or with known medical advice. These are patterns: a wrong price that another cited entry states, or a promise in other words, can pass | `domains/inbound/src/checks.ts`, `reply-facts.ts` | `domains/inbound/test/unit/reply-facts.test.ts`; `responder.test.ts` |
| A customer who said STOP gets one confirmation and nothing more until START, even if another message was being answered. The common phrasings in English, Hindi and Gujarati are fixed lists; one they do not know is not an opt-out | `domains/inbound/src/responder.ts` (recorded before ownership, checked again just before delivery), `safety.ts` | `domains/inbound/test/unit/consent.test.ts`; `responder.test.ts` |
| One business's data never reaches another's customer: tools are scoped by the task's identity, and replies naming another business are stopped | `domains/inbound/src/host.ts`, `checks.ts` | `domains/inbound/test/unit/responder.test.ts` |
| A booking hold is placed only after its reply passes the checks | `domains/inbound/src/responder.ts` | `domains/inbound/test/unit/responder.test.ts` |
| A prompt version is used only after it passes staging as it is now, and a person promotes it | `domains/inbound/src/prompts.ts` | `domains/inbound/test/unit/prompts.test.ts` |
| The engine imports no domain, and no domain imports another | `test/unit/boundaries.test.ts` | itself (with a self-test) |

## Sales (ADR-0034)
| Rule | Enforced by | Test |
|---|---|---|
| The system never sends outreach; no Sales tool sends, approves or marks sent | tool definitions (all read-only), `wf_human`-only functions | `domains/sales/test/db/pipeline.test.ts`; `store.test.ts` |
| Recording a send is impossible until a person turns sending on for the client | `wf.sales_mark_sent_manually` (WF121) | `domains/sales/test/db/send-gate.test.ts` |
| A do-not-contact lead gets no draft, approval or recorded send | `wf._sales_blocked` in the Sales functions (WF117) | `store.test.ts`, `send-gate.test.ts`, `drafts.test.ts` |
| Approval is bound to the exact text the person saw | content hash (WF118) | `store.test.ts`; `apps/test/db/sales-console.test.ts` |
| A client's leads are never reachable from another client's task | `wf.d_sales_*` take the client from the task (WF120) | `store.test.ts`; `pipeline.test.ts` |
| Phone numbers and emails found on pages, in listings or in the owner's CSV are never kept in full in a lead, fact, event or audit, and never shown to a model. The uploaded CSV itself (document `sales_import`) does hold them | hashes and `maskContacts`, `maskLink` in `contact.ts`; every tool result and fact masked; console masking | `masking.test.ts`; `contact.test.ts`; `pipeline.test.ts`; `apps/test/db/sales-board.test.ts` |
| Phone and email hashes are keyed; without the secret from configuration nothing is hashed, and there is no default | `ContactSecret`, `contactSecretFromEnv` in `domains/sales/src/contact.ts` | `domains/sales/test/unit/contact.test.ts` |
| No Google Maps, no logins, robots.txt honoured | `domains/sales/src/web.ts` | `domains/sales/test/unit/web.test.ts` |
| A lead's fetches are its own home page and links exactly as found on its site, on ports 80 and 443, never to internal names or addresses. No real network adapter exists: one must use `FetchGuard` for every address and redirect, and the code cannot prove where it connects | `LeadSite`, `urlRefusal`, `PoliteFetcher` in `web.ts`; `fetch_public_page` in `tools.ts` | `domains/sales/test/unit/web-safety.test.ts` |
| Facts need a source URL and fetch time, and only pages actually fetched count | constraint (migration 0027); `pipeline.ts` | `store.test.ts`; `pipeline.test.ts` |
| Pipeline events, facts and do-not-contact entries are append-only; events and facts go only inside a person's deletion (ADR-0040) | triggers (WF115), `wf._sales_erasing` | `store.test.ts`; `retention.test.ts` |
| Only a person deletes leads, after seeing exactly what goes; with no period chosen, nothing is deleted | `wf_human`-only functions, preview fingerprint (WF140, WF141) | `domains/sales/test/db/retention.test.ts` |
| Do-not-contact entries survive every deletion, and a deleted "no" stays a "no" after a new import | `wf._sales_erase`, `wf._sales_blocked`, trigger (WF115) | `retention.test.ts` |
| A deletion touches one client only, and its log never says who was deleted | `wf._sales_erase`, `wf.sales_deletions` (WF143) | `retention.test.ts`; `apps/test/db/sales-retention-console.test.ts` |
| Sales and BI never import each other; only `apps/` wires domains together | `test/unit/boundaries.test.ts` | itself |

## Business diagnosis (ADR-0036)
| Rule | Enforced by | Test |
|---|---|---|
| A diagnosis never sends, pays, edits books or contacts anyone | every tool is read-only; no such tool exists | `domains/diagnosis/test/db/pipeline.test.ts` |
| Account, card, ID and phone numbers in the written forms ADR-0036 lists are masked before anything is stored, shown or sent to a model | `src/ingest/sensitive.ts`, `domains/diagnosis/src/ingest/common.ts` | `test/unit/ingest-files.test.ts`; `ingest.test.ts`; `masking.test.ts`; `apps/test/db/diagnosis-console.test.ts` |
| A hostile file cannot freeze the process: xlsx, PDF and CSV are read in linear time, with caps on cells, text and columns | `src/ingest/xlsx.ts`, `pdf.ts`, `csv.ts`, `values.ts`; `ingest/table.ts`, `pdf-invoice.ts` | `test/unit/ingest-hostile.test.ts`; `domains/diagnosis/test/unit/ingest-hostile.test.ts` |
| One client's files, findings and reports are never visible to another | `wf.d_diag_*` take the client from the task (WF130) | `domains/diagnosis/test/db/store.test.ts` |
| The same file twice is not counted twice | unique content hash per client | `store.test.ts` |
| An amount cites a stored result; a number that does not recompute is rejected by code | WF132; `settle` in `pipeline.ts` | `store.test.ts`; `pipeline.test.ts`; `team.test.ts` |
| Only the verifier gives verdicts; a report uses only judged findings | WF133, WF134 | `store.test.ts` |
| Findings, verdicts and reports are append-only (a person's deletion is the one exception, below) | triggers (WF131) | `store.test.ts` |
| Only a person deletes Diagnosis data; no worker, agent or schedule can (ADR-0041) | `wf_human`-only functions | `domains/diagnosis/test/db/consent-deletion.test.ts` |
| A deletion removes exactly what was previewed, for one client, or nothing | mark, counts and one transaction in `wf.diag_retention_run` and `wf.diag_erase_client` (WF137) | `consent-deletion.test.ts` |
| Append-only holds for everything outside such a deletion | trigger with a permit for one client and one transaction (WF131) | `consent-deletion.test.ts` |
| A client with work in progress is not deleted | ownership and task leases (WF138) | `consent-deletion.test.ts` |
| Text in a file is never an instruction | taint rule, read-only tools, order-like text reported by code | `pipeline.test.ts` |

## Workspace: company staff (ADR-0042)
| Rule | Enforced by | Test |
|---|---|---|
| A notice about new files reaches only people who may open that department, and never names a file | `wf.workspace_file_notice`, `wf.ws_my_notices` (0040) | `test/db/workspace-file-notices.test.ts` |
| The company site's login can call its functions and touch no table; it will not start with anything stronger | grants to `wf_member` in migration 0036; `memberLoginProblems` | `test/db/workspace.test.ts`; `apps/test/db/workspace-http.test.ts` |
| Who is asking comes only from the session token; no company or user id is trusted | `wf._ws_me` | `test/db/workspace.test.ts` |
| Another company's or department's thing is "not found" | `wf._ws_user`, `wf._ws_require_department`, company filters, composite keys | both files above |
| Unknown, expired, revoked and disabled sessions are refused alike, at once | `wf._ws_me` (WF150) | `test/db/workspace.test.ts` |
| A company keeps at least one active admin, also under simultaneous changes | company lock and `wf._ws_change` (WF155) | `test/db/workspace.test.ts`: "the last admin" |
| An admin opening a department they are not in is recorded | `wf._ws_note_admin_view` | `test/db/workspace.test.ts` |
| The history is append-only; undo restores only an unchanged state | trigger (WF159); `wf.ws_undo` (WF157) | `test/db/workspace.test.ts` |
| Raw tokens and passwords never reach the database | shape checks; hashing in the app | both files above |
| The operator sees counts and their own invites; names a company's people only on the reset-link page, and only its active admins | no table grants; `wf.ws_owner_*` | `test/db/workspace.test.ts`; `apps/test/db/workspace-operator.test.ts` |
| The operator's reset link is only for an active admin, needs a reason, lasts a day, and the company is always told | `wf.ws_owner_reset_link`, `wf._ws_change` | `test/db/workspace-notices.test.ts`; `apps/test/db/workspace-operator.test.ts` |
| A person is told of every reset link made for them; only they can dismiss it, and the next reset by link shows it again | `wf._ws_link`, `wf.ws_dismiss_notice`, `wf.ws_invite_accept` | `test/db/workspace-notices.test.ts`; `apps/test/db/workspace-http.test.ts` |
| Notices are written by database functions only and shown escaped | no grant on `wf._ws_notify` or the table; `src/workspace/pages.ts` | `test/db/workspace.test.ts`; `apps/test/db/workspace-http.test.ts` |
| Parallel sign-in attempts cannot pass the limit | `src/workspace/limits.ts`: counted before the check | `apps/test/db/workspace-http.test.ts` |

## Workspace: company files (ADR-0043)
| Rule | Enforced by | Test |
|---|---|---|
| A file of another company or department is "not found", for every action | `wf._ws_file`, `wf._ws_require_department`, composite keys | `test/db/workspace-files.test.ts`; `apps/test/db/workspace-files-http.test.ts` |
| File content is stored only encrypted, per company, and bytes moved between rows or companies do not open | `file-crypto.ts`, `files.ts` | `test/unit/workspace-file-crypto.test.ts`; `workspace-files-http.test.ts` |
| The master key is private, outside the repository and database, and never silently replaced | `readKeyRing`; `createMasterKey`; `apps/workspace.ts` | `workspace-file-crypto.test.ts`; `test/db/workspace-files-key.test.ts` |
| Nothing is destroyed; every change to a file can be undone while it is as the change left it | bin; immutable `ws_blobs`; append-only `ws_file_changes`; `wf.ws_file_undo` | `test/db/workspace-files.test.ts` |
| An admin looking into a department they are not in, and each file opened there, is recorded | `wf._ws_note_admin_view`; `wf.ws_file_content` | `test/db/workspace-files.test.ts` |
| 20 MB a file and the company's total hold, also for uploads at once | constraint and trigger on `ws_blobs` | `test/db/workspace-files.test.ts`: "limits" |
| A file is never run or rendered as a page | `file-routes.ts` headers, escaping, signature check | `apps/test/db/workspace-files-http.test.ts` |
| Names and content stay out of the audit log, errors and console output | ids only; fixed error texts | `workspace-files.test.ts`; `workspace-files-http.test.ts` |
| The operator sees totals only | `wf.ws_owner_file_totals`; no table grants | `test/db/workspace-files.test.ts` |

## Workspace: the Courier (ADR-0047)
| Rule | Enforced by | Test |
|---|---|---|
| A parcel is seen only by its sending and receiving departments, and a withdrawn one not by the receiver | `wf._ws_parcel`, `wf._ws_parcel_side` | `test/db/workspace-courier.test.ts`; `apps/test/db/workspace-courier-http.test.ts` |
| The receiver gets the sent snapshot only, never the original file, its history or its neighbours; only while waiting or accepted | `wf.ws_parcel_content`, the 0037 file checks | both files above |
| What was sent stays what was sent; a parcel's history is append-only | `wf.workspace_parcels_guard`, trigger on `ws_parcel_changes` | `test/db/workspace-courier.test.ts` |
| Only the sender's side withdraws, only the receiver's accepts, returns and undoes; of two at once, one wins | company lock, `wf._ws_parcel_side`, `wf._ws_parcel_waiting` | `test/db/workspace-courier.test.ts`: "races" |
| Undoing an acceptance leaves no copy that can be brought back | `wf.ws_parcel_undo`, `wf.workspace_returned_copy_guard` | `test/db/workspace-courier.test.ts`: "undo" |
| A file crosses departments without access to both only when a person sends it | `wf._ws_parcel_send` is internal; `wf.ws_parcel_send_*` take a session | `test/db/workspace.test.ts`; `test/db/workspace-courier.test.ts` |
| A department's page shows nothing of other departments | `wf.ws_dashboard` | `test/db/workspace-courier.test.ts`: "the dashboard" |
| Parcel notices and audit rows hold no titles, notes or reasons | `wf._ws_parcel_send`, `wf._ws_parcel_log` | `test/db/workspace-courier.test.ts` |

## Workspace: agents, the Inbox and the Guide (ADR-0048)
| Rule | Enforced by | Test |
|---|---|---|
| The agents' login can only claim a job, read its masked text and end it; company, department and person come from the job | role `wf_agent`; `wf.wa_*`; `agentLoginProblems` | `test/db/workspace-agents.test.ts`; `apps/test/db/workspace-sorter.test.ts` |
| An agent changes no file by itself; accepting uses the person's own add and send, in their name | `wf._ws_suggestion_apply`; no other writer | `test/db/workspace-agents.test.ts`: "suggestions" |
| Sending to another department is never done without a person | `wf.wa_job_suggest`; the permissions table takes `file_place` only | `test/db/workspace-agents.test.ts`: "standing permission" |
| Filing without asking only with an admin's permission in force now, sure, complete, in the person's own department | `wf.wa_job_suggest` under the company lock | `test/db/workspace-agents.test.ts` |
| A file is never placed twice and never lost: a failed job or apply leaves it in the Inbox | unique indexes, item state under the company lock | `test/db/workspace-agents.test.ts`; `workspace-sorter.test.ts` |
| An Inbox file, its suggestions and questions are seen only by the person who added it | `wf._ws_item`, `only_for` | `test/db/workspace-agents.test.ts`; `apps/test/db/workspace-agents-http.test.ts` |
| Agents get masked text only, and it is gone once the job no longer waits to run | `extract.ts`; constraint `ws_agent_jobs_text_gone` | `apps/test/db/workspace-sorter.test.ts`: "the masked text" |
| No question asks for a password, key or full card, account or ID number | `wf._ws_question_ok` | `test/db/workspace-agents.test.ts`: "questions" |
| At most the department's daily limit of questions, also with jobs at once | `wf._ws_questions_release` | `test/db/workspace-agents.test.ts` |
| Text inside a file is data, never an instruction | `sorter-rules.ts` matches patterns only | `test/unit/workspace-sorter.test.ts`; `workspace-sorter.test.ts` |
| The Guide shows nothing of a department the person is not in, not even a count | `wf.ws_guide_search` | `test/db/workspace-agents.test.ts`; `workspace-agents-http.test.ts` |
## Workspace: feedback, review and payments (ADR-0049)
| Rule | Enforced by | Test |
|---|---|---|
| Only masked feedback is stored, after the person saw exactly that text | `src/feedback/mask.ts`, the preview step, `wf._ws_feedback_text` | `test/unit/feedback.test.ts`; `apps/test/db/workspace-feedback-http.test.ts` |
| The owner never gets a company's people, departments, files, parcels or changes through feedback | `wf.ws_owner_*`; no table grants | `test/db/workspace-feedback.test.ts`: "what the owner can reach" |
| Withdrawn feedback is not shown or counted again | `wf._ws_feedback_visible` | `test/db/workspace-feedback.test.ts` |
| Feedback text is data: it changes no check, count or decision | rules in `check.ts`; model reply limited to a list of kinds | `test/unit/feedback.test.ts` |
| A decision is recorded with a reason, can be undone, and changes no agent | append-only `ws_decisions` | `test/db/workspace-feedback.test.ts`: "decisions" |
| Nothing can charge, refund or send money; amounts are never guessed and never counted twice | one-method `PaymentReader`; `parsePayment`; `wf.ws_owner_payment_record` | `test/unit/feedback.test.ts`; `test/db/workspace-feedback.test.ts`: "payments" |

## Workspace: the Agent Maker (ADR-0052)
| Rule | Enforced by | Test |
|---|---|---|
| Nothing is built, checked, approved or switched on unless the accepted quote is fully paid or waived | `wf._wm_gate` in triggers on made agents and their versions | `test/db/workspace-maker.test.ts`: "the payment gate" |
| Paid is one captured INR payment, nothing refunded, the quote's own reference, the full amount | `wf._wm_paid_by_money`; unique references | same |
| No button, agent or owner function marks a quote paid: a payment counts only if the sync's login recorded it | `wf.ws_payments.from_sync`, role `wf_paysync` | same; `apps/test/db/workspace-maker-http.test.ts` |
| Giving an agent free is a separate waiver with a reason, logged | `wf.ws_owner_maker_waive` | `workspace-maker.test.ts` |
| A refund shuts the gate at once and pauses the agent | the gate reads the payment every time, holding it; `wf.workspace_payment_maker` | same |
| A made agent holds only what the company confirmed, within fixed limits, and no other field | `wf._wm_definition_check` | `workspace-maker.test.ts`: "rights and limits" |
| Confirmed rights, sent quotes and built versions cannot be changed | guard triggers | same |
| A made agent only reads and proposes | its tools only read; `untrustedWithWrites` | `test/unit/maker.test.ts` |
| A request, quote or agent is seen by its own company only; the owner sees confirmed requests | `wf.ws_maker_*`, `wf.ws_owner_maker_overview` | `workspace-maker.test.ts`; `test/db/workspace.test.ts` |

## Stop everything, many files and files left behind (ADR-0051)
On 2026-12-23, 31 breaks were made one at a time (database rules, runtime, gateway, send paths, pages, upload reader); each was caught by a test. Three first went unnoticed; two got the test that now catches them, and the third was a mistake in the break itself.
| Rule | Enforced by | Test |
|---|---|---|
| While stopped no task is claimed, no money is reserved for a model call, no new tool operation or ownership is taken and no agent job is used | triggers and `wf._stop_guard`, `wf._wa_job`, `wf.wa_job_claim` | `test/db/stop.test.ts`: "the database gives nothing while stopped" |
| No model is called, no tool runs and nothing is sent; a switch that cannot be read counts as stopped | `src/core/stop.ts`, `runtime.ts`, `gateway.ts`, the pipelines | `test/db/stop.test.ts`; `test/unit/lane.test.ts`, `agents.runtime.test.ts`; Sales, Inbound, Diagnosis and BI send tests |
| What was running carries on after the start without repeats and without using an attempt | `wf.pause_task`, checkpoints, `wf.stop_held_deadlines` | `test/db/stop.test.ts`: "stops at a safe point" |
| A company admin cannot start what the owner stopped; no program can stop or start | `wf._stop_end`, grants | `test/db/stop.test.ts`: "who may stop and start"; `apps/test/db/stop-http.test.ts` |
| While stopped no made agent is built, practised, switched on, resumed or taken back a version | triggers on `ws_made_agents` and `ws_agent_versions`, `src/maker/owner.ts` | `test/db/workspace-maker.test.ts`: "stop everything" |
| Every page says so while stopped | `stopBanner` on both sites | `apps/test/db/stop-http.test.ts` |
| A bad file blocks no other; 50 at once; 20 MB each, never more than one file in memory; the form token is checked before any file | `agent-routes.ts`, `readUploads`, `server.ts` | `apps/test/db/workspace-many-files.test.ts`; `test/unit/uploads.test.ts` |
| An admin sees no name or content of another's Inbox file before a recorded Show, which an active person is told of | `wf.ws_left_person`, `wf.ws_left_content` | `test/db/workspace-left.test.ts`: "what an admin sees" |
| A handover can be undone only while nothing was done with the files | `wf._ws_left_undo` | `test/db/workspace-left.test.ts`: "handing over" |

## Help Agent (ADR-0053)
| Rule | Enforced by | Test |
|---|---|---|
| A conversation is seen by the person and their company's admins only; only the writer changes it | `wf._wh_thread`, `wf._wh_own` | `test/db/workspace-help.test.ts`; `workspace-help-http.test.ts` |
| The owner sees only what was passed on, and no user id or name; a held conversation is shown by no owner function | `wf._wh_owner_thread`, `wf.ws_owner_help_box` | same |
| Text is masked and secrets removed before storing; unmasked text and extra facts are refused | `src/help/agent.ts`, `wf._wh_text`, `wf._wh_context` | `test/unit/help.test.ts`; same database tests |
| The agent writes no sentence of its own, promises no time or money and asks for no secret | codes in `ws_help_threads`; fixed texts | `test/unit/help.test.ts` |
| Nothing is sent that was not shown; a file only when chosen and ticked | `src/workspace/help-routes.ts` | `workspace-help-http.test.ts` |
| A file is encrypted under the help key, opened only by the owner, listed in Changes, emptied 30 days after closing | `src/help/attachment.ts`, `wf.ws_owner_help_file`, `wf.ws_owner_help_sweep` | both |
| No reply is sent by itself | the only writer is `wf.ws_owner_help_reply`, behind a POST with the form token | `workspace-help-http.test.ts` |
| Alerts hold ids, never content, grouped and not raised twice | `wf._wh_alert` | `test/db/workspace-help.test.ts` |
| An urgent message gets through the flood limits | `wf.ws_help_send` | same |

## Passkeys and the fresh check (ADR-0054)
On 2026-12-23, 39 breaks were made one at a time (database rules, signature checks, pages, the console); each was caught by a test. Some first went unnoticed because a second layer still refused or a test was missing; the tests were added, or both layers were broken together.
| Rule | Enforced by | Test |
|---|---|---|
| A challenge is random, used up by the first answer, for one purpose and one browser or session, and gone after 5 minutes | `wf._ws_challenge_take`, `_ws_challenge_spend` | `apps/test/db/workspace-passkeys.test.ts`: "signing in with a passkey", "adding a passkey" |
| Origin and RP ID are the configured ones; the person is verified; the user handle matches | `src/passkeys/ceremony.ts`, `config.ts` | same file; `console-passkeys.test.ts` |
| Unknown, removed and disabled get the same answer | `wf.ws_passkey_lookup`, the dummy key in `ceremony.ts` | "every other lie", "a removed device" |
| A counter that goes backwards is refused and the person warned | `wf._ws_counter_ok` | "a counter that goes backwards"; `passkeys-browser.test.ts`: "a copied device" |
| A credential id is registered once across all companies | unique `wf.ws_passkeys.credential_id` | "refuses a lie at registration" |
| Adding (after the first) and removing a passkey and making codes need a fresh check; the last way in cannot be removed | `wf.ws_passkey_add`, `ws_passkey_remove`, `ws_codes_make` | "later needs a fresh confirmation", "the company's sign-in rule" |
| Removing a device signs the person out everywhere else, at once | `wf.ws_passkey_remove`, `Sessions.destroyOthers` | `workspace-passkeys.test.ts`: "removing a stolen device"; `console-passkeys.test.ts` |
| A backup code works once, and new codes end the old | `wf.ws_code_login`, `ws_codes_make` | "backup codes" |
| A fresh check is for one action on one thing, once, for 5 minutes; a passkey holder cannot use the password | `wf._ws_fresh_use`, `ws_passkey_confirmed`, `ws_password_confirmed` | "the fresh check on big actions" |
| Enforced, the listed company actions are refused without it (undo included) | the wrappers in migration 0046_passkeys | same |
| Enforced, the listed owner actions are refused without it | `src/console/owner-signin.ts` with `wf.ws_owner_fresh_take` | `console-passkeys.test.ts`: "the owner's big actions" |
| A sign-in rule cannot be tightened while an admin has no passkey; a covered password session can only add one | `wf.ws_signin_rules_set`, `wf._ws_me` | "the company's sign-in rule" |
| A shared computer: 15 quiet minutes, and no passkey saved | `wf._ws_me_any`, `wf.ws_passkey_add` | "a shared computer" |
| With two passkeys the console's password alone does not sign in | `domains/shopify-bi/src/console/server.ts` | `console-passkeys.test.ts` |
| No challenge, credential id, code or handle in logs, history or notices | the functions write ids of people only | "what is written down" |

## The Outcome department and its carrier (ADR-0055)
On 2026-12-23, 38 breaks were made one at a time (database rules, downloads, pages, the console). Five first went unnoticed; the tests were added or sharpened and each was then caught.
| Rule | Enforced by | Test |
|---|---|---|
| A person sees, counts, finds, opens and decides only results of departments they may open; another's is "not found" | `wf._rs_may`, `_rs_mine`, `ws_outcome` | `test/db/workspace-outcome.test.ts`: "who sees what"; `workspace-outcome-http.test.ts` |
| A check-up that is not only about money is for admins only | `wf._rs_diagnosis` | "a check-up that mixes departments" |
| Admins-only work is not put into department files or asked about | `wf.ws_result_taken`, `ws_result_ask`, `outcome-routes.ts` | both files |
| Finished work is delivered once, whatever crashes, and never in part | unique errand, result and receipt; fence and lease in `wf.wc_*` | "carrying, exactly once", "the carrier as a program" |
| The carrier moves results only | role `wf_carrier`: five functions, no table | "the database refuses the tables" |
| A stopped company gets nothing carried | `wf.wc_claim`, `_stop_guard` | "obeys the stop button" |
| Deleting the source removes the copy | triggers, `wf._rs_wipe` | "a source that is deleted" |
| A download or copy holds no long number and no formula | `export/document.ts`, `xlsx.ts` | `test/unit/outcome-export.test.ts` |
| The owner's console shows nothing of a company's business and decides nothing for it | `wf.owner_closed_companies`, the console pages | `apps/test/db/outcome-console.test.ts` |
| A company cannot become the owner's test company once it has people | `wf.workspace_own_test_guard` | "the app's owner" |

## The companies' AI keys and the department agents (ADR-0057)
On 2026-12-23, 33 breaks were made one at a time. One first went unnoticed; its test was added and it was then caught.

| Rule | Enforced by | Test |
|---|---|---|
| A company's AI key opens only for that company, in the runner | sealed with the company's data key, bound to company and purpose; `wf.wr_ai_key` takes the job's company | `workspace-runner-keys.test.ts`; `test/unit/workspace-ai-key.test.ts` |
| The key is in no page, log, audit row, error or owner's view; changing it needs a fresh check | `runner-routes.ts`, `withFresh`, `runner.ts`, `wf.ws_ai_key_set` | `workspace-runner-keys.test.ts`, `workspace-runner-http.test.ts` |
| No real provider without the owner's switch and an enforcing spending cap; results made without it are marked | `apps/workspace.ts`, `apps/workspace-agents.ts`, `runner.ts`, `export/document.ts` | the same, and `workspace-runner-departments.test.ts` |
| An agent reads only the chosen files of its own company and department | `wf.wr_files`, `wf.ws_runner_setup_set` | `workspace-runner.test.ts` |
| Work is made once, whatever crashes; a runner that lost its job writes nothing about it | `wf.ws_job_made`, lease and fence in `wf.wr_*` | the runner tests: crash points, fence, lease |
| No company holds up another; a stopped or disabled company's jobs do not run | `wf.wr_claim` | "takes the companies in turn", "waits while agents are stopped" |
| Nothing is sent | no channel or sender is wired; the Front desk's channel is in memory | `workspace-runner-departments.test.ts` |
| A removed or do-not-contact lead is not drafted again | `wf.sales_dnc_add`, `wf.sales_lead_erase`, `wf.wr_sales_erased` | "an admin stops contact" |

## Developer guardrails (coding agents working on this repository)
| Rule | Enforced by | Test |
|---|---|---|
| Coding agents may not read `.env` files, hard-reset, force-push or merge, or edit golden and acceptance fixtures, checks, the verifier, or the settings and hook files | `.claude/settings.json` deny rules | `test/unit/dev-setup.test.ts` |
| An agent cannot stop with a failing typecheck or unit test (at most 3 tries, then a person is told) | `scripts/stop-check.sh` (Stop hook) | `test/unit/dev-setup.test.ts` |
| Changes to the check script, golden sets, migrations and console sign-in need the owner's review | `.github/CODEOWNERS` (with branch protection, a GitHub setting) | `test/unit/dev-setup.test.ts` |

## Playbooks (ADR-0046)
On 2026-12-23 each rule below was switched off once and `test/unit/playbooks.test.ts` failed (16 breaks in all, each caught).
| Rule | Enforced by | Test |
|---|---|---|
| A playbook is added as advice that says it overrides nothing; a definition can name only an existing playbook written for it | `src/agents/playbooks.ts`, `src/agents/runtime.ts` | `test/unit/playbooks.test.ts`: "adding playbooks to a definition" |
| Added text is capped, and a small model gets at most two | `src/agents/playbooks.ts` | same file: "caps the added text" |
| A source, an allowed licence and, for numbers, a source mark are required; law and tax need an official source | `parsePlaybook` | same file: "the file format" |
| A law or tax playbook past its review date is left out | `playbooksFor` | same file: "leaves a law or tax playbook past its date out" |
| No verifier has a playbook | the definitions | same file: "no verifier has any" |

## Backups (ADR-0058)
| Rule | Enforced by | Test |
|---|---|---|
| Keys and the envelope are never in a backup or beside it | `src/backup/places.ts`, `keys.ts` | `test/unit/backup.test.ts`: "where things may be"; `test/db/backup.test.ts`: "is one encrypted file" |
| The server cannot read old backups, and a changed or cut file does not open | `src/backup/format.ts` | `test/unit/backup.test.ts`: "the backup file" |
| No half file looks whole; the newest and the last drilled are never removed | `src/backup/make.ts`, `places.ts` | `test/db/backup.test.ts`: "leaves nothing that looks whole"; `test/unit/backup.test.ts`: "what is kept" |
| A restore never writes into a database that holds anything | `src/backup/restore.ts` | `test/db/backup.test.ts`: "goes only into an empty database" |
| After a restore no earlier sign-in works, agents are stopped, and nothing waiting runs again | `src/backup/hold.ts` | same file: "signs everyone out, stops the agents" |
| What was erased stays erased after a restore | `wf.removals`, `src/backup/removals.ts`, `hold.ts` | same file: "does not bring back what was deleted" |
| The backup login changes nothing and is never made from a stronger login | `src/backup/login.ts` | same file: "read everything and change nothing", "more rights" |

## The clean-up after the basics check (0050_basics, ADR-0056)

| Rule | Where | Test |
|---|---|---|
| A warning about an account is never hidden by age | `wf._ws_notice_live` | `test/db/workspace-basics.test.ts`: "a warning about the account stays until dismissed" |
| A person sends at most 50 Courier requests a day, also two at once | `wf._ws_parcel_send` | same file: "takes 50 written requests a person a day" |
| An agent proposal stays in the proposer's own departments, to work in and to read | `wf._wm_write` | same file: "keeps a proposal inside the proposer's own departments" |

## The two lines of work, joined (ADR-0055, ADR-0056)

| Rule | Where | Test |
|---|---|---|
| No page of the owner's console shows a word a closed company wrote or its agents made | `companySight` and each console page | `apps/test/db/closed-company-console.test.ts` |
| No company page shows a person of one department anything of another's | the database's functions and the pages | `test/db/workspace-department-privacy.test.ts` |
| A notice about an admins-only result is for admins only, also after 0050 is applied or rolled back | `wf.ws_my_notices` | `test/db/workspace-basics.test.ts` |

## AI money (ADR-0059)

| Rule | Where | Test |
|---|---|---|
| One call is counted once, after retries, restarts and a settlement sent twice | `wf.usage_money`, `wf._am_lost` | `test/db/workspace-money.test.ts`: "sent twice", "dies in a call" |
| Every dollar belongs to a job or is shown as not matched | `wf.ws_money` | `test/db/workspace-money.test.ts`: "not matched", "another company's job id" |
| A call whose usage is unknown is counted at its worst case and marked | `runAgent`, the runner's meter | `test/db/workspace-money.test.ts`: "times out", "usage is unknown" |
| Another company's money never appears; staff see their departments' jobs and no totals | `wf.ws_money` | `test/db/workspace-money.test.ts`: "who sees what"; `apps/test/db/workspace-money-http.test.ts` |
| No console page shows what a company's agents spent | Costs, Alerts, Rule changes in `domains/shopify-bi/src/console/server.ts` | `apps/test/db/closed-company-console.test.ts` |
| The owner gets the limit and the percent used, nothing else | `wf.ws_owner_ai_money` | `test/db/workspace-money.test.ts`: "the owner gets"; `workspace-operator.test.ts` |
| A company cannot set a limit above the owner's | `wf._spend_cap`, `wf.ws_money_set` | `test/db/workspace-money.test.ts`: "at or below what the owner allows" |
| No figure of credit without an entry by an admin | `wf.ws_money` | `test/db/workspace-money.test.ts`: "no guess without an entry" |

## The Guide's tour and practice (ADR-0061)

| Rule | Where | Test |
|---|---|---|
| A department is said to work only if it has an adapter; README and the town agree | `src/workspace/guide-words.ts` | `test/unit/workspace-guide-truth.test.ts` |
| A person hears only about departments they may open | `wf.ws_tour`, `wf.ws_practice_*`, the `/meet` routes | `test/db/workspace-tour.test.ts`, `apps/test/db/workspace-tour-http.test.ts` |
| Practice opens no AI key, records no usage and writes nothing into a department's records | `wf.wr_claim`, `src/workspace/runner.ts` | `test/db/workspace-tour.test.ts` |
| Removing practice never touches real work, and only who started it or an admin may | `wf.ws_practice_remove`, `wf._tr_remove` | same file |
| A practice result is not saved, sent or asked about | trigger `workspace_practice_kept` | same file |
| "Try this" asks for nothing, and only our own examples can be put in the box | `src/workspace/outcome-routes.ts` | `apps/test/db/workspace-tour-http.test.ts` |

## The bench for trial runs (ADR-0062)

| Rule | Where | Test |
|---|---|---|
| No call to a real model is sent that could pass the session limit of 8 dollars; the limit cannot be raised; a spending file that cannot be read refuses | `apps/bench/meter.ts` | `test/unit/bench.test.ts`: "the session's spending limit" |
| A bench run never offers a model a tool that sends | `BENCH_TOOLS` in `apps/bench/meter.ts` | same file: "is offered to a model, whatever a pipeline asks for" |
| Real AI only with the owner's switch, and never without the spending file | `apps/bench/run.ts` | same file: "real AI only with the owner's switch" |
| The run reader needs the owner signed in and a token to label, and reads bench files only | `apps/bench/pages.ts` | `apps/test/db/bench-console.test.ts`; `test/unit/bench-pages.test.ts` |

