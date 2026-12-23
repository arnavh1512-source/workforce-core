# ADR-0054: Passkeys (fingerprint, face or PIN), backup codes and the fresh check

**Status:** Implemented with made-up data only (2026-12-23). Tried with Chromium's virtual authenticator, not yet with a real phone, sensor or web address. Code: migration 0046_passkeys, `src/passkeys/`, `src/workspace/passkey-*.ts`, `src/console/owner-signin.ts`. On ADR-0025, ADR-0042 and ADR-0051.

## Context
The owner asked for "a QR and a fingerprint login" and approved passkeys (WebAuthn), with the password kept as a backup at first.

## Decisions
1. **Library.** `@simplewebauthn/server` 14.2.1 (MIT), pinned. No attestation: we do not collect what device someone owns. The browser side is one small file of ours (`/static/passkey.js`), allowed by `script-src 'self'` on the pages that have a passkey button only. No `unsafe-inline`.
2. **The QR code is the browser's own** (hybrid transport). The phone must be near the computer. We make no QR sign-in of our own: a picture that signs in whoever scans it can be shown to a victim.
3. **Signing in** needs no email or company: the key is discoverable. The person must be verified (fingerprint, face or PIN), checked on the server. The password form stays, under "Use a password instead"; without JavaScript it still works.
4. **The database holds the rules**: one-time challenges (random, hashed, one purpose, one browser or session, 5 minutes, used up by the first answer), live passkeys, credential ids unique across companies, the signature counter (a step back is refused and the person warned), who may add or remove, and the fresh check. It cannot check a signature: the site does that, as it checks passwords.
5. **Origin and RP ID come from configuration** (`WF_WORKSPACE_URL`, `WF_CONSOLE_URL`, `..._RP_ID`), never from the Host header. A mismatch stops the start. Passkeys are hidden at an IP address or over plain HTTP other than `localhost`; the start-up log and the owner's console say why. **A passkey belongs to its host name: changing the address later makes every passkey useless, so choose it before the first company joins.**
6. **User handle**: 32 random bytes, no name or email. Kept: the public key, counter, transports, a name the person gives the device, when added and last used. No fingerprint or face ever reaches us.
7. **My devices**: up to 10, a second one suggested, a notice on every add and remove. An admin sees only the number. The last way in cannot be removed (the last passkey, where the company's rule needs one). The first passkey within 5 minutes of signing in needs no second proof; every later add, every removal and new backup codes need one.
8. **Backup codes**: ten, shown once, SHA-256 kept, one use each, new ones end the old. A code signs in, tells the person, and allows replacing a device for 5 minutes. A used password reset link ends them.
9. **Lost everything**: an admin's (or for the last admin the owner's) reset link as before; its page lists the person's devices to remove.
10. **A company's rule**: passkey or password (default), passkey for admins, passkey for everyone. It cannot be made stricter while an active admin has no passkey. A covered person with no passkey (new, or reset) signs in with the password into a session that can only add one. Tightening ends password sessions of covered people.
11. **Shared computer**: the session ends after 15 quiet minutes, its cookie with the browser, and no passkey is saved there.
12. **Fresh check**: at most 5 minutes old, for one action on one thing, used once. With a passkey; with the password only for someone who has none. Listed in `src/passkeys/fresh.ts`. Gate `fresh_check` starts in **observe**: a missing confirmation on a listed existing action is written to the audit log and the action happens. To enforce, after trying each action: `SELECT wf.set_gate_mode('fresh_check', 'enforce', '<what you tried>');` (or the usual gate promotion request). Adding and removing passkeys and making codes are enforced from the start.
13. **The owner's console**: the password until two passkeys are registered, then a passkey or a backup code. Recovery is `pnpm console:passwd` on the server and a restart: no passkey carries the new password's mark, so the password works again (and confirms) until a passkey is added.
14. **Seven member functions are wrapped** (session create, disable, admin, invite, undo, stop, quote decision: the old body is renamed `_..._inner` and no role may call it). A later migration that changes one of them must change the `_inner` function.
15. Error codes WF240 to WF249.

## Limits
- Owner actions are refused by the console, which asks the database; the `wf.ws_owner_*` functions themselves do not check it (command-line tools use them).
- A company admin's reset link lets whoever holds it remove passkeys and set a password. That is the recovery path; the person gets a notice.
- With a password policy of "either", a stolen password still signs in, passkey or not.
- If the address changes so that passkeys stop working: people with passkeys under a strict rule need a reset link and must remove their devices on it; the owner can sign in with the password.
- The console started without `WF_CONSOLE_URL` on its default address (127.77.0.1) has passkeys off and accepts the password alone, even with two registered.
- Registering a key id that exists is refused with "already registered"; key ids are long random values, so this tells nobody anything useful.
- The sign-in limits are kept in memory, as before.

## Tests
`apps/test/db/workspace-passkeys.test.ts`, `console-passkeys.test.ts`, `passkeys-browser.test.ts` (real Chromium ceremonies; skipped where Playwright is not installed), and the function table in `test/db/workspace.test.ts`.
