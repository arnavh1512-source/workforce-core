# Workforce

- Check before you finish: `pnpm typecheck && pnpm test:unit` (the Stop hook runs it). Database tests: `pnpm test:db`.
- Tests first. Never weaken a test.
- Work on a new branch. Never merge, never force-push; a person reviews.
- Protected, never edit: `evals/golden/`, test and domain fixtures, `**/verification/`, `definitions/agents/verifier.json` and its instructions, `.claude/`, `.github/CODEOWNERS`, `scripts/stop-check.sh`, applied migrations.
- `src/` imports nothing from `domains/` or `apps/`; a domain imports no other domain.
- No key, no real send, no spend without the owner's yes to that run.
- Rules that must never break: [docs/security/never-break.md](docs/security/never-break.md). Threats: [docs/SECURITY.md](docs/SECURITY.md).
- What is planned: [docs/product-plan.md](docs/product-plan.md). Why things are as they are: [docs/adr/](docs/adr/README.md).
- Trying agents: `pnpm agent:run`, `pnpm agent:cases` ([ADR-0062](docs/adr/0062-first-runs-bench.md)).
