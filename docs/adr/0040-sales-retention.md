# ADR-0040: Deleting Sales leads

**Status:** Accepted. Built and tested with synthetic leads only. Migration `0034_sales_retention`. Pages: `/sales/retention/<client>` and `/sales/leads/<id>/erase`. The law is **assumed and flagged, not legal advice**.

## Context
Sales leads were kept forever, and their history, facts and drafts could not be deleted at all. Two needs pull against each other:
- old leads, and businesses that ask, must be deletable;
- a business that said "no" must stay a "no", even after its data is gone.

## Decision
1. **A person chooses the periods, per client.** There is no default. With no period, nothing is ever deleted, and the page says so. There are two periods:
   - leads with no reply, including leads never contacted;
   - leads that replied, or were won or lost.

   Age counts from the last thing recorded about the lead. Days are 24 hours. A lead exactly at its period stays.
2. **Look first, then delete.** The page shows the counts and deletes nothing. The run must name that exact preview. If anything changed since, the database refuses (WF141) and the person looks again.
3. **Only a person can run it.** The functions are granted to `wf_human` only. No worker, agent tool, orchestrator or schedule can call them. Nothing runs by itself.
4. **One lead on request.** The person sees what goes, gives a reason and deletes that one lead. It also goes on the do-not-contact list. Leads that share its number or email are listed and marked do-not-contact, but not deleted.
5. **Do-not-contact entries are never deleted.** The phone hash alone is not enough: the same business could come back in an import with a new number. So when a "no" is deleted, the list also gets its email hash and a hash of its identity (website, or name and city). A lead that never said no is not added: silence is not a "no", so a later import may bring it back as a new lead.
6. **A send leaves a small record:** the client, channel, time and who sent it. Not to whom. Without it, deleting a lead would lower today's count and weaken the daily cap, and the owner could not show how much was sent.
7. **Uploaded lead lists go too.** They hold full phone numbers. A stored list cannot be edited, so whole lists go:
   - in a run, lists older than the shorter period;
   - on a request, all of the client's lists, because raw text cannot be searched reliably for one business. The page says so first.
8. **The guards stay on.** Deleting facts, history, drafts and uploaded lists is still refused, for the table owner too, except inside the one deleting function, in its own transaction, for its own client. There is no setting to switch on. Updates are never let through.
9. **The log** (`wf.sales_deletions`, append-only) says who, why, when and how many. It never says which business. Phone numbers and emails are masked in the reason, and a reason that contains the business's name is refused (WF143).
10. **Leads being worked on are skipped** by a run and refused on request (WF142).

No new gate was needed. These are a person's acts, not checks on an agent.

## What is not reached
- **Backups and exports.** Deleted data stays in database backups until they expire. Set a backup lifetime.
- **Engine records:** agent task checkpoints, outputs, messages, artifacts and tool results. They are shared by all domains and cannot be changed. Today the Sales pipeline runs only in tests and writes none of them. If it later runs as engine tasks, these records will hold lead names and page text, and need their own deletion step.
- **Free text a person typed** in a do-not-contact reason or a settings note. It is kept.
- **Text that names one lead inside another lead's record.**
- **Random lead ids** in the audit log and in ownership rows. They point to nothing after the deletion.
- **A newer uploaded list** that names a deleted lead again stays until its own time.
- **Hashes are not anonymous.** Someone with the database and the contact key (ADR-0034) can test a known number against the phone and email hashes. Do-not-contact matching by phone or email works only while the same key is in use; the identity hash (website, or name and city) uses no key.

## Limits
- **A blocked business can still get past the list** if every detail differs: no website or another one, another name, and another number and email.
- **An import still stores a business that asked to be deleted.** It comes back as a blocked lead, not as nothing. Remove it from your own list too.
- **Weekly digests** for past weeks no longer count deleted leads.
- **Rolling back the migration** removes the log, the periods and the send records. Export them first. Do-not-contact entries stay, but the identity hashes are ignored until it is applied again.

## Inbound: nothing to delete yet
`domains/inbound` keeps conversations, handoffs and holds in memory only, and no table exists for them. A restart clears them. So no table, period or job was built: nothing could use it. `docs/compliance-assumptions.md` lists what must exist before a real store is added.

## Tests
- `domains/sales/test/db/retention.test.ts`: roles, exact limits, preview equals deletion, other clients untouched, changes and races, failure midway, the guards before, during and after, the real import after deletion, the daily cap, and the migration down and up.
- `apps/test/db/sales-retention-console.test.ts`: login, CSRF, escaping, masking, the log and the audit.
- Mutation results are in `docs/milestones/sales-report.md`.
