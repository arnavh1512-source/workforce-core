# Design: the owner's console

## The owner's console

The control room of a street of companies, in the family of the company site (`apps/workspace-look/DESIGN.md`) and close to
the owner's town (`apps/owner-town`): warm cream panels with round corners, Fredoka headings, the department signs, colours
and buildings. It is a place of work first. No scripts, no style attributes, nothing from outside.

| Part | Where |
|---|---|
| Frame: directory, way back, title, one main action, phone menu and foot bar | `src/console/frame.ts` |
| Stylesheet and the named font files | `src/console/look/` |
| The plain home (greeting, "Needs you", what the pages bring) | `src/console/home.ts` |
| Companies on the home, the work chart | `src/workspace/owner-home.ts`, `week-chart.ts` |
| Companies, add one, one company | `src/workspace/owner-companies.ts`, `operator.ts` |

### Rules
- Every page of the console has the same frame. The directory is dark, grouped, with a count of what waits. The current page
  is marked by a bar, a light background and `aria-current`, not by colour alone.
- Every page but the home says "Back to home" at the top, so that a page opened from the town has a way back.
- The home is at `/` and at `/simple`. It says in words everything the town shows, for phones, slow computers and screen
  readers. When the town takes `/`, that is one route in `domains/shopify-bi/src/console/server.ts`, and `/simple` stays.
- A place for the "The town / Simple page" switch: the `viewSwitch` option of `layout`, at the top right of the page.
- Main buttons are raspberry, one to a form. Buttons in rows and tiles are plain. Stopping agents is red; disabling a company
  is outlined red. These are set by the stylesheet from the form's address, so forms did not change.
- A state is a word with a drawing and a colour. A zero is left out, or shown as a dash. Failed work is striped in charts.
- The owner sees numbers and company names only (ADR-0080). The home reads `ws_owner_overview` and `ws_owner_company_work`;
  there is no new database function.
- The policy gained one thing: `font-src 'self'`, for the company site's two typefaces, served from a list of file names.

### Not done
- The chart by week has asked, finished and failed. Accepted work is known only as a total for 30 days, so it is said in words.
- Older engine pages (runs, checks, alerts, rule changes) have the frame and the styles; their tables are as they were and
  scroll inside themselves on a phone.
