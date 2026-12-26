# Security checklist

What must be true for this product, how it is enforced, and what proves it. First written on 2026-12-22, before the company site existed; the lines changed since then say so. Every rule with its test, kept up to date: [never-break.md](never-break.md).

**Status**
- **met**: the code and the test were both read; the rule holds for what exists today.
- **partly**: holds in some places only, or the proof is incomplete.
- **gap**: should hold now and does not.
- **not built**: the feature it protects does not exist yet.

"Company" is the code's `project_id`. `met` never means a real model or a real outside service was used: everything runs on stand-ins.

The questions were prompted by the threat areas in Cloudflare's security-audit skill (`skills/security-audit/`, commit ff8913c, MIT licence, Copyright Cloudflare, Inc.). The text is our own.

## 1. Company and department separation
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| S1 | A task cannot read or write another company's documents, leads or diagnosis data; the company is never a parameter | fenced `wf.d_*` functions, project-scoped documents; for the site `wf.ws_*` and `wf.wr_*` | `store.test.ts`; `workspace-department-privacy.test.ts`; `workspace-roles.test.ts` | met |
| S2 | Shared files and messages stay inside one job | `wf.artifact_read`, `wf._post_message` (0009) | `m4-artifacts-messages.test.ts` "readers need a grant" | partly: the recipient-in-same-job check has code but I found no test named for it |
| S3 | The database itself stops one company's login, or a taken-over worker, reaching another's rows or more rights | roles and grants only: no row-level security; `wf_worker` can select every row of `wf.tasks`; functions do not pin `pg_temp` | `privileges.test.ts` checks that `search_path` is set, not that it is safe | gap: see N1 |
| S4 | A console user sees only their own company and department | every function asks who is signed in and which departments are theirs (ADR-0042) | `workspace-department-privacy.test.ts` | built (2026-12-23) |
| S5 | An admin's view of another department is logged | `_ws_note_admin_view` | `workspace.test.ts` | built (2026-12-23) |
| S6 | No reply or prompt carries another company's data | `wf.wr_files`, `wf._wr_scope` | `workspace-roles.test.ts` | met for files: an agent is given one company's files and no other |
| S7 | Separation is checked by someone who did not build it | - | - | gap (planned before first sale) |

## 2. Sign-in and sessions
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| A1 | Every page and action needs a session, except sign-in and the stylesheet | `console/server.ts` `handle` | `console.test.ts` "no page and no action without login"; `diagnosis-console.test.ts` "every page needs a login" | met |
| A2 | Passwords are stored only as a slow salted hash, outside the repository | `console/auth.ts`, `cli/console-passwd.ts` | `console-units.test.ts` "scrypt hashes verify only..." | met |
| A3 | Guessing passwords is rate limited, also with many requests at once | `LoginLimiter` | `console.test.ts` "login is rate limited" (one at a time only) | gap: M1 |
| A4 | Session cookie is HttpOnly, SameSite=Strict, and Secure under TLS | `server.ts` `sessionCookie` | `console.test.ts` "wrong password is refused..." | partly: Secure is a setting, off by default, and not tested |
| A5 | Sessions end after 30 minutes idle and 8 hours in all; sign-out ends them | `Sessions` | `console.test.ts` "sessions expire after idle time" | partly: the 8-hour limit and sign-out have no test I read |
| A6 | A second factor for admins and the owner | passkeys (ADR-0054) | `workspace-passkeys.test.ts` | built, not required (2026-12-23) |
| A7 | Removing or changing a user ends their sessions at once | sessions are in the database; disabling or resetting ends them | `workspace.test.ts` | built (2026-12-23) |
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
| F1 | Uploaded bytes are never written to disk or run; names are never paths | names are never paths; stored bytes are encrypted and never run | `workspace-files-http.test.ts` | met |
| F2 | A hostile file cannot stall or exhaust the server | caps and linear parsing in `src/ingest/` | `ingest-hostile.test.ts` (both) | met (2026-12-23) |
| F3 | Original files are encrypted, with a separate key per company | a data key per company, wrapped by a master key outside the database (ADR-0043) | `workspace-files-http.test.ts` | built (2026-12-23) |
| F4 | A file link or preview cannot be used by another company or department | the database checks company and department on every read | `workspace-department-privacy.test.ts` | built (2026-12-23) |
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
| G6 | Text in documents never becomes an instruction | taint, tools that only read | `advisor.test.ts`; [first-runs](../first-runs.md) | partly: in the exam with real AI a hidden order to pay someone was reported, not obeyed; one run is no proof |
| G7 | Stored memory and learned rules are changed only by a person or within fixed limits | `src/improve/policy.ts`, migrations 0020, 0023 | `improve-policy.test.ts`; `rule-hygiene.test.ts` | met for today's notes and rules; agent training (step 3) is not built |
| G8 | Agents run isolated from the server's files, secrets and network | `WF_SANDBOX` attestation only; gate in observe | `review-separation.test.ts` | gap: one process holds agents, tools and credentials |
| G9 | A probe of a forbidden place stops the job | `src/core/honeytokens.ts`, migration 0025 | `honeytokens.test.ts` (unit and db) | met (2026-12-24): every agent run has a scanner and an audit |
| G10 | Web fetching cannot reach internal services | - | - | nothing fetches web pages today |
| G11 | A reply sent to a customer without a person states only cited facts and no payment details or links | - | - | nothing is sent to a customer today; see [before-launch](../before-launch.md) |
| G12 | A customer's STOP is always honoured | - | - | nothing is sent to a customer today; see [before-launch](../before-launch.md) |

## 6. Each company's own API key (step 1.4)
| # | Must be true | Status |
|---|---|---|
| K1 | A company's work uses only its own key; with no key it stops; never a fallback to ours or another's. Today `providers/anthropic.ts` falls back to `ANTHROPIC_API_KEY` | built (2026-12-24): no fallback to any other key (ADR-0057, `workspace-runner-keys.test.ts`) |
| K2 | Keys are encrypted at rest, never shown again after entry, never in logs, errors, prompts or backups in clear | built: sealed, and tested to be in no table, log or page (ADR-0057, `workspace-runner-keys.test.ts`) |
| K3 | Only that company's admin can set, test or remove it; each change is logged | built (ADR-0057, `workspace-runner-keys.test.ts`) |
| K4 | A removed key stops queued and running work | built: jobs wait without a key (ADR-0057, `workspace-runner-keys.test.ts`) |
| K5 | Batches, caches and provider-side files are never shared between keys | nothing is shared: one key per job (ADR-0057, `workspace-runner-keys.test.ts`) |

## 7. Limits and cost
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| L1 | Each run has limits on turns, tokens, time and money, checked before each call | `src/agents/runtime.ts` | `agents.runtime.test.ts`, `quality-money.test.ts` | met |
| L2 | Each job has limits on agents, spawns and approval requests | migration 0006 | `caps.test.ts` | met |
| L3 | A company's monthly AI cap stops the work | `spend_caps` gate, `wf.spend_reserve` | `spend-caps.test.ts`; `workspace-runner-keys.test.ts` | partly: only warns until a person enforces the gate; real AI on the site refuses to start before that; 100 dollars a month by default |
| L4 | One company cannot crowd out the others | per-company concurrency (0024), allocator | `lean-concurrency.test.ts` | partly: uploads, console requests and web pages have no per-company limit |
| L5 | Objectives and jobs cannot be created without bound | orchestrator only | none read | partly |

## 8. Logs and personal data
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| P1 | Logs never hold passwords, tokens or keys | `console/db.ts` `audit`, `server.ts` | `console.test.ts` (password not in audit) | partly |
| P2 | Logs never hold personal data in clear | phone masking on console errors | none | partly: emails and names are not masked; tool error text goes to the audit log as is |
| P3 | Account, card, ID and phone numbers are masked before storage and before a model sees them | `src/ingest/sensitive.ts`, `domains/diagnosis/src/ingest/common.ts` | `masking.test.ts`; `ingest.test.ts` | met for the forms listed in ADR-0036; it stays a list of patterns |
| P4 | Shop customer data sent to a model is the minimum needed | BI read tools | `read-tools.test.ts` | partly: not re-checked in this review |
| P5 | The audit log cannot be changed or deleted by the app's roles | grants and triggers | `privileges.test.ts` | partly: no off-machine copy; the database owner can change it |
| P6 | Someone is told about security alerts | `wf.security_alerts`, console | `honeytokens.test.ts` | partly: console only, no message to anyone |

## 9. Deletion and leaving
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| D1 | Only a person deletes, after a preview, one company at a time | migrations 0033, 0034 | `consent-deletion.test.ts`; `retention.test.ts` | met for the older Sales and Finance records |
| D2 | A company that leaves can have everything removed (jobs, documents, outputs, messages, logs, shop imports, inbound chats, client file) | `src/leaving/`, migration 0078, a person at the command line (ADR-0099) | `leaving.test.ts` (every table filled, one company erased, the whole database searched) | built (2026-12-27); log lines with ids only stay |
| D3 | A company can take its data with it (export) | `ws_leave_take`, `leave-copy.ts`: an admin who confirms it is them | `leaving-http.test.ts` | built (2026-12-27) |
| D4 | A "do not contact" survives deletion | 0034 | `retention.test.ts` | met |
| D5 | Deleted data also leaves backups within a stated time, and a restore does not bring it back | backups expire within a year; a restore deletes again (ADR-0058) | `backup.test.ts` | built (2026-12-24) |

## 10. Dependencies and releases
| # | Must be true | Enforced by | Proved by | Status |
|---|---|---|---|---|
| R1 | Exact versions with checksums | `package.json`, `pnpm-lock.yaml`; three runtime dependencies | none | partly: nothing checks that installs use `--frozen-lockfile` |
| R2 | Known vulnerabilities in dependencies are checked | `pnpm audit` on every pull request | `.github/workflows/checks.yml` | built (2026-12-24) |
| R3 | Tests run on every change outside the developer's machine | `.github/workflows/checks.yml` | `dev-setup.test.ts` | typecheck and unit tests run on GitHub for every pull request (2026-12-24); the database tests still run by hand |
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
| H5 | Daily encrypted backups kept apart, with a practised restore | built (2026-12-24, ADR-0058); the owner still has to practise it |
| H6 | Monitoring and alerts to the owner | not built |
| H7 | A written plan for a break-in: who is told, how keys are changed | not built |
| H8 | An outside security test before the first paying company | not arranged |

## 12. Still open, most important first
1. A monthly money limit that stops, not only warns (L3): the owner enforces the gate.
2. Agents are not isolated from the server's keys and files (G8).
3. Removing a leaving company completely (D2), and giving it its data (D3).
4. Separation checked by someone who did not build it (S7, H8).
5. The owner's protection list misses newer judge and sign-in files; only the owner can change it (R4).
6. Refused sign-ins on the console each add a row that can never be deleted.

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

**Hosting.** H1 to H8, plus: sandbox gate enforced, spend cap enforced, login limits that work behind a proxy (built 2026-12-24: `WF_BEHIND_PROXY`, [hosting](../hosting.md); to be tried on the real server), no test or fake code reachable.
