# ADR-0056: Simpler and truer, after the basics check

Status: accepted (2026-12-23). Migration 0050_basics (made as 0047 on its own branch; renumbered when joined with Outcome). No new features.

**Decisions**
- Home is: drop files, my departments, what waits for me. Only agents that work are shown.
- A department's page takes the same drop as Home, but the files go straight into that department: the person has already said where they belong. Drop on Home and the File Sorter suggests.
- Notices end by themselves at read time; nothing is written and Changes keeps everything. A stop notice lasts as long as that stop; others 14 days, or until what they ask for is done. **A warning about the account (password, passkey, backup code) stays until the person dismisses it**: it must not expire unseen.
- The File Sorter checks in (`wf.wa_checkin`). With no check-in for 10 minutes the site says it is not running, and the owner gets the existing `agent_stopped` alert.
- 50 Courier requests a person a day (WF260) and a proposal only for the proposer's own departments (WF261) are decided in the database, inside the helpers of 0039 and 0043. No member function was renamed or replaced for this.
- One word on pages: Company, Person, Owner. Code and database names are unchanged.
- To a company the owner is called by name: `WF_OWNER_NAME`, default "AK" (`src/console/owner-name.ts`). Stored sentences are not rewritten; the page puts the name in at their start. The owner's console says "you" and "Owner".
- The town says what works, what is written and not connected, and what is planned.

**Left as they are** (history must still read): the database still allows the feedback topics of two agents that were never built; no code offers them.
