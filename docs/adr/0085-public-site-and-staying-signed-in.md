# ADR-0085: Asking for access, the owner's mail, and staying signed in

Date: 2026-12-25. Status: built, tested with made-up data only. Code: migration 0070_front, `src/workspace/access-*.ts`, `kept.ts`, `mailto.ts`. Product plan decisions 50 and 52.

## Why
The owner: one common public site; companies ask for access; "I give them a private link on their mails"; "next time when they visit the site, they get the dashboard directly".

## What
1. **`/ask-for-access`**: company, name, work email, departments, a message of up to 1,000 characters. No account is made. It looks at no company or person, so the answer is the same for all. Form token and same origin; 3 in 15 minutes and 5 a day from one address, 40 a day for the whole site; a hidden field against simple robots (same answer, nothing saved). Account, card, ID and phone numbers are masked before saving. Deleted after 90 days (by the console's timer, and when a new one arrives). The site's login may only add; the owner reads, answers and deletes.
2. **Wants access** (owner's console): in "Needs you" and on Companies. A stranger's words are shown as plain text and marked. "Add this company" fills the form and makes nothing.
3. **Open in my mail**: a `mailto:` link with the recipient, subject and text, on "the company is ready" and for a new invite. The app sends nothing.
4. **Keep me signed in** on the sign-in page, off by default, never with "shared computer" or a backup code: 30 days at most, 7 days without use. Chosen only at sign-in (the database takes it within one minute). Listed and ended on **My account**; ten devices at most. It ends with sign-out, sign-out everywhere, a reset link used, disabling, a closed company, a removed passkey or a stricter sign-in rule (for a password sign-in it now covers), and a password change ends all but the device it was made on. A company admin can forbid it under **Sign-in rules**, which ends the kept devices.
5. **Confirm it is you is unchanged.** A kept session is never a confirmation.
6. One function is replaced, `wf._ws_me_any` (last version 0046). Ordinary and shared sessions keep their limits; a test compares every age and pause before and after. The town's feed still keeps no session alive.

## Limits
- Whoever picks up an unlocked device that stays signed in is that person for up to 7 days. Actions whose confirmation is only observed (gate `fresh_check`) are then not stopped. Enforce the gate before real companies use this.
- A stolen cookie of a kept session is worth 30 days, not 8 hours. The list shows a device name from the browser's own description, which can be false, and no place.
- Anyone can write any company's name and any email in a request. Check that it is them before sending a link.
- Someone with many addresses can fill the 40 of a day and keep real visitors out until the next.
- The limits per address are held in memory; a restart clears them.
- Masking finds numbers in the usual written forms only. Names, addresses and anything else in a message are kept as written until deleted.
- Deleting a request does not delete it from backups.
- "Open in my mail" puts the private link into the owner's mail program and sent folder. Very long mailto addresses are cut by some programs: the copy stays.
- A company's admin who turns it off from a session older than 8 hours is signed out themselves.
- Rolling back 0070 deletes the requests and ends the kept sessions.

## Tests
`test/db/front-access.test.ts`, `apps/test/db/workspace-access-http.test.ts` (with a browser), `test/unit/front-access.test.ts`, the function and route tables.
