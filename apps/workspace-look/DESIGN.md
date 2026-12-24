# The company site: "Lobby"

The owner chose this direction on 2026-12-23. The stylesheet is `src/workspace/look/site.css`; the parts are
written by `src/workspace/ui.ts` and the frame by `signedIn` in `src/workspace/pages.ts`.

## The idea
The site is the lobby of the company's building in Agent Town.
A dark directory down the left lists the Desk, Outcome and only the departments this person may open, each with the town's sign and colour and a count of what waits.
The middle is the desk: drop files, then what waits for you.
The agents are the town's people with their own faces, and a result shows the road it took: worked, carried, your decision.
Everything else stays quiet: warm paper, ink, thin lines, plain words.

## Colour
| Name | Value | Job |
|---|---|---|
| paper | `#fffdf8` | page, cards, fields |
| ground | `#f6f2ea` | the bar over the desk |
| well | `#eee8dc` | hover, the decision box |
| ink | `#2c2a3b` | the directory, text, the one main button |
| soft | `#565267` | second text |
| link | `#1d5799` | links, focus ring (`#ffd66b` on the dark directory) |
| ok | `#17663f` on `#e0f1e5` | done |
| wait | `#7a5000` on `#fbeecb` | waiting, counts, "read this first" |
| danger | `#a4231b` on `#fbe5e1` | stop, security, remove |
| info | `#1d5799` on `#e5eefa` | news |

Departments use the town's colour (`--d`) for the key and the rule, a darker one (`--d-ink`) for words and a
tint (`--d-soft`). `test/unit/workspace-look.test.ts` checks every named pair at 4.5:1.

## Type
The town's two families, served by the site itself (`src/workspace/look/fonts`, SIL Open Font License, see
`NOTICE`): Fredoka for headings, Nunito for text, Latin and Latin Extended (the rupee sign). Hindi and other
scripts use the computer's own font.

## Shape of a page
| Width | What happens |
|---|---|
| above 47.5rem | directory 15rem on the left; it scrolls inside itself when the window is low |
| below 62rem | two columns become one |
| below 47.5rem | a top bar with the company and a "Menu" button that opens the whole list as a sheet (`details`, no script), and a bottom bar: Desk, Outcome, Drop files, Help |

Text at twice the size wraps and never scrolls sideways. A table of seven columns or more stacks on a small
laptop too. A list of more than four places to go (the Guide) is folded.

With one to three departments the desk shows each one: its building, its newest files. Empty places show a
building and say what to do.

## Words
Short, sentence case. A button says what it does. Company, Person, Owner (to a company: AK, `WF_OWNER_NAME`).
Times in India time with the full date on the element; data stays UTC. Notices kept in the database and the
files a company downloads still say UTC.

## Method (from the owner's starred projects, `briefs/stars.md`)
| From | Rule used here |
|---|---|
| pbakaus/impeccable (critique, audit) | every page looked at in a real browser at 1440 and 390 and judged; one main action per part |
| heydamir/unslop | no gradients, glows, glass, uppercase labels, emoji, or numbers shown big to fill space |
| jakubkrehel/skills (WCAG 2.2) | 4.5:1 text, 44px targets on a phone, visible focus, current page not told by colour alone |
| nextlevelbuilder/ui-ux-pro-max-skill | hover, focus, disabled and error states; stacked table rows on a phone |
| Jakubantalik/transitions.dev (ideas only) | only the arrow turns and buttons press; all off with "reduce motion" |

Used as checklists: nothing of theirs is installed or copied.

## Do and do not
Do: state by word, not colour alone; fold what is rare; security notices first and red, news calm.
Do not: inline styles or scripts (the policy refuses them), outside requests, an agent that does not work yet,
a sideways row of departments on a phone.
