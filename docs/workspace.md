# The workspace site: how to try it

## What it is
A second website, separate from your operator console, for the staff of the companies you work with. Each person signs in and sees only their own departments. A company admin invites people, chooses their departments, and can see and undo those changes. Each department holds its files.

## Try it (about five minutes)
You need the local PostgreSQL running, and an account that may create databases and roles (the same one you use for `pnpm migrate`).

1. In the project folder run: `pnpm workspace:demo`
2. It makes a new, throwaway database, and prints two web addresses, four one-time links and a password for the console. It also adds a few made-up files to the departments.
3. Open the **Admin** link. Choose a password of 12 characters or more. Sign in with company id `demo-co`, the email shown and that password.
4. As admin, open **People**. Invite someone, change a department, disable someone. A new link is shown once: copy it.
5. Open **Changes** and press **Undo** on one of your changes.
6. Open a user's link in a private window (or another browser), set a password and sign in. You see only that person's departments. Typing another department's address (for example `/d/hr`) says "No such page".
7. As admin, open a department from the home page, then look at **Changes**: it is recorded.
8. Open the operator console address, sign in as `operator` with the printed password, and open **Companies**.
9. **A locked-out admin.** In the console open **Companies**, the company, then **Make a password reset link for an admin**. Choose the admin, type a reason, press **Make reset link**. Open the link in a private window, choose a new password and sign in: two notices are shown (one about your password, one that the app's owner made a link, with your reason). Open **Changes**: it is written there too.
10. **The reset notice.** As admin, open **People** and press **Password reset link** for the user. Use the link, then sign in as that user: a notice says who made the link and when. Press **Dismiss**; as admin, **Changes** shows the dismissal. Make and use a second link: the first notice is shown again.
11. Stop with Ctrl-C. Remove the demo with the command it printed: `pnpm workspace:demo remove wf_demo_ws_...`

On macOS or Windows both sites use `127.0.0.1` with different ports.

## Running it on your own database
1. `pnpm migrate`
2. `pnpm workspace:login` (makes the site's database login; the password goes to `~/.workforce/workspace.pgpass`)
3. `pnpm workspace:key create` (once: makes the key that protects stored files; see "Files")
4. `PGUSER=wf_workspace PGPASSFILE=~/.workforce/workspace.pgpass pnpm workspace`
5. In your console (`pnpm console`), open **Companies**, create a company, and make the first admin's link. Use the client id as the company id if it is the same business.

## Settings
| Variable | Default | Meaning |
|---|---|---|
| `WF_WORKSPACE_PORT` | 4810 | Port of the site |
| `WF_OWNER_NAME` | AK | What companies call you, the person who runs the app (40 characters at most). The town's two sentences have "AK" written in them |
| `WF_WORKSPACE_MASTER_KEY` | `~/.workforce/workspace-master.key` | The key file for stored files |
| `WF_WORKSPACE_HOST` | 127.78.0.1 (Linux), else 127.0.0.1 | Address it listens on |
| `WF_WORKSPACE_ALLOW_NON_LOOPBACK` | off | `1` to listen beyond this machine (put TLS in front) |
| `WF_WORKSPACE_SECURE_COOKIES` | off | `1` behind TLS |
| `WF_WORKSPACE_ALLOWED_HOSTS` | none | Extra host names it answers to |
| `WF_WORKSPACE_URL` | the listening address | Address written into invite links; set it for the console too. Passkeys belong to it |
| `WF_WORKSPACE_RP_ID` | its host name | Passkeys: only to share them with a parent domain. See [passkeys.md](passkeys.md) |
| `WF_PRODUCT_NAME` | Workforce | The product's name on the public pages |
| `WF_CONTACT_EMAIL` | a stand-in | The address the public pages give. Set it before anyone sees the site |
| `WF_OWNER_URL` | none | The address of your own console. Set, the sign-in page has a small link, "I run this site" |

## Asking for access, and staying signed in (ADR-0085)
- **Ask for access** (`/ask-for-access`, linked under the sign-in form) makes no account. Requests appear in your console under **Wants access** and are deleted after 90 days. **Add this company** fills the form in; check it is really them first.
- **Keep me signed in** is off until a person ticks it at sign-in: 30 days at most, ended after 7 days without use. **My account** lists such devices with a button to end each. An admin can forbid it under **Sign-in rules** (linked on **People**).

## The town
After signing in a person lands at the simple desk ([ADR-0098](adr/0098-desk-first.md)). Whoever chooses it under My account starts in the town (`/town`, ADR-0083), which is one press away for everybody: the departments they may open, their agents, and what is really going on there, read every dozen seconds. Buildings, people, parcels and the Outcome hall open a panel with counts and links to the ordinary pages; nothing is done from the town itself. An admin sees the first three steps (AI key, first files, people's departments) until they are done or closed, there and on the simple page. **Simple page** and **The town** switch between the two; **My account** says where to start. Phones, reduced motion, no WebGL and no scripts get the simple page. The app that starts the site hands it the town's files (`apps/town-files.ts`); without them the site is as before.

## Files
Open a department from the home page to see its files.

**Try it** (in the demo above, signed in as the user for Sales):
1. Open **Sales**. Click a file's name to read it; use **Download** to save it.
2. Drop a file of your own on the page, or choose it (pdf, docx, xlsx, csv, txt, md, png or jpg, up to 20 MB). Use a made-up one. It goes straight into Sales.
3. On a file's page: **Rename** it, **Duplicate** it, **Remove** it to the bin.
4. Open **Bin** and press **Put back**. Open a file's **History and undo** and undo a change.
5. Moving needs two departments: sign in as the Finance user (Finance and Invoices) and move a file between them.
6. As admin, open a file in any department, then look at **Changes**: it is recorded.

**Can we trust this file?** Each file is checked when it is added ([ADR-0093](adr/0093-file-check.md)). To try it, add a CSV with the same bill twice and a "Total" row at the end: the file opens with what was found. An answer that uses the file says it again under **About the files**.

**The key file.** Stored files are encrypted. The key is one file on your machine, `~/.workforce/workspace-master.key`.
- Make it once with `pnpm workspace:key create` (with the same database settings as `pnpm migrate`).
- **Back it up, somewhere separate from the database backup. Without it no stored file can ever be opened.**
- To change it: `pnpm workspace:key rotate`, then back it up again. `pnpm workspace:key prune` removes the old, unused one.
- Never put it in the project folder, email or chat.

## Goals
An admin writes one goal under **Goals**, an agent proposes a task for each department, nothing is given out until **Give out the work**, and the goal's page shows who is done, working or stuck ([ADR-0073](adr/0073-goals.md)).

## How we do it, and what you told the agents
On a department's page press **How we do it**. An admin writes the department's own note, or presses **Draft it from our files**; nothing is used before **Use this**, and each approval is a new version that can be undone. Below it is what you told the agents: your reply with **Ask further** to an agent that asked something back is kept for the department (an admin's reply for admins only) and can be changed or deleted there ([ADR-0077](adr/0077-company-memory.md)).

## Departments and the Courier
Each department's page shows its files first, then what waits, then the newest activity. Standing permissions are folded at the end.

The **Courier** is how departments send each other files and requests. The other department gets only what you send.

**Try it** (in the demo above):
1. Sign in as the user for Sales. The Sales card says a parcel is new. Open **Sales**, then **Courier**.
2. Open the parcel. Press **Accept**, or type a reason and press **Return it**.
3. Open a file and press **Send to another department**. Choose Finance and add a note.
4. Sign in as the Finance user (in a private window). Open **Finance**, **Courier**, then the parcel: you can read it, but Sales' page still says "No such page". Accept it; the file is now in Finance too.
5. Press **Undo** under History: the copy goes to the bin and the parcel waits again.
6. Send another one and, before Finance answers, open it as Sales and press **Withdraw**: Finance no longer sees it.

A parcel is a copy as of the moment you sent it. Changing or removing your file later does not change it. Withdrawing cannot make anyone forget what they already read.

**Asking for a file** ([ADR-0074](adr/0074-messenger.md)). On your department's page or its Courier, press **Ask Dash to fetch a file** and say what you need; choose the department, or "I do not know which". The other department sees your request with the files that may fit and presses **Send this**, **We do not have it** or **No** with a reason. You see only that you asked, and then the answer; a file that arrives is in your department's files. The department's agent can ask for you while it works. An admin can mark a single file, on its page, **Other departments may have this without asking** (not for HR, Finance, Legal/Compliance or Invoices). Requests close after 14 days. Dash (`pnpm workspace:carrier`) must be running for unnamed requests and for sending without asking.

## The agents
Home is: drop files, your departments, what waits for you. **Guide** and **File Sorter** are one small line at the top of every page, with a number when something waits for you.

## File Sorter
Drop a file on Home, or in a department's **Inbox** (link on its page). Only you see it until it is filed. The File Sorter reads it and either **suggests** where it goes or **asks** you. Nothing moves until you accept. For another department it sends a copy by Courier.

**Try it** (in the demo, signed in with the Admin link):
1. Open **Suggestions**. One file is for Sales itself; one would go to Invoices by Courier. Press **Accept** on each, then **Undo** on one.
2. Open **Questions**. It is unsure about a quotation, misses a GST number on a bill, and cannot read a scanned page. Choose an answer; a few seconds later a suggestion appears.
3. Drop a made-up file of your own on Home and reload after a few seconds.
4. Open **Sales**. At the end, open **Standing permissions** and press **Allow filing without asking**. Then add a price list in the Sales Inbox: it is filed at once, with a notice and an Undo. Withdraw the permission the same way.

It reads PDF, Word, Excel (first sheet), CSV and text. Scanned pages and pictures are not read yet. It works by fixed rules, not an AI model.

**On your own database:** make its login with `pnpm workspace:login wf_workspace_agent agent`, then run it beside the site: `PGUSER=wf_workspace_agent PGPASSFILE=~/.workforce/workspace-agent.pgpass pnpm workspace:sorter` (add `--once` to sort what is waiting and stop). `pnpm workspace` does not start it, and says so when it starts. While agents are stopped a waiting file says so; if no File Sorter has checked in for 10 minutes it says "The File Sorter is not running; file it yourself", and you get the usual alert under Help messages.

## Guide
Type "where is ..." or "how do I ..." in the box at the top of any page. It answers from written topics and finds names of things you may see. It never shows another department's things.

## Find my money
In the demo, sign in as the admin and open **Find my money**. The demo's lists are read at once. Open a case, give it to somebody, say what came of it. Then add a newer outstanding list on the same page and see what changed ([ADR-0095](adr/0095-find-my-money.md)).

## The first day
A new company's admin sees one step at a time on Home: the kind of business, one file, one question ([ADR-0094](adr/0094-easy-start.md)). To try it, sign in to the demo as the admin, choose **Online shop** and press **Ask this** beside a question. **Skip this and show me everything** ends it.

## The tour, "Meet your departments" and practice
A new person sees **Gigi's card** at the top of the page: two sentences, **Next** and **Skip**. An admin has seven stops; others see only what they can open. **Meet your departments** says for each department what its agent looks after, with three things to ask.

**Try it** (in the demo, with a link you have not used yet, or press **Show me around again** in the Guide):
1. Press **Next** through the stops. The last one ends at **Meet your departments**.
2. Open **Reports**, press **Do the practice task**, then open **Outcome** a few seconds later. It is marked **Practice**.
3. Press **Accept**, then **Remove the practice**.
4. In any department, press **Try this**: the example is filled in, and nothing is asked until you press the button.
5. As admin, Home shows **Getting started** until all five are done or you hide it.

Practice needs the runner and Dash to be running (`pnpm workspace:up` or the demo starts both). It needs no AI key.

## Outcome
All finished work of your departments arrives in **Outcome** (in the menu), carried by Dash. You see only your own departments' results.

Run the carrier beside the site, or nothing arrives:
1. `pnpm workspace:login wf_workspace_carrier carrier` (once)
2. `PGUSER=wf_workspace_carrier PGPASSFILE=~/.workforce/workspace-carrier.pgpass pnpm workspace:carrier`

**Try it** (the demo runs Dash and puts one made-up result there):
1. Sign in as admin, open **Outcome**, open the result.
2. **Accept** it, or **Change it**, or **Not right**. **Undo** puts it back.
3. **Take it with you**: PDF, Word, Excel, copy; or save it to the department's files, or send it with the Courier.
4. On a department's page: **Ask for work**. The department's agent does it (next section). An admin can set it to repeat every week or month.

**What you (the maker of the app) see:** in your console, only that a company's work ran, failed or waits. To see contents while you test, create the company with **My own test company** ticked. It cannot be ticked later.

## Department agents
Every department has an agent that knows its role. Open a department, **Ask for work**, and type what you want in your own words: "Make a report of this month's sales", "Which payments are pending?", "What should we do next?". It goes through the files and the finished answer arrives in **Outcome**. There is nothing to set up: add the files and the AI key.

Your request as an admin can use every file of the company, and its answer is for admins. Anyone else's uses the files of the department they ask.

The work picks the model: a quick question gets a small, cheap one, a hard decision the strongest one. The result says at which level it was done.

**Try it with one command:** `pnpm workspace:demo`. It adds a made-up AI key and made-up files, and runs the agents. Every result says **Test result made without real AI**.

**Free tools:** ask an agent "is there a free tool for ...?", or open *Free tools* on a department's *Connected tools* page. The list holds open-source programs made by others. We only suggest them; nothing is installed.

**What it was worth:** under a finished answer you can say how long it would have taken you, and whether it saved or brought in money. The page *What it was worth* adds it up. Nothing is estimated. The owner of the app sees none of it until a company admin shares the totals there, and may name your company only with a second yes. Once a month the admins are asked.

**Connected tools:** on a department's page, an admin can connect the company's own Shopify (Sales), Razorpay (Finance), Keka (HR), Meta Ads (Marketing) or a Google Drive folder (any department). The page shows how to get the key. After that, ask as always: the agent fetches fresh numbers first. An admin can also allow changes for Shopify and Meta Ads: then an agent may prepare one, such as a new price, and nothing happens until an admin ticks it and says yes on the answer's page. It can be undone on the tools page. Any other tool: export a file there and add it. This works only where the site was started with `WF_TOOLS=1`.

**Ambrose** is on your first page if you are an admin: ask him anything about the whole company. Under every answer is **Ask further**: "Why?", "Show me the list", "Write that message for me".

An admin's questions and answers are seen by admins only. **Regular work** reads one department's files, and that department sees the result.

**Ambrose's regular report.** Nothing runs by itself. Under his box, or on **Regular reports** (`/reports`), an admin presses **Send me this regularly**: every day (from 6 in the morning, India time), every week or every month. It reads all files, arrives in Outcome for admins only, and uses the company's AI money each time. The page shows who set each one, when it comes next, the last result, and **Stop**. It stops by itself if that admin is no longer an admin or loses access, and the other admins are told.

A request shows where it is: waiting (with the reason, for example "Your admin must add an AI key"), working, arrived or failed with what to do.

**On your own database, everything with one command:**
1. `pnpm migrate`, `pnpm workspace:key create` (once).
2. Once each: `pnpm workspace:login`, `pnpm workspace:login wf_workspace_runner runner`, `pnpm workspace:login wf_workspace_carrier carrier`, `pnpm workspace:login wf_workspace_agent agent`.
3. `pnpm workspace:up` starts the site, the department agents, Dash and the File Sorter. (`pnpm workspace:agents --once` runs what is waiting and stops.)

**One real run, with a company's own key** (costs money, on that company's Anthropic account):
1. In the console's **Costs** page set the company's monthly cap, for example 10 (US dollars).
2. Make the cap stop calls, not only warn, on the database: `SELECT wf.set_gate_mode('spend_caps', 'enforce', 'first real run');`
3. Start with `WF_AGENTS_REAL_AI=1 pnpm workspace:up`. It refuses to start if step 2 was left out.
4. The company admin opens **AI key**, confirms it is them, pastes the key into the password field and saves. Never send a key by email or chat.
5. **Test the key**. Reload after a few seconds: "Working".
6. Ask a quick question first, for example "How many orders did we have in May?". Then a normal one (about $0.25), and read **AI money** after each. The first request also goes through all files once, which costs about as much again. A hard question uses Opus, which needs 30-day data retention on the account that pays; without it Sonnet answers.

## Repeated work
When a person asks a department for the same work again and again (three different days within thirty, or month after month), its agent says so: in the town it walks to the front with a rolled plan, and the same card stands on the desk, What's new and the department's page. At most one new card a week, and only for the person who repeats.

The card says what repeats, how often, and the verdict of the five steps: stop it, by hand first, keep it by hand, three questions first, or "the agent can take this over". **See the whole plan** shows when it starts, what it takes in, its steps, what it gives back, who says yes, how it is checked, what happens when it is wrong, when it stops, and what is missing.

**Let the agent take it over** makes it regular work of the department, with the rights of whoever pressed. It uses the company's AI key. It waits for a newer file and asks for it, says first what changed, has **Do it now** and **Stop**, and gives the job back after two "not right" in a row or three answers in a row that nobody opened.

**Not now** puts it away for thirty days, **Never for this** for good. **Repeated work** (under your name) lists it all and has your own switch; an admin has one for the company, and sees numbers for each department, never who repeats what. There are no custom agents ([ADR-0087](adr/0087-agents-take-over-repeated-work.md), [ADR-0088](adr/0088-no-custom-agents.md)).

## Stop agents
If something looks wrong, stop first and look after. Agents then take no new work, call no AI, run no tool and send nothing. People can still sign in and work by hand. What was under way waits where it is.

- **You (the owner):** open the console, **Stop agents**. Stop everything or one company and say why. To start again, type START.
- **A company admin:** **Stop agents** on the company site. They cannot start again what you stopped.

**Try it** (in the demo below): sign in as the admin, **Stop agents**, type a reason. Drop a file: it waits and the Sorter leaves it alone. Start again: a suggestion appears.

**Practise it** on your own database: `pnpm stop:drill` (or `pnpm stop:drill -- --company <id>`), with the console's database login. It stops, checks that nothing moves, starts again and prints a report. It takes about ten seconds. Do it every month.

## Many files at once
On Home ("Drop files here") or in a department's Inbox, choose up to 50 files together. A list says which were added and why any was refused.

## Files left behind
When someone leaves (or whenever you need to), as admin open **People**, then **Files left behind in Inboxes**.
1. You see how many files wait, their kinds and dates.
2. **Show names and contents** lets you look for one hour. It is written in Changes, and the person is told if still active.
3. **Hand over** gives all of them to another person. **Changes** has **Undo**, while nothing was done with the files.

## Feedback, the final review and payments
Every signed-in page has **Give feedback**. It is shared with the maker of the app (you); names cannot be hidden for certain.

**Try it** (in the demo above, which already holds made-up feedback and payments):
1. Sign in as the user for Sales. Press **Give feedback**, give a rating, choose a topic, write something with a made-up phone number, press **Show what will be shared**, then **Send it**.
2. Sign in as the admin: **Give feedback** also shows the company's feedback, without names. The admin's notices hold a question about the made-up feedback that only said "bad": answer it.
3. In the console open **Feedback**. Press **Make the final review now**. Read the improvements and the Trainer's proposal; type a reason and press **Approve**, **Not now** or **Ask**. Press **Undo**.
4. As the Sales user press **Withdraw** on your feedback; reload the console page: it is gone from there.
5. Open **Plans and payments**: change the demo company's plan, then **Undo** it. One made-up payment is unmatched.
6. The same data as JSON is at `/owner/dashboard.json` ([its shape](owner-dashboard.md)).

For a weekly review on your own database, run `pnpm feedback:weekly` with the console's database login.

## Get help
Every signed-in page has **Get help**. A person writes what is wrong, picks how bad it is, sees exactly what will be sent, and may attach one file. The Help Agent answers from the Guide when it is sure; otherwise, or when they say it did not help, it reaches you. Your side is **Messages** in the console ([ADR-0053](adr/0053-help-agent.md)).

**Try it** (in the demo above):
1. As the Sales user press **Get help**, write "upload of my sheet fails", choose **I can't work**, press **Show what will be sent**, pick a picture, tick the box, send.
2. In the console open **Messages**: it is first, marked URGENT. Open it, start from a draft, change the words, **Send**. Download the file; the demo company's admin sees that under **Changes**.
3. Press **Mark as known problem** with a status text; the user sees it. Write an **Outage note**; every company page shows it. Take it down.
4. As the Sales user ask "How do I change my password?" as **A question**: it is answered at once and does not reach you until they press **This did not help**.

Attachments use a key file of their own (`~/.workforce/help-attachments.key`, or `WF_HELP_KEY`), made when the company site first starts. Back it up with the master key.

## Backups
The site's data is backed up by the owner's commands, not from the site; company users see nothing of it. To try it with made-up data: set `WF_BACKUP_DIR`, run `pnpm backup:keys <file outside that folder>`, `pnpm backup`, then `pnpm backup:drill <that file>`. The steps, and how long backups keep deleted data (up to one year), are in [when-it-breaks](when-it-breaks.md).

## Before real companies use it
It has only been tried with made-up data, on one machine. Read "Limits" in [ADR-0042](adr/0042-workspace-companies-users-departments.md) and [ADR-0043](adr/0043-workspace-company-files.md): nothing can be permanently deleted yet and there is no virus scan. There is no email sending. You (the owner) can take over an admin's account with a reset link; the company always sees that, inside the site only. The full list is in [before-launch.md](before-launch.md).

## Passwords
- A user who forgot theirs: a company admin presses **Password reset link** on **People**.
- A company admin who cannot sign in: another admin does the same, or you make the link from the console (step 9).
- Every reset link lasts 1 day and works once. The person is told at their next sign-in.
