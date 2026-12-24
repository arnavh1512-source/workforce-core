# Agent Town: all the characters and buildings from the owner's brief
Worktree: /tmp/claude-0/s/827574268745/scratchpad/w-town2, branch work/town2. Only apps/town/ may change. Read first: apps/town/README.md, all of apps/town/js, the design rules in /tmp/claude-0/s/827574268745/scratchpad/briefs/town.md, and docs/product-plan.md. Test tools from the earlier work: /tmp/claude-0/s/827574268745/scratchpad/town-look/ (real.cjs, drive.cjs) with local three.js in /tmp/claude-0/s/827574268745/scratchpad/three/package/build.
Add to what is there: same 3D style, colours, names, controls and event contract. Do not rebuild or restyle; every existing character and building stays.

## New buildings (same quality as the existing ones, each with its own shape, roof sign, colour, icon, desks and button)
Customer Support, Legal/Compliance, IT, Procurement. The town must grow without crowding: extend the island or road so all buildings stay visible in the opening view on a computer, characters no smaller than now (about 29 px at 1440x900; look for ways to make them larger). The button row must cope with 13 places on computer, tablet and phone.
Each department building also gets a small Courier post beside it (a parcel hut with a flag; NOT a full building), its shelf showing waiting parcels.

## New characters, each easy to tell apart at a glance (outfit plus one prop), with a name, a job, idle lines, work lines and a panel (now / why / next / connected to)
- Boss (exists: Bruno): add the end-of-day brief: in the evening he stands at the Town Hall steps and gives "done today, planned next", readable in his panel.
- File Sorter: satchel and sorting cap. Collects files from inboxes, looks inside, walks each to the right building; when unsure he comes forward with a question card the user answers.
- Guide: flag and badge, near the entrance. Asking "where is ..." or "how do I ..." makes the Guide walk there with a dotted trail and explain. Wire to the existing chat.
- Courier: cap and parcel, on a scooter or cargo bike. Carries visible parcels between Courier posts; parcel states new, accepted, returned.
- Connector: tool belt and plug; works at IT.
- Competitor Analyst: binoculars or magnifier; Marketing (or Reports, say which and why).
- Marketing agent (Milo exists as planned): ideas board with owner, status and result.
- Entry-level team, clearly junior (backpacks, lanyards): data entry, support triage, scheduling, invoice chasing, research. If an existing planned character already has the job, keep that one.
- Training agent: whistle and clipboard; holds short lessons for others in the park.
- Automation Builder: overalls and blueprint; builds small machines; always shows preview, dry run, approval, undo as four visible stages.
- Advisor: a market stall in the park; now and then walks towards the viewer with one suggestion card (never more than one waiting, easy to dismiss, never blocks other work).
- Feedback Collector: suggestion box; its panel says plainly that feedback is shared with the maker of the app.
- Leads for Customer Support, Legal/Compliance, IT and Procurement, plus one helper where it makes the building feel alive.
Not in this town: the Feedback Analyst and the owner's dashboard (for the owner only, a later step).

## Lively, and showing state
A coffee corner with tables and a barista cart where idle agents really sit and drink; more flowers; busy buildings light up (windows glow and a small sign, clear by day too), quiet ones do not. Clicking a building opens its card with a Files section: a short made-up list, marked "example files", because real files come with the login step. Question cards join the existing approval stack: never more than three on screen.

## Honesty
Agents that are not built are marked "Planned" as the existing planned ones are, in their panel and in the chat's answers. The header still says the activity is made up. Nothing approves itself. Invented business names only; no real people.

## Quality bar
Rules that still hold: no file in hand while playing, files in hand when called, dotted call links, bubbles readable. Default view at most about 180 draw calls and 500k triangles, under 4 ms CPU per update; reuse geometry. Keyboard access, 44 px touch targets, reduced-motion respected, labels escaped (textContent). Everyone must be reachable: run at least three 30-minute simulations: nobody stuck, no self-approval, no shared seat or desk, at most three cards. Look at your own screenshots at 1440x900, 1280x800, 760x900 and phone, day and night, plus a close-up line-up of every new character and each new building, and fix what looks wrong before you report. No page errors.
Extend window.town.sim.applyEvent with what the real feed will need (parcel sent / accepted / returned, question asked / answered, file filed, building busy) without changing existing types; document it in the README.
Rules: no installs, no network, no publishing, no push, no `git merge`, no `reset --hard`, no further agents; never `git add node_modules`; do not stop processes that are not yours. No outside art: draw everything in code. Commit in steps (buildings and layout; characters; behaviours; coffee and lights; checks), because a usage limit may cut you off, with the attribution your instructions give you.
REPORT: characters and buildings added (name, job, place, built or planned), numbers above, screenshot paths, what is weak or missing.
