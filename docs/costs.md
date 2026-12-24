# What the AI costs

**Every cost on this page is an estimate.** The first real runs have started and are recorded in [first-runs.md](first-runs.md); their measured costs are not worked in here yet. Only the prices are facts (read from Anthropic on 2026-12-22). Replace the guesses once the runs are done.

## Who pays (decided, not built yet)
- **Each company uses its own Anthropic API key and pays Anthropic directly** for what its own agents do.
- **You charge the company for the software only.** AI use is not on your bill.
- **You still pay, with your key,** for your own testing and for agents only you use.
- **Built, not tried for real** ([ADR-0057](adr/0057-company-keys-and-runner.md)): a company's admin enters the key on the company site, and the department agents use it once you switch real AI on. The File Sorter and Guide use no AI.
- **Each company sees what it spent** on its **AI money** page ([ADR-0059](adr/0059-ai-money.md)): job by job, what is left of the month's limit, and "about" what is left of the credit it typed in. You see only its limit and percent used there.
- **Caps still matter.** They now protect the company's bill, and a surprise bill there is your problem too.
- **Opus 5.6 needs 30-day data retention** on the account that pays, so on **the company's own Anthropic account**. A company that does not allow that cannot use the Opus agents. In the business diagnosis, its consent form must also allow 30 days.

## The three tiers
| Tier | Model | For | Agents |
|---|---|---|---|
| Small | Haiku 5.5 | Short, frequent work that is easy to check | sales auditor, scorer and researcher; inbound responder; BI alert, quality, publish and test-report agents |
| Medium | Sonnet 5.6, `medium` effort | Everyday work that needs judgement | worker; diagnosis analysts and consolidator; sales drafter, reviewer and follow-up planner; BI report and review-pack agents |
| Large | Opus 5.6, `medium` effort | Few calls where a wrong answer costs the most | planner; verifier; diagnosis challenger, verifier and synthesiser |

Each agent's file names one model only, so the code cannot move it to a dearer one by itself. `test/unit/model-tiers.test.ts` fails if an agent is added without a tier, or sits on a dearer model than this table.

**One step is left for you:** the core verifier's file is protected, so it is still on Haiku until you change it.

## Price per million tokens (US dollars)
A token is roughly three quarters of a word. Output includes the model's thinking.

| Model | Input | Output | Read from cache | Write to cache |
|---|---|---|---|---|
| Haiku 5.5 (prompt up to 100K) | 0.10 | 0.50 | 0.01 | 0.125 |
| Haiku 5.5 (longer prompt) | 0.50 | 2.50 | 0.05 | 0.625 |
| Sonnet 5.6 | 2 | 10 | 0.10 | 2.50 |
| Opus 5.6 | 4 | 20 | 0.20 | 5 |

## Estimated cost per typical job
| Job | Estimate |
|---|---|
| One inbound message answered | $0.003 |
| One sales lead, researched to a reviewed draft and follow-up | $0.17 |
| One weekly BI report (draft, quality note, publish) | $0.24 |
| One monthly review pack | $0.28 |
| One general task (plan, do, verify) | $0.34 |
| One business diagnosis | $0.90 to $1.75 |

The diagnosis is a range because it depends on how many areas and second passes a business needs.

## An example company month
| Work | Count | Estimate |
|---|---|---|
| Sales leads | 100 | $17.40 |
| General tasks | 20 | $6.75 |
| Business diagnosis | 1 | $1.72 |
| Inbound messages | 500 | $1.58 |
| Weekly BI reports | 4 | $0.95 |
| Monthly review pack | 1 | $0.28 |
| **Total** | | **about $29** |

Treat it as **$15 to $60**, mostly moving with the number of leads and tasks. A company with real, large files could cost more.

## Playbooks (ADR-0046)
The know-how notes make prompts longer. Estimated at about 4 characters a token; each is written to the cache once and read again on later turns.

| Agent | Extra tokens | Extra per run |
|---|---|---|
| diagnosis analyst | 1,054 | $0.0031 |
| BI review-pack agent | 926 | $0.0029 |
| planner | 668 | $0.0033 |
| diagnosis challenger, synthesiser | about 380 | $0.0020 |
| worker, BI report, sales drafter and follow-up planner | about 650 to 700 | $0.0018 to $0.0020 |
| inbound responder, sales researcher (Haiku) | about 700 | $0.0001 |
| BI alert agent (Haiku) | 389 | under $0.0001 |

Per job this is a few cents at most (most for a diagnosis), and about $1 or less on the example month below. The job figures on this page were not changed to include it. Switching playbooks off removes the extra. All caps still have room (`test/unit/model-tiers.test.ts`, which counts 500 tokens a playbook).

## How caps work
| Cap | What it stops | Today |
|---|---|---|
| Per call | One reply longer than 1,024 to 8,000 tokens. A cut-off reply is asked for once more with up to double the room, only if the run's totals allow it | Enforced |
| Per agent run | `maxCostUsd` and `maxOutputTokens` in the agent's file. A call is refused if its worst case could pass them | Enforced |
| Per objective | A budget given with each orchestrated job (BI: "spend cap per report", $1 by default) | Enforced where there is an objective. The sales, inbound and diagnosis pipelines run without one |
| Per task | 4 times the agent's `normalRunUsd` | Connected in the engine. Only observes until a person enforces the gate |
| Per client per month | A monthly limit for one company, over every model call | Connected. 100 USD unless a person sets another (a proposal). Only observes until a person enforces the gate |

The last two are behind the `spend_caps` gate. **It starts in observe: it records what it would have stopped and stops nothing.** A person enforces it. Each company's amount is set on the console's Costs page (ADR-0045); a company's admin may set a lower one of their own (ADR-0059). Also set a spending limit in each Anthropic account: it is the one barrier outside this software.

### Caps per agent run
| Agent | Normal run | Hard cap | Output tokens: per call / per run |
|---|---|---|---|
| planner | $0.12 | $0.75 | 8,000 / 32,000 |
| verifier (your change) | $0.10 | $0.75 | 8,000 / 32,000 |
| worker | $0.15 | $0.75 | 8,000 / 32,000 |
| diagnosis analyst | $0.18 | $0.60 | 8,000 / 32,000 |
| diagnosis consolidator | $0.12 | $0.60 | 8,000 / 32,000 |
| diagnosis challenger | $0.20 | $1.00 | 8,000 / 32,000 |
| diagnosis verifier | $0.25 | $1.00 | 8,000 / 32,000 |
| diagnosis synthesiser | $0.30 | $1.00 | 8,000 / 32,000 |
| sales drafter | $0.08 | $0.30 | 4,000 / 16,000 |
| sales reviewer, follow-up planner | $0.05 | $0.25 | 4,000 / 16,000 |
| BI report agent | $0.25 | $1.00 | 8,000 / 40,000 |
| BI review-pack agent | $0.30 | $1.00 | 8,000 / 40,000 |

The hard cap is higher than a normal run on purpose: the code reserves the worst case of each call before making it, and a cut-off reply may be asked for again. A run that goes wrong still stops at the hard cap.

## Where the estimates come from
`src/quality/cost-estimate.ts` holds a guess for each agent: how many model calls, how big the prompt is, how much it writes. It assumes 1,000 thinking tokens a call and adds 25% for retries. The diagnosis also has a better estimate from the real size of its prompts (`pnpm diagnosis:compare -- --estimate`).
