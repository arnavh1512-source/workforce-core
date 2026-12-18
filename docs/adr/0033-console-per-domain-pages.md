# ADR-0033: One console, pages registered per domain

**Status:** Accepted (Sales batch 0). Code: `src/console/html.ts`, `src/console/body.ts`, `src/console/pages.ts`, `domains/shopify-bi/src/console/server.ts` (`pages` option). Composition root: `apps/` (from Sales batch 7).

## Context
The operator console (ADR-0025) was built inside the Shopify BI domain. The Sales and Diagnosis domains need pages in it too: a pipeline board, lead detail and a digest for Sales, and uploads, findings and reports for Diagnosis. The spec offered two options:
1. **Move the console to shared code**, with each domain registering its pages.
2. **Register Sales pages from BI.**

Option 2 would make BI import Sales, which breaks the boundary rule (no domain imports another, `test/unit/boundaries.test.ts`).

A full move of the console is also costly now:
- The console is about 2,700 lines that are deeply tied to BI: clients, CSV import, test runs and approvals of BI actions.
- Its sign-in files are owned by the owner in CODEOWNERS, and moving them changes the paths CODEOWNERS names.

## Decision
1. **The generic parts move to the engine side, in `src/console/`:**
   - `html.ts`: escaping, `untrusted()`, tables, the CSRF field and the page shell. The shell's nav is now a parameter.
   - `body.ts`: form and upload parsing with size limits.
   BI's `html.ts` and `body.ts` re-export them, so BI's behaviour and imports are unchanged. BI keeps its own nav list.
2. **Domain pages are data.** `src/console/pages.ts` defines `DomainPages`: a domain name, nav links and routes.
   - A route handler gets a narrow `PageContext`:
     - the operator's name;
     - the CSRF token;
     - `page()` and `redirect()`;
     - `form()` and `multipart()`, which check the CSRF token first;
     - `audit()`.
   - It gets no session object and no way around the checks.
3. **The hosting console checks pages at startup** (`validatePages`):
   - the domain name is a slug;
   - it is not a path the console already serves, judged by the first path segment of every core route;
   - every nav link and every route is anchored under `/<domain>/`;
   - routes may not use the `i` or `m` flags;
   - only GET and POST are allowed;
   - no domain is registered twice.
4. **Every domain page needs a login.** POSTs need the same origin and the session's CSRF token, exactly like core pages. Errors use the same generic error page.
5. **A composition root in `apps/` wires the domains together.** For example, the BI console plus Sales pages plus Diagnosis pages. Only `apps/` may import more than one domain. The boundary test now also checks that neither `src/` nor any domain imports `apps/`.
6. **Today the BI console hosts the other domains' pages.** Moving the rest of the console (sign-in, sessions, Needs-me, approvals) into `src/console/` is deferred, because:
   - it needs the owner to update CODEOWNERS for the sign-in files;
   - nothing breaks while BI hosts the pages.

## Consequences
- Sales and Diagnosis add pages without importing BI, and BI never imports them.
- A domain cannot shadow `/login`, `/approvals/...` or any other core page, and cannot add a page without a login.
- The console's look and safety rules stay in one place.

## Tests
- `test/unit/console-pages.test.ts`: the validation rules (bad names, taken paths, links and routes outside the prefix, unanchored routes, flags, methods, duplicates).
- `domains/shopify-bi/test/db/console-pages.test.ts`: a stand-in domain registered in a real console:
  - login required for GET and POST;
  - its nav shown on every page;
  - outside text escaped;
  - a wrong CSRF token and a cross-origin POST refused;
  - a good POST recorded as the operator and audited;
  - a takeover of `/approvals` or `/login` refused.
- `test/unit/boundaries.test.ts`: `apps/` is the only place that may import several domains.
- All existing console tests pass unchanged.
