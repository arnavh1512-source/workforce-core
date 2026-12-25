import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Add-on E: the repository's own guardrails for coding agents stay in place. */
const ROOT = join(import.meta.dirname, "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("add-on E: dev setup", () => {
  const settings = JSON.parse(read(".claude/settings.json"));
  const deny: string[] = settings.permissions.deny;

  it("denies reading .env files, hard resets, force pushes and merges", () => {
    for (const r of ["Read(**/.env)", "Read(**/.env.*)", "Bash(git reset --hard*)", "Bash(git push --force*)", "Bash(git push -f*)", "Bash(git merge*)"]) expect(deny).toContain(r);
  });

  it("denies edits to golden and acceptance sets, checks, the verifier, and the settings and hook files", () => {
    for (const r of [
      "Edit(./test/fixtures/**)", "Edit(./domains/shopify-bi/fixtures/**)", "Edit(./src/verification/**)", "Edit(./domains/shopify-bi/src/verification/**)",
      "Edit(./definitions/agents/verifier.json)", "Edit(./.claude/settings.json)", "Edit(./scripts/stop-check.sh)",
    ]) expect(deny).toContain(r);
  });

  it("runs the stop check on Stop; it exits 2 on failure and gives up after a bounded number of tries", () => {
    const cmds = settings.hooks.Stop.flatMap((m: { hooks: Array<{ command: string }> }) => m.hooks.map((h) => h.command));
    expect(cmds.join()).toContain("scripts/stop-check.sh");
    const script = read("scripts/stop-check.sh");
    expect(script).toMatch(/pnpm -s typecheck/);
    expect(script).toMatch(/pnpm -s test:unit/);
    expect(script).toMatch(/\nexit 2\n/);
    expect(script).toMatch(/STOP_CHECK_MAX_RETRIES:-3/);
  });

  it("GitHub runs the same quick checks on every pull request, with read rights and no secret", () => {
    const yml = read(".github/workflows/checks.yml");
    for (const run of ["pnpm install --frozen-lockfile", "pnpm audit --prod", "pnpm typecheck", "pnpm test:unit"]) expect(yml).toContain(`- run: ${run}`);
    expect(yml).toMatch(/permissions:\n  contents: read/);
    expect(yml).not.toMatch(/secrets\.|pull_request_target/);
  });

  it("CODEOWNERS covers the stop check, golden sets, migrations and console sign-in", () => {
    const owners = read(".github/CODEOWNERS");
    for (const p of ["/scripts/stop-check.sh", "/test/fixtures/", "/domains/shopify-bi/fixtures/", "/migrations/", "/domains/shopify-bi/src/console/auth.ts"]) {
      expect(owners).toMatch(new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s+@\\S+`, "m"));
    }
  });
});
