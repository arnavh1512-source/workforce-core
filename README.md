# Workforce

**A company's own AI employees.** You ask in your own words. The agent of that department goes through your company's files and hands you the finished work: an answer, a report, a plan, advice or a message.

No waiting for a colleague, no emails back and forth. Every file is in one place, and the agents know their job.

## What you can ask
| You type | You get |
|---|---|
| "Make a report of this month's sales" | A report from your own files |
| "Which payments are pending, and since when?" | The list, the total, and who to call first |
| "Sales fell last month. Why, and what should I do?" | The reason with its figures, and the first steps |
| "Compare these quotes by their full cost" | A table and a recommendation |
| "Two heads of department do not get along. What should I do?" | Advice, with what to say and to whom |

There is nothing to set up for an agent. Add your files (Excel, CSV, PDF, Word or text), add your AI key, and ask.

## How it works
1. **You ask.** Ambrose, on the first page, answers the owner about the whole company. Each department also has its own **Ask for work** box.
2. **The right model is chosen for the work.** A quick question gets a small, cheap model; a hard decision gets the strongest one.
3. **The agent goes through the files,** from one to the next, as the work needs. It is told its role, not a list of steps.
4. **The answer is checked.** Code works out every figure from your rows, and a second agent reads each answer that has figures before you do.
5. **It arrives in Outcome,** with anything urgent the agent found on the way. Ask further under it, or take it with you as PDF or Word.

**You decide.** Agents read and advise. They cannot send, pay, delete or change anything.

**Who sees what.** A company never sees another company's data. An admin's request can use every file of the company, and its answer is for admins. Anyone else's uses the files of the department they ask.

## The departments and what they can do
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

This table, the company site and the town follow one table in the code (`src/workspace/guide-words.ts`), and a test keeps them together.

Every department also has encrypted files with undo, a File Sorter that suggests where a file belongs, a Courier that takes files to other departments, a Guide that shows people around, and one button that stops all agents.

## Which model does the work
| The request | Model | Example |
|---|---|---|
| **Quick:** one fact, number or list | Claude Haiku 5.5 | "How many orders did we have in May?" |
| **Normal:** a report, a reason, a plan | Claude Sonnet 5.6 | "Which adverts are worth their money?" |
| **Hard:** a decision that is costly to get wrong | Claude Opus 5.6 | "Should we open a second shop?" |

If the small model's answer does not pass the checks, the work is done again on the normal one ([ADR-0067](docs/adr/0067-the-model-that-fits.md)).

**Cost:** each company uses its own Anthropic key and pays for its own AI use. In our test with real AI, a request on Sonnet cost **$0.24 on average** (33 runs, $0.06 to $0.53, about a minute and a half each). One quick question on Haiku cost about 2 cents. Hard ones are not measured yet. More: [docs/costs.md](docs/costs.md).

## How good is it today
| | |
|---|---|
| **Tested with real AI** | 26 questions about made-up companies and Microsoft's real accounts. On the latest run of each, 24 passed. [Read the answers](docs/advisor-answers.md) |
| **Tested through the site** | One real question, from asking to Outcome: right answer, 87 seconds, $0.19, by the model the work called for |
| **Not tested yet** | Hard questions on the strongest model, asking further, 28 more questions, and a real company's messy files |
| **Who uses it** | No company yet. It runs on made-up data |
| **What it cannot do yet** | Read scans and photos, change things in a connected tool without an admin's yes, or chat live: each answer takes a minute or two |

A person should read an answer before acting on it. What must be true before a company pays: [docs/before-launch.md](docs/before-launch.md).

## Try it
You need Node 22, pnpm and PostgreSQL 16 on your computer.

```bash
pnpm install --frozen-lockfile
```
```bash
pnpm workspace:demo
```

It makes a throwaway database with a made-up company and prints the links to sign in. Real AI is off, so every result says so. The steps: [docs/workspace.md](docs/workspace.md).

## Find your way
| You want | Look here |
|---|---|
| To use the site | [docs/workspace.md](docs/workspace.md) |
| What is decided and what comes next | [docs/product-plan.md](docs/product-plan.md) |
| What must be done before the first company | [docs/before-launch.md](docs/before-launch.md) |
| How the real AI tests went | [docs/first-runs.md](docs/first-runs.md) |
| Costs and limits | [docs/costs.md](docs/costs.md) |
| Security | [docs/SECURITY.md](docs/SECURITY.md) |
| Something broke | [docs/when-it-breaks.md](docs/when-it-breaks.md) |
| To run or change the code | [OPERATIONS.md](OPERATIONS.md) |
| Why things are as they are | [docs/adr/](docs/adr/README.md) |
