# When a company leaves

For the owner. Practise it once with your test company before you promise it to anyone.

## They want a copy of their data
Their admin does it, any time: their name in the menu, then **Your company's data**, then **Download everything**. You do nothing.

## They want everything erased
1. **They ask.** Their admin asks on the same page. If they asked in a letter or a mail instead, note it on the server:

   ```bash
   pnpm company:erase <company id> --asked "letter of 3 January"
   ```
2. **Fourteen days pass.** Their admins were told and can take it back. After that your console says **Needs you: asked to be erased, and may be now**.
3. **Ask them once more** whether they have their copy. After the next step nobody can make one.
4. **Erase it**, on the server, with the database's own login and `WF_BACKUP_DIR` set as for `pnpm backup`:

   ```bash
   pnpm company:erase <company id>
   ```
   It shows what will go and asks you to type the company id. It cannot be undone.
5. **Send them the confirmation.** The command writes it: `erased-<company id>-<day>.txt`.

Who has asked, and what was erased:

```bash
pnpm company:erase
```

## What else to do by hand
- Stop their payment plan at the payment company.
- Delete their letters and mails from your own mailbox, except what the accounts need.

## If it says "Not done"
| It says | Do |
|---|---|
| the waiting time runs until ... | Wait for that day. |
| an agent is working for this company | Try again in a few minutes. |
| the list beside the backups could not be written | Set `WF_BACKUP_DIR`, connect the disk, try again. Nothing was erased. |
| this login may not erase | Use the login that owns the database, not the site's. |
