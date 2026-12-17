# ADR-0025: Operator console

**Status:** Accepted. Implemented with fakes, recorded fixtures and uploaded exports only (no real sources, no real sends). Code: `domains/shopify-bi/src/console/`, migration 0014, gateway content binding.

## Context
The owner needs one place to see what is waiting on them, decide approvals, watch runs, check the verifier, costs and alerts, run test reports, import data exports, and manage clients. The console handles the most sensitive decisions in the system: whether a message goes to a customer. It also renders outside text: customer notes, product names, imported cells and model-written report text.

## Threat model
- **Users:** one trusted operator. Clients never use the console.
- **Network:** it binds to 127.0.0.1 by default. Any other address must be set explicitly (`allowNonLoopback`, `WF_CONSOLE_ALLOW_NON_LOOPBACK=1`), and then belongs behind TLS (`WF_CONSOLE_SECURE_COOKIES=1` marks cookies Secure).
- **Attackers considered:**
  - another website the operator visits (CSRF, clickjacking);
  - anyone who can type a customer note, product name, CSV cell or campaign name (stored XSS, prompt-style text in pages);
  - a password guesser on the machine;
  - a malicious or malformed upload.
- **Out of scope:** a compromised operator machine or database superuser, and the operator acting in bad faith.

## Decisions
### Authentication and sessions
- **Password storage:** a single operator account. Only an scrypt hash (N=2^15, r=8, p=1, 16-byte salt) is stored, in a file outside the repository: `pnpm console:passwd` refuses a path inside it and writes mode 0600. The minimum length is 12. Comparisons are constant-time.
- **Login limits:** after 5 failures per client address, or 20 overall, within 15 minutes, every login is refused with 429, even with the right password. Failures are audited; the password never is.
- **Login form:** it carries its own token (a cookie scoped to `/login` plus a hidden field), against login CSRF.
- **Sessions:** a random 256-bit id in an HttpOnly, SameSite=Strict cookie. They expire after 30 idle minutes or 8 hours, and are held in memory, so a restart logs out.

### Every request
- **Login:** every page except the login page and the stylesheet needs a session. A GET without one redirects to the login page; a POST gets 401.
- **CSRF:** every state-changing request needs the session's CSRF token (synchroniser token, constant-time compare). If an Origin header is present it must be the console's own; otherwise the request is refused with 403 and audited.
- **Audit:** every state-changing action is recorded in `wf.audit_log` (`console:*`) with the operator. This covers approve, reject, edit, gate decisions, imports, client saves, test runs, logins and refusals.
- **Headers:**
  - `Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`, so pages run no script at all;
  - `X-Frame-Options: DENY`, `nosniff`, `Cache-Control: no-store`;
  - `Referrer-Policy: same-origin`. With `no-referrer`, browsers send `Origin: null` on form posts, which the same-origin check refuses (found by the browser test).

### Rendering untrusted text
- **Escaping:** every interpolated value is escaped (including quotes, backtick and `=`).
- **Labelling:** outside text is rendered with `untrusted()`, escaped and inside a labelled `untrusted` span. This covers notes, names, cells, file names, report text, verdict reasons and blocked details.
- **Phone numbers:** they are masked to the last 4 digits wherever outside text, summaries or errors are shown. Recipients in approval views are masked by the tools themselves.
- **No actions from text:** there are no scripts and no links built from outside text, and every action is a POST with the session token. Text therefore cannot trigger an action. A real-browser test (Playwright) confirms the pages contain no script, image, iframe or object, open no dialog, and make no request but the page and its stylesheet.

### Approvals bound to content (core, migration 0014)
- **What is bound:** an approval-gated tool computes its exact content (`actionContent`): full recipients, exact bodies, template, and pinned versions. The request stores its hash and a masked view. The operator sees the view, and approving submits that hash. The database refuses any other hash (WF100), requires the operator's name, and requires a reason to reject.
- **At send time:** the gateway recomputes the content. If it differs from what was approved, the approval is voided (`approval_voids`) and nothing is sent; a new approval is needed. A void approval can be neither decided nor used.
- **Existing rules unchanged:** decisions are still made only by `wf_human` through the approval guard, and each approval is still used at most once. The console never approves on its own: approving is always an operator POST.
- **Edit:** editing a drafted proposal (removing recipients, choosing another configured offer) writes a new proposal version through `wf.operator_document_put`. Any earlier approval of it becomes void. Report messages are not edited (see Deviations).

### Gate promotion
The orchestrator may ask to move a gate from observe to enforce, with evidence (`wf.request_gate_promotion`). Only the operator decides (`wf.decide_gate_promotion`, which calls `set_gate_mode`).

### Uploads
- **Limits:** at most 2 MB (checked while reading), a `.csv` name, a text content type, UTF-8, no NUL bytes, and no zip, xlsx, ole or PDF signatures.
- **Parsing:** files are parsed as data with a strict CSV parser and named columns checked with zod. Missing columns are listed. Money is converted from text to integer paise. An empty required cell is an error, never a guess, and totals must add up.
- **Storage:** imports are stored only as versioned project documents of the chosen client, through `wf.operator_document_put` (kinds `import` and `proposal` only, audited, always marked untrusted). They are never stored on the file system. The file name is displayed (escaped) and never used as a path.
- **Use:** a client whose data source is `export` reads only its own latest import. Every report built from it must say "uploaded export, not live" and give its date range (`bi.export_disclosed`).

### Test runs cannot send
- **No outside tools:** the test-run registry holds only compute tools and the artifact tools, and is checked at construction to contain nothing outside-acting or approval-gated.
- **No publish step:** the plan has a single draft task.
- **Separate engine:** the engine claims only `bi-test-report-agent` tasks.
- **No real model:** the drafting agent is a deterministic fixture agent, not a model. The page shows the exact message that would be sent after publishing and approval; its share link is only created at publish time.

## Deviations from the request
- **No edit for report sends.** "Edit" is offered for drafted proposals only. A report message is an approved template plus a link to the verified report, so editing it would mean free text. To change a report, the operator rejects it and re-runs.
- **"Live" sources cannot be enabled.** No real source adapters exist, so the "use a real source" option is shown disabled, and a client set to `live` gets "data unavailable".
- **The monthly fee is in USD.** Costs are in USD, so the fee is entered in USD to compute the margin without inventing an exchange rate.
- **Phone masking in outside text is a pattern.** It masks standalone numbers of 9 or more digits, so an unusually formatted phone number in a note might be missed. Tool-built recipients are always masked.

## Consequences
- New WF code WF100 (approval decision rules).
- Operator-written documents have no task (`source_task`, `objective_id`, `fence_token` are NULL); a constraint keeps the three together.
- Sessions are in memory: one process, logged out on restart.
