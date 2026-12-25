# ADR-0046: Playbooks, short sourced know-how added to agents

**Status:** Implemented (fakes only). No real model has read one, and no person has reviewed their text.

## Context
The owner asked for the agents to be taught from their starred repositories and the internet. This is not model training. What can be done is to give an agent short notes for its job, which a person can read, correct and switch off.

## Decision
- A playbook is `playbooks/<department>/<topic>.md`: strict front matter (sources with link, licence and date read; who reviewed it; review date) and 150 to 450 words.
- A definition names its playbooks in an optional `playbooks` field. The loader checks that each exists and is written for that agent or role. Old definitions are unchanged.
- They go after the agent's instructions, in a block that says they are know-how and never override instructions, permissions, the result format or checks. No code reads them to decide anything.
- At most about 1,500 tokens per agent, and two for a small model. Over that, the agent does not load.
- The run state keeps id, version and a text fingerprint. The worker engine also records them in `wf.task_run_versions` beside guidance versions. A resumed run keeps the prompt it started with (ADR-0037).
- `playbooks/switches.json` turns all or single playbooks off. `comparePlaybooks` in `src/quality/evals.ts` runs both arms.
- Past its review date a playbook is reported; a law or tax one is left out, with a note in the prompt. This is decided at load.
- The verifier agents get none.
- A number, price or statistic needs a numbered source in the file; law and tax figures need an official one.

## Not chosen
- **Playbooks inside instruction files:** they could not be switched off or versioned on their own.
- **Picking playbooks at run time by search:** which text an agent saw would be harder to know and to test.
- **A database table:** files are easier to read, correct and review, and need no migration.

## Limits
- The format tests cannot tell whether a note is true or helpful. A person has to read them.
- A number written in words is not caught by the source rule.
- Sales and inbound runs keep the versions only in the run state, not in the database.
- A long-running program applies review dates from the day it started.
