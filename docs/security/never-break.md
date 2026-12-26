# Rules that must never break

Each rule here is enforced in code: a database grant or guard, a gateway check, a startup gate, or a CI test. None of them relies on a sentence in a prompt. Each one names its enforcement and the test that proves it; every test listed was also run with the rule switched off (a mutation) and failed.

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
| Every run of a department agent has a honeytoken scanner and an audit sink; a trip stops the run and is written to the audit log by hint | `AdvisorDeps` in `domains/diagnosis/src/advisor/run.ts`; `src/workspace/runner.ts` | `test/unit/honeytokens.test.ts`; `test/unit/advisor.test.ts` |
| Golden sets have 10+ examples and are read-only to agents in memory | `src/quality/golden.ts` | `test/unit/evals.test.ts` |

## Domains
| Rule | Enforced by | Test |
|---|---|---|
| The engine imports no domain, and no domain imports another | `test/unit/boundaries.test.ts` | itself (with a self-test) |

## Kept Sales and Finance records (ADR-0034, ADR-0036, ADR-0066)
The engines are gone; the tables stay in the database with their rules.

| Rule | Enforced by | Test |
|---|---|---|
| Recording a send is impossible until a person turns sending on for the client | `wf.sales_mark_sent_manually` (WF121) | `domains/sales/test/db/send-gate.test.ts` |
| A do-not-contact lead gets no draft, approval or recorded send | `wf._sales_blocked` in the Sales functions (WF117) | `domains/sales/test/db/store.test.ts`; `send-gate.test.ts` |
| Approval is bound to the exact text the person saw | content hash (WF118) | `domains/sales/test/db/store.test.ts` |
| A client's leads, files, findings and reports are never reachable from another client's task | `wf.d_sales_*`, `wf.d_diag_*` take the client from the task (WF120, WF130) | `domains/sales/test/db/store.test.ts`; `domains/diagnosis/test/db/store.test.ts` |
| Pipeline events, facts and do-not-contact entries are append-only; events and facts go only inside a person's deletion (ADR-0040) | triggers (WF115), `wf._sales_erasing` | `store.test.ts`; `retention.test.ts` |
| Only a person deletes leads, after seeing exactly what goes; with no period chosen, nothing is deleted | `wf_human`-only functions, preview fingerprint (WF140, WF141) | `domains/sales/test/db/retention.test.ts` |
| Do-not-contact entries survive every deletion, and a deleted "no" stays a "no" after a new import | `wf._sales_erase`, `wf._sales_blocked`, trigger (WF115) | `retention.test.ts` |
| A deletion touches one client only, and its log never says who was deleted | `wf._sales_erase`, `wf.sales_deletions` (WF143) | `retention.test.ts` |
| The same file twice is not counted twice | unique content hash per client | `store.test.ts` |
| Only the verifier gives verdicts; a report uses only judged findings | WF133, WF134 | `store.test.ts` |
| Findings, verdicts and reports are append-only (a person's deletion is the one exception, below) | triggers (WF131) | `store.test.ts` |
| Only a person deletes Diagnosis data; no worker, agent or schedule can (ADR-0041) | `wf_human`-only functions | `domains/diagnosis/test/db/consent-deletion.test.ts` |
| A deletion removes exactly what was previewed, for one client, or nothing | mark, counts and one transaction in `wf.diag_retention_run` and `wf.diag_erase_client` (WF137) | `consent-deletion.test.ts` |
| Append-only holds for everything outside such a deletion | trigger with a permit for one client and one transaction (WF131) | `consent-deletion.test.ts` |
| A client with work in progress is not deleted | ownership and task leases (WF138) | `consent-deletion.test.ts` |

## Department agents (ADR-0063 to ADR-0065)
| Rule | Enforced by | Test |
|---|---|---|
| An agent never sends, pays, edits files or contacts anyone | every tool only reads; no such tool exists | `test/unit/advisor.test.ts` |
| The owner sees what a company's work was worth only while its admin shares it, and only as sums; no savings figure is ever estimated | `wf.ws_owner_worth`, `wf.ws_worth_set` (0058) | `test/db/worth.test.ts` |
| Nothing is changed in a company's tool without its admin's yes to that very change, and not if the value has moved since | `wf.ws_change_decide`, `wf.wr_change_claim` (0057), `src/connectors/change.ts` | `test/db/tool-changes.test.ts` |
| A connected tool's key is opened only for one reading of its own company, and no page or site function gives it back | `wf.wr_link_key`, `wf._lk_held` (0056) | `test/db/connected-tools.test.ts` |
| A tool talks only to its own hosts, and stays in its own department | `src/connectors/http.ts`, `wf._lk_home` (0056) | `test/unit/connectors-http.test.ts`, `test/db/connected-tools.test.ts` |
| What was made from all files is for admins, whatever happens to the person who asked; who is gone leaves nothing running | `ws_jobs.scope`, `wf._ws_rights_lost` (0059) | `test/db/review-separation-site.test.ts` |
| What an admin asks is read by admins only, like its answer | `ws_asks.admins_only`, `wf.ws_outcome`, `wf._am_job` (0055) | `test/db/workspace-roles.test.ts` |
| A person's request reads only the files that person may see | `wf._wr_scope`, `wf.wr_files` | `test/db/workspace-roles.test.ts` |
| An amount in an answer comes from a stored result; one that does not recompute, or is typed, is refused by code | `domains/diagnosis/src/advisor/answer.ts` | `test/unit/advisor.test.ts` |
| Find my money is seen by admins; a person sees only a case given to them, and their notice names nobody | `wf._fm_case`, `wf.ws_find_*` (0077) | `test/db/find-money.test.ts` |
| Money owed, stock that lies still and money paid too much are never one sum, and it is never said that money came because of us | `src/find-money/figures.ts`, `src/workspace/find-pages.ts` | `test/unit/find-money.test.ts`, `apps/test/db/find-money-http.test.ts` |
| A total in a file is never added to the rows it totals, and a doubt about a file is said under every answer that uses it | `src/ingest/any-table.ts`, `domains/diagnosis/src/advisor/trust.ts` | `test/unit/file-check.test.ts` |
| Account, card, ID and phone numbers in the written forms ADR-0036 lists are masked before anything is stored, shown or sent to a model | `src/ingest/sensitive.ts`, `src/ingest/clean.ts` | `test/unit/ingest-files.test.ts`; `ingest.test.ts`; `masking.test.ts` |
| A hostile file cannot freeze the process: xlsx, PDF and CSV are read in linear time, with caps on cells, text and columns | `src/ingest/xlsx.ts`, `pdf.ts`, `csv.ts`, `values.ts`; `ingest/table.ts`, `pdf-invoice.ts` | `test/unit/ingest-hostile.test.ts`; `domains/diagnosis/test/unit/ingest-hostile.test.ts` |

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
Withdrawn (ADR-0088): no role can call its functions (`test/db/repeats.test.ts`: "no custom agents any more"). The rules below still hold for what is stored; their tests give the calls back in their own database.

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
| No login of the site, the console or the agents can erase a company; only a person at a keyboard, with the login that owns the database (ADR-0099) | no grant; `src/cli/company-erase.ts` | `test/db/leaving.test.ts` "no login of the site"; `apps/test/db/leaving-http.test.ts` |
| A company is erased only after somebody of it asked, fourteen days passed and nothing is at work, and wholly or not at all | `src/leaving/erase.ts` | `leaving.test.ts` |
| Every table is named as erased or kept, and erasing one company leaves every other as it was, row for row | `src/leaving/tables.ts` | `leaving.test.ts` "every table" |
| A copy of all data is given only to an admin who has just confirmed it is them; the other admins are told | `wf.ws_leave_take`, `wf._lv_taking` | both |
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
| A question we offer holds only our own words, never a file's or a column's name, and nothing is asked until a person presses it (ADR-0094) | `src/workspace/file-questions.ts`, `start-pages.ts` | `test/unit/easy-start.test.ts`, `apps/test/db/easy-start-http.test.ts` |

## The bench for trial runs (ADR-0062)

| Rule | Where | Test |
|---|---|---|
| No call to a real model is sent that could pass the session limit of 8 dollars; the limit cannot be raised; a spending file that cannot be read refuses | `apps/bench/meter.ts` | `test/unit/bench.test.ts`: "the session's spending limit" |
| A bench run never offers a model a tool that sends | `BENCH_TOOLS` in `apps/bench/meter.ts` | same file: "is offered to a model, whatever a pipeline asks for" |
| Real AI only with the owner's switch, and never without the spending file | `apps/bench/run.ts` | same file: "real AI only with the owner's switch" |
| The run reader needs the owner signed in and a token to label, and reads bench files only | `apps/bench/pages.ts` | `apps/test/db/bench-console.test.ts`; `test/unit/bench-pages.test.ts` |

## Workspace: repeated work (ADR-0087)
| Rule | Enforced by | Test |
|---|---|---|
| A person sees and acts on their own repeats only; no request of anyone else can be named | `wf.ws_repeat_note`, `wf._rp_mine` | `test/db/repeats.test.ts`: "noticing" |
| A job is taken over only when every box of the five steps holds at the press | `wf._rp_ready` | same: "taking it over" |
| A taken-over job runs with the rights of who pressed, checked at every run, and stops when they are gone | `wf._rp_run` | same: "the standing job" |
