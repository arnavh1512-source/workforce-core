# ADR-0069: Connected tools

Date: 2026-12-24. Status: built, tested with made-up accounts. **No tool has been tried with a real account yet.**

## Why
The owner: people should not have to look into Shopify, the payment provider and the HR system themselves. They ask, and the agent has the numbers. The customers connect their own tools, in whatever way is easiest for them.

## What
1. **A company's admin connects a tool** on the page of a department, after confirming it is them. The key is sealed with the company's own data key. No page and no site function can read it back; only the program that reads tools opens it, for one reading.
2. **Each tool belongs to one department:** Shopify to Sales, Razorpay to Finance, Keka to HR, Meta Ads to Marketing. A Google Drive folder may go to any. The database enforces it, not only the page.
3. **What is read becomes files of that department.** So everything that holds for files holds here: who may see them, masking, the bin, one company apart from the other. The agents needed no new skill.
4. **Nothing runs by itself.** A tool is read when it is connected, when someone presses "Get fresh data", or when somebody asks something: then the tools the answer may use are read first, at most once an hour, and the question waits for them for three minutes at most.
5. **Reports come when a person asks.** Regular work may now also be daily, where a company admin sets it.
6. **Less is read than could be:** no customer names, phone numbers, email addresses, cards or UPI ids; for HR, names but no pay, phones or birth dates.
7. **One way out** (`src/connectors/http.ts`): https, only the tool's own hosts, no redirects, limits on time and size, and errors that say a reason and never what was sent.

A tool that is not on the list: export a file there and add it under Files.

## Limits
- Read only. Changing things out there (prices, stock, budgets), with a person's yes, a log and an undo, comes next.
- Keys are pasted. A "Connect" button and MCP need our final web address and a registration with each provider.
- Shopify gives the last 60 days of orders unless the shop's app was allowed more.
- Razorpay has no read-only key as far as we know, so its key can do more than we use it for.
- Off unless the program is started with `WF_TOOLS=1`.
- Fresh data changes the files, so the agent reads them again: about $0.17 to $0.35 for that answer.

## Tests
`test/db/connected-tools.test.ts`, `test/unit/connectors-*.test.ts`, `apps/test/db/workspace-tools-http.test.ts`, the function table in `test/db/workspace.test.ts`.
