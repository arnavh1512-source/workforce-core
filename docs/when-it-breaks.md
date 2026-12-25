# When it breaks

One page. Read it now, not on the bad day. Who does it: **you, the owner**. There is nobody else unless you name one and give them a keys envelope and the passphrase.

## Do this once, today
1. `export WF_BACKUP_DIR=/path/to/backups` (best on another disk) and, if you have a second disk, `export WF_BACKUP_COPY_DIR=/media/usb/wf-copy`. Both folders are outside the program's folder, and the second one must already exist.
2. `pnpm backup:keys /media/stick/keys.envelope`, in the shell that has your keys and settings (`WF_BI_CUSTOMER_KEY` and so on). It says what went in and what it did not find. Type a passphrase of four or five words and write it on paper.
3. Copy the envelope to a second stick. Keep both away from the backups, and the paper away from the sticks.
4. `pnpm backup`, then `pnpm backup:drill /media/stick/keys.envelope`. It must say "The restore works".
5. Make it daily, one of:
   - `pnpm backup:login` once (as the database administrator), then start the site with `WF_BACKUP_DIR` set: `pnpm workspace:up` runs a daily backup too. Or run it alone: `PGUSER=wf_backup PGPASSFILE=~/.workforce/backup.pgpass PGDATABASE=<database> pnpm backup:timer`.
   - your computer's own scheduler, for example a cron line: `17 3 * * * cd /path/to/program && WF_BACKUP_DIR=... PGDATABASE=... pnpm -s backup`.
6. Start the console with `WF_BACKUP_DIR` set. Its **Backups** page shows the last backup and drill, and your message box is told when something is wrong.

Every month: `pnpm backup:drill` (you are reminded after 30 days).

## Restore (the steps the cases below point to)
On a computer with PostgreSQL (the same version or newer), Node and the program:
1. Connect the disk with the backups and the stick with the envelope. `export WF_BACKUP_DIR=/path/to/them`.
2. As the database administrator: `pnpm backup:restore /media/stick/keys.envelope --into wf_restored`. It takes the newest backup (`--file` picks another), shows what it will do, and waits for you to type `yes`. It only fills an empty database.
3. It signs everyone out, stops all agents, cancels waiting work (it lists it, and writes the list beside the backups), deletes again what was deleted since, and puts the key files back.
4. `set -a; . ~/.workforce/restored-settings.env; set +a`, make the logins again (`pnpm workspace:login`, `console:login`, `backup:login`), and start the programs with `PGDATABASE=wf_restored`.
5. Read the list. Check by hand whether an approved message was already sent. Disable again anyone who left after the backup was made: **they are active again, with their old password and passkeys**. A removed company AI key is back too, and so is a tool that was disconnected (with its key): tell that company. No tool may be changed until an admin allows it again.
6. Press start on the console's Stop page. Tell the companies what time their work goes back to.

## The computer is lost
Restore on a new computer. You lose everything since the last backup on the disk you still have: up to a day. Time: about an hour, most of it installing; the restore itself took 10 seconds for 100 made-up companies (274 MB). If the only copy of the backups was on that computer, the data is gone.

## The database is damaged
Stop the programs. Do not delete the damaged database. Run the restore above into a new name; it reads the newest deletions from the old database if it still can. If the newest backup is refused as damaged, take an older one with `--file`, or the copy. Time: minutes.

## A key is lost
- **A key file is gone or damaged, you have the envelope:** move the damaged one away, then `pnpm backup:keys-back /media/stick/keys.envelope`. Minutes.
- **Envelope or passphrase lost, computer fine:** today, `pnpm backup:keys <new file>`, then `pnpm backup`. Older backups can no longer be opened; delete them when the new ones have passed a drill.
- **You added or changed a key:** make a new envelope with `--from <old envelope>` (same backup key, so old backups still open).
- **Computer and envelope (or passphrase) both lost:** the backups cannot be opened by anyone. There is no other way in.

## You are attacked
1. Unplug the network. Unplug the second disk and put it away: whoever controls the computer can delete what it can reach.
2. Assume every key on the computer was read: master key, help key, customer and contact keys, AI keys of companies. The backups themselves stay unreadable without the envelope.
3. Rebuild on a clean computer from a backup made before the attack (`--file`). Use a copy you trust: a backup is not signed, so someone with the computer could have put a false one in the folder.
4. Change every password and key, tell the companies to replace their AI keys, and ask a professional whom you must tell and by when. Time: days.

## Something was deleted by mistake
Stop at once, so that less work is lost. There is no way to bring back one thing with a command. Either restore the whole database to before the mistake (everything since is lost for every company), or restore into a second database beside the live one and have someone who knows SQL copy the thing across. What a person asked to have erased must not be copied back.

## How long backups keep deleted data
Backups are kept 7 daily, 5 weekly and 12 monthly, at most one year. So something deleted stays inside old, encrypted backups for up to a year (longer only if backups stop being made: the newest and the last practised one are never removed). A restore deletes erased leads and erased check-up data again, from a small list kept beside the backups. A second disk that is not connected keeps its files until it is connected again.
