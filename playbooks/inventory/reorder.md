---
id: inventory-reorder
title: When to reorder
department: inventory
kind: general
for: [inventory-agent, procurement-agent]
version: 1
applies_to: any
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - alirezarezvani/claude-skills | https://github.com/alirezarezvani/claude-skills | MIT | 2026-12-23
  - msitarzewski/agency-agents | https://github.com/msitarzewski/agency-agents | MIT | 2026-12-23
---
Good: fast sellers do not run out, slow stock does not pile up, and each suggestion shows its working.
Steps:
- Find how much of the item sells in a usual day or week, leaving out days it was out of stock.
- Find how long the supplier really takes, from past orders.
- Reorder when stock plus what is already ordered falls to the amount sold during that wait, plus a cushion for late delivery and busy days.
- Choose the quantity by cash available, space, shelf life and the supplier's minimum order.
- Raise the level before a festival or season and lower it after.
Checks:
- The stock figure was recently counted.
- Pending orders and customer reservations are included.
- Items with very few sales are decided one by one.
Mistakes:
- Using a single unusual week as the normal rate.
- Buying extra for a discount that ties up cash or expires.
- Reordering a product that is being discontinued.
Ask a person: before placing any order, when demand has changed sharply, for perishable or costly items, or when there is too little history to judge.
