# ADR-0077: what a company teaches its agents

Date: 2026-12-25. Status: on the company site with a stand-in for the AI. Code: migration 0065, `memory-pages.ts`, `memory-routes.ts`, `domains/diagnosis/src/advisor/memory.ts` and `playbook.ts`.

## Why
The playbooks ([ADR-0046](0046-playbooks.md)) are the same for every company. A company has its own way, and an agent that asked a question once should not ask it again.

## The line
What is learned from a company is data to the agent, never an instruction. It travels in the input as JSON, like the words of a file, masked and without invisible or direction-changing characters. It changes no permission, tool, limit, check or reviewer: every answer is checked as before. An amount or a web address in a note or a kept answer counts as a source as one in a company document does, no more.

## How we do it
- One note for a department, at most 6,000 characters, on `/d/<department>/how`.
- An admin writes it, or a new agent (`playbook-drafter`, Sonnet) drafts it from that department's files only. It is its own job: the company's key, the month's limit, the stop button. It can list and read, nothing else. Code marks a step "not from a file" when the file it names is not among them.
- **Nothing is used until an admin presses Use this.** A draft is seen by admins only. Each approval is a version; "Stop using it" and Undo are written in Changes.
- The department's agent gets the note after the general know-how. Ambrose gets the list of departments that have one and may read any with `company_notes`.

## What we told the agents
- When an agent asked something back and a person replies with Ask further, question and reply are kept for that department. A reply by a company admin, or to an answer for admins, is for admins' requests only. Nothing from practice.
- A job gets those that share words with its request (code, no model): at most 10 and 4,000 characters, with the date and the role of who said it, never the name.
- Admins change or delete any; a person deletes their own. At most 200 for a department; the ones unused longest go first.
- A person who is removed: their answers stay, the company's, without their name.
- **A result or a file that is deleted does not take the kept words with it.** The answer says "the result is gone" and can be deleted by hand.

## Limits
- Not measured with real AI whether any of this makes answers better.
- Word match misses an answer said in other words.
- The answers of one department do not reach another, and Ambrose gets only those kept with Reports (his own).
- A reply that was not really an answer ("why do you ask?") is kept too; it can be dropped on the spot.
- An admin approves a drafted note by reading it. Code checks the file names in it, not whether a step is true; a number left in the note can then be repeated, as from a document.
- Removing a file does not change a note already approved or an answer already kept.

## Tests
`test/db/company-memory.test.ts`, `apps/test/db/company-memory-http.test.ts`, `test/unit/advisor-memory.test.ts`, the function, route and model tables.
