# ADR-0049: Feedback from companies, the owner's final review, and payments

**Status:** Implemented with made-up data only (2026-12-23). No model, payment provider or key is connected. Code: migration 0040, `src/feedback/`, `src/workspace/feedback-{routes,pages}.ts`. On ADR-0042 and ADR-0047.

## Context
The maker of the app needs to hear from companies what to improve, without seeing into them, and to see what they have paid.

## Decisions
1. **What leaves a company:** the masked text, rating, topic, company and day. Never the person, department, files or internal ids. Each item has its own running number for the owner.
2. **Masking** (`mask.ts`): email addresses and anything else written with `@` are removed; account, card, ID, phone and any number of seven digits or more are masked. Names cannot be found for certain. The person is told so and sees the exact text before it is sent. Only the masked text is stored; the database refuses an email address or nine digits in a row.
3. **Topics** are a fixed list of pages and agents. Departments are not topics.
4. **Withdrawing** works at any stage. From then on the owner's functions neither show nor count the item; a review says how many went since it was made. The person still sees their own, marked withdrawn; a company admin sees that one was withdrawn, not its text.
5. **The check** is by rules: clear, duplicate (a repeat by the same company on the same topic) or unclear, with a reason. Unclear asks the author one question, through their notices. The text is only counted and compared.
6. **The model step** (`model.ts`) may only name the kind of a clear complaint the rules could not place. No app passes it a provider, so it is off; only fakes have run it.
7. **The Trainer** (`trainer.ts`) proposes, per topic and kind, a lesson for an agent or "needs a change to the app", from templates.
8. **The final review** groups clear, not praising, not already approved feedback by topic and kind; most companies first, then the worst rating. Counts are computed from the items every time they are read. It is made on request or weekly (`pnpm feedback:weekly`), one at a time, and not twice for the same items.
9. **Decisions** are approve, not now or ask, with a reason; append-only, with undo (which brings back the decision before). Only the newest review can be decided. Approving queues the lesson in the sense that it is listed; nothing changes an agent.
10. **The owner reads through `wf.ws_owner_*` only.** None reads people (but for one look at whether an author can still be told a question is waiting), departments, files, parcels or changes.
11. **The data feed** is `GET /owner/dashboard.json` in the operator console (`docs/owner-dashboard.md`). A console page can only send HTML, and the console's server is not changed: the app that starts the console remembers each response (`raw-response.ts`), and the page handler writes the JSON after the console's own host and sign-in checks.
12. **Payments** are integer paise, INR. The provider is behind a reader with one method, which lists. A record that is not exactly right is rejected and reported, never rounded or guessed. One row per provider id; a status never goes back; a refunded amount never shrinks; the same id with another amount, reference or time is a conflict and changes nothing. A payment belongs to the company whose plan has its reference, worked out when read.
13. **Company removal** removes its feedback (foreign keys cascade). Payments stay. A disabled company's feedback is hidden until it is enabled.

## Limits
- A name, or a number written in words, can pass the masking.
- Similarity is by shared words: two wordings of one wish may count twice within a company, and grouping across companies is only by topic and kind, so one group can hold different complaints.
- The kinds are found by English words; other languages are "other".
- Checking happens when the owner presses the button or a review is made, so a follow-up question waits until then.
- There is no real payment adapter. A sync reads what a reader gives it; refunds of payments older than the `since` it is asked for are not seen.
- Changing a company's reference moves which payments match it.
- Decisions about "ask" are recorded only; nothing is sent to the company.
- Rolling back 0040 drops all feedback, reviews, decisions, plans and payments.

## Tests
`test/unit/feedback.test.ts`, `test/db/workspace-feedback.test.ts`, `apps/test/db/workspace-feedback-http.test.ts`, `workspace-demo.test.ts`, the function table in `test/db/workspace.test.ts`.
