# Security checklist

What must be true for this product (teams of AI agents used by several companies), how it is enforced today, and which test proves it. Written from the code on `main`, 2026-12-22.

**Status**
- **met**: the code and the test were both read; the rule holds for what exists today.
- **partly**: holds in some places only, or the proof is incomplete.
- **gap**: should hold now and does not.
- **not built**: the feature it protects does not exist yet.

"Company" is the code's `project_id`. Companies, users, departments and admins (step 1.0) are not on `main`, so nothing here is met for a department. `met` never means a real model or a real outside service was used: everything runs on stand-ins.

The questions were prompted by the threat areas in Cloudflare's security-audit skill (`skills/security-audit/`, commit ff8913c, MIT licence, Copyright Cloudflare, Inc.). The text is our own.

## 1. Company and department separation
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| S1 | A task cannot read or write another company's documents, leads or diagnosis data; the company is never a parameter | fenced `wf.d_*` functions, project-scoped documents (0011, 0027, 0030) | `report-tools.test.ts` "one client's task cannot read..."; sales `store.test.ts` and diagnosis `store.test.ts` "client isolation" | met |
| S2 | Shared files and messages stay inside one job | `wf.artifact_read`, `wf._post_message` (0009) | `m4-artifacts-messages.test.ts` "readers need a grant" | partly: the recipient-in-same-job check has code but I found no test named for it |
| S3 | The database itself stops one company's login, or a taken-over worker, reaching another's rows or more rights | roles and grants only: no row-level security; `wf_worker` can select every row of `wf.tasks`; functions do not pin `pg_temp` | `privileges.test.ts` checks that `search_path` is set, not that it is safe | gap: see N1 |
| S4 | A console user sees only their own company and department | one operator sees all companies | none | not built |
| S5 | An admin's view of another department is logged | none | none | not built |
| S6 | No reply or prompt carries another company's data | inbound `checks.ts` `no_other_client`, `host.ts` `forIdentity` | `responder.test.ts` | partly: the reply check knows only other companies' names and addresses |
| S7 | Separation is checked by someone who did not build it | - | - | gap (planned before first sale) |

## 2. Sign-in and sessions
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| A1 | Every page and action needs a session, except sign-in and the stylesheet | `console/server.ts` `handle` | `console.test.ts` "no page and no action without login"; `diagnosis-console.test.ts` "every page needs a login" | met |
| A2 | Passwords are stored only as a slow salted hash, outside the repository | `console/auth.ts`, `cli/console-passwd.ts` | `console-units.test.ts` "scrypt hashes verify only..." | met |
| A3 | Guessing passwords is rate limited, also with many requests at once | `LoginLimiter` | `console.test.ts` "login is rate limited" (one at a time only) | gap: M1 |
| A4 | Session cookie is HttpOnly, SameSite=Strict, and Secure under TLS | `server.ts` `sessionCookie` | `console.test.ts` "wrong password is refused..." | partly: Secure is a setting, off by default, and not tested |
| A5 | Sessions end after 30 minutes idle and 8 hours in all; sign-out ends them | `Sessions` | `console.test.ts` "sessions expire after idle time" | partly: the 8-hour limit and sign-out have no test I read |
| A6 | A second factor for admins and the owner | none | none | not built |
| A7 | Removing or changing a user ends their sessions at once | sessions live in memory until restart | none | not built |
| A8 | The console's database login is not a superuser or schema owner | `consoleLoginProblems` | `console-hardening.test.ts` "database login" | met |

## 3. Web pages
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| W1 | Every value on a page is escaped; outside text is labelled | `src/console/html.ts` | `console-units.test.ts` "escapes everything"; `console-hardening.test.ts` "hostile text" | met |
| W2 | No scripts; framing and outside form targets blocked | CSP and headers in `server.ts` | `console.test.ts` CSP test | met (the 3D town will need scripts: revisit in step 1.2) |
| W3 | Every change needs the session's CSRF token and same origin | `checkCsrf`, `sameOrigin`, `src/console/pages.ts` | `console.test.ts` "CSRF"; sales and diagnosis console tests | met |
| W4 | A foreign Host name is refused (DNS rebinding) | `server.ts` `hosts` | `console-hardening.test.ts` "foreign Host name" | met |
| W5 | Listens on this machine only unless told otherwise | `listen`, `isLoopback` | `console.test.ts` "binds to localhost" | met |
| W6 | Error pages show no internals | `server.ts` `fail` | none read | partly |
| W7 | Request bodies and slow requests are bounded | `src/console/body.ts`; Node's default timeouts | `console.test.ts` "oversized files" | partly: no own connection or per-user limit |

## 4. Files and encryption
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| F1 | Uploaded bytes are never written to disk or run; names are never paths | `body.ts`, diagnosis `upload.ts` | `diagnosis-console.test.ts` "a preview stores nothing" | met |
| F2 | A hostile file cannot stall or exhaust the server | size and entry caps in `src/ingest/zip.ts`, `xlsx.ts`, `pdf.ts` | `ingest-files.test.ts` (bombs only) | gap: H1 |
| F3 | Original files are encrypted, with a separate key per company | originals are not stored yet | none | not built |
| F4 | A file link or preview cannot be used by another company or department | none | none | not built |
| F5 | Uploaded files are checked for malware before anyone opens them | none | none | not built |
| F6 | Stored data is encrypted on disk and in transit to the database | nothing in the repository | none | not built |

## 5. AI agents
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| G1 | Tools are called by exact name, with strict inputs; unknown fields are refused | `src/tools/gateway.ts`, `registry.ts` | `wording-attacks.test.ts`; `tools.gateway.test.ts` | met |
| G2 | After reading outside text, a task cannot change anything | gateway taint | `hostile.test.ts`; `tools.gateway.test.ts` | met |
| G3 | One agent does not both read outside text and write or send | `agents/loader.ts` `untrustedWithWrites` | `quality-unattended.test.ts` | partly: a single tool that does both (search and import leads) is allowed |
| G4 | Sending or irreversible steps need a person's approval of the exact content | gateway, migrations 0012, 0014, 0019 | `tools.approval-content.test.ts`; `privileges.test.ts` "only wf_human can decide" | met |
| G5 | Agent output is data: checked by schema, escaped on pages | `gateway.submit`, `html.ts` | `agents.output.test.ts`; console escaping tests | partly: no check for links or addresses in replies to customers |
| G6 | Text in documents never becomes an instruction | taint, read-only tools | diagnosis `pipeline.test.ts` | partly: the limits above hold by code; model behaviour is untested (stand-ins) |
| G7 | Stored memory and learned rules are changed only by a person or within fixed limits | `src/improve/policy.ts`, migrations 0020, 0023 | `improve-policy.test.ts`; `rule-hygiene.test.ts` | met for today's notes and rules; agent training (step 3) is not built |
| G8 | Agents run isolated from the server's files, secrets and network | `WF_SANDBOX` attestation only; gate in observe | `review-separation.test.ts` | gap: one process holds agents, tools and credentials |
| G9 | A probe of a forbidden place stops the job | `src/core/honeytokens.ts`, migration 0025 | `honeytokens.test.ts` (unit and db) | partly: met for the task engine; the Sales, Diagnosis and Inbound pipelines can run without a scanner or database audit (M8) |
| G10 | Web fetching cannot reach internal services | `domains/sales/src/web.ts` `urlRefusal` | `web.test.ts` "refuses ... internal addresses" | partly: no real fetcher yet; it must also check the resolved address and every redirect |
| G11 | A reply sent to a customer without a person states only cited facts and no payment details or links | inbound `checks.ts` | `responder.test.ts` | gap: M2 |
| G12 | A customer's STOP is always honoured | `responder.ts`, `safety.ts` | `responder.test.ts` | gap: M3 |

## 6. Each company's own API key (step 1.4)
| # | Must be true | Status |
|---|---|---|
| K1 | A company's work uses only its own key; with no key it stops; never a fallback to ours or another's. Today `providers/anthropic.ts` falls back to `ANTHROPIC_API_KEY` | not built |
| K2 | Keys are encrypted at rest, never shown again after entry, never in logs, errors, prompts or backups in clear | not built |
| K3 | Only that company's admin can set, test or remove it; each change is logged | not built |
| K4 | A removed key stops queued and running work | not built |
| K5 | Batches, caches and provider-side files are never shared between keys | not built |

## 7. Limits and cost
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| L1 | Each run has limits on turns, tokens, time and money, checked before each call | `src/agents/runtime.ts` | `agents.runtime.test.ts`, `quality-money.test.ts` | met |
| L2 | Each job has limits on agents, spawns and approval requests | migration 0006 | `caps.test.ts` | met |
| L3 | A company's monthly AI cap stops the work | `src/quality/routing.ts`, gate `spend_caps` | `spend-caps.test.ts` | partly: warns only until a person switches the gate on; no default monthly cap |
| L4 | One company cannot crowd out the others | per-company concurrency (0024), allocator | `lean-concurrency.test.ts` | partly: uploads, console requests and web pages have no per-company limit |
| L5 | Objectives and jobs cannot be created without bound | orchestrator only | none read | partly |

## 8. Logs and personal data
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| P1 | Logs never hold passwords, tokens or keys | `console/db.ts` `audit`, `server.ts` | `console.test.ts` (password not in audit) | partly |
| P2 | Logs never hold personal data in clear | phone masking on console errors | none | partly: emails and names are not masked; tool error text goes to the audit log as is |
| P3 | Account, card, ID and phone numbers are masked before storage and before a model sees them | `src/ingest/sensitive.ts`, diagnosis `common.ts`, sales `contact.ts` | `ingest-files.test.ts`, `ingest.test.ts`, `contact.test.ts` | gap: H2, M4, M6, M7 |
| P4 | Shop customer data sent to a model is the minimum needed | BI read tools | `read-tools.test.ts` | partly: not re-checked in this review |
| P5 | The audit log cannot be changed or deleted by the app's roles | grants and triggers | `privileges.test.ts` | partly: no off-machine copy; the database owner can change it |
| P6 | Someone is told about security alerts | `wf.security_alerts`, console | `honeytokens.test.ts` | partly: console only, no message to anyone |

## 9. Deletion and leaving
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| D1 | Only a person deletes, after a preview, one company at a time | 0033, 0034 | `consent-deletion.test.ts`, sales `retention.test.ts` | met for Diagnosis and Sales |
| D2 | A company that leaves can have everything removed (jobs, documents, outputs, messages, logs, shop imports, inbound chats, client file) | Diagnosis erase only | `consent-deletion.test.ts` "erasing a client" | gap |
| D3 | A company can take its data with it (export) | none | none | not built |
| D4 | A "do not contact" survives deletion | 0034 | `retention.test.ts` | met |
| D5 | Deleted data also leaves backups within a stated time, and a restore does not bring it back | none | none | not built |

## 10. Dependencies and releases
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| R1 | Exact versions with checksums | `package.json`, `pnpm-lock.yaml`; three runtime dependencies | none | partly: nothing checks that installs use `--frozen-lockfile` |
| R2 | Known vulnerabilities in dependencies are checked | none | none | gap |
| R3 | Tests run on every change outside the developer's machine | no CI workflow; `scripts/stop-check.sh` runs unit tests only | `dev-setup.test.ts` | gap |
| R4 | Changes to judges, schema and sign-in need the owner's review | `.github/CODEOWNERS`, `.claude/settings.json` | `dev-setup.test.ts` | partly: newer judge and sign-in files are not listed (M9); branch protection not checked |
| R5 | Secrets are not in the repository | `.gitignore` for `.env*` | none | partly: no secret scanning |
| R6 | Database upgrades can be rolled back and are checked first | migrate CLI, down files | `migrations.test.ts` | partly: not re-read here |

## 11. Hosting and backups
| # | Must be true | Status |
|---|---|---|
| H1 | Encrypted connections only; secure cookies on | not built |
| H2 | Database not reachable from the internet; separate logins per part; TLS to it | not built |
| H3 | Console, agents and file reading run as separate processes with least rights | not built |
| H4 | Outbound traffic allowed only to the model provider and named services | not built |
| H5 | Daily encrypted backups kept apart, with a practised restore | not built |
| H6 | Monitoring and alerts to the owner | not built |
| H7 | A written plan for a break-in: who is told, how keys are changed | not built |
| H8 | An outside security test before the first paying company | not arranged |

## 12. Gaps found by the review of this list
Numbers H, M and L are from the first security review; N is new in the second. "Fix on a branch" means not yet on `main`; the statuses above describe `main`.

| Rank | Gap | Where | Fix | State |
|---|---|---|---|---|
| High | N1. Anyone with SQL as `wf_worker` (or `wf_human`, `wf_orchestrator`, the console login) can run code as the database owner: a temporary type shadows `text` inside `SECURITY DEFINER` functions | every such function (119), all migrations | `SET search_path = pg_catalog, wf, pg_temp` on all; `REVOKE TEMPORARY ON DATABASE ... FROM PUBLIC`; a test for both | no fix on any branch. Reproduced for `wf_worker` with `wf.audit_event` and `wf.heartbeat` |
| High | H1. Small hostile files freeze the console | `src/ingest/xlsx.ts`, `pdf.ts` | linear parsing, caps | fix on `work/sec-parse` |
| High | H2. Numbers slip past masking | `sensitive.ts`, diagnosis `common.ts` | normalise, wider shapes | fix on `work/sec-mask` |
| Medium | M1. Login limit bypassed by parallel tries | `console/server.ts` | count before the next check | fix on `work/sec-parse` |
| Medium | M2, M3. Inbound reply checks and STOP | `inbound/src` | - | fix on `work/sec-reach` |
| Medium | M4, M5, M7. Sales contacts, web fetching, phone hashes | `sales/src` | - | fix on `work/sec-reach` |
| Medium | M6. BI imports store personal data | `csv-import.ts` | - | fix on `work/sec-parse`; its new customer reference is an unkeyed hash, so a phone used as customer ID can still be guessed (N2) |
| Medium | M8. Domain pipelines without scanner or audit | pipelines | - | fix on `work/sec-reach` |
| Medium | M9. Owner protection misses newer files; no CI | `CODEOWNERS`, `.claude/settings.json` | owner's change | open |
| Low | N3. Refused sign-ins each add an audit row that can never be deleted, without any login | `console/server.ts` | count and summarise | open |

Gaps no review finding covers, in order: a monthly cost cap that stops (L3); removing a leaving company completely (D2); agents not isolated (G8); no dependency check or CI (R2, R3); separation not checked by an outsider (S7).

## For later steps (check before each is called done)
**Files (1.1).** Every read and write checks company and department in the database. File ids cannot be guessed into access. Names cannot escape folders. Originals encrypted per company, keys outside the database. Downloads are sent as attachments with `nosniff`, never shown as pages (HTML, SVG, PDF). Move, duplicate and undo cannot cross departments. Size and storage quotas. Deleting removes copies, previews and keys.

**Town (1.2).** Every data call behind the login, filtered on the server, not in the browser. Scripts need a new strict content policy (no inline, no outside hosts). File and agent names are text, never HTML. Live updates check the session and company on each message and stop at sign-out.

**File Sorter (1.3).** Text in a file never picks its destination by instruction. It proposes; code checks the destination is allowed. Standing permission is per department, logged, undoable. It never crosses departments. Unsure means ask. Hostile files are read in a bounded separate process.

*Status (2026-12-23, ADR-0048, migration 0041, not yet on `main`):* met for made-up files: the content decides by rules, the database chooses the kind from the destination and checks it, the permission is per department, logged and undoable, another department is always a person's act, unsure asks. Partly for "a bounded separate process": files are read in a separate thread with time and memory limits, not a separate process. No model has read any file.

**Courier (1B).** Both departments' rules checked in code at the moment of delivery. A person sees exactly what moves. No agent can name an arbitrary destination. Logged on both sides; undo does not leave a copy.
*Status (2026-12-23, ADR-0047, migration 0039, not yet on `main`):* met in the database and pages for people, with `test/db/workspace-courier.test.ts` and `apps/test/db/workspace-courier-http.test.ts`; no agent can send at all. Partly for "undo does not leave a copy": the copy made by accepting cannot be brought back, but a duplicate or onward send made before the undo stays.

**Own API key (1.4).** K1 to K5. Test that a key never appears in logs, errors, checkpoints or the audit log. The endpoint is fixed; a company cannot set the base URL.

**Connector and web research (2).** Outbound allow list per company. Check the resolved address and every redirect; refuse private, loopback and cloud metadata addresses. Connector tokens encrypted, least scope, revocable. Replies from outside are untrusted and size capped. An agent that reads them cannot write. Catalogue and custom agents: a custom agent is visible and runnable only in its company; its tools come from a fixed list; it is tested before it is switched on.

**Automation Builder (3).** A built automation gets no more rights than the person who approved it. Approval shows every step and recipient; any edit voids it. No arbitrary code or SQL. Run limits, loop limits, a kill switch. Training and learning logs stay in their company.

**Feedback (4).** Feedback text is outside text: escaped, never an instruction. The owner dashboard shows no company's content without consent; pricing figures do not mix companies' data.

**Hosting.** H1 to H8, plus: sandbox gate enforced, spend cap enforced, login limits that work behind a proxy, no test or fake code reachable.
