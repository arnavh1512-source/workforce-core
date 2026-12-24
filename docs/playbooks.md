# Playbooks: the agents' know-how

A playbook is one short note on how to do one job well: what good looks like, the steps, the checks, common mistakes, and when to ask a person. They are in `playbooks/<department>/<topic>.md`. You can read every one.

This is **not model training**. The note is added to the agent's prompt, after its own instructions. It is advice, not an order: it cannot change what an agent may do, what it returns, or any check.

**Nobody has reviewed them yet.** Each file says `reviewed_by: not yet reviewed by a person`. The department agents used them in the exam with real AI; whether answers are better with them than without has not been measured.

## See them
`pnpm playbooks` lists each one with its version, review date and whether it is on. It ends with an error if one is past its date.

## Correct one
1. Edit the file. Keep the five parts: `Good:`, `Steps:`, `Checks:`, `Mistakes:`, `Ask a person:`.
2. Raise `version` by one.
3. A number, price or statistic needs a source number at the end of its line, such as `[1]` (the first source listed). Law and tax figures need an official source.
4. Once you have checked it, put your name and the date in `reviewed_by`, and move `review_by` forward (at most 6 months after the newest "read" date for law and tax, 12 for the rest). Update the "read" date only if you read the source again.
5. Run `pnpm vitest run --project unit test/unit/playbooks`. A broken file stops the agents that use it from loading, and says why.

## Switch off
Edit `playbooks/switches.json`, then restart.
- All of them: `{"enabled": false, "off": []}`
- One: `{"enabled": true, "off": ["sales-follow-up"]}`

A misspelt name is refused, so you cannot think something is off when it is not.

## Review dates
Past its date, an ordinary playbook is still used and a warning is printed. A **law or tax** playbook is left out, and the agent is told it was left out. This is decided when the program starts.

## Give an agent a playbook
Add `"playbooks": ["..."]` to its definition and raise the definition's version. The playbook's `for` line must name that agent or its role. At most about 1,500 tokens of notes per agent, and two notes for a small model. For the department agents, change `domains/diagnosis/agents/build-advisor.ts` and run it. They can also open any note themselves while they work.

The verifier has none on purpose.

## What is recorded
Each run keeps the id, version and a fingerprint of the text of every playbook it used.

## Compare with and without
`pnpm evals:run` has a "Playbooks on and off" part. It uses stand-ins, so it shows cost and wiring, not quality. A real comparison needs a real model and the owner's yes to the cost.

## Law and tax
These notes are summaries to help an agent notice things. They are **not advice**. Check with a professional.

| Playbook | Read from | Please check |
|---|---|---|
| `invoices-gst-invoice` | CBIC rule 46 and part A of the CGST Rules | That the copies read are the latest; e-invoicing and HSN limits |
| `invoices-small-supplier-terms` | MSMED Act 2006; PIB note on the 2026 amending bill | Whether the 2026 amendment is in force and changes anything |
| `legal-personal-data` | DPDP Act 2023; PIB note on the 2025 Rules | Which duties have started |
| `marketing-honest-claims` | CCPA advertising guidelines 2022 | Later changes and sector rules |

**Left out because an official page could not be opened or confirmed:** labour codes and the ban on gender discrimination in hiring; TRAI rules for marketing calls and texts; income tax, TDS and GST due dates and rates.
