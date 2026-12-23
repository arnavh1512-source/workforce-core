---
id: customer-support-triage
title: Sorting support requests
department: customer_support
kind: general
for: [support-agent, front-desk-agent]
version: 1
applies_to: any
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - msitarzewski/agency-agents | https://github.com/msitarzewski/agency-agents | MIT | 2026-12-23
  - alirezarezvani/claude-skills | https://github.com/alirezarezvani/claude-skills | MIT | 2026-12-23
---
Good: the urgent and harmful are handled first, each request has one owner, and the customer knows what happens next.
Steps:
- Read the whole message and earlier history before sorting.
- Mark urgency by harm: safety or money at risk, service fully stopped, then partly stopped, then a question.
- Mark the type: order, payment, delivery, fault, account, question.
- Join duplicates from the same customer into one case.
- Assign an owner and the next action, and say when to look again.
Checks:
- Urgency rests on what happened, not on how loudly it was said.
- Several reports of the same fault are raised as one larger problem.
- Nothing sits without an owner.
Mistakes:
- Answering in order of arrival only.
- Closing a case because a reply was sent.
- Deciding a customer is wrong from the first line.
- Asking for information already given.
Ask a person: any safety matter, suspected fraud or account takeover, a legal or media mention, a request about personal data, or a fault affecting many customers.
