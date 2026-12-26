# Product plan and decisions

**What this is:** a company's own AI employees. A person asks in their own words; the agent of that department goes through the company's files and hands over the finished work.

"Built" means tested with stand-ins unless it says real AI.

## What comes next
| | What | State |
|---|---|---|
| 1 | Ask any department anything, answered from the files | Built. Real AI: in the exam, and one question through the site |
| 2 | The model that fits each request | Built. Real AI: once, a quick question on Haiku |
| 3 | **Ambrose:** one place to ask about the whole company, and asking further under every answer ([ADR-0068](adr/0068-ambrose-and-asking-further.md)) | Built. Real AI: Ambrose once; asking further not yet |
| 4 | A hard question and a full set of files on the site, and the rest of the exam | Waits for the owner's yes to the cost |
| 5 | **Connected tools** ([ADR-0069](adr/0069-connected-tools.md)): the customer connects Shopify, Razorpay, Keka, Meta Ads or a Google Drive folder, each in its own department | Built, reading only. Not yet with a real account |
| 5a | Changing things in a connected tool, with a person's yes, a log and an undo ([ADR-0070](adr/0070-changes-with-a-yes.md)) | Built for Shopify and Meta Ads. Not yet with a real account |
| 5b | A Connect button and MCP (Razorpay, Meta Ads, Google Ads have official ones); then Google Ads and Instagram | After the final web address |
| 5c | **What it was worth** ([ADR-0071](adr/0071-what-it-was-worth.md)): what each company says it saved, in time and money, as proof for sales | Built. No real company yet |
| 5d | **Free tools** for each department ([ADR-0072](adr/0072-free-tools.md)): agents suggest open-source projects from a checked list | Built. Not yet with real AI |
| 5e | Running such a tool for a company, on its own server, as separate paid work | Planned, after hosting |
| 6 | Reading scans and photos | Planned |
| 7 | A live chat, with the whole conversation in mind | Planned |
| 8 | A pilot with one friendly company | After [before-launch.md](before-launch.md) |

Also decided and still to be built: made agents doing real work (19), late payments (22), automations (28, 30), a key for open models (35).

## Decisions
1. **Who makes the agents:** we do. (Changed by 37: there is nothing to choose or switch on; every department has its agent.) Letting companies build their own comes later, so nothing we build now should rule it out.
   - **Custom agents:** a company can ask the owner to build one for it. It is private to that company, follows the same permissions, log and undo as every other agent, and is tested before it is switched on. It is paid for as separate work.
2. **Companies** are today's clients: a company id is the existing `project_id`. Each company's data is separate from every other's.
3. **Departments:** HR, Finance, Sales, Customer Support, Legal/Compliance, IT, Procurement, Marketing, Invoices, Reports, Front Desk, Inventory, Operations. A user sees only their own. A company admin sees every department of their own company, and those views are logged. The database enforces this.
4. **Every change an agent makes** to files, tools or workflows needs a person's permission, a log entry and an undo.
5. **File Sorter:** decides from what is in the file. It asks when unsure or when something is missing. Filing without asking is a standing permission that an admin switches on per department. It never moves a file to another department by itself: it asks, then sends it through the Courier.
6. **Original files** will be kept, encrypted and separate per company. Agents see only masked text. This replaces the earlier rule that originals are never stored, for workspace files only.
7. **Characters** stay 3D, drawn by our own code.
8. **Model tiers:** small work on Haiku 5.5, mid-level on Sonnet 5.6, the biggest judgements on Opus 5.6.
9. **AI cost:** each company uses its own Anthropic API key and pays Anthropic directly. There is no fallback to our key or another company's. We charge a base fee plus a price per department's agent team.
10. **Where it runs:** on the owner's machine during Phase 1. Other companies need secure hosting first.
11. **Passwords and access:**
    - If a company's only admin is locked out, the owner can issue a reset link. The company always sees a record of it, because it also gives the owner a way in.
    - A company admin may reset a staff member's password. It is recorded, and the person is told at their next sign-in.
    - Anyone who steals the site's database login could sign in as any user. Accepted while it runs only on the owner's machine; to be fixed before the pilot.

12. **Four key agents stand out** everywhere, in the town and on every page of the site: the Guide, the File Sorter, the Advisor and the Trainer. Decided 2026-12-23.

13. **The owner's dashboard** (2026-12-23) is a 3D town in anime style that only the owner sees. Each building is a company, with its name on it, and pops up when a company is added. A company's small agents carry only its feedback. The Feedback Agent checks it, the Trainer goes through it with them, and the Feedback Agent brings the owner one final review of what to improve. A Payments building shows what companies have paid (Razorpay, read only, linked later through a secure form). There are playgrounds. It never shows company files. It has the same layout, controls and liveliness as the company town, but is clearly another kind of town: a hill town, where the company town is a seaside island. It is rendered in the same realistic style as the company town (soft light, real materials, no drawn outlines); this replaced the drawn anime look on 2026-12-23.

14. **The screen crawler** (2026-12-23, no longer on hold): a small 3D anime character that walks around the person's own screen. Clicking it opens the dashboard. It shows only how many things are waiting, and never reads the screen, keyboard or files. iPhones do not allow a character over other apps, so there it is a home-screen widget.

15. **New files are announced** (2026-12-23). When a department gets a new file, everyone in it and every company admin is told, except the person who put it there. Many files make one notice, and it never names the file.

16. **Many files at once, and files left behind** (2026-12-23). People can drop many files together. When someone leaves, an admin can hand their unsorted files to another person, and looking at them is recorded.

17. **The stop button** (2026-12-23): the owner can stop all agents or one company's; a company admin can stop their own. People keep working. Work continues later without loss.
18. **The Help Agent** (2026-12-23): when something goes wrong, people in a company can message the owner directly through an agent in their site. It answers what it can, then passes the rest to the owner's dashboard. The system's own alerts arrive in the same place.

19. **The Agent Maker** (2026-12-23): an agent whose only work is making agents for companies. The company explains what the agent is, how it works and what it may touch. It gets a quote. Nothing is made until the payment has arrived, and the database enforces that. The agent gets only the rights the company confirmed, and only that company can see it.

20. **Main characters of the owner's town** (2026-12-23), all original designs: Ryo, a martial-arts hero, is the owner; Kaito, a spirit swordsman, is the Trainer; Noct, a dramatic mastermind, is the Feedback Agent; Mochi, a slime, follows the owner and is also the first screen crawler. Characters from existing anime are never part of the product. The owner can load private skins on their own copy; those stay outside the repository and are never shipped.

21. **Sign-in with a fingerprint** (2026-12-23): passkeys on the companies' site and the owner's dashboard. On a computer without a sensor the browser shows a QR code to scan with a nearby phone. Fingerprints never reach us. The password stays as a backup at first, with one-time backup codes, a device list, and a new check before big actions. The web address must be final before the first company joins, because passkeys belong to it.

22. **Late monthly payments** (2026-12-23): a friendly reminder on the due date, another after 4 days, and after 7 days the company's custom agents pause. Files, people and the rest of the workspace stay open. When it is paid, they go on by themselves. Nobody is paused if our own payment check is not working. The owner can give a company more time. A company's month starts on the day it joins, so everyone always pays a full month.
23. **Refunds** (2026-12-23): a refund of an agent's setup fee pauses that agent at once.

24. **Expertise** (2026-12-23; since 38 the request decides the level, with the model that fits): every department's agent works with the expertise of an entry-level or mid-level employee in that job, and has a senior level for the hard questions. The job decides the level. Senior is still advice, with no extra rights. Every company gets all three levels; they are never sold as separate plans. Only the expertise: no extra screens or features. Whether a level is reached is known only after a test with a real model.

25. **What is sold** (2026-12-23, the owner's words): a multi-agent infrastructure, a business intelligence that helps the company to save money and time. Every agent's work should lead to one of the two: money saved or time saved. Savings are only stated when they come from the company's own numbers, with the calculation shown.

26. **Monthly savings summary** (2026-12-23): each month a company sees money found, money really saved (confirmed by a person) and time saved, next to what it pays. Every number shows where it comes from. The owner sees totals only if the company shares them.

27. **The Outcome department** (2026-12-23): a department of its own, the 14th, where all finished work arrives. An agent only for this carries each finished result there from the department that made it. People see only results from departments they may open. The owner's console stops showing a company's results.

28. **Automations** (2026-12-23): when something happens, check it, do one thing. Our own system, because clients set these up themselves and n8n's licence does not let clients build on it. Simple ones are included in the monthly fee; AI steps run on the company's own key; special ones cost a setup fee. The owner sees that they run, how often and what failed, never what is in them.
29. **Keep it simple** (2026-12-23): the basics are checked and cleaned up before anything new is added.

30. **The Automation Agent** (2026-12-23): an n8n expert for heavy automations. A company describes what it needs and gets a quote; nothing is built before payment. The agent works for the owner, not for the client: it drafts, the owner reviews and publishes. n8n's licence allows building for clients for money, but not letting clients build or change workflows, also not through an AI agent. One separate n8n per company. The owner builds and sells the automations (confirmed 2026-12-23).

31. **Infrastructure first** (2026-12-23): done. All departments have an agent since 37; the owner's town stays parked as it is.

32. **The company website's look** (2026-12-23): direction B, "Lobby": a dark list of departments on the left, calm pages beside it, with the town's colours, icons and faces. On a phone the list becomes a menu. The owner is called AK there.

33. **AI money page** (2026-12-24): a company sees what its AI key was spent on, task by task, and how much is left of its limit. What is left of the credit is worked out from the amount the company says it loaded, because Anthropic does not tell an ordinary key its balance.
34. **The Guide's tour** (2026-12-24): when a company joins, the Guide shows it around, and explains for each department what it can do and which tasks to give it, with one practice task that costs nothing.

35. **A key for open-source models** (2026-12-24): a company may bring one instead of a Claude key. Claude stays the recommended choice. A department works with an open model only after our own tests passed with that model, and requests go only to hosts that do not store or train on the data.

36. **The real AI test comes first** (2026-12-24): done for the department agents in the bench, with made-up companies ([first-runs.md](first-runs.md)).

37. **AI employees** (2026-12-24, the owner's words): "a user comes to my portal, asks something from their files, sorts something out, gets some reports, gets some advices ... They don't have to rely on a person or any department and wait for them to get the answers." An agent knows its role and nothing about steps. The user gives the instruction. This is what the product is; where an older decision says otherwise, this one holds. ([ADR-0065](adr/0065-ai-employees.md); the old fixed jobs are gone, [ADR-0066](adr/0066-old-engines-removed.md).)

38. **The model that fits** (2026-12-24): each request runs on the model that is best for it. ([ADR-0067](adr/0067-the-model-that-fits.md))

39. **The customers connect their tools** (2026-12-24, the owner's words): "any way they can connect their tools will be helpful for them", and "HR tools will be connected to HR only". Reports are made when a person asks; nothing runs by itself unless they set it up. Agents may later change things in a tool, with a person's yes. ([ADR-0069](adr/0069-connected-tools.md))

40. **An admin gives out work, and one page shows it** (2026-12-25, the owner's words): "admin can delegate the work what they want them to do ... the agents will segregate that into the department's dashboard, plus notifying them what the objective is". The admin reads the split before it starts.

41. **The messenger agent** (2026-12-25): a department asks its agent for a file of another department. The agent finds it; somebody of that department says yes; it arrives. An admin may let harmless files go without asking.

42. **Next to build, in this order** (2026-12-25): 40, 41, a "What's new" page with a bell in the dashboard (the owner: "let the dashboard carry the message", so no email and no WhatsApp), ready sets of questions for kinds of business. The screen crawler for companies waits. The site stays in English: the owner decided against Hindi and Gujarati for now.

43. **Security and real AI come first** (2026-12-25): both rounds of the review are done; the real AI tests go on when the owner adds money.

44. **Building goes on before the real company and the real AI** (2026-12-25, the owner's decision). Next, from the owner's orchestration plan: Ambrose's regular report, a company's own playbooks, remembering the answers people give, sorting long lists cheaply. Ambrose on Slack waits for the pilot. Agents asking other agents is measured first. Competitors' ads: only if the official ad libraries allow it.

45. **The owner runs all companies from one page** (2026-12-25): add a company with one form, choose its departments, see how much work each does and how often people accept it. Counts only, never questions, answers or files. No star ratings on answers: the owner decided against them the same day; the Feedback page stays. A company needs nothing but a browser.

46. *(Changed by 72: people arrive at the desk, and the town is one press away.)* **The company's dashboard is the town** (2026-12-25, the owner's words: "the companys dashboard will be the town that we made"). After signing in, people land in the 3D town and see their own company's real activity there; clicking a house opens that department. The simple desk stays for phones, slow computers and whoever prefers it. Changes 32: the "Lobby" look is for the pages beside the town. The town never shows made-up activity to a signed-in company.

47. **Seasons, festivals and small fun** (2026-12-25): on the pages and in the town, at the edges of work, and off for whoever wants it quiet.

48. **Vercel** (2026-12-25): the owner wants to deploy there after this is built. decided: a demo with a made-up company goes there once everything is built. No real files, no AI key, prepared answers marked as a demo, thrown away and made new regularly. Real companies go on one server in India.

49. **Supabase as the database** (2026-12-25, the owner asked): fits, used for the demo on Vercel, in a new project of its own in Mumbai. Tried on a local PostgreSQL 16 with a similar non-superuser owner, not on Supabase itself: all 66 migrations apply. To fix first: renewing a login's password (`ALTER ROLE ... NOSUPERUSER` is refused) and the demo's `SET ROLE wf_worker`. To check there: PostgreSQL 17, logins through its pooler, no access to `wf` through its web API, backup and restore. For real companies: decide after the demo. Made 2026-12-25: project `workforce-demo` in Mumbai, free plan, PostgreSQL 17, empty; new tables in `public` are closed to its web API. Migrations 0001 to 0066 are loaded, identical to a local copy (849 functions, columns, triggers and grants compared), and its web API roles can reach nothing in `wf`. Renewing a login's password as an owner without superuser rights is fixed.

50. **The product in one paragraph** (2026-12-25, the owner's definition; everything is held against it): one common website. The owner adds a company and gives it departments. The company signs in and is in its own town, with every agent of those departments and a place to install its AI key. Its admin gives its people access to those departments. When the owner signs in, they get a different dashboard: their own town, with all companies in it.
    How: one website and one sign-in page, with the owner's own door on it. Behind that door the owner's part stays a program of its own, with its own login and database rights, so that a fault in the companies' part cannot open it.

51. **The owner's dashboard is their own 3D town** (2026-12-25): `apps/owner-town`, connected to real companies after the company town. Changes 31, where it was parked. A simple page does the same on a phone.

52. **The common website has a public front** (2026-12-25, the owner): what the product is, what it does, how it works, and all a normal site has, with a place to sign in. Whoever is signed in on their own device and opens the site goes straight to their town. A company has no dashboard until the owner has added it, given it departments and sent its admin the private link; until then it sees only the public site, where it can ask for access. The owner sends the link by their own mail (the app sends none, decision of 2026-12-24): the owner page opens a ready mail.
    Staying signed in: a choice "This is my own device, keep me signed in" (30 days at most, off by default and never on a shared computer). Dangerous actions still ask "confirm it is you".

53. **The five steps come first** (2026-12-25, the owner: "the pinnacle rule of everything"): question, delete, simplify, speed up, automate last, for what we build and for what a department's agent takes over ([rules/five-step-ops.md](rules/five-step-ops.md)).

54. **The public site is award level** (2026-12-25, the owner: "no funny business", "smooth, reactive, engaging, attractive", "use motion design"). Changes 47 and 52 for the pages before the sign-in: no jokes, mascots or small games there; one strong idea, real motion, scripts of our own on these pages only. The dashboard keeps its fun.

55. **Repeated work is noticed, and an agent brings a blueprint** (2026-12-25, the owner: "when someone keeps doing it an agent goes to the user with the automation recommendation with whole blueprint"). Not built yet; next free builder.
    - Noticed by code, not by AI, so it costs nothing: the same kind of request, file, parcel or change at least three times in 30 days in a department.
    - It comes to whoever does the work (and what it costs in time to the admin, as counts), in the town and in What's new, with one card: what repeats, how often, and the verdict of the five steps: stop doing it, simplify it, keep it by hand, or let the agent take it over. "Take over" only when all five boxes hold.
    - The blueprint: what starts it, what goes in, the steps left after cutting, what comes out, who says yes, what a wrong result costs, how it is checked, when it stops, what is still missing.
    - One press and the department's own agent takes the job over: it does it at its time or when its file arrives, and brings the result for a yes. No custom agent is made (56). Nothing starts by itself. "Not now" and "never for this" are kept.
    - Limits: what happens inside the product only. It does not watch anybody's computer. A person's own repeats are shown to them, not used to rate them.

56. **No custom agents any more** (2026-12-25, the owner: "we are not doing custom agents anymore", "the ai agents will take this over"). The agents every company has do the work. The Agent Maker goes from the companies' and the owner's pages, the public site and the owner's town; what is stored about earlier requests is kept. Changes every earlier decision about it.

57. **Who it is for: established, profitable companies that are ready to use AI** (2026-12-25, the owner: "not cafes and clinics anymore"). Changes the examples, the kinds of business, the demo and the public site. Start with one or two departments, measure, then more.
    What such a buyer asks and we do not have yet: sign-in with the company's own Google or Microsoft accounts, an outside security test, a contract for handling data, erasing all of a company's data, an export of the change log, a promise on being available, numbers from a real trial. Certificates (ISO 27001, SOC 2) come much later.

58. **The monthly fee comes by autopay through the owner's Razorpay** (2026-12-25). The owner thinks of Rs 12,000 a department and month, not fixed. Above Rs 15,000 UPI and cards do not run by themselves, so the bank account is the main road. Nothing real until the owner's account, test key and answers from Razorpay are there.

59. **What bigger companies ask for** (2026-12-25, the owner: "1-4, and for security keep using my GitHub repos"). (1) Sign-in with the company's own Google or Microsoft accounts. (2) Security rounds go on with the checklists and tools of the owner's starred repositories; an outside company is not hired now, and we never say that one has tested us. (3) A draft agreement on data for a lawyer: [legal/data-agreement-draft.md](legal/data-agreement-draft.md). (4) A company can take its data with it and have everything erased.

60. **Fewer features, one thing nobody forgets** (2026-12-26, from [market.md](market.md); the owner: "so irresistible that people can't think of a replacement", "go deep"). Order from now on:
    1. **Real AI before more features.** Thirty real runs on believable files, read one by one, faults fixed, run again. It needs the owner's yes and a top-up.
    2. **"Find my money": five files, one page.** Outstanding, stock with ages, purchases, sales with cost, GSTR-2B. What is stuck and WHY (joined with complaints, dispatch, credit notes), what lies unsold, what was bought dearer or paid twice, which customers cost more than they bring, tax credit not claimed. Rupees by code, reasons by the agents, a person for each. Corrected the same day: a list of who owes money alone is sold by others for Rs 3,000 to 15,000 a year.
    3. **The value page:** money found, money that came in after it, hours given back, each confirmed by a person of the company, beside the fee. Never guessed.
    4. **"Take this over":** besides noticing repeated work, a person can simply say it: "do this every Monday". No flow to draw, no freelancer.
    5. Then the first real company, one or two departments, four weeks.

61. **Marketing kit** (2026-12-26, with the owner's starred repositories): [marketing/](marketing/README.md). One buyer (makers and distributors in Gujarat that sell on credit and use Tally), one offer ("First Month, Finance"), first ten talks by hand, no ads and no mass mails before three companies stayed. Prices and the promise "you do not pay" are proposals until the owner says yes.
62. **Cold mails to owners, done by Claude** (2026-12-26): [first five](marketing/cold-mails-1.md), found in public rating reports. Twenty a day after a slow start, each with one checked fact, our site and a one-minute video, a yes from the owner for each batch, not before the demo works. This is marketing for Workforce; the product itself still sends no mails.
63. **The goal, in the owner's words: "I want my workforce to be companies' Jarvis"** (2026-12-26). One mind that knows the whole company, speaks first, and gets the work done; the person decides. It is Ambrose, with the departments behind him; never the name or voice of the film character. Steps, each only after the one before works with real AI: (1) he is right: "Find my money"; (2) he speaks first: a short word each morning about what changed and what it costs, on the dashboard; (3) he remembers what was decided and asks what came of it; (4) "do it": he hands the work to the departments and brings back one finished result; (5) voice: ask aloud, hear the answer. Unchanged: he sends and pays nothing without a person.
64. **Study guide of 63 agent videos** (from the owner, 2026-12-26; read against today's code; the first three on the owner's yes, the rest a proposal). Through the five steps:
    - **Taken, built the same day (0074, ADR-0092), not tried with real AI:** a goal's task gets the owner's whole words (today cut at 1,200 characters, 0061); the exam runs each question several times and holds cases where the right answer is "I don't know", a question back, or no; a downloaded PDF, Word or Excel is read back and its figures compared before it is given out.
    - **Take next:** two to five "done when" checks written before the work, answered yes, no or unsure by the reviewer; what the reviewer sends back is kept, and what repeats three times becomes a proposal a person accepts; the reviewer runs on a stronger model than the writer for Finance, Invoices, HR and Legal (tried in the real AI tests first).
    - **Rules for step 3 of Jarvis (remembering):** each note has a source, a person and a date, a size limit and an end; only a person's words or a checked answer become a note.
    - **Later:** cheaper overnight runs, copying a company's settings, counting how often each check fires.
    - **No:** agents that act without a yes after a good record (decision: a person decides); chat channels; the guide's tips for clinics and small shops (not our buyers any more).
65. **Indian time everywhere** (2026-12-26, the owner's wish): built, 0073, ADR-0091.
66. **Research on how businesses really use AI** (from the owner, 2026-12-26, 256 entries; most success numbers there come from sellers, marked as such). It agrees with decision 60 and sharpens it: the few who get money from AI pick one job they can count, measure it every week, and follow up. Through the five steps:
    - **"Find my money" becomes a weekly loop, not one answer.** (a) Fixed figures by code from the five files, the same every week; no "ask anything" as the headline. (b) The first week is kept as the baseline, so each later page shows "first week" beside "now". (c) Every case gets a person, a date and an outcome (paid, disputed, credit note, written off); a promise not kept comes back by itself. (d) Ambrose's Monday word on top: what changed in rupees, three things to do, what was promised and not done. (e) The value page counts what the files show, apart from what people say. This folds the research's items 1, 4 and 5 and the list part of item 2 into one build.
    - **Not promised yet:** lost tax credit and dead stock. Nobody has numbers for India; real files must show them first.
    - **After the first company:** a read-only Tally connection (the top wish; needs a Windows helper and a look at Tally's terms); a seat for the company's accountant with a "checked" mark; reading customer orders.
    - **Owner decides:** a button that opens the person's own WhatsApp with the reminder filled in, sent by the person (decision 42 says no WhatsApp).
    - **By 13 May 2027:** the data law. Take out and erase a company's data, a plan for a data breach, the agreement checked by a lawyer (dates to be confirmed by the lawyer).
    - **Not:** AI that calls or writes to strangers for customers, a voice receptionist, a plain reminder app, reading bills into Tally, "replaces an employee", hiring decisions.
67. **Can we trust this file?** (2026-12-26, the owner said yes to it): each file is checked by code when it is added, and the answer repeats what was found.

68. **An easy start** (2026-12-27). The owner: "i feel they will lack the knowledge of how to use this software at its best level thats what i fear the most". The software makes the first move: one step at a time, and questions from the company's own files.

69. **"Find my money" is built** (2026-12-27, the owner: "lets go then"): decision 60 step 2 and decision 66 (a), (b), (c) and the files' part of (e), as [ADR-0095](adr/0095-find-my-money.md). Without GSTR-2B. Still to do: Ambrose's Monday word from these figures (d), and a real company's lists.

70. **The public site shows the product, not one problem** (2026-12-27, the owner: "a company should be able to get what my software is just with one look", "i want to show my product not one issue in the company"). The first screen says what goes in and what comes out, and names six departments with what each agent helps with. "Find my money" is one worked example, linked from there and from the foot of the page, not in the menu. What is sold first (60, 61) is a question of its own and is unchanged.

71. **Simple for somebody who knows nothing about AI** (2026-12-27, the owner: "i want things simple for the companies so anyone can use this even though they dont know anything about ai"). The pages of every day use no technical word; a test holds them to it. The AI key page says what a key is, how to get one in four steps, and offers to do it together. A department's page leads with two buttons, the rest under More.

72. **"So simple that my mother can use it easily"** (2026-12-27, the owner; and of the public site: "if my mother goes to it she should know what this does"). The desk begins for everybody with one box, three questions to press and their own answers. The public site says in one sentence what it is: an assistant that has read all your company's files. After signing in everybody arrives at the desk; the town (46) is one press away, and whoever likes can start there (the owner: "Simple desk first", [ADR-0098](adr/0098-desk-first.md)).

73. **The public site is in colour and moves** (2026-12-27, the owner: "make it awwwards or dribble level of site with colours", "with cool motion designs too"). The town in its own colours on a quiet ground, a soft light behind it for each part ("we are using too many solid colours"), each department's own house on its page, a town that is drawn on, lives and answers ([ADR-0097](adr/0097-colour-on-the-public-site.md)). It replaces the white model of 54.

74. **A company takes its data with it, and is erased** (2026-12-27, the owner: "Build export and delete"). An admin downloads everything in one file, any time. To leave, an admin asks; fourteen days pass in which any admin can take it back; then the owner erases by hand and sends the written confirmation ([ADR-0099](adr/0099-taking-the-data-and-leaving.md), [when a company leaves](when-a-company-leaves.md)). By the five steps: the law and buyers ask for it, the copy uses what the site has, and the erasing is kept by hand on purpose.

## Ready to sell
No company pays until every line of [before-launch.md](before-launch.md) is true and has been checked. The owner makes the final decision. First comes a pilot with one friendly company, on real but low-risk work.

**Security audits.** The owner approved running the security tools from their starred repositories (2026-12-22), on our own code only.
- After each step: one security review of that change, with Cloudflare's `security-audit-skill` (MIT).
- Done 2026-12-24: a review of the three riskiest areas with its rules, and the fixes ([review](security/review-2026-12-24.md)).
- Before going online: its full audit. On today's code it estimates about 149 agent runs and 2.8 hours. It is repeated after the fixes.
- `pentagi` attacks a running copy with real tools. It needs Docker and a paid model key, so it waits for a separate test server and the owner's go-ahead on cost.
- None of these replaces an outside security test.
