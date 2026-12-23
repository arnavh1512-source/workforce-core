# Owner town

The owner's private dashboard as a 3D anime town. Every company is a building, small agents carry its feedback (never its files) to the Feedback Agent, the Trainer goes through it, and the final review reaches the owner's tower. A plain page: no build step.

Everything shown is **made up** (`js/data.js`) until real news arrives. It never sends anything anywhere, and it cannot move money. It has no login of its own: whoever publishes it must put it behind one, so that only the owner can open it.

## Run it

It imports the shared engine from `../town/js`, so serve the `apps` folder and open `/owner-town/`:

    npx http-server apps

Three.js comes from jsDelivr, the fonts from Google Fonts. `?demo=0` starts with an empty town, `?h=18` fixes the hour.

## Feed it real news

`window.ownerTown` has one function per kind of news. The first call clears every made-up company, message and amount. All text is shown as plain text.

| function | fields | what happens |
|---|---|---|
| `companyAdded` | `id?`, `name` (up to 28 characters), `agents?` (1 to 3), `color?`, `paid?` | a building springs up; returns its id |
| `companyRemoved` | `id` | the building goes; returns a function that undoes it |
| `feedbackArrived` | `id?`, `company`, `text`, `theme?` | a carrier is called and takes the letter to Fumi; returns the message id |
| `feedbackChecked` | `id`, `verdict` (`clear`, `duplicate`, `unclear`, `asks`), `note?`, `theme?` | Fumi stamps it. Until this arrives the letter waits on her desk |
| `reviewReady` | `id` (the theme), `title`, `what?`, `why?`, `teach?`, `who?`, `ask?` | an improvement appears in the final review |
| `improvementDecided` | `id`, `decision` (`approve`, `later`, `ask`, `undo`) | records a decision made somewhere else |
| `paymentArrived` | `company`, `amount?`, `date?` | a van drives to the treasury and the company is marked paid |

    const id = ownerTown.companyAdded({ name: 'Example Traders', agents: 2 });
    const m = ownerTown.feedbackArrived({ company: id, text: 'Please answer in Hindi.', theme: 'hindi' });
    ownerTown.feedbackChecked({ id: m, verdict: 'clear' });
    ownerTown.reviewReady({ id: 'hindi', title: 'Answer in Hindi', who: 'Guide' });

Approving in the page only changes what the page shows. Whoever connects it must listen to the decision, check it on the server, and act there.

## Files

- `js/data.js`: the example data. `js/sim.js`: what everyone does, and the functions above.
- `js/chars.js`: the anime faces, hair and uniforms (on the bodies from `../town/js/people.js`). `js/style.js`: cel shading, ink lines, the painted sky.
- `js/town.js`, `js/layout.js`, `js/camera.js`: buildings, playground, where things stand, framing.
- `js/ui.js`: name boards, bubbles, talking panels, the text list. `js/main.js`: start-up and the frame loop.

## Limits

- At most 16 carriers are outside at once (10 on a phone); the others wait in their building until called.
- With more than 24 or 36 companies the streets get wider rows, so buildings move once at those counts. A phone opens on the front four rows.
- A removed company's open letters are dropped with it (undo brings them back).
