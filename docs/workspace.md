# The workspace site: how to try it

## What it is
A second website, separate from your operator console, for the staff of the companies you work with. Each person signs in and sees only their own departments. A company admin invites people, chooses their departments, and can see and undo those changes. Files are not there yet: they come in the next step.

## Try it (about five minutes)
You need the local PostgreSQL running, and an account that may create databases and roles (the same one you use for `pnpm migrate`).

1. In the project folder run: `pnpm workspace:demo`
2. It makes a new, throwaway database, and prints two web addresses, four one-time links and a password for the console.
3. Open the **Admin** link. Choose a password of 12 characters or more. Sign in with company id `demo-co`, the email shown and that password.
4. As admin, open **People**. Invite someone, change a department, disable someone. A new link is shown once: copy it.
5. Open **Changes** and press **Undo** on one of your changes.
6. Open a user's link in a private window (or another browser), set a password and sign in. You see only that person's departments. Typing another department's address (for example `/d/hr`) says "No such page".
7. As admin, open a department from the home page, then look at **Changes**: it is recorded.
8. Open the operator console address, sign in as `operator` with the printed password, and open **Companies**.
9. Stop with Ctrl-C. Remove the demo with the command it printed: `pnpm workspace:demo remove wf_demo_ws_...`

On macOS or Windows both sites use `127.0.0.1` with different ports.

## Running it on your own database
1. `pnpm migrate`
2. `pnpm workspace:login` (makes the site's database login; the password goes to `~/.workforce/workspace.pgpass`)
3. `PGUSER=wf_workspace PGPASSFILE=~/.workforce/workspace.pgpass pnpm workspace`
4. In your console (`pnpm console`), open **Companies**, create a company, and make the first admin's link. Use the client id as the company id if it is the same business.

## Settings
| Variable | Default | Meaning |
|---|---|---|
| `WF_WORKSPACE_PORT` | 4810 | Port of the site |
| `WF_WORKSPACE_HOST` | 127.78.0.1 (Linux), else 127.0.0.1 | Address it listens on |
| `WF_WORKSPACE_ALLOW_NON_LOOPBACK` | off | `1` to listen beyond this machine (put TLS in front) |
| `WF_WORKSPACE_SECURE_COOKIES` | off | `1` behind TLS |
| `WF_WORKSPACE_ALLOWED_HOSTS` | none | Extra host names it answers to |
| `WF_WORKSPACE_URL` | the listening address | Address written into invite links; set it for the console too |

## Before real companies use it
It has only been tried with made-up data, on one machine. Read "Limits" in [ADR-0042](adr/0042-workspace-companies-users-departments.md), in particular: there is no password recovery for a company's only admin, no email sending and no second factor.
