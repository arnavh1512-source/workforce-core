---
name: five-step-ops
description: Run any repeated business job or process through a five-step order (question, delete, simplify, speed up, automate last) and give it one verdict - delete, run by hand first, keep by hand, or automate. Use when AK asks whether to automate something, wants to build an agent or n8n flow, plans a Workforce department, reviews his weekly jobs, or says "run it through the algorithm".
---

# Five-step ops review

A working method for cutting a process down before building anything on it.
Built from Jon McNeill's book *The Algorithm* (Tesla's operating method), rewritten
in plain terms for a solo founder running AI agents. The order matters: never jump
to a later step while an earlier one still has work left.

The five steps:

1. **Question the requirement**
2. **Delete the step**
3. **Simplify and optimise**
4. **Speed up the cycle**
5. **Automate last**

Plus three habits that keep the steps working (see the end).

---

## How to use this skill

Input: one job, or a list of jobs. For each job collect (ask only for what you can't
find in memory, files, mail or calendar):

- What triggers it and what "done" looks like
- Who it is for (a paying customer, a prospect, or AK himself)
- Every step today, in order, with who or what does it
- How often it runs, how long it takes end to end, and how much of that is real work
- How many times AK has already done it by hand

Then call the five functions below in order, write a short finding for each, and end
with `verdict()`. Output one card per job using the template at the bottom.

---

## 1. `question_requirement(job)`

Every requirement must have a named owner and a reason. "We've always done it" and
"best practice" are not reasons.

- Ask *why* about the job itself, then about each rule it follows. Keep asking until
  you reach either a real constraint (law, physics, a contract, a customer who pays
  for it) or nothing.
- Sort each rule into one of: **law/physics**, **customer asked and pays**,
  **someone's habit or guess**. Only the first two survive untouched.
- Treat "impossible" as "not solved yet". Look at the problem from a different angle
  before accepting a no.
- Be suspicious of anything that is the same for everyone (one template, one price,
  one report). One-size-fits-all usually means nobody looked at the data.
- A requirement from a smart person is still only a guess until it is tested.

Output: the requirements that are real, the ones that are habits, and who owns each.

## 2. `delete_step(job)`

The aim is to remove as many steps as possible, including whole jobs.

- List every step. Mark the ones a customer actually pays for. Everything unmarked
  is a deletion candidate: checking, re-checking, formatting, reporting to yourself,
  status updates, manual copying between tools.
- Cut too much on purpose. If you never have to add a step back, you didn't cut
  enough. Expect to restore roughly one in ten.
- Look hardest at the most annoying moment in the job, for AK or for the customer.
  Removing that one step often matters more than everything else.
- Picture explaining the job to a capable assistant who knows nothing. Each step you
  would struggle to justify out loud is a step to cut or merge.
- Steps that can't go but the customer doesn't care about: hide them, merge them, or
  move them out of the customer's path.

Output: steps kept, steps cut, steps merged, and the one you would add back if
something breaks.

## 3. `simplify_optimise(job)`

Only now improve what's left. Never polish a step that should have been deleted.

- Map the remaining steps on one page. If it doesn't fit, it is not simple yet.
- Replace long instructions with one clear goal sentence where judgment works
  better than rules (for example, "the client should mention this report to someone
  else this week").
- Give everything one shared vocabulary: the same field names, statuses and
  categories every time, so results can be counted and compared.
- Fix problems at their source, not at the end of the line.
- Fewer options beat more options, for AK and for customers. Offer packages, not menus.
- Practise the slimmed process until it runs the same way every time.

Output: the new process in numbered steps, and what "the same every time" means for it.

## 4. `speed_up_cycle(job)`

Speed comes after the process is clean. Speeding up a bad process just makes mistakes faster.

- Measure **cycle time** (trigger to done) and **touch time** (minutes of real
  work). The gap between them is waiting, and waiting is the opportunity.
- Set a hard stretch target (for example, half the time each week) and watch where
  the process breaks. The break point is the bottleneck. Work only on that.
- A process is as fast as its slowest step. Pile-ups (unread replies, half-built
  demos, unsent drafts) show where it is.
- Run steps side by side instead of one after another where nothing forces the order.
- Put the people (or agents) who hand work to each other in the same place, so
  questions take minutes not days.

Output: current cycle and touch time, the bottleneck, the target, and the change
that hits it.

## 5. `automate_last(job)`

Automation (agents, n8n, code) comes only when the job has been done by hand
enough times that every step, input and edge case is known.

Ready to automate when all are true:

- [ ] Steps 1 to 4 are done and the process has stopped changing
- [ ] AK has run it by hand at least 3 to 5 times (more for anything client-facing)
- [ ] Inputs, outputs and "good result" are written down
- [ ] There's a way to check the output automatically or in under a minute
- [ ] A wrong output is cheap to catch and fix (draft first, human sends)

If any box is empty, the answer is "run by hand first", and say which box. Build the
smallest automation that removes the slowest step, not the whole job at once. Tape
tools together (Sheets, Forms, n8n) before writing real software.

Output: ready or not, what is missing, and the first thing to automate.

## `verdict(job)`

Give exactly one:

| Verdict | Use when |
|---|---|
| **Delete** | Steps 1-2 found no real owner or paying customer behind it, or a later step removes the need for it |
| **Run by hand first** | It's needed, but it's new, still changing, or has been done fewer times than the checklist needs |
| **Keep by hand** | It's low volume, needs taste or a relationship, or the human touch is what the customer pays for |
| **Automate** | It passed every box in step 5 |

---

## The three habits

Check these once per review, not per job.

1. **Look at the whole customer journey.** The product is everything the customer
   touches before, during and after buying, not just the deliverable. List what the
   customer does around your offer; anything painful there is a feature or a new
   offer. Only take it on if it decides whether they buy or stay.
2. **Keep a weekly cadence.** Pick the two or three problems that matter most. One
   owner each, a goal, and a progress check every week (for a solo founder: a fixed
   weekly review, with agents reporting results, not activity). Know the details well
   enough that nobody can hand-wave you.
3. **Use your own product.** Run your offer on yourself or as a secret customer,
   and try competitors' too. If you'd need a tutorial to find a setting, the design
   is wrong. Ask everyone who touches the work: "If you ran this, what would you change?"

---

## Output template (one per job)

```
### <Job name>
How often: <x per week>   Time: <cycle> total, <touch> real work   Done by hand: <n> times
1 Question:  <real requirements vs habits>
2 Delete:    <cut / merged / kept>
3 Simplify:  <new steps in one line>
4 Speed:     <bottleneck and target>
5 Automate:  <ready? what's missing?>
Verdict:     <Delete | Run by hand first | Keep by hand | Automate>
Next step:   <one concrete action>
```

## Guardrails

- Any agent this skill leads to drafts; AK sends, pays and publishes.
- Do not build an agent for a job whose verdict is anything but **Automate**.
- When a job's facts are assumed rather than known, mark them as assumptions so AK
  can correct them.
