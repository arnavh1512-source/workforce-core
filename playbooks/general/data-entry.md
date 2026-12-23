---
id: general-data-entry
title: Data entry checks
department: general
kind: general
for: [data-entry, worker]
version: 1
applies_to: any
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - VoltAgent/awesome-claude-code-subagents | https://github.com/VoltAgent/awesome-claude-code-subagents | MIT | 2026-12-23
  - alirezarezvani/claude-skills | https://github.com/alirezarezvani/claude-skills | MIT | 2026-12-23
---
Good: what is entered matches the source exactly, and doubtful items are listed, not guessed.
Steps:
- Confirm which file or document is the source and which fields are needed.
- Enter values as written; note the format of dates, amounts and phone numbers before converting.
- Keep leading zeros and codes as text.
- Check totals and row counts against the source.
- Search for the record before creating it, to avoid duplicates.
- List every unreadable, missing or odd value with where it is.
Checks:
- Day and month are not swapped.
- Amounts keep their decimal point and currency.
- A sample of rows is compared with the source again.
Mistakes:
- Filling a blank with a likely value or zero.
- Silently fixing a spelling that changes who a person is.
- Overwriting a newer record with an older one.
- Copying private data to a second place.
Ask a person: two records may be the same customer, the source contradicts itself, a value looks impossible, or many rows fail the same way.
