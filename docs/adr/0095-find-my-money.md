# ADR-0095: Find my money

**Status:** Implemented with made-up lists only (2026-12-27). Code: `src/find-money/`, `src/workspace/find-{pages,routes,worker}.ts`, migration 0077_find_money. On decisions 60 and 66, ADR-0071 and ADR-0093.

## Context
It is the one offer ("Find my money, four weeks") and was not built as one thing. The research the owner brought says: pick one job that can be counted, measure it every week, follow up. A list of who owes money alone is sold by others for a hundredth of our price. What they do not have is the reason, from another department's list, and what became of it.

## Decision
1. **Fixed figures by code, the same every week. No AI, no cost.** Four lists: outstanding, stock with ages, purchase register, sales register with cost. A list is known by its columns, also as Tally writes them (headings above, "12,500.00 Dr", "1-Apr-26"). One that is not known is not used, and an admin can leave one out.
2. **Three figures that are never added together:** late from customers; lying in stock that does not move (its value, not a loss); paid too much or sold too low (bills entered twice, dearer than before, below cost). The rules are in one place, `RULES`, and the page says them.
3. **What may be the reason** comes from complaints, credit notes and the dispatch log, matched by the customer's name. The page says "may be". An order held back for payment is not a reason: it is what comes of it.
4. **A list has a day.** Figures are of the day the list was added, never of today. For what is open or in stock only the newest list counts; registers go on from file to file, and rows that are in two files count once.
5. **The first week is kept** and stands beside each later one.
6. **Every case gets a person, a day and an outcome.** The case is the same case next week. A promise counts as broken only when a newer list still has it. "Do these first" holds three: broken promises, then the largest nobody has.
7. **What the lists show and what people say stay apart,** and the page does not claim the money came because of us. What an admin marks as not right is in no figure, of either week.
8. **Who sees it:** company admins, because it joins every department's lists. A person given a case sees that case, with its reasons. Their notice names nobody. Opening all lists to make the figures is written in Changes, once each time.
9. The figures are made when an admin opens the page and a list or the week is new.

## Limits
- **Not tried on a real company's lists.** Real Tally exports will show forms we do not know yet.
- The fifth list, GSTR-2B, is not here: nobody has shown us yet what it brings, and the plan does not promise it.
- An ageing list with only columns such as "0-30, 31-60" and no due dates is not understood.
- Two outstanding lists of two branches: only the newest counts. Put them in one file.
- A customer spelled differently in two lists is two customers. "Pvt Ltd", "M/s", capitals and dots do not matter.
- If no admin opens the page in a week, that week has no picture.
- A bill with the same item and amount twice on purpose is shown as entered twice; the page says to look at the bank.
- Bill numbers of nine digits or more are masked before anything reads them, so two of them are never called the same.
- Ambrose does not read these figures yet, and the town does not show them.

## Tests
`test/unit/find-money.test.ts`, `test/db/find-money.test.ts`, `apps/test/db/find-money-http.test.ts`, the function and route tables.
