# ADR-0068: Ambrose, and asking further

Date: 2026-12-24. Status: on the company site; Ambrose has answered one question with real AI, asking further only with a stand-in.

## Why
An owner has one question, not thirteen departments. And a good answer raises the next question: "why?", "show me the list", "write that message for me".

## What
1. **Ambrose** stands on the first page of a company's admins: one box, "Ask Ambrose anything about your company". He is the same agent as in every department, told that he advises the owner across the whole company, and goes through all files. Only admins have him, because only they may read every file. His answers are kept with Reports, for admins.
2. **Ask further** stands under every answer. The same agent gets the question together with the answer it is about, and goes back to the files. It may quote figures from that answer; new ones are worked out as always.
3. **An admin's words are for admins.** Before this, a department could read in its list what an admin had asked it ("Should I let Ravi go?"), though not the answer. Now the question is hidden with it, in the list and in AI money.
4. **Regular work is the department's.** It reads that department's files only, also when an admin set it up, and its people see the result.

## Limits
- Asking further looks one answer back, not at the whole conversation before it.
- The person waits for each answer; it is not a live chat.

## Tests
`test/db/workspace-roles.test.ts`, `test/unit/advisor-work.test.ts`.
