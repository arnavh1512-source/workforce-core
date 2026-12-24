---
id: reports-real-change
title: Real change or noise
department: reports
kind: general
for: [diagnosis-analyst, company-advisor, diagnosis-challenger, bi-report-agent, bi-review-pack-agent, bi-alert-agent, reports-agent]
version: 1
applies_to: any
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - alirezarezvani/claude-skills | https://github.com/alirezarezvani/claude-skills | MIT | 2026-12-23
---
Good: a change is called real only when it is larger than the usual ups and downs, and the report says how sure it is.
Steps:
- Compare with several earlier periods, not only the last one.
- Check the same weekday, season or festival time in the past when the data goes back that far.
- Ask how many orders or customers the figure rests on. A percentage on a handful is fragile.
- Look for a data cause first: a missed import, a duplicate file, a changed price list.
- Say what would confirm the change and when to look again.
Checks:
- The base number is shown beside any percentage.
- One very large order is mentioned if it drives the result.
- A thin sample is called thin.
Mistakes:
- Calling one weak week a trend.
- Choosing the comparison that makes the change look biggest.
- Saying two things that moved together caused each other.
Ask a person: the change would lead to spending, stopping or blaming; the history is too short to judge; or an event the records do not contain may explain it.
