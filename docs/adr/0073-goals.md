# ADR-0073: one goal, a task for each department

Date: 2026-12-25. Status: on the company site with a stand-in for the AI; the splitter has not run with real AI. Code: migration 0061, `goal-pages.ts`, `goal-routes.ts`, `domains/diagnosis/src/advisor/split.ts`.

## Why
The owner: "admin can delegate the work ... the agents will segregate that into the department's dashboard, plus notifying them what the objective is, and the agents start working according to it", and "One goal page: the admin sees which departments are done, working or stuck".

## What
1. **Goals** (admins only): a goal in the admin's words, up to 2000 characters, and if wanted a day.
2. **The split.** A new agent (`goal-splitter`, Sonnet) proposes at most 13 tasks, two for a department at most, and one sentence on what it left out. It holds no tool and reads no file: the goal, the two days and one line about each department. The goal is data to it; numbers and addresses are hidden. It runs like other work: the company's key, the month's limit, the stop button. Without real AI, plain rules propose and say so.
3. **The yes.** The admin changes the proposal, or writes the split by hand, and presses **Give out the work**. All tasks are given out or none.
4. **A task is the department's work**, like regular work: its agent reads that department's files only, its people see the request and the result, and it goes on when the admin who gave it loses their rights or leaves. It counts towards the twenty open requests and the hundred a day.
5. **The department** sees the goal and its own task, not who else takes part. Anyone in it can say Done, or We are stuck, and undo.
6. **The goal's page** shows each task as waiting for its agent, agent working, result ready, done, or stuck. The admin can add, take back, send again, close and reopen.
7. **Notices** name departments only: a new task to the department's members; stuck and all done to the admins. One waiting notice for each.

## Limits
- Everyone given a task reads the whole goal. The page says so before it is written.
- Closing a goal does not stop work already given to an agent. Taking a task back does, unless the answer is already on its way.
- The cost of a split is in the month's total on AI money, not in any department's line.
- Of a goal longer than 1200 characters, a task carries only the start to its agent.
- A task changes by taking it back and adding a new one.
- Agents do not hand work to each other.

## Tests
`test/db/goals.test.ts`, `apps/test/db/goals-http.test.ts`, `test/unit/goal-split.test.ts`, the function and route tables.
