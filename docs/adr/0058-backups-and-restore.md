# ADR-0058: Backups with a practised restore

**Status:** Implemented and tried with made-up data only (2026-12-24). Code: migration `backup`, `src/backup/*`, `src/cli/backup.ts`. How to use it: [when-it-breaks](../when-it-breaks.md). On ADR-0043, ADR-0053 and ADR-0057.

## Context
There were no backups (worst cases 1 and 2). One person runs this.

## Decisions
1. **What.** `pg_dump` of the whole database at one exported snapshot, so the row counts noted with it are of the same moment. With it, inside the encryption: the client registry files, the role names and their settings. Never in it or beside it: master key, help key, customer and contact keys, operator file, passkey settings.
2. **The keys envelope.** Those go into one file sealed with a passphrase typed at a keyboard (scrypt N = 2^17, AES-256-GCM). No argument, variable or pipe takes a passphrase. A backup folder holding an envelope or key file is refused.
3. **Encryption.** A backup key pair of its own (X25519, HKDF, AES-256-GCM in 64 KB chunks; Node's crypto, no package). The server has the public key only: it writes backups and cannot read old ones. Compression is `pg_dump`'s; encryption happens before the first byte reaches the disk.
4. **Whole or nothing.** Written as `.partial`, checked by reading back, renamed, and only then labelled. A file without its label is not a backup. The label holds no names.
5. **Keeping.** 7 daily, 5 weekly, 12 monthly, at most a year; never the newest or the last one that passed a drill; only files with its own names and labels. The second place is pruned by its own contents, so a disk that was away does not keep old files for good.
6. **Second place.** An interface (`SecondPlace`) with one kind: a folder. No cloud account is chosen.
7. **Login.** The daily backup runs as a login with `pg_read_all_data`: it reads everything and writes nothing. Restore and drill need the database administrator.
8. **Restore** goes into a new or empty database only, after a typed yes. It checks row counts and triggers against what was noted, migrates, then in one transaction: ends sessions, challenges, confirmations and links; cancels agent objectives, requests, jobs and file sorting; withdraws unused approvals; counts this week's or month's regular requests as done; stops all agents; and lists all of it.
9. **Removals.** Table `wf.removals` (triggers on deleted leads, do-not-contact entries and check-up deletions) is copied to `removals.jsonl` outside the backups, ids and hashes only. Restore reads the file, the copy and, if it can, the old database, and applies them.
10. **Proof.** `pnpm backup:drill` restores the newest backup into a throwaway database, checks rows, guards, migrations, that the audit log refuses changes, that no earlier sign-in works, that agents are stopped, and opens every company's data key and one file of the owner's test company; then drops it.
11. **Telling.** Alert kind `backup_failed` (no new kind, no new database error codes): failed, none for 26 hours, drill failed, drill due (30 days) or late (35), second copy failed, a key changed since the envelope. The console's Backups page shows last backup, last drill, where, size, next.

## Limits
- A backup is encrypted to a public key, not signed. Whoever can write to the folder could put a false one there, and a restore loads it as administrator. Restore only from a place you trust.
- One backup a day: up to a day of work is lost. No point-in-time recovery.
- Deletions made after the last sync of the list are lost with the computer. An erased company is in the list too, and a restore erases it again ([ADR-0099](0099-taking-the-data-and-leaving.md)).
- Restore brings back disabled users, revoked passkeys, used backup codes, removed AI keys and deleted files as they were. Diagnosis retention must be run again (the report says so).
- The console's recorded engine schedules (`BiScheduler`) have no program that runs them; if one is built, it must not re-create periods that ran before a restore.
- A dump's size and time grow with files kept in the database. Measured: 100 made-up companies, 274 MB: backup 22 s (220 MB), drill 10 s, restore 10 s on 4 cores.
- Not tried: a second computer, a really full disk (simulated), a network database with TLS.
- The product has no privacy notice yet. When it has one, it must say: backups keep deleted data for up to one year.
