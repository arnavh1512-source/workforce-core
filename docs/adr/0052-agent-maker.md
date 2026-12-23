# ADR-0052: The Agent Maker: an agent is quoted, paid and only then made

**Status:** Implemented with made-up data only (2026-12-23). No model, payment provider or key is connected, and **nothing runs a made agent yet**. Code: migration `agent_maker`, `src/maker/`, `src/workspace/maker-{pages,routes}.ts`. On ADR-0042 and ADR-0049. Product decision 19. Plain guide: [agent-maker.md](../agent-maker.md).

## Context
A company can ask for an agent of its own. The owner said: quote it, make nothing until the payment has arrived, and let the company say what it may touch.

## Decisions
1. **The request** is a form of plain words, three examples and a checklist of rights. Text is masked like feedback (ADR-0049). The Agent Maker lists what is missing (at most five questions at a time) and says back what it understood, by rules. Anyone may propose; only an admin confirms. A confirmed request cannot be changed.
2. **Quotes** come from a price list only the owner sets (versions, undo). Size is worked out in the database from the rights. Each quote is a draft until the owner sends it; a switch, off at first, lets simple and connected ones go out by themselves. Sent quotes cannot be changed; a new version replaces them and all are kept. Each has its own random reference. The AI cost a month is an estimate from `src/quality/cost-estimate.ts`.
3. **The payment gate is in the database** (`wf._wm_gate`, called by triggers on the tables of made agents and their versions). Building, recording checks, approving, switching on, resuming and going back a version all need the request's accepted quote to be paid or waived.
4. **Paid** means one payment: captured, nothing refunded, INR, the quote's reference, at least setup plus extras, and recorded by the payment sync. Part payments are not added up.
5. **The sync is a role of its own.** `wf.ws_owner_payment_record` is callable by `wf_human`, which the console's login holds, so on its own a person with that login could type a payment in. A payment therefore counts only if the login that recorded it (or captured it) is a member of **`wf_paysync`**. The console's login must never be given that role. A login that runs the sync needs `wf_human` and `wf_paysync`.
6. **Waiving** is its own function with a reason, logged, possible only for an accepted quote, and can be withdrawn until the agent is first switched on.
7. **A refund** shuts the gate at once. Before delivery (the first switch on) all work stops. After it, the agent is paused in the same transaction (the owner's decision of 2026-12-23), unless another full payment still covers it, and cannot be switched on again, resumed or changed until it is paid. Payments are always locked before the agent, so a refund and a resume cannot block each other.
8. **A definition is data** with exactly these fields: name, type, instructions, playbooks, tier (small or medium), limits, tools, permissions, kinds of proposal. The database checks that tools, permissions and proposals follow from the confirmed rights and that the limits are within fixed ones. There is no field for a key, a cap, a gate, a check, a company or another agent.
9. **A made agent only reads and proposes.** Its only tools read; what it may do is a list of kinds of proposal. So the existing rule (an agent that reads untrusted text holds no tool that writes or sends) holds, and everything it does is a suggestion. The first two weeks are also stored (`suggest_until`) for the day a runner exists.
10. **Instructions** come from a template per kind of work, with fixed safety rules first and the company's words marked as data. A model step (Opus tier) sits behind the provider interface; no app passes a provider, and only fakes have run it.
11. **Checks** before approval: the shared definition loader, only confirmed rights, caps, a list of attack phrases in the description, attack inputs, and the three examples in practice. Practice is a stand-in that touches nothing; it shows the shape, **not the quality**. The owner reviews and approves; then the company's admin switches it on for one of the departments asked for.
12. **Versions, pause, undo to the version before, remove.** The monthly fee counts from the first switch on until removal; a pause does not stop it.
13. **What the owner sees:** confirmed requests only, in the console (`/maker`) and in `dashboard.json` (`agentRequests`, `agentFees`, `events`: agentRequested, quoteSent, quotePaid, agentReady, paymentTakenBack).

## Limits
- No runner: a switched-on agent does nothing yet. A runner must read `suggest_until`, the state, the rights and the payment before every run, and the stop button (ADR-0051) before every run. Building, practising and switching on already wait while a company is stopped.
- No payment provider and no program that runs the sync: until then, only a waiver or a test can open the gate. The demo database owner counts as the sync.
- The owner or a database superuser can still do anything directly in the database.
- A company that pays in two parts is not counted; the owner can ask for one payment, or waive.
- The attack phrases are English and easy to reword. The rights are the barrier, not the phrases.
- An agent cannot be given back after it is removed; make a new request.
- A change of rights needs a new request and a new quote.
- The town shows the Agent Maker and news of a ready agent; no new character walks out, and the owner's town is not on this branch.
- Rolling back drops all requests, quotes, waivers and made agents.

## Tests
`test/unit/maker.test.ts`, `test/db/workspace-maker.test.ts`, `apps/test/db/workspace-maker-http.test.ts`, the function table in `test/db/workspace.test.ts`.
