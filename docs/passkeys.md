# Signing in with your fingerprint, face or PIN

## For staff
**What it is.** Your computer or phone keeps a key of its own and uses it only for this site. You unlock it the way you unlock the device. Your fingerprint or face stays on your device; we never receive it.

**Set it up.**
1. Sign in with your password.
2. Open **My devices**, press **Add a device**, give it a name, press **Add this device**, and do what your computer asks.
3. Add a second one (your phone is a good choice). If you lose one, you are not locked out.
4. Press **Make ten new codes** and keep the codes somewhere safe, away from the computer. Each works once.

**Sign in.** Press **Use your fingerprint, face or PIN**. You type nothing.

**A computer without a sensor.** Press the same button and choose your phone. The browser shows a QR code; scan it with your phone's camera. The phone must be near the computer, with Bluetooth on.

**A computer others use.** Tick **This is a shared computer**. You are signed out after 15 quiet minutes. Do not add it as a device.

**Lost a device?** Sign in with another one and remove it under **My devices**. Lost them all? Use a backup code. Lost the codes too? Ask your company admin for a password reset link, and tick the lost devices on that page.

**A message says a device was added and it was not you?** Remove it, change your password and tell your company admin.

## For a company admin
- **People** shows how many devices each person has, not which.
- **Sign-in rules** (link on People): passkey or password, passkey for admins, or passkey for everyone. Every admin needs a passkey before you can make it stricter.

## For the owner
**Before the first company joins, choose the web address.** A passkey belongs to it. If the address changes later, every passkey stops working.

**Try it on your computer.** `WF_DEMO_PASSKEYS=1 pnpm workspace:demo`, then open the printed `http://localhost:...` addresses. Passkeys do not work on the `127.…` addresses.

**On your own database**, for passkeys on this computer:
- Company site: `WF_WORKSPACE_HOST=127.0.0.1 WF_WORKSPACE_URL=http://localhost:4810 pnpm workspace`
- Console: `WF_CONSOLE_HOST=127.0.0.1 WF_CONSOLE_URL=http://localhost:4800 pnpm console`, then open **Sign-in devices**. Once two devices are added, the password alone no longer signs in.

Elsewhere the address must be HTTPS. The site says at start whether passkeys are on, and if not, why.

**Locked out of your console?** Use a backup code. With no codes: run `pnpm console:passwd` on the server, restart the console, sign in with the new password, and remove the lost devices.

**The fresh check.** Big actions can ask "confirm it is you". At first nothing is blocked; what would have been asked is written to the audit log. When you have tried each action, switch it on with `SELECT wf.set_gate_mode('fresh_check', 'enforce', 'tried');`.
