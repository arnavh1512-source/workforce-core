# Workforce

- **First rule, before building anything (the owner's, 2026-12-25):** run it through [docs/rules/five-step-ops.md](docs/rules/five-step-ops.md) in this order: question it, delete, simplify, speed up, automate last. Say the verdict in a line. It never overrides the safety rules below.
- When the owner asks for leads: follow [docs/rules/lead-scout.md](docs/rules/lead-scout.md). Research and drafts only; contact nobody.
- Check before you finish: `pnpm typecheck && pnpm test:unit` (the Stop hook runs it). Database tests: `pnpm test:db`.
- Tests first. Never weaken a test.
- Work on a new branch. Never merge, never force-push; a person reviews.
- Protected, never edit: `evals/golden/`, test and domain fixtures, `**/verification/`, `definitions/agents/verifier.json` and its instructions, `.claude/`, `.github/CODEOWNERS`, `scripts/stop-check.sh`, applied migrations.
- `src/` imports nothing from `domains/` or `apps/`; a domain imports no other domain.
- No key, no real send, no spend without the owner's yes to that run.
- Rules that must never break: [docs/security/never-break.md](docs/security/never-break.md). Threats: [docs/SECURITY.md](docs/SECURITY.md).
- What is planned: [docs/product-plan.md](docs/product-plan.md). Why things are as they are: [docs/adr/](docs/adr/README.md).
- Trying the agents: `pnpm agent:exam` ([ADR-0063](docs/adr/0063-company-advisor.md)).
