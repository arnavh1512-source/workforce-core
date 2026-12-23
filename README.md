# Workforce

## What it is
A multi-agent infrastructure: business intelligence built to help a company save money and time. Each company gets its own workspace with 13 departments, and Outcome, where their finished work arrives. Agents read, sort, check, draft and advise. People decide.

**Status:** still being built, and no company uses it yet. The company workspace works on made-up data: sign-in, files, File Sorter, Guide, Courier, Help and the stop button. **Finance, Sales, Reports and Front desk can be started from the company's site**, with stand-ins for the AI: no real model has run yet, and every result says so.

## How it works
1. **A company signs in.** Staff see only their own departments. A company never sees another company's data.
2. **Work comes in:** a file, a customer message, a question or a request.
3. **The right agent takes it.** It gets only what that job needs. Account, card and ID numbers are masked first.
4. **The work is checked** by fixed rules, and for important work by a second agent.
5. **The agent suggests, and a person accepts.** Sending or paying needs a person's approval. Replies to incoming customer messages can go out by themselves, but only if they pass fixed checks.
6. **Changes to files and people are logged and can be undone.** Departments pass files and requests to each other through a Courier.

**Custom agents:** a company can ask for its own agent. The Agent Maker asks what it should do and may touch, and prepares a quote. Nothing is made until it is paid for, or the owner waives the fee. Made agents cannot do real work yet; that part is still to be built.

People see it as a 3D town: buildings are departments and characters are agents.

## Which models do the work, and what it costs
| Model | Does | Price per million tokens, in / out |
|---|---|---|
| **Claude Haiku 5.5** | Small, frequent work: customer replies, lookups, scoring leads, alerts | $0.10 / $0.50 |
| **Claude Sonnet 5.6** | Everyday work: analysis, sales drafts, reports | $2 / $10 |
| **Claude Opus 5.6** | The biggest decisions: planning, challenging and checking findings, final advice | $4 / $20 |

The File Sorter, Guide and Courier work by fixed rules, so they cost nothing in AI today.

| Work | Estimated AI cost |
|---|---|
| One customer message answered | $0.003 |
| One sales lead, from research to a checked draft | $0.17 |
| One weekly shop report | $0.24 |
| One monthly review pack | $0.28 |
| One general task: plan, do, check | $0.34 |
| One full business check-up | $0.90 to $1.75 |

These are estimates, not measurements: no real model has run yet. Each company will use its own Anthropic key and pay for its own AI use. How the estimates were made: [docs/costs.md](docs/costs.md).

## The departments and what they can do
Every department has encrypted files with undo, the File Sorter, the Guide, a Courier and notifications of new files.

| Department | What its agents do | Agents |
|---|---|---|
| **Finance** | Read a business's records, find where money leaks, challenge and verify each finding, write a short report | Connected, not tried with a real model |
| **Sales** | Research leads, check their websites, score them, draft first messages, plan follow-ups. Never send | Connected, not tried with a real model |
| **Reports** | Weekly and monthly shop reports, alerts when a number jumps, monthly ideas | Connected, not tried with a real model |
| **Front Desk** | Answer customers from the business's own information, take bookings, pass urgent matters to a person | Connected, not tried with a real model |
| **Invoices** | Prepare invoices, chase late payments politely | Planned |
| **Customer Support** | Sort requests by urgency, draft an apology and a fix | Planned |
| **HR** | Write job posts, screen fairly, prepare the first week | Planned |
| **Marketing** | Plan offers with an owner and a result, check that claims are honest | Planned |
| **Legal/Compliance** | Pull out the key points of a contract, check care of personal data. Not legal advice | Planned |
| **IT** | Handle access requests, passwords and backup checks | Planned |
| **Procurement** | Compare three quotes, check suppliers | Planned |
| **Inventory** | Find differences in stock counts, say when to reorder | Planned |
| **Operations** | Write clear procedures, run daily checklists | Planned |

"Connected, not tried with a real model": it can be started from the company site, and has run only with stand-ins for the AI. Not all of the row is connected: Sales reads no website and plans no follow-up there; Reports makes the weekly numbers from an uploaded export only (no alerts, monthly ideas or live shop); Front Desk drafts a reply to a pasted message and books nothing. "Planned": the department and its know-how exist, but not its agents.
