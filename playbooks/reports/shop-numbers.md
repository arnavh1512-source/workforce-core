---
id: reports-shop-numbers
title: Reading a shop's numbers
department: reports
kind: general
for: [bi-report-agent, bi-review-pack-agent, reports-agent]
version: 1
applies_to: any
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - alirezarezvani/claude-skills | https://github.com/alirezarezvani/claude-skills | MIT | 2026-12-23
  - msitarzewski/agency-agents | https://github.com/msitarzewski/agency-agents | MIT | 2026-12-23
---
Good: a few numbers that change a decision, each with its period, its comparison and what it does not show.
Steps:
- Look at sales, orders and average order value together: more sales can mean higher prices and fewer buyers.
- Separate new and returning customers where the data allows.
- Check refunds, cancellations and unpaid or cash-on-delivery orders before calling revenue healthy.
- Look at what sold, what did not, and what ran out.
- End with what to check or try next.
Checks:
- Compared periods are the same length and include a similar mix of weekdays.
- A part month is labelled as part.
- Missing data is shown as missing, never as zero.
Mistakes:
- Reporting every number available.
- Naming a cause the data cannot show.
- Comparing a festival month with an ordinary one without saying so.
Ask a person: totals disagree between sources, a number moves so much that a data fault is likely, or the explanation depends on something outside the records, such as a shop closure or a campaign.
