# ADR-0065: AI employees: an agent knows its role, a person says what they want

Date: 2026-12-24. Status: on the company site with a stand-in for the AI; the same agent has run on a real model in the bench ([first-runs.md](../first-runs.md)).

## Why
The owner: "An agent has to know its role only." A client should get an answer, a report or advice from the company's files by asking, without waiting for a person or a department. "Ask for work" existed, but four departments ran one fixed job whatever was typed, and nine had nobody.

## What
- Every department has an agent that is told its role (`roles.ts`) and nothing about steps. It is the advisor of [ADR-0063](0063-company-advisor.md) with the shared briefing of [ADR-0064](0064-company-briefing.md).
- "Ask for work" sends whatever is typed to it (`ws_ask_role`, job kind `role`). The answer goes to Outcome like all finished work.
- **Files.** An admin's request may use every file of the company; its answer is for admins, because others may not see all those files. Anyone else's uses the files of the department asked. The database decides, again when the job runs.
- CSV, Excel, PDF, Word and text are read. Pictures and scans are not; the answer says which files could not be read.
- The four older fixed jobs and their setup pages are gone from the company site; regular work goes to the agent too (migration 0054). Their code stays: the owner's console, the bench and practice still use it.

## Not yet
- The town: Ambrose and "Ask the town" still act a demo.
- Asking back and forth in one conversation.
- A run on the company site with real AI.
