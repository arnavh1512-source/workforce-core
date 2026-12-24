OWNER'S DECISION 2026-12-23: do not use Cloudflare's tool for now. Use the other resources. Ask before any Cloudflare step.
Instead, after each merged part: ponytail-review plus the fitting BugHunter checklists.

# Security: which tool when (2026-12-23, from the owner's stars)
Now: ponytail-audit and Claude-BugHunter as checklists, inside the basics check. Read only.
After each merged part: Cloudflare diff review (1 agent, minutes): refsec/cf/skills/security-audit/DIFF-REVIEW.md. First one: main..work/everything.
When the code stands still, before the first company: Cloudflare full audit. advise.cjs on f09..aef8734: 55 units, 413 files, about 130 agents, 2.4 h at 4 at a time (about 3.2 h at 3), effort medium. Needs the owner's yes for: that number; sending names and versions of public packages to OSV and the registries; reading the source of up to 5 packages. Write THREAT-MODEL.md first.
When there is a test server: pentagi (attacks the running site; own server only; cost to be agreed). When the site is online: SafeLine or a hosted firewall in front (check its licence). When there is a phone app: MobSF.
Not used: Claude-Red (same ground as BugHunter, much of it for attacking other systems). Sentinel is a scam detector, not a code check.
