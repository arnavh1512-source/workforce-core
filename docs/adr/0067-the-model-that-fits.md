# ADR-0067: Each request runs on the model that fits it

Date: 2026-12-24. Status: built; one real question through the site was judged quick, answered by Haiku and passed every check.

## Why
The owner: "as per the task of the user agents can run on the models that is best for that". Until now every request ran on Sonnet 5.6. One number from a file does not need it, and a decision about a second shop deserves better.

## What
1. Before the work, a small agent (`company-sizer`, Haiku 5.5) reads the request and the role and says **quick**, **normal** or **hard**. It sees no file, only how many there are, and holds no tool.
2. Code turns that into a model: Haiku 5.5, Sonnet 5.6 or Opus 5.6 (`domains/diagnosis/src/advisor/size.ts`). The agent, its files, its rights and every check stay the same.
3. **Quick is not allowed to mean worse.** If the small model fails, or its answer still has a problem after its rounds, the request is done again on Sonnet.
4. **Hard is not allowed to mean no answer.** If Opus cannot be used, for example because the company's account does not keep data for 30 days, Sonnet does the work.
5. If the size cannot be told, it is normal. Nothing is tried again once agents are stopped or the money limit is reached.
6. The result says the level of the work (entry, mid, senior), and AI money shows the models used.

This changes the rule in the older cost notes that code never moves an agent to a dearer model. It may now, for hard work only, with the reason recorded and a cap of $3 for that run. The company's own monthly limit stays above all of it.

## Not known yet
- Whether Haiku is good enough for quick requests, and how often it has to be done again. `pnpm agent:exam --model fit` measures it, with the owner's yes to the cost.
- Whether the sizes are judged well. A wrong "hard" costs more; a wrong "quick" is caught only as far as the checks reach.

## Tests
`test/unit/advisor-size.test.ts`.
