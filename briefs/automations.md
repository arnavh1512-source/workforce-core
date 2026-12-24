# Simple automations: when, check, do

Use the owner's starred projects for this work as listed in briefs/stars.md (read it first).
Do NOT start before the basics check (briefs/basics.md) is finished and its serious findings are fixed.
The owner (2026-12-23): simple automations are included in the monthly fee; special ones (outside software, made specially) cost a setup fee through the existing Agent Maker quote and payment gate. Keep everything simple.
1. Our own engine on what exists (agent jobs, queue, approvals, notices, stop, caps, undo). Clients make these themselves, and n8n's licence forbids letting clients build on n8n, so n8n is not used here. Heavy ones: briefs/automation-agent.md.
2. One sentence, three choices, no canvas, no code, no branches: WHEN (a file arrives in a department, a date or weekday, a parcel or result arrives, an invoice is some days late) CHECK (up to three plain conditions) DO (one thing: suggest filing, write a draft to Outcome, send by Courier, ask a person, notify). At most 20 per company at first.
3. Only a company admin makes them. Preview in words, a try-out on the last 10 real cases that changes nothing, then on. Everything it does is a suggestion or inside the app; nothing goes outside without a person. Undo, pause, history of versions.
4. Never a loop: one automation cannot start itself, directly or through others; a daily limit; three failures in a row pause it and tell the admin.
5. Rights: only departments the admin chose; it can never do more than its maker may, checked at each run; pauses when that person leaves.
6. AI steps use the company's own key and cap, and show an estimate first. Without a key: only rules.
7. The owner sees per company: how many are on, runs, failures, last run. Never names given by the company, contents, conditions or files (database rule).
8. Special ones: "Ask for a special automation" goes to the Agent Maker as a request; nothing is made before payment.
At least 18 deliberate breaks, most on loops, rights and what the owner sees. Rules section of ws-foundation.md applies.
