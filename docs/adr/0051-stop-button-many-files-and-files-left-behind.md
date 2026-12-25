# ADR-0051: Stop everything, many files at once, and files left behind

**Status:** Implemented with made-up data only (2026-12-23). No real model or send has run. Code: migration 0044, `src/core/stop.ts`, `src/console/stop-pages.ts`, `src/cli/stop-drill.ts`, `src/workspace/`. On ADR-0042, ADR-0048 and ADR-0050.

## Context
An agent can do harm at speed (worst case 3). People want to drop many files together, and files a person never filed must not be stuck when they leave.

## Stop everything
1. **Who.** The app's owner stops everything or one company in the operator console (`/stop`). A company admin stops their own company (**Stop agents**). A reason is required.
2. **Starting again** is a separate, confirmed action (the owner types START, an admin ticks a box). The owner can end either kind of stop. An admin ends only their company's own stop, never the owner's.
3. **The record** (`wf.stops`) only grows. Every stop and start is in `wf.audit_log`, in each affected company's **Changes**, and in a notice to its admins. Every admin reads the owner's reason.
4. **The database refuses** while a stop covers a company: claiming or starting a task, reserving money for a model call, taking a single-owner claim, a new tool operation, and every workspace agent job function. What was already paid for or done is still recorded.
5. **The programs** ask before each model call, each tool call, each send and each recipient of a bulk send, and after waiting for a turn or a lane. A switch that cannot be read counts as stopped.
6. **Nothing is lost or repeated.** A running task keeps its checkpoint, is put aside without using an attempt, and returns to READY after the start. Tool results already got are saved, so those tools are not called again. A deadline does not run while stopped; work given while stopped gets its whole time from the start. Something half sent stays "a person decides".
7. **People** keep signing in, reading, adding, filing and sending by hand. Every page of both sites says that agents are stopped.
8. **Inbound messages** are not answered while stopped: each goes to a person as a hand-off, urgent symptoms as urgent. STOP from a customer is still recorded.
9. **Made agents** (ADR-0052). While a company is stopped none of its agents is built, practised, switched on, resumed or taken back a version, and no model writes a definition. Asking for an agent, quotes, paying, the owner's approval, pausing and removing go on.
10. **The drill** (`pnpm stop:drill`) stops, tries what a program ignoring the switch would try, watches, starts again and reports. It refuses to run while something is really stopped. Measured on the development machine: in force after 13 ms; a task running during a model reply was put aside 19 ms after the press.

## Many files at once
11. The **Drop files here** form and a department's **Inbox** take up to 50 files, without scripts. Each is added or refused with its reason; one bad file blocks no other. One file alone behaves as before.
12. The request is read one file at a time, so only one file is in memory. Each file may be 20 MB, as before. A request over about 1 GB is refused whole. The form token must come before the files.
13. New-file notices are unchanged: one waiting notice per department, when files are filed.

## Files left behind
14. A company admin sees who has files waiting in an Inbox, and for one person how many, their kinds, sizes and dates.
15. **Show** reveals names and contents for one hour, only of the files there at that moment. It is written in Changes, and the person is told if still active.
16. **Hand over** gives all of a person's waiting files to another active person who is in a department. Suggestions, questions and jobs about them end; the new person files them. A file whose department the new person is not in moves to their own Inbox. Handing files to oneself needs Show first. An active person is told.
17. **Undo** (in Changes) works while every file still waits with the person it went to.
18. Error codes WF190 to WF198.

## Limits
- A model reply or a tool call already under way finishes; the job waits after it.
- A claim whose transaction is stuck for more than 2 seconds does not hold the stop back, and may still commit. Its job is refused at its next step.
- Developer commands that call a model directly (evaluations) and the feedback rules do not read the switch. The feedback model step, which is off, does.
- If a worker cannot reach the database to put its task aside, the task is taken up again when its lease ends, and that try is counted.
- Reloading the result page of a many-file upload would send the files again (the browser asks first).
- The File Sorter is not asked again about handed-over files: the masked text it read is not kept.
- Rolling back 0044 ends every stop, leaves paused tasks BLOCKED for a person to retry, and leaves handed-over files with the person who has them.

## Tests
`test/db/stop.test.ts`, `apps/test/db/stop-http.test.ts`, `test/db/workspace-left.test.ts`, the stop cases in `test/db/workspace-maker.test.ts`, `apps/test/db/workspace-many-files.test.ts`, `test/unit/uploads.test.ts`, the stop cases in the Sales, Inbound, Diagnosis, BI send, gateway and runtime tests, `workspace-agents-http.test.ts` and the function table in `test/db/workspace.test.ts`.
