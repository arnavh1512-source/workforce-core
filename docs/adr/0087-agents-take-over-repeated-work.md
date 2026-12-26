# ADR-0087: the agents take repeated work over

Date: 2026-12-25. Status: built, tried with made-up requests and no real AI. Code: migration 0071, `src/workspace/repeats.ts`, `repeat-{words,store,pages,routes}.ts`, the town's `plan`. Decision 55 of the product plan; [the five steps](../rules/five-step-ops.md).

## What
1. **Noticing is code.** The site looks at one person's own requests when that person is there, at most once in twenty hours (from the town's reading, the desk, What's new, a department's page or Repeated work). Why the site and not the carrier: the carrier holds no content, and this way no program reads anybody else's words. Nothing is asked of a model, so it costs nothing. At most the newest 300 requests of 100 days.
2. **Kept:** request ids, state and the three answers (`wf.ws_repeats`). Never a copy of the words.
3. **The card** goes to the person who repeats, at most one new one in seven days: in the town the department's agent walks to the front with a rolled plan and one line; the same card stands on the desk, What's new and the department's page. The town's feed carries the line only, never the words of a request.
4. **The verdict** is that of the five steps (`verdict()`); the whole blueprint is on the card's page. What is not known is asked (yes, no, not sure), never assumed.
5. **Taking it over** is one press, only on `take_over`, checked again in the database (`wf._rp_ready`; a test holds it to the code). It becomes a row of the regular work (`wf.ws_schedules`), made in the name and with the rights of the person who pressed, checked at every run. It reads the department's files only. What an admin asked stays for admins. The page says first that it uses the company's AI key and about how often.
6. **More care than regular work:** it waits for a newer file of the same name (months and numbers aside) and asks for it once; the agent is handed last time's answer and told to say first what changed; "Do it now"; it gives the job back after two "not right" in a row or three answers in a row that nobody opened; it stops when the person leaves the department or company, and the admins are told. "Stop" undoes it. Both are written in Changes.
7. **Privacy:** a person sees their own repeats. An admin sees counts for each department and the standing jobs. The app's owner sees three numbers for each company.

## Limits
- "Do it now" does not wait for a newer file. A job with no fixed day runs only on "Do it now".
- One newer file is enough, even where the job is made from two.
- "Which file" is what the answers list as their sources. The real agent lists the files it could open, so this can name more than it used.
- That the agent says what changed rests on its instruction; no code checks it. Not measured with real AI.
- In a department of one, the admin's count says whose repeat it is.
- Once somebody opens an answer it counts as opened, whoever that was. Answers from before 0071 count as opened.
- A card that nobody answers stays.
- A person who leaves is noticed at Dash's next round, seconds later; a request already waiting could be picked up in between.
- Asking the person for a newer file is a notice. The requests for files between departments did not fit.
- A job set up this way shows in the list of regular work too, where an admin can stop it.

## Tests
`test/db/repeats.test.ts`, `apps/test/db/repeats-http.test.ts`, `repeats-browser.test.ts`, `test/unit/repeats.test.ts`, `repeat-words.test.ts`, the function and route tables.
