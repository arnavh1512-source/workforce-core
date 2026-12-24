Everything that is not on `main` yet, in one pull request. It is a draft while other pieces are still being built; they will be added here. Nothing in it uses a real AI model, payment provider, key or client data.

## In it now
- **Courier and department dashboards** (migration 0039, ADR-0047): departments send files and requests to each other; accept, return with a reason, withdraw, undo.
- **New-file notifications** (0040, ADR-0050): a department's people and the company's admins are told once per department. File names are never shown.
- **File Sorter, Guide, suggestions, questions** (0041, ADR-0048): the Sorter reads masked text and suggests; a person accepts, or an admin allows filing without asking per department. The agent process has its own database role and can only touch its own job.
- **Feedback, final review, payments data** (0042, ADR-0049): masked feedback from companies, checked, turned into one review for the owner. Payments are read only; no real provider is connected.
- **Agent Maker** (0043, ADR-0052): companies describe an agent and what it may touch, get a quote, and nothing is made before a real payment. The database enforces both. Made agents are tested on examples but cannot do real work yet.
- **Stop button** (0044, ADR-0051): stops all agents or one company's; up to 50 files at once; handing over a leaver's files.
- **Help Agent** (0045, ADR-0053): people in a company can message the owner; the system's own alerts arrive in the same place.
- **Fingerprint and QR sign-in** (0046, ADR-0054): passkeys on both sites, backup codes, device lists, a new check before big actions (observed first). Tried only with a simulated device.
- **Outcome department** (0047, ADR-0055): all finished work arrives in one place, carried by Dash exactly once; people see only results of departments they may open; PDF, Word, Excel; the owner's console no longer shows a company's results.
- **The owner's town and the Windows screen crawler** (the owner's private characters are not in the repository).
- **Basics check**: 13 small fixes, and a stranger can no longer lock someone out by guessing.
- **Finance, Sales, Reports and Front Desk agents can be started** (0048, ADR-0057) from "Ask for work", with each company's own AI key. They have only run with stand-ins so far, and every result says so.
- **Backups with a practised restore** (0049, ADR-0058); `docs/when-it-breaks.md` in plain words.
- **Simpler pages and the look "Lobby"** on the whole company site (0050, ADR-0056).
- **The screen helper** has many more activities, forms and friendly games.
- **AI money page** (0051, ADR-0059): what a company's key was spent on, task by task, and what is left. The owner sees the limit and the percentage only.
- **The Guide's tour**, Meet your departments and practice tasks (0052, ADR-0061).
- **A bench for the first real AI runs** (ADR-0062): 89 made-up cases, a limit of 8 dollars per session, a reader with labels.
- **44 playbooks** (ADR-0046): short know-how for the agents, with sources. No person has reviewed them yet.
- **Agent Town**: 23 more characters, 15 places, four key agents that stand out.
- **README**: what this is, how it works, models and costs, departments.
- **Worst-case list** (`docs/worst-cases.md`) and the owner's decisions 13 to 36 (`docs/product-plan.md`).
- **Test setup fix**: two test groups each rebuilt the shared test database while the other was using it. It is now built once per run.

## Branches
`work/everything` is this pull request. Pieces being built have one branch each: none at the moment. They are brought in here after review, then removed.

## Still to be added here
- [ ] First test with a real AI model
- [ ] A key for open-source models, for companies that want it
- [ ] The part that lets made agents do real work
- [ ] The monthly savings summary
- [ ] Late monthly payments
- [ ] Department agents with entry-level or mid-level expertise
- [ ] Joining the town to the real pages

## How it was tested
- One full run of the merged work passed on 2026-12-24 (commit 65f9d1e): 2,924 tests, none failed, 20 skipped, plus typecheck.
- A third run failed in setup, with 278 tests skipped. The cause is the test setup problem above. Three clean runs with the fix are still needed before merging.
- Each part was also tested by breaking its rules on purpose.

## Before merging
- [ ] Three clean full runs on the final version
- [ ] Security review of this change
- [ ] A person reads the four law and tax playbooks

To try it: `pnpm workspace:demo` (steps in `docs/workspace.md`). It makes its own throwaway database.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01SrnwmNVCVK9bvRGGCwcT7W
