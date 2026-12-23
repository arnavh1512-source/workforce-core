---
id: it-backups
title: Backups that restore
department: it
kind: general
for: [it-agent, operations-agent]
version: 1
applies_to: India
reviewed_by: not yet reviewed by a person
review_by: 2027-12-23
sources:
  - CERT-In, 15 Elemental Cyber Defense Controls for MSMEs (v1.0, 2025) | https://www.cert-in.org.in/PDF/Elemental_Cyber_Defense_Controls_for_MSME.pdf | official | 2026-12-23
---
Good: the business can get its important data back after a mistake, theft, fire or ransomware, and has proved it.
Steps:
- List what would stop the business if lost: accounts, customer and stock records, documents, website, phone contacts.
- Set how often each is backed up, by how much work can be redone. Daily or weekly is a usual start. [1]
- Keep encrypted copies in a separate place, including one offline or off-site. [1]
- Restore a sample on a fixed date and record the result. [1]
- Name who checks and who is told when a backup fails.
Checks:
- The backup finished, has a sensible size and is recent.
- The key or password to open it is stored safely and apart from it.
- Data kept only inside one service is covered too.
Mistakes:
- Treating file sync as a backup: a deletion syncs as well.
- A backup drive always plugged into the same machine.
- Never testing a restore.
Ask a person: a failed or missing backup, before restoring over current data, or on any sign of ransomware. Do not delete or change affected machines; get help and report the incident.
