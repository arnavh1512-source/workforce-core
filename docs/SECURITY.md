# Security: what we protect, from whom, and what we rely on

One page. The rules themselves, each with its test, are in [security/never-break.md](security/never-break.md); the review list is [security/checklist.md](security/checklist.md); what could still go wrong is [worst-cases.md](worst-cases.md). Nothing here has been checked by an outside tester, and everything so far has run on made-up data.

## What we protect
1. Each company's files, records and results, from every other company and department.
2. Each company's own AI key, and the master and backup keys.
3. Sign-ins and sessions of company people and of the owner.
4. Outside actions: nothing is sent, paid, published or deleted that a person did not approve, except where code with fixed checks does it (below).
5. Money: a company's AI bill, and the owner's own.

## From whom
- **Strangers who write text an agent reads:** a customer's message, a web page, a file, a cell, a file name. Assume it holds orders.
- **A signed-in person reaching further than allowed:** another department or company, or the owner's console.
- **Someone on the network or in a browser:** guessed or stolen passwords and links, forged requests, hostile names on a page.
- **A mistaken or misbehaving agent**, including a coding agent working on this repository.
- **A lost or stolen disk or backup.**

## Not covered (today)
- Someone who already controls the server while it runs: it holds the keys it needs.
- The AI provider: what a job reads is sent to it under the company's own account.
- A company admin misusing what that company lets them do.
- Flooding the site (no protection of our own yet; needed with hosting).

## What we rely on
- **The database decides**, not the pages: roles without table access, functions that derive who is asking from the session.
- **Code decides what leaves**, not a prompt: tools are a fixed list per agent; an agent that reads outside text through a tool has no tool that writes or sends. The one path where a model's words reach a customer without a person is the Front Desk responder's reply, after fixed checks; no real channel is connected.
- **Figures come from code** and are checked against it; what the checks do not cover is in [ADR-0062](adr/0062-first-runs-bench.md).
- **A person** reads drafts and reports before they are used. The checks are patterns and can be got round.
- Postgres, Node, the few packages in `package.json`, the operating system's user separation, and the owner's own machine and GitHub account (branch protection makes review of protected files binding).

## When in doubt
Stop first: the stop switch (`pnpm stop:drill` practises it), then look.
