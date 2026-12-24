# ADR-0064: One briefing that every answer about a company shares

Date: 2026-12-24. Status: works in the bench with stand-ins; **not yet run on a real model**, not yet in the company site. Builds on [ADR-0063](0063-company-advisor.md).

## Why
The owner read the first twelve answers and scored them 8 of 10. What had to change before a client sees one:

1. An owner who asked about sales was not told that a contract renews itself in eight days, that backups had failed for two weeks and that people who left still had access. (In the exam those files were kept in a separate set, so the agent could not have seen them; but nothing in the product made sure either.)
2. The return rate of one product was 37.79% in one answer and 36.66% in another: with and without cancelled orders.
3. Nobody weighed all plans against the one bank account.
4. Answers were too long.
5. A right figure stood under a wrong label.

## What
- **`company-briefing`** reads all files once and writes three things: `alerts`, `rules` and `cash`. It is kept with the files and made again when they change or after 7 days. If it cannot be made, answers say that urgent matters were not checked.
- **Alerts are put on every answer by code**, under the short answer, the most pressing first, with the days left worked out by code. The owner sees all of them; a department sees its own.
- **Rules are one agreed way to count each number.** The agent gets such a number by name (`agreed_figure`). Code compares every cited figure, and what it was calculated from, with the rules, and refuses one that counts the same thing another way. The answer says how its numbers are counted. A rule once agreed is not changed by a later briefing.
- **Cash lines** go to every answer for the owner and Finance: the balance, what is due, what is planned, what is owed.
- **A short answer first:** the answer and at most three actions; at most six short sections below.
- **The reviewer reads every draft**, the last one too, and compares the noun in the words with the columns and filters behind the figure. After three rounds, what it still doubts is said on the answer.

## Known limits
- A rule catches the same sum with other conditions, and a rate worked out by hand from two counts. A number built in another way (another column, a sum of rows typed as names) is not recognised; the reviewer may see it.
- Whether the alerts are complete rests on the briefing agent. The exam checks three that a sales question would never open.
- The owner should confirm the rules once. There is no page for that yet.
- Same question, two askers: the facts now agree, but the order of advice can still differ.
