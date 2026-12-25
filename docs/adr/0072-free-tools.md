# ADR-0072: Free tools an agent may suggest

Date: 2026-12-24. Status: built, tested with scripted answers. No real AI has used it yet.

## Why
The owner: "I would love to add the repos related to certain domains so the agents can suggest them when needed." Many small companies lack a system for something: stock in a notebook, passwords in a chat. Good free programs exist. But an AI that recommends from memory names projects that are dead, have changed their licence or never existed.

## What
1. **A short list, one file per department** (`open-source/`): two to four programs, the need each one answers, its licence, who can set it up, and the one thing to be careful about.
2. **An agent suggests from this list and from nowhere else.** A web address in an answer that is neither in the company's files nor in the list is refused by code.
3. **Only when it helps:** when somebody asks, or when the answer really is that they need a system they do not have. At most three.
4. **People can open the list themselves,** on the page of each department.
5. **Looked at again every six months:** `pnpm projects:check` names what is due, and a test fails when something is overdue.
6. **Licence in plain words:** "free to use", or "free with conditions" where parts are paid or the licence limits what may be done.

## Not done, on purpose
- **Nothing is installed or run.** The owner also wants agents to be able to run such programs. Running somebody else's program next to customers' data needs a place of its own for each company, updates and a security look at each program. That comes after hosting, as separate paid work.
- We do not check how safe a program is, and say so.

## How the list was made
From a curated directory and web searches, not from memory; every entry names what was read. On the project's own website the licence was confirmed for Akaunting, Apache Superset, BookStack, Documenso, Easy!Appointments, Formbricks, InvoiceShelf, Matomo, Metabase, n8n, OpenProject, Postiz and Vikunja (2026-12-24). For the others it rests on the directory and on other people's pages: look again before one is set up for a customer. A licence was read, not judged by a lawyer.

Left out because it could not be confirmed or was no longer open: Bigcapital, Cal.com, Horilla, Jorani, Atlas CMMS.

## Tests
`test/unit/projects.test.ts`, `test/unit/advisor-free-tools.test.ts`, `apps/test/db/workspace-free-tools-http.test.ts`.
