# Worst cases: what could go wrong, and are we ready?

A living list. Every review adds to it. "Ready" means it was tried and there is a test or a practised run.

| # | What could go wrong | Today | What to do | When |
|---|---|---|---|---|
| 1 | The server or its disk is lost | Built and tried with made-up data (ADR-0058); ready once the owner has made the envelope and a second disk, and done one drill | Encrypted daily backups in a second place, the master key backed up apart from them, and a restore practised every month | Before the pilot |
| 2 | The master key for files is lost | Built: a sealed envelope holds it, the monthly drill opens files with it, a changed key raises an alert (ADR-0058). Computer and envelope both lost still means the files are gone | A check that warns until a backup is confirmed, and a sealed copy with a second trusted person | Before the pilot |
| 3 | An agent does harm at speed | Ready with made-up data: changes need approval and can be undone, spending is capped, and one switch stops everything or one company (tested; a drill passes in seconds) | Run `pnpm stop:drill` every month and after each update; repeat it once real models and sends are connected | Monthly |
| 4 | A user's account is stolen | Partly: sessions end, resets are announced | Passkeys are built and not yet required (ADR-0054). A notice for a sign-in from a new device, a limit on mass downloads | Before the pilot |
| 5 | One company sees another's data | Tested on every function; not checked by an outsider | Outside security test, and a daily self-check that tries to cross and alerts if it can | Before the first sale |
| 6 | Anthropic is down, or changes prices or a model | Partly: retries, checkpoints, prices in one file | Work waits and says so; tell companies; a tested second model per job | Before the pilot |
| 7 | A company's API key leaks or is misused | Built: encrypted, opened only for that company's own job, never shown again, removed with one press; tested to appear in no table, log or page (ADR-0057) | An alert on unusual use | Before the pilot |
| 8 | A file tries to trick an agent | Tested with made-up attacks | Keep a growing set of attack files and run it before every release | Every release |
| 9 | An agent gives wrong tax, legal or money advice | Partly: every figure is worked out by code, a second agent reads each answer with figures, a professional is named where one is needed. In the exam with real AI three slips still got through | Expert review of those playbooks, clear wording in the contract, insurance | Before the first sale |
| 10 | A company wants to leave or asks for deletion | Not ready: files go to a bin only | Export everything, then delete for good with a certificate and a waiting period | Before the pilot |
| 11 | A data leak happens | Not ready | A written plan: who does what in the first hour, whom to tell and by when, practised once | Before the pilot |
| 12 | The owner is ill, travelling or unreachable | Not ready: one person knows it all | A trusted second person, a sealed access envelope, a short "how to run it" guide | Before the first sale |
| 13 | An update breaks the system | Good: tests, rollbacks | A copy of the system to try updates on first, and one-step return to the last version | With hosting |
| 14 | A company does not pay, or disputes a charge | Being built | Reminders, a grace period, then read-only access; never delete data over a bill | With payments |
| 15 | Many companies at once make it slow | Not measured | A load test with 100 made-up companies | After all is built |
| 16 | A company's own file is wrong: a total counted as a sale, a bill twice, an old version | Built and tried with made-up files (ADR-0093): totals are left out, the rest is said when the file is added and under the answer | Try it on a real company's files, and add what they show | In the pilot |

- **Before the site goes online:** sign-in limits count per address. Behind a proxy or firewall everyone seems to come from one address, so the site must be told which proxy to trust, or 20 wrong tries would stop sign-ins for everyone.
