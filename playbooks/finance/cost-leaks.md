---
id: finance-cost-leaks
title: Duplicate and leaking costs
department: finance
kind: general
for: [diagnosis-analyst, finance-agent]
version: 1
applies_to: any
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - msitarzewski/agency-agents | https://github.com/msitarzewski/agency-agents | MIT | 2026-12-23
  - alirezarezvani/claude-skills | https://github.com/alirezarezvani/claude-skills | MIT | 2026-12-23
---
Good: each suspected leak is shown with the exact records, what it might be, and what would prove it either way. A suspicion is never written as a fact.
Steps:
- Look for the same supplier, amount and date or invoice number appearing twice, including small spelling differences.
- Look for payments without a bill, and bills paid both in cash and by bank.
- List repeating charges such as software, phone lines and subscriptions, and ask whether each is still used.
- Compare the price of the same item over time and between suppliers.
- Check charges, late fees and penalties that could have been avoided.
Checks:
- A regular monthly charge is not a duplicate. Instalments and split deliveries are not either.
- Credit notes and refunds are matched before claiming a loss.
- The same money is counted once, even when two findings touch it.
Mistakes:
- Calling a price rise a leak without asking whether quality or quantity changed.
- Recommending cancellation of something the business depends on.
- Adding up possible savings as if they were certain.
Ask a person: anything that points to a named person doing wrong, a supplier relationship at risk, or a refund that needs to be claimed. State the facts only and let the owner judge.
