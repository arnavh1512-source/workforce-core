# What must be set right on the server

For the person who sets up the server. The setting names are explained at the top of `apps/workspace.ts` (company site, port 4810) and `apps/console.ts` (owner console, port 4800).

## Network

- HTTPS only. A proxy on the same machine ends TLS; port 80 only redirects to HTTPS.
- Both programs listen on loopback only (the default). Do not set `WF_WORKSPACE_ALLOW_NON_LOOPBACK` or `WF_CONSOLE_ALLOW_NON_LOOPBACK`.
- Firewall: only 443 and SSH from outside (and 80, if it redirects). The database is not reachable from outside.
- The owner console has its own host name, apart from the company site, and answers only over a VPN or to an allow-list of addresses.

## The proxy

- It passes the `Host` header on unchanged.
- It **overwrites** `X-Forwarded-For` with the address of the visitor (nginx: `proxy_set_header X-Forwarded-For $remote_addr;`). The programs count the last entry. With something else in front of the proxy (a CDN), the proxy must first learn the real address from it, or everyone behind it counts as one.
- Request size: at least 20 MB for one file. Choosing 50 files at once can reach about 1 GB on `/d/<department>/files`; allow that on this path only, and keep everything else at 25 MB.
- Time limits: about 60 seconds for headers and ordinary requests, 15 minutes for the file upload path.
- Connections: cap them per visitor address and in total, and rate-limit requests.
- Access logs: leave out the path of `/invite/...` requests, or blank the part after `/invite/`. That part lets whoever reads it set a password. Do not log request bodies or cookies.

## Settings

| Setting | Company site | Owner console |
|---|---|---|
| Behind the proxy | `WF_BEHIND_PROXY=1` | `WF_BEHIND_PROXY=1` |
| Secure cookies and HSTS | `WF_WORKSPACE_SECURE_COOKIES=1` | `WF_CONSOLE_SECURE_COOKIES=1` |
| Own address | `WF_WORKSPACE_URL=https://...` | `WF_CONSOLE_URL=https://...`, and `WF_WORKSPACE_URL` for invite links |
| Allowed hosts | `WF_WORKSPACE_ALLOWED_HOSTS=` the public name | `WF_CONSOLE_ALLOWED_HOSTS=` the public name |

Without `WF_BEHIND_PROXY=1` every visitor seems to come from the proxy, so one person's wrong passwords lock everyone out. Set it only when the proxy is there.

Public pages (company site only): `WF_PRODUCT_NAME` is the name shown, `WF_CONTACT_EMAIL` the address given to visitors (a stand-in until set), `WF_OWNER_URL` the address of the owner console, linked quietly on the sign-in page (no link when unset). That link does not open the console to anyone: its VPN or allow-list still applies.

`/ask-for-access` takes requests from anyone. The programs limit them per address and per day; the proxy's own rate limit should cover it too. The console must run for old requests to be deleted on time. Do not log request bodies.

Decide the host names before the first company joins: passkeys belong to them.

Start the console with `pnpm console`. `pnpm console:bi-only` reads neither `WF_BEHIND_PROXY` nor `WF_CONSOLE_URL`.

## Gates to enforce

New gates only warn. Before real use, a person with the owner's database login runs each, with what they tried as the note ([gates-catalogue.md](gates-catalogue.md)):

```sql
SELECT wf.set_gate_mode('fresh_check', 'enforce', 'what you tried first');      -- "confirm it is you" for big actions
SELECT wf.set_gate_mode('spend_caps', 'enforce', 'what you tried first');       -- the spending cap stops, not only warns
SELECT wf.set_gate_mode('sandbox_required', 'enforce', 'what you tried first'); -- real client data only in a sandbox
```
