# ADR-0030: Rule hygiene for the improvement loop

**Status:** Accepted. Enforced by the database (add-on batch C). Code: migration 0023, `src/improve/policy.ts`, `src/improve/store.ts`, `domains/shopify-bi/src/improve/loop.ts`, the console improvements page, `src/tools/board.ts`.

## Context
The improvement loop (ADR-0026) turns failures into prompt rules. Unchecked, rules pile up:
- each one is added after a single bad day;
- none is ever removed;
- rules contradict each other;
- a rule stays after the evidence behind it turns out to be wrong.

The prompt grows, quality drifts, and nobody can say why a rule is there.

## Decision
1. **A new rule needs evidence and a person.**
   - Applying a change needs at least 2 pieces of evidence that are not withdrawn (WF109).
   - It must be applied by a person: the system role gets WF108.
   - The loop now marks a change "recommended" and queues it. A person applies it from the console.
2. **Caps on active rule lines.** A prompt-wording change is refused (WF110) if active rule lines would exceed:
   - 5 per agent;
   - 12 per client;
   - 10 global.
   Client notes are data, not rules, and are not counted.
3. **Every rule has a sunset date.** The default is 30 days after it is applied. After the sunset it stops being active, unless a person re-justifies it (`wf.improvement_rejustify`, `wf_human` only, 1 to 90 days, with a reason).
4. **A withdrawn notice flags the rules that depend on it.**
   - A person can withdraw a failure notice that was wrong (`wf.withdraw_failure`).
   - Every applied or queued change that cites it is flagged, with the reason.
   - The console shows the flag, and the change can no longer count that evidence.
5. **Churn is tracked.**
   - `wf.rule_churn` counts rules added and deleted per week.
   - `pruneReport(from, to)` lists rules that are near their sunset, flagged, or never confirmed. The console shows it every week.
6. **Shared boards take raw evidence only.**
   - Agents post to `wf.board_posts` only through `post_evidence`.
   - A post is a verbatim quote from an artifact version. The database checks that the quote is in that version (WF111).
   - A post copies the artifact's trust (taint).
   - Posts are immutable.
   - There is no free-text "lesson" an agent can write for other agents.

## Not done, deliberately
- **Caps count lines, not meaning.** Two rules that say the same thing in different words both count. A person reviews them in the prune report.
- **There is no automatic deletion.** A rule past its sunset stops being active, but it is kept for the audit trail.

## Tests
- `test/db/rule-hygiene.test.ts` (6 tests): the evidence minimum, the system refused, the caps, sunset and re-justify, withdraw and flag, the board quote check.
- The console test (Re-justify and Withdraw forms).
- The B6 tests, updated to "recommended, then a person applies".
- 14 mutants caught.
