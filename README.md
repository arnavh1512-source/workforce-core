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
Every department has encrypted files with undo, the File Sorter, the Guide, a Courier and notifications of new files. On the company site, "Meet your departments" says the same for each department, with three example tasks. This table, that page and the town follow one table in the code (`src/workspace/guide-words.ts`), and a test keeps them together.

| Department | What its agent looks after |
|---|---|
| **Finance** | Money in and out: profit, costs, cash, what is owed, and where money leaks. |
| **Sales** | What sells, to whom and why; reports, plans, offers and messages to leads. |
| **Reports** | Clear reports and tables from any of your files. |
| **Front desk** | Customers' questions, replies and bookings, for you to send. |
| **Invoices** | What is billed, paid, pending and late, and polite reminders. |
| **Customer support** | What customers complain about, why, and the reply that puts it right. |
| **HR** | Hiring, fair screening, first weeks, leave and people's problems. |
| **Marketing** | What each advert and channel brings in, and plans, posts and offers with honest claims. |
| **Legal/Compliance** | The key points, dates and risks in your contracts. Not legal advice. |
| **IT** | Access, backups and systems, and what is unsafe in them. |
| **Procurement** | Suppliers and quotes compared by their full cost, and when to buy. |
| **Inventory** | What is in stock, what runs out, what does not move, and what to order. |
| **Operations** | How the work flows, where it gets stuck, and the steps and checklists for it. |

Each department has an agent that knows its role. A person asks for what they want in their own words; the agent goes through the files and brings the finished answer to Outcome ([ADR-0065](docs/adr/0065-ai-employees.md)). An admin's request can use every file of the company, and its answer is for admins; anyone else's uses the files of the department asked. This has run on a real AI model in our own tests only ([results](docs/first-runs.md)), and on the company site only with a stand-in.
