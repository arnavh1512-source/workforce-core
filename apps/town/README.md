# Agent Town

A small 3D town that shows the AI workforce: agents play in the park, phone each other, carry a file to their building and work. It is a page of plain files: no build step.

Everything that happens is **made up** until a live feed is connected, and the page says so. HR, Marketing and Invoices are planned: no such agents exist in this repository yet. Approving is only ever done by a person pressing the button on the card.

## Run it

Serve the folder and open it (modules do not load from `file://`):

    npx http-server apps/town

Three.js comes from jsDelivr, the fonts from Google Fonts. Sound is off until the speaker button is pressed.

## Files

- `js/data.js`: the 28 agents (`def` is the id in `definitions/agents` or `domains/*/agents`), the buildings, the job templates and what people say.
- `js/sim.js`: the simulation: calls, jobs, travel, approvals. `js/play.js`: the games. `js/nav.js`: finding a way on foot. `js/traffic.js`: cars. `js/sound.js`: the three soft sounds, made with WebAudio.
- `js/ui.js`, `js/chat.js`, `js/main.js`: the panels, the town's own answers, the camera and the frame loop.
- `js/world.js` and the files it imports: the 3D town. `js/people.js`: the characters.

## Connect real activity

Call `window.town.sim.applyEvent(event)` for each thing that happens. The first event ends the made-up jobs; from then on the town only shows work you report. `agent` is an agent id from the repository (`diagnosis-analyst`) or a town id (`ana`). `job` is your own id for the run, and joins its events together. Unknown agents or types are ignored and return `false`. All text is shown as plain text.

| type | fields | what the town does |
|---|---|---|
| `call` | `from`, `agent`, `job`, `title`, `label`, `lines?` (2 to 5 short strings, caller first) | the caller phones the agent, who takes the file and goes to work |
| `start` | `agent`, `job`, `title`, `label?`, `why?` | the agent takes a file and goes to a desk (no call needed) |
| `progress` | `agent`, `job`, `progress` (0 to 1), `label?` | fills the bar and updates the words |
| `waiting` | `agent`, `job`, `title`, `summary?` | shows a card with "OK, go ahead" and "Not now"; the agent goes back to playing |
| `done` | `agent`, `job`, `result?` | the agent finishes this step |
| `idle` | `agent` | the agent stops and plays |

    town.sim.applyEvent({ type: 'call', from: 'planner', agent: 'diagnosis-analyst', job: 'run-41', title: 'Money check-up', label: 'Read the sales file' });
    town.sim.applyEvent({ type: 'progress', agent: 'diagnosis-analyst', job: 'run-41', progress: 0.4 });
    town.sim.applyEvent({ type: 'done', agent: 'diagnosis-analyst', job: 'run-41' });

What the person does comes back through `createSim(world, { onEvent })`: `{ type: 'approve' | 'decline', liveId, job }` for a live card, where `liveId` is your `job` id. The town does not send anything itself; whoever connects it must check the approval on the server. Work given in the panel or the chat is still only acted out: listen for `{ type: 'job', job }` with `job.custom` to pass it on.
