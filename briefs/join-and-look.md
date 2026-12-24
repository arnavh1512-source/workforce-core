# Join the simpler pages, then put look B on them
PART 1, JOIN. Branch work/join starts at work/everything (Outcome, four departments' agents, AI keys: migrations up to 0048). Bring in work/simplify (squash of its tree against `git merge-base work/everything work/simplify`; use cherry-pick of one squashed commit, never merge or reset --hard). Read ADRs 0055, 0056, 0057 first. Twelve files clash.
Rules for every clash:
- PRIVACY WINS. From work/everything keep every `closed`, `theirs`, `companySight`, `NOT_SHOWN`, `own_test`, closed action and hidden name; from work/simplify take words, order, menu, folding and helpers. The simpler side was written before those rules existed: where it shows something the other side hides, it stays hidden.
- Rights, limits, form tokens, checks: the stricter of the two, always.
- Migration 0047_basics becomes 0049_basics. It replaces wf.ws_my_notices: it must contain Outcome's admins-only condition for restricted results, and its down file must restore 0047_outcome's version. Give Outcome's wf._rs_notice the same 14-day condition. No wrapped function of 0046 is replaced.
- `ownerName()` ("AK") also in Outcome's, the agents' and the AI key pages, and in the sentence about test companies.
- The town (apps/town): the Outcome hall and Dash are real; Finance, Sales, Reports and Front Desk say "connected, not tried with a real model"; what the branch marked stays otherwise. "Get help" no longer overlaps "Ask the town".
- Add tests that would fail if the join lost something: every console page for a closed company, with secret words planted in every field (names, reasons, findings, drafts, file names), never shows them; every company page for a person of one department never shows another's.
Then run everything: unit, db (test, apps, domains), chaos, in parts. Commit.
PART 2, LOOK B. briefs/design-apply.md, on this joined version. The samples are on branch work/design (apps/workspace-look/): bring that folder in the same way. Also DESIGN.md's method list and briefs/stars.md.
REPORT: how each of the twelve clashes was solved in one line; what a careless join would have shown; before and after pictures at 1440 and 390 of every page; anything not done.
