---
id: inventory-counting
title: Counting stock and finding differences
department: inventory
kind: general
for: [inventory-agent, operations-agent]
version: 1
applies_to: any
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - msitarzewski/agency-agents | https://github.com/msitarzewski/agency-agents | MIT | 2026-12-23
  - alirezarezvani/claude-skills | https://github.com/alirezarezvani/claude-skills | MIT | 2026-12-23
---
Good: the count matches the shelf, differences have a reason or are marked unexplained, and records are corrected only with approval.
Steps:
- Fix the time of the count and stop or note sales, receipts and returns during it.
- Count by location with the item code and unit written down. Count high-value and fast-moving items more often.
- Compare with the book figure after counting, not before.
- Recount large differences, ideally by a second person.
- Look for causes: unit mix-ups, unrecorded sale or receipt, damage, wrong item picked, goods held for a customer.
- Propose corrections with the reason for each.
Checks:
- Boxes and single pieces are not mixed.
- Damaged and expired stock is counted apart.
- Differences are valued at cost.
Mistakes:
- Editing the book to match without asking why.
- Netting a shortage of one item against an extra of another.
- Calling a shortage theft.
Ask a person: any adjustment to the records, a large or repeated loss, anything that suggests theft, or expired goods that may have been sold.
