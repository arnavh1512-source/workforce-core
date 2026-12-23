# ADR-0048: Agents inside the workspace: suggestions, questions, File Sorter and Guide

**Status:** Implemented with made-up files only (2026-12-23). No real model is connected. Code: migration 0040, `src/workspace/{extract,read-file,sorter,sorter-rules,agent-*,guide-*,key-agents}.ts`, `apps/workspace-sorter.ts`. Step 1.3, on ADR-0042, 0043 and 0047.

## Context
The owner decided that every change an agent makes needs a person's permission, a log entry and an undo, and that the File Sorter decides from the content, asks when unsure, and never moves a file to another department by itself. Later agents need the same base.

## The shared base
1. **A new role, `wf_agent`.** It may call `wf.wa_*` and nothing else: claim a job, read that job's masked text, and end the job with a suggestion, a question or a failure. Company, department and person come from the job, never from a parameter. One process serves every company.
2. **Jobs** (`ws_agent_jobs`) have their own lease and fence token, three tries, then failed. The task queue was not reused: its tasks belong to objectives, with verification, budgets and no department or person, and using it would have meant giving the agent process a worker's rights. The ideas are the same. A job's one effect is written in the same transaction that ends the job, so it happens once. A finished job records agent, version, playbook versions (none exist yet), model or "rules", and cost.
3. **Suggestions** are rows with fixed columns per kind: `file_place` and `file_send_by_courier`. The database chooses the kind from the target: the person's own department is filed, any other is sent. Accepting runs the same functions as the person's own add and send, in their name; the file history says "suggested by the File Sorter" and a parcel's note says so.
4. **Standing permission** (`ws_agent_permissions`): per department, agent and kind, switched by a company admin, off by default, written in Changes. The only kind the table accepts is `file_place`. It applies only to a sure suggestion with nothing missing, into a department the person is a member of (for a file added in a department's Inbox, only that department). It is read in the transaction that would act, under the company's lock. There is a notice and an undo.
5. **Questions:** short text written by the agent's code, with up to three departments as answers. The database refuses text that asks for a password, key or full card, account or ID number. Each department has a daily limit (10, an admin changes it, 0 to 100); the rest wait, most useful first. The same question about the same content is asked once. An answer puts the job back in line.

## The Inbox
A file in an Inbox is not a department's file. Only the person who added it sees it, its suggestions and its questions: not colleagues, not the company's admin. It is encrypted like any file. "Department" on such a row is where the job is counted: the Inbox used, or for a drop on Home the person's first department. For a drop on Home every department of the person is "own".

A file sent by Courier is first filed in the sending department and then sent, because a parcel is a copy of a department's file. A copy stays with the sender, and the page says so.

Undo of a filing: a waiting parcel is withdrawn, the file's arrival is undone, and the file waits in the Inbox again. The copy in the bin cannot be put back, so there are never two. It is refused once the parcel is answered or the file was changed.

## Reading and masking
The site reads the file when it is added, in a thread of its own with a time limit (15 s) and a memory limit (384 MB): PDF, Word, Excel (first sheet), CSV and text. It masks account, card and ID numbers with the shared rules, also in the file's name, and stores only that text on the job. The table refuses text on a job that is not waiting to run, so it is gone as soon as the Sorter has read it, also when it asks a question. Scans, pictures and damaged files are said to be unread, and the person is asked.

## The File Sorter
Rules only: 21 kinds of document, each with a heading and a few signs with scores; English and some Hindi and Gujarati words. The name adds little and is never enough. It is "sure" only when the heading is near the top, at least one more sign is there and no other department is close. Unsure or something missing is a question with the two likeliest places. Text in a file is only matched against patterns.

A model step (Claude Haiku 5.5, through the provider interface) is written for unsure files. It runs only with a stand-in provider and only for a company with its own key, which no company can have before step 1.4. It can confirm the rules' first choice; it cannot file anything else.

## The Guide
A list of written topics and a search over the names of files, parcels, suggestions, questions and Inbox files that this person may see. No model. An admin's look into a department they are not in is recorded, as elsewhere.

## Measured on made-up files
76 documents written by the author of the rules: 57 filed correctly, 19 asked where asking was right, 0 asked where it could have filed, 0 sure but wrong. The first run had one sure but wrong (a job advert taken for a CV); the CV rule was tightened. **This says little about real files.** The rules were written by the same hand as the examples.

## Limits
- No real model and no real company file has been used.
- One file at a time can be dropped; there are no scripts.
- A dropped file of a person who leaves stays unfiled and nobody else can reach it.
- The masked text is in the database until the Sorter runs. If the Sorter is not running it stays.
- Masking is the shared rules of ADR-0036; what they miss reaches the job's text.
- A thread limit is not a separate process: a crash in native code would still take the site down.
- The question limit counts days in UTC.
- Rolling back 0040 drops the Inbox, including files still waiting in it (their stored content stays but nothing points at it).
