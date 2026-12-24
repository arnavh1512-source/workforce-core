# Department agents: entry, mid and senior expertise in every department

Use the owner's starred projects for this work as listed in briefs/stars.md (read it first).
(Results are delivered through the Outcome department, see briefs/outcome.md: build on it.)
Read: docs/product-plan.md (decision 24), README (departments), playbooks/, src/agents/*, src/maker/* (definitions, allowlist, checks), src/workspace/* (Inbox, files, Sorter, Courier, suggestions), domains/diagnosis (challenge and verify pattern), docs/costs.md, ADRs 0046 to 0053.
The owner (2026-12-23): "I want all the domain agents to be at least entry level or mid level."
## What a level means (measured, never claimed)
- ENTRY: does a defined task from given material with a checklist; right first time in at least 90% of the exam, never a critical mistake; knows what it does not know and asks; hands over what is above its level.
- MID: also handles missing or conflicting material, explains its reasoning, weighs two or three options with cost and risk, spots problems nobody asked about, checks entry-level work; at least 90%, no critical mistake.
- SENIOR (owner, 2026-12-23: "if possible also add senior level"): takes an unclear problem, finds what really matters, weighs options across departments with cost, risk and what happens if nothing is done, says what would change its mind, plans the steps, and reviews entry and mid work for what was missed. At least 90% on harder cases, no critical mistake, and it must say "this needs a person or a professional" when it does. Senior is still advice: it gets no extra rights.
- Each job has an exam: at least 25 made-up cases (normal, incomplete, contradictory, trap, attack text, Hindi-English mixed), expected facts, critical mistakes listed, scored by rules where possible. Exam cases are written before the agent and the agent can never read them. Until a real model has passed, do not claim in documents that a level is reached.
## Keep it small
The owner: "I want the agents to be on that level of expertise, nothing else." So: the expertise itself, no new screens, dashboards, scores shown to users or supervisor views. The exams below are our own test, not a feature. Each department has one agent definition using the engine already there; add only what is missing for it to do its jobs and give its result as a suggestion a person accepts. Existing rules (rights, stop, caps, masking, undo) apply unchanged.
## Departments and first jobs (E entry, M mid)
- Finance: E match payments to invoices, sort expenses; M monthly money summary with what changed (reuse diagnosis).
- Sales: existing pipeline; E clean lead list; M account plan for one customer.
- Customer Support: E sort and answer drafts; M complaint with cause, remedy options and pattern across cases.
- Invoices: E check an invoice for what must be on it, reminder drafts; M aged list with whom to chase first and why.
- Reports: existing; E weekly numbers page; M explain a change with evidence.
- Front Desk: existing responder; E bookings and handovers; M day plan with clashes solved.
- HR: E job post, joining checklist; M screening sheet against written criteria only, never a decision, never protected traits.
- Marketing: E post and offer drafts with honest claims; M month plan with owner, cost and how it is measured.
- Legal/Compliance: E list dates, duties and money in a contract; M risks against the company's own checklist, always "have a lawyer check".
- IT: E access request checklist, backup check; M incident notes with next steps. No passwords ever.
- Procurement: E three quotes in one table; M recommendation with full cost and supplier risk.
- Inventory: E count differences; M reorder list from the company's own sales history.
- Operations: E write a procedure from notes, daily checklist; M bottleneck note with options.
## Purpose (owner, 2026-12-23)
What is sold is business intelligence that saves the company money and time; every company gets all three levels. So each result ends with one plain line: what this can save, in money or hours, worked out only from the company's own numbers with the calculation shown, or "cannot be said yet, because ...". Never an invented or average figure, never a promise. This is part of the answer, not a new screen.
## Senior jobs (one each, all built, all suggestions)
Finance: three-month cash plan with scenarios. Sales: which customers and offers to focus on. Customer Support: fix the top cause of complaints across departments. Invoices: payment terms and credit limits per customer from their own history. Reports: what the owner should decide this month. Front Desk: staffing and opening hours from the real load. HR: hiring plan and fair pay structure from the company's own data. Marketing: yearly direction with budget and stop rules. Legal/Compliance: contract negotiation points and a compliance calendar, always to a lawyer. IT: risk review and recovery plan. Procurement: supplier strategy and negotiation plan. Inventory: stock policy with cash tied up. Operations: redesign of a process with trial and way back.
Which level answers: by the job, set in code, not by the agent. An entry or mid agent may pass work up with a reason; senior never runs by itself.
## Also
Expertise lives in the instructions and playbooks: how a good person in that job works, what they check, common mistakes, when to ask, when to hand over; Indian business practice; law and numbers only from a cited source or the given material. Haiku for entry jobs where good enough, Sonnet for mid, Opus for senior and for a second look on money, law and people. Put an estimate per senior job in docs/costs.md.
Build order: Invoices, Customer Support, HR; then Procurement, Inventory, Operations; then Marketing, Legal, IT; then the added jobs of the four existing departments. Rules section of ws-foundation.md applies. REPORT as usual, including which exams only a real model can settle.
