# Workforce

**AI employees for your company.** Every department gets an AI agent that knows its job. You ask it something in your own words. It goes through your company's files and tools, does the work, and hands it back finished.

Think of a new employee who has already read every file, answers in minutes, and shows where each number comes from.

## Who it is for
Established companies that make money, are ready to use AI, and lose hours because the answer to a simple question sits in somebody's Excel sheet, and that somebody is on leave, in a meeting, or taking two days to reply.

## How it helps
| Today | With Workforce |
|---|---|
| You email Accounts for the pending payments and wait | You ask. The list, the total and who to call first arrive in a few minutes |
| Someone spends half a day on the monthly report | You ask for the report and check it |
| Two people give two different sales numbers | One agreed way to count each number, in every answer |
| Nobody noticed that a contract renews next week | Urgent things in your files are shown, whatever you asked |
| A file is "with Marketing" | You ask the agent. It finds the file, Marketing says yes, and it arrives |
| The boss explains one goal to five teams, then chases them | The boss writes it once. Each team gets its task, and one page shows who is done or stuck |

Afterwards you can say how much time or money an answer saved. The page *What it was worth* adds it up. We never estimate it for you.

## What you can ask
- "Make a report of this month's sales."
- "Which payments are pending, and since when?"
- "Sales fell last month. Why, and what should I do?"
- "Compare these quotes by their full cost."
- "Sort these 1,000 complaints by reason."
- "Two heads of department do not get along. What should I do?"

## How it works
1. You ask in your own words. The admin can ask Ambrose, who looks at the whole company. Everyone else asks the agent of their own department.
2. The agent finds the files it needs. If a tool such as Shopify is connected, it fetches fresh numbers first.
3. Our software does the sums, because an AI can get sums wrong. A second agent reads the answer before you do.
4. The finished work arrives in **Outcome**. Ask further, change it, or take it with you as PDF, Word or Excel.

The agent is told its job and its limits. It is not given a script, so you can ask things nobody planned for.

**The agents wait for you.** Nothing runs until somebody asks, or an admin sets regular work: a sales report every Monday, or one report from Ambrose about the whole company every morning.

**They learn how you work.** An admin can write down how a department does things, or have it drafted from the department's files and approve it. When an agent asks something back, the answer is kept, so that it need not ask again. You can change or delete all of it.

**A person stays in charge.** Agents cannot send messages or pay. If an admin allows it, an agent can prepare a change in Shopify or Meta Ads, such as a new price. It happens only after an admin says yes, and it can be undone.

## Is it like Zapier or n8n?
Those tools follow steps that somebody builds first: when this happens, do that. They are good at repeating one fixed job. Here nobody builds steps. You say what you need and the agent works out how to get it, so a new question needs no new setup.

## Setting it up for a company
| Step | Who | What happens |
|---|---|---|
| 1 | We | Create the company and send its admin a private link |
| 2 | Admin | Opens the link, chooses a password, or signs in with a fingerprint |
| 3 | Admin | Adds the company's own AI key. The page says where to get it |
| 4 | Admin | Chooses the kind of business, such as wholesale or manufacturing, and gets a list of the five files to add first and ready questions |
| 5 | Admin | Drops in files: Excel, CSV, PDF, Word or text |
| 6 | Admin | Connects tools, if wanted: Shopify, Razorpay, Keka, Meta Ads, Google Drive |
| 7 | Admin | Invites people and chooses the departments each one sees |
| 8 | Everyone | Asks the first question: the site offers ones the company's own files can answer |

There is nothing to install and nobody can sign up by themselves: people join by a link from their admin.

## A day in the dashboard
- **What's new,** the bell on every page, tells you about new files, tasks from your admin, requests from other teams and finished work.
- **Home** shows your departments and what is waiting for you.
- **A department** has its files, a box to ask for work, and the newest activity.
- **Outcome** holds all finished work.
- **Goals** (admins): write one goal. An agent proposes a task for each department, you change what you like, and nothing starts until you press "Give out the work".
- **Dash** fetches a file from another department. The people there say yes or no, and HR, Finance, Legal and Invoices files never go without a yes.
- **The Courier** carries files and requests between departments. The other side sees only what was sent.
- **The File Sorter** suggests where a new file belongs.
- **Stop** halts all agents at once.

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

## Is my data safe?
- Files and keys are stored encrypted, and one company can never open another's.
- Staff see only their own departments. What an admin asks stays with the admins.
- Phone, card and account numbers in files are hidden before the AI reads them.
- We reviewed our own code twice and fixed what we found ([what was found](docs/security/review-2026-12-24.md)). An outside company still has to test it.

## What it costs to run
Each company uses its own AI key and pays for its own AI use. In our tests a normal request cost $0.24 on average ($0.06 to $0.53) and took about a minute and a half. A quick question cost about 2 cents. An admin sets a monthly limit.

A small, cheap model takes quick questions. The strongest one is kept for decisions that are costly to get wrong.

## Where it stands today
| | |
|---|---|
| **Works** | Everything described above, on made-up companies |
| **Tested with real AI** | 26 questions, 24 right on the latest run ([read the answers](docs/advisor-answers.md)), and one full request through the site |
| **Not tested yet** | Hard questions on the strongest model, splitting a goal, fetching files, connected tools with a real account, and a real company's messy files |
| **Planned for later** | A small helper on the PC that says when something new arrives |
| **Cannot do** | Read scans and photos, or chat live |
| **Who uses it** | No company yet |

A person should read an answer before acting on it. What must be true before a company pays is in [before-launch](docs/before-launch.md).

## Try it on your computer
This part is for a technical person. You need Node 22, pnpm and PostgreSQL 16.

```bash
pnpm install --frozen-lockfile
```
```bash
pnpm workspace:demo
```

It makes a made-up company and prints the links to sign in. Real AI is off, and every result says so.

## Find your way
| You want | Look here |
|---|---|
| To use the site | [docs/workspace.md](docs/workspace.md) |
| What is decided and what comes next | [docs/product-plan.md](docs/product-plan.md) |
| How the real AI tests went | [docs/first-runs.md](docs/first-runs.md) |
| Costs and limits | [docs/costs.md](docs/costs.md) |
| To put it on a server | [docs/hosting.md](docs/hosting.md) |
| Security | [docs/SECURITY.md](docs/SECURITY.md) |
| Something broke | [docs/when-it-breaks.md](docs/when-it-breaks.md) |
| To run or change the code | [OPERATIONS.md](OPERATIONS.md) |
| Why things are as they are | [docs/adr/](docs/adr/README.md) |
