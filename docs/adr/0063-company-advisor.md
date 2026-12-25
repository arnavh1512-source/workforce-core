# ADR-0063: The company advisor

Date: 2026-12-24. Status: works in the bench, on a real model; **not yet connected to the company site**.

## Why
The departments did fixed jobs: one check-up, one weekly report. Nobody could type "why did sales fall, and what do I do?". The owner: what is sold is better answers, reports and advice from the company's own files, not scripts.

## What
- **One agent, any request** (`domains/diagnosis/src/advisor/`). No fixed steps. It reads what the request needs, across all files, and hands over a finished answer, asks one question, or says what is missing.
- **Any table.** Every column is kept under its own name (CSV, Excel), so a file nobody planned for can be asked. Documents are read as text. Personal numbers are masked on the way in.
- **Figures by code.** The agent says what to add up (`ask_table`, `calculate`); it never writes a figure. A sentence holds `{name}` and code puts the figure in. Every cited figure is worked out again before the answer goes out. A typed figure, a figure in words or an outside average is refused, and the answer goes back once.
- **All 13 departments, one engine.** The know-how notes in `playbooks/` are opened by the department the request is about, instead of nine more agents.
- **A reviewer** (`company-reviewer`, no tools) reads the first draft beside what each figure really is. Code cannot see a right figure under a wrong label; it can.
- It holds no tool that sends, pays or changes anything. Automations are handed over as a plan.

## The exam
`pnpm agent:exam` (`evals/company/`). Questions as owners ask them, at entry, mid and senior level, on: a made-up company with eight files that fit together and problems spread across them; its back office; Apple's and Microsoft's published accounts (SEC EDGAR, public domain); 138,236 payments from DABstep (Adyen and Hugging Face, CC BY 4.0, not kept here; set `WF_EXAM_PUBLIC` to its folder). The truth is worked out by separate code. Code judges facts only; a person has to read whether advice is good.

## Known limits
- What every answer shares, and the reviewer reading every draft, came with [ADR-0064](0064-company-briefing.md).
- Results are in [first-runs.md](../first-runs.md). One run a question is not an accuracy rate.
