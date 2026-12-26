> **Withdrawn on 2026-12-25.** There are no custom agents any more: the agents every company has do the work, and take repeated work over ([ADR-0087](adr/0087-agents-take-over-repeated-work.md), [ADR-0088](adr/0088-no-custom-agents.md)). What follows is kept as a record.

# The Agent Maker

A company asks for an agent. You quote it. It pays. Only then is the agent made.

**Nothing real is connected:** no AI model, no payment provider, and nothing runs a made agent yet. A switched-on agent does no work today.

## What the company does
1. **Our agents** on their site, then **Ask for a new agent**. Staff can only propose one to their admin.
2. They say what it is for, what starts it, its steps, what it must never do, which departments, how often, and how they will judge it.
3. They tick what it may touch. Anything outside (email, bank, other software) can be asked for and is marked as separate work.
4. They give three real examples. Numbers and email addresses are hidden; names cannot be.
5. The Agent Maker asks for what is missing and says **"This is what I understood"**. The admin confirms.
6. They accept or decline your quote, pay it with the reference shown, and later switch the agent on.

## What you do
In the console, **Agent Maker**:
1. **Price list first.** Setup and monthly fee and delivery time for simple, connected and complex, what is included, extra work items, how long a quote lasts. Nothing can be quoted without it.
2. Open a request. Change the draft quote if you like, then send it. (A tick on the price list lets simple and connected quotes go by themselves. It is off.)
3. After payment, press **Make the agent**. Read its instructions, its rights, the checks and the three practice results.
4. Approve. The company's admin then switches it on for a department.

## The payment rule
The database refuses to build, check, approve or switch on anything until the quote is paid:
- one payment, captured, nothing refunded, in rupees, with that quote's reference, for at least the setup fee and extras;
- recorded by the payment sync, not typed in. There is no "mark as paid" button.

To give one free, use **Waive** on the accepted quote and write why. It is logged.

A refund before the agent is first switched on stops the work. After that the agent is paused at once, and cannot be switched on again or changed until it is paid. A person switches it on again. If another full payment still covers it, it keeps working. You are told in the dashboard events.

**Before real payments:** the program that runs the sync needs its own database login with `wf_human` and `wf_paysync`. The console's login must never get `wf_paysync`.

## When agents are stopped
Nothing is built, practised or switched on for a stopped company until its agents are started again. It can still ask for agents and read, accept and pay quotes.

## What a made agent can never do
It only reads what was ticked and proposes. It cannot send, pay, delete or change anything, see another company, or give itself more. For its first two weeks everything is a suggestion.

## The checks, honestly
The practice run is a stand-in: it shows that the shape is right and nothing is touched. **It does not show that the agent is any good.** That needs a real model, and your own reading of the results.

## Try it
`pnpm workspace:demo`, sign in to both sites with what it prints. In the demo there is no way to pay, so accept the quote and use **Waive**.
