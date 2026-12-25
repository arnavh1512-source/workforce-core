# ADR-0084: The owner's town is the owner's dashboard

**Status:** Built, tested with made-up companies only (2026-12-25). Not tried on a real computer with a graphics card. Code: `src/console/town.ts`, `town-feed.ts`, `apps/owner-town-files.ts`, `apps/owner-town/js/{boot,live,feed-events,boards}.js`. No migration.

## Context
The owner: "I want my dashboard just like the town." "When I sign in I should be having a different dashboard with all the companies in it." (product plan, decisions 45, 50, 51).

## Decisions
1. **The owner lands in their town** (`/town`). A browser asking for `/` is sent there. The same home in words is `/simple`, and every console page has the switch "The town / Simple page". The simple page opens by itself on phones, with less movement asked, without WebGL and without scripts.
2. **Only real things.** The town reads the console before its first frame. The made-up news (`data.js`), the standalone screen (`ui.js`) and the optional private looks are not served.
3. **The town only reads.** Every action is an ordinary link to the console page that does it, with its own checks and "confirm it is you". The one form on the page is sign out.
4. **One building is one company** (`wf.ws_owner_overview`), oldest first so that nobody moves. Its sign is a colour, a shape and a word: Fine, Quiet, Needs you, Closed, No admin yet. Closed is dimmed, not removed.
5. **Each house is a place:** Feedback, Trainer, Payments, your tower, the Help desk. Counts and links. There is no Agent Maker's workshop: the owner decided on 2026-12-25 that there are no custom agents any more; its plot is a garden.
6. **The feed** (`GET /town/feed`, every 17 seconds, every minute when hidden) is built from functions the console already had, field by field. It holds no question, answer, file name, person, text a company wrote, or amount. It does not count as using the console: a town left open is signed out after half an hour.
7. **Scripts on one page**, as for the company town ([ADR-0083](0083-town-is-the-dashboard.md)): only `/town`, only this server's files, none inline. The files are a fixed list and need the owner's session.

## Limits
- There are 61 plots. Companies after that are in the list and on the Companies page only.
- A feedback message's stars and topic reach the owner in the feed and in `/owner/dashboard.json`; the review page shows its words only where it is unclear or quoted in an improvement.
- A company springs up if it was not there at the last look of the same tab.
- What tells a browser from a program at `/` is that it asks for HTML.
- The town passes no season yet; winter is drawn, by `world.setSeason`.
