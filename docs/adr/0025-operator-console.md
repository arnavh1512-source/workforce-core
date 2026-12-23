# ADR-0025: Operator console

**Status:** Accepted. Implemented with fakes, recorded fixtures and uploaded exports only (no real sources, no real sends). Code: `domains/shopify-bi/src/console/`, migration 0014, gateway content binding.

## Context
The owner needs one place to see what is waiting on them, decide approvals, watch runs, check the verifier, costs and alerts, run test reports, import data exports, and manage clients. The console handles the most sensitive decisions in the system: whether a message goes to a customer. It also renders outside text: customer notes, product names, imported cells and model-written report text.

## Threat model
- **Users:** one trusted operator. Clients never use the console.
- **Network:** it binds to a loopback address: 127.77.0.1 on Linux, 127.0.0.1 elsewhere (any 127.x address counts as loopback). Any other address must be set explicitly (`allowNonLoopback`, `WF_CONSOLE_ALLOW_NON_LOOPBACK=1`), and then belongs behind TLS (`WF_CONSOLE_SECURE_COOKIES=1` marks cookies Secure).
- **Database:** the console runs as a dedicated login, a member of `wf_human`, `wf_orchestrator` and `wf_worker` only. It refuses to start as a superuser, a BYPASSRLS role or the owner of the `wf` schema (review C5).
- **Attackers considered:**
  - another website the operator visits (CSRF, clickjacking);
  - anyone who can type a customer note, product name, CSV cell or campaign name (stored XSS, prompt-style text in pages);
  - a password guesser on the machine;
  - a malicious or malformed upload;
  - a page using DNS rebinding to reach the console under its own host name;
  - another program on the same machine that sets cookies for the console's address.
- **Out of scope:** a compromised operator machine or database superuser, and the operator acting in bad faith.

## Decisions
### Authentication and sessions
- **Password storage:** a single operator account. Only an scrypt hash (N=2^15, r=8, p=1, 16-byte salt) is stored, in a file outside the repository: `pnpm console:passwd` refuses a path inside it and writes mode 0600. The minimum length is 12. Comparisons are constant-time.
- **Login limits:** after 5 failures per client address, or 20 overall, within 15 minutes, every login is refused with 429, even with the right password. Failures are audited; the password never is.
- **Parallel logins (security review M1):** login checks run one at a time and each is counted before the next starts, so requests sent together cannot pass the limit. Past the limit no password is hashed.
- **Login checks:** the password check always runs, even for a wrong username, so the response time does not reveal the username. A failed login records only whether the username matched, never the typed username (review C11).
- **Login form:** it carries its own token (a cookie scoped to `/login` plus a hidden field), against login CSRF.
- **Sessions:** a random 256-bit id in an HttpOnly, SameSite=Strict cookie. They expire after 30 idle minutes or 8 hours, and are held in memory, so a restart logs out.

### Every request
- **Host:** a request whose Host header is not the bound address, `localhost` or a configured name (`WF_CONSOLE_ALLOWED_HOSTS`) is answered 421 before anything else. This stops DNS rebinding (review C3).
- **Cookies:** a malformed cookie is ignored, never an error (review C4).
- **Errors:** an unexpected error shows a generic page with a reference. The details go to the console's log (stderr), phone-masked (review C15).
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
- **Edit:** editing a drafted proposal (removing recipients, choosing another configured offer) writes a new proposal version through `wf.operator_document_put`. Report messages are not edited (see Deviations).
- **After an edit (review C1, migration 0015):** in the same transaction, every approval of that proposal that was not used yet, pending or approved, is voided through `wf.operator_void_approval` (audited, with the operator). A task waiting on one of them continues and asks again. `send_approved_draft` refuses any version that is not the latest before it requests an approval, and checks again when it sends. A removed recipient can therefore never be messaged, however often an older version is tried.
- **All recipients are shown (review C12):** the view stored with a draft-send approval lists every recipient, masked, and the page shows them all. The view may hold up to 1 MB (0015).
- **Approvals that are not sends (review C8):** an approval with no content to hash, such as accepting an escalated task's best attempt with caveats, is decided on its own form with a required note. Accepting with caveats completes the task on the attempt with the fewest unmet criteria (the `wf._best_attempt` rule), through `wf.resolve_blocked`. Send approvals are decided only by their content hash.

### Gate promotion
The orchestrator may ask to move a gate from observe to enforce, with evidence (`wf.request_gate_promotion`). Only the operator decides (`wf.decide_gate_promotion`, which calls `set_gate_mode`).

### Uploads
- **Limits:** at most 2 MB (checked while reading), a `.csv` name, a text content type, UTF-8, no NUL bytes, and no zip, xlsx, ole or PDF signatures.
- **Parsing:** files are parsed as data with a strict CSV parser and named columns checked with zod. Missing columns are listed. Money is converted from text to integer paise. An empty required cell is an error, never a guess, and totals must add up.
- **Storage:** imports are stored only as versioned project documents of the chosen client, through `wf.operator_document_put` (kinds `import` and `proposal` only, audited, always marked untrusted). They are never stored on the file system. The file name is displayed (escaped) and never used as a path.
- **Use:** a client whose data source is `export` reads only its own latest import. Every report built from it must say "uploaded export, not live" and give its date range (`bi.export_disclosed`).
- **Personal data (security review M6):** account, card, ID and phone numbers are masked in notes, tags, return reasons, unknown payment values and unused column names before an import is stored, using the shared `maskSensitive` and `maskPhones`. A customer id is stored as a one-way reference per client.
  - The reference is a keyed hash (ADR-0045): set `WF_BI_CUSTOMER_KEY` (`openssl rand -hex 32`) for the console. Without it an export with customer ids is refused. References stored before the key have no "k" after the client id; see ADR-0045.
  - Not masked: names, addresses and emails inside notes, order numbers, and the file name. Imports stored before this change keep their raw text until a person removes them.
- **Orders and returns together (review C2, C6):** before anything is stored, the new file is checked together with the stored other half. Orders that no longer fit the stored returns are refused, unless the operator ticks "Discard the stored returns", which stores an empty returns version alongside. If the orders export already shows a refund for an order, the returns for that order must add up to exactly that amount and are not added again; any difference is an error.
- **Never stops the console:** if a stored state cannot be loaded anyway, that client's tools say "data unavailable: …" with the reason, and the Clients page shows it. Startup and other clients are unaffected. Storing and loading are reported separately.
- **Local days (review C7):** a client's day and week are its own local ones. Sources are wrapped so each fetch is widened by a day each side, timestamps are rewritten in the client's offset, and records are kept by local day. This applies to every tool, the verifier and the scheduler. Import ranges are in local days too.

### Forgiving CSV import (orders exports)
- **Required columns:** only order id, date, total and payment method (COD or prepaid). Every other column is optional.
- **Missing data is never filled in.** A field whose column is not in the file is recorded as not in the data (`columns` on the stored import). The source then reports it (`absentOrderFields`):
  - Each computation declares the order data it needs (`COMPUTATION_NEEDS`); weekly metrics decide per metric (`WEEKLY_NEEDS`). A computation that lacks data answers "data unavailable: needs <column>".
  - Gross sales without a Subtotal column is the sum of order totals, and average order value without refund data is order totals divided by orders. Both state this in their method, and the report labels them "(from order totals)".
  - The orders read tool leaves absent fields out of each record and lists them in `notInData`, so a placeholder is never read as a value.
  - A returns export makes refunds known: an order that is not in it had no return.
- **Column mapping:** an orders upload first shows the file's columns with sample values. The operator chooses what each column is. Shopify names and common variants (Order No, Order ID, Date, Amount, Payment, Pincode, Zip, and others) are only pre-selected as suggestions, and nothing is stored until the operator submits the form.
  - The mapping is saved for that client, as a versioned document of that client only (`import` / `mapping-orders`).
  - It is applied again only to a file with exactly the same columns, unless the operator ticks "Review the column mapping".
  - Columns not mapped are listed on the form and on the stored page; they are never dropped silently.
- **Values:**
  - Dates: Shopify's format, ISO, YYYY-MM-DD, and Indian formats (16/11/2026, 16-11-2026, 16.11.2026, 16 Nov 2026), with an optional time. A time without a zone is the client's local time.
  - Amounts: rupee signs, "Rs" or "INR", and Indian or Western digit grouping.
  - Payment: COD, Cash on Delivery, Prepaid, UPI, Paid, the common gateways and card names.
- **Ambiguous values are asked about, never assumed:**
  - A numeric date whose day and month fit both orders (05/06/2026) makes the form ask how the file's dates are written, with no default.
  - A payment value outside the known names (for example "Cash" or "Partial COD") must be set to COD or prepaid.
  - A file that mixes the two date orders is refused.
  - The answers are saved with the mapping.
- **Unchanged safety rules:** CSV only, the size limit, inert hostile text (headers, samples and values included), per-client storage and mappings, the "uploaded export, not live" label, and no guessing of missing values.
- **Report sections:** the weekly report's sections and their needs come from the same declarations (`report/sections.ts`). The import page and the stored page show, per client, which sections the uploaded data supports and what each missing one needs.
- **Pending uploads:** an upload waiting for its mapping is held in memory for at most 30 minutes, only for the operator who uploaded it, and at most 20 at a time. A restart drops it; the operator uploads again.
- **Returns exports** keep their fixed format (Order, Return date, Refund amount, optional Reason).

### Test runs cannot send
- **No outside tools:** the test-run registry holds only compute tools and the artifact tools, and is checked at construction to contain nothing outside-acting or approval-gated.
- **No publish step:** the plan has a single draft task.
- **Separate engine:** the engine claims only `bi-test-report-agent` tasks.
- **No real model:** the drafting agent is a deterministic fixture agent, not a model. The page shows the exact message that would be sent after publishing and approval; its share link is only created at publish time.

### Separate numbers for test runs (review C13, C14)
- Test runs are left out of the verifier's per-week counts and of per-report and per-week costs, and are listed on their own. They still count against the month's margin: fee minus reports minus test runs.
- "Stuck" means no status change for 30 minutes. Heartbeats move `updated_at`, so it is not used.

## Residual risks
- **Shared loopback outside Linux.** On macOS and Windows the console binds 127.0.0.1, which it shares with other local programs. Cookies are not port-scoped, so another program on this machine can set or overwrite the console's cookies. That can log the operator out, but it cannot forge a session or a CSRF token: both are random and checked on the server. The CLI warns about this at startup.
- **Phone masking in outside text is a pattern** (see Deviations).
- **Sessions are in memory:** a restart logs the operator out.

## Deviations from the request
- **No edit for report sends.** "Edit" is offered for drafted proposals only. A report message is an approved template plus a link to the verified report, so editing it would mean free text. To change a report, the operator rejects it and re-runs.
- **"Live" sources cannot be enabled.** No real source adapters exist, so the "use a real source" option is shown disabled, and a client set to `live` gets "data unavailable".
- **The monthly fee is in USD.** Costs are in USD, so the fee is entered in USD to compute the margin without inventing an exchange rate.
- **Phone masking in outside text is a pattern.** It masks standalone numbers of 9 or more digits, so an unusually formatted phone number in a note might be missed. Tool-built recipients are always masked.

## Consequences
- New WF code WF100 (approval decision rules).
- Operator-written documents have no task (`source_task`, `objective_id`, `fence_token` are NULL); a constraint keeps the three together.
- Sessions are in memory: one process, logged out on restart.
