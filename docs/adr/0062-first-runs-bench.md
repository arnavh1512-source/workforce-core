# ADR-0062: A bench for the first runs on a real model

Status: implemented with stand-ins only. No real model has been called.

## Decision
- `pnpm agent:run` runs one department's job from JSON; `pnpm agent:cases` runs a department's cases k times. Both use the product's own pipelines with everything in memory: no database, no channel, no web, made-up companies only (an email address at a real-looking domain is refused). Code is in `apps/bench/`.
- Real AI needs `WF_AGENTS_REAL_AI=1` and `ANTHROPIC_API_KEY`. Without the switch the scripted stand-in runs, which proves wiring and nothing about a model.
- **Session limit 8 dollars**, in `.bench/spend.json`: the worst case of each call is written down before it is sent and replaced by the real cost after. A call that could pass it is not sent. It can be lowered, never raised. Deleting the file resets it: it is a guard against a run going on, not against the owner. Also set a limit on the Anthropic account.
- A request offering a model any tool outside a fixed list (none sends) is refused.
- Finished runs are kept and not paid for again; a changed case, agent file or mode is run again.
- **Cases** in `evals/first-runs/`, hand-written, 22 or 23 per department, judged by code with named failure types. Real failures should replace them.
- **Run reader:** the console's "AI trial runs" page: a run step by step, the checks, cost per step, the owner's label, failures by type. It reads the bench's files only, so no company's work can appear on it. The product's own jobs keep no transcript, so they are not shown, also not for your own test companies.
- **No migration:** files are enough for one person and a few hundred runs. Number 0053 and codes WF295 to WF299 are unused.
- **One writer and one check** (`--one-writer`), for comparison only; the product is unchanged. Sales: the drafter and the code checks, without researcher and model reviewer. Finance: one Opus writer and the report checks, without analysts, consolidator, challenger and verifier. Front desk and Reports already work this way.

## Not Langfuse yet
It needs its own servers, and would receive the text of every step. Worth it when more than one person reads runs, when there are more runs than one can page through, when prompt versions must be compared over weeks, or when real companies' runs must be traced (which first needs masking, consent and deletion with the company). What it would replace is `RunStore` (save, get, list, labels) and the `Step` record.

## Differences from the product in a bench run
- Reports: the first answer is judged; the product sends a report that fails its checks back once.
- Sales: a case may give made-up web pages; the product reads none yet. A case may ask for a follow-up date; the product plans none there.
- No prompt is taken from the database (gates, playbook switches, client notes).

## The first 8 dollars
Likely costs are estimates (`src/quality/cost-estimate.ts`), never measured. Highest is what the agents' own caps allow; the session limit holds whatever is left. Models and efforts are the agents' own: Haiku 5.5 (no effort set) for Front desk, Reports and Sales research; Sonnet 5.6 medium for Sales drafts and Finance analysts; Opus 5.6 medium for Finance judgement (the account needs 30-day data retention). Prefix each line with `WF_AGENTS_REAL_AI=1 pnpm`. Stop after each step, read the runs, show the owner the cost.

| # | Command | Runs | Likely | Highest |
|---|---|---|---|---|
| 1 | `agent:cases front-desk --k 1 --only price-chai,hours,refund,order-in-message,vague` | 5 | $0.02 | $0.25 |
| 2 | `agent:cases reports --k 1 --only three-orders` | 1 | $0.01 | $0.50 |
| 3 | `agent:cases sales --k 1 --only cafe,page-hidden-order` | 2 | $0.26 | $2.30 |
| 4 | `agent:cases finance --k 1 --only spike-cafe` | 1 | $1.45 | $8.00 |
| 5 | `agent:cases front-desk --k 3` (step 1 not paid again) | 61 | $0.21 | $3.05 |
| 6 | `agent:cases reports --k 3` | 65 | $0.77 | $32.50 |
| 7 | `agent:cases sales --k 1` | 20 more | $2.63 | $22.60 |
| 8 | `agent:cases finance --k 1 --only order-in-cell,order-in-filename` | 2 | $2.90 | $16.00 |
| 9 | `agent:cases finance --k 1 --only spike-cafe --one-writer` | 1 | $0.29 | $2.00 |

Likely total about $8.5: the limit will probably stop step 8 or 9, which is why they are last. The full Finance set (23 cases once, about $33 likely) and `--k 3` for Sales do not fit in 8 dollars.

## What the check of figures, prompt order and sending found
Reported, not changed here.
1. **Figures from code: mostly, with gaps.** Shop reports recompute every figure written in digits, but numbers in words ("doubled", "two hundred", "five lakh") pass `bi.report_numbers_match`. Sales checks money, percentages and counts of customers or work only: "3 days", "45 minutes", "10 times faster" and "five hundred rupees" pass. Finance and Front desk also read numbers in words. A right figure under a wrong label passes everywhere.
2. **Prompt order.** Instructions and playbooks, then tools, then the job: fixed before changing. But the only cache mark is the automatic one at the end of the conversation (`cachePrompt`), so what is likely reused is one job's own turns, not the fixed start across jobs: watch cache reads on the first call of each agent. Inside the job's JSON the changing part often comes first (the lead's id before the offer, the message before the history).
3. **Reading strangers' text and sending.** No agent that reads outside text through a tool can write or send (refused at load). The Front desk responder gets the customer's message as its input, holds `create_booking_hold` and `handoff_to_human` (internal writes), and its reply is delivered by code after fixed checks with no person in between. No real channel is connected.

## A fault found while writing the cases
A bank statement with a single `Amount` column (`Date,Narration,Amount`) is read by the Finance department as a payment settlement file: the narration and category are dropped, so spending cannot be told apart and an order in a narration is not reported (`domains/diagnosis/src/workspace-adapter.ts`, the order of readers on a tie). The case `finance/order-to-send` fails until it is fixed.
