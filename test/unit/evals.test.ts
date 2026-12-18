import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { coreEvals, EFFORT_CASES } from "../../src/cli/evals.ts";
import { requestFingerprint } from "../../src/providers/cassette.ts";
import { MIN_RUNS, runEval, saturatedCases, verifierEval } from "../../src/quality/evals.ts";
import { loadGolden, MIN_GOLDEN } from "../../src/quality/golden.ts";
import { SEEDED_CASES } from "../../src/testing/seeded-corpus.ts";
import { evaluateBasic } from "../../src/verification/acceptance.ts";

/** Add-on F (ADR-0028): every eval records pass rate, cost, time, calls and variance over 3+ runs. */
const ROOT = join(import.meta.dirname, "../..");

describe("add-on F: evals", () => {
  it("an eval needs at least 3 runs, and reports pass rate, cost, time and calls with their spread", async () => {
    const cases = [{ id: "a" }, { id: "b" }];
    await expect(runEval({ name: "x", cases, runs: 2, runCase: async () => ({ passed: true, costUsd: 0, toolCalls: 0 }) })).rejects.toThrow(/at least 3 runs/);
    let t = 0;
    const r = await runEval({
      name: "flaky", cases, runs: 4, now: () => (t += 10),
      runCase: async (c, run) => ({ passed: c.id === "a" || run % 2 === 0, costUsd: 0.01, toolCalls: 2 }),
    });
    expect(MIN_RUNS).toBe(3);
    expect(r.passRate).toEqual({ mean: 0.75, spread: 0.5, runs: [1, 0.5, 1, 0.5] });
    expect(r.costUsd.mean).toBeCloseTo(0.02);
    expect(r.toolCalls.mean).toBe(4);
    expect(r.timeMs.mean).toBe(10);
    expect(r.perCase).toEqual([{ id: "a", passed: 4 }, { id: "b", passed: 2 }]);
  });

  it("the verifier eval counts caught, missed and false alarms per run, and which cases", async () => {
    let run = 0;
    const r = await verifierEval({
      name: "fake", cases: SEEDED_CASES,
      judgeFor: () => {
        const r0 = run++;
        return {
          // Misses one known-bad case in the second run only; always flags one clean case.
          judge: (d, cr) => (r0 === 1 && d.taskId === "seed:bad-missing-total") || d.taskId === `seed:${SEEDED_CASES.find((c) => !c.knownBad)!.id}`
            ? { decision: d.taskId.includes("bad-") ? "pass" : "fail", reasons: [], failedCriteria: [] }
            : evaluateBasic(d.content, cr, "acceptance_checks", new Map(d.artifacts.map((a) => [a.name, a.content]))),
          meter: () => ({ costUsd: 0.001, toolCalls: 15 }),
        };
      },
    });
    expect(r.runs).toBe(3);
    expect(r.caught).toMatchObject({ mean: 29 / 3, spread: 1 });
    expect(r.missed.runs).toEqual([0, 1, 0]);
    expect(r.falseAlarms.runs).toEqual([1, 1, 1]);
    expect(r.everMissed).toEqual(["bad-missing-total"]);
    expect(r.everFalseAlarm).toEqual([SEEDED_CASES.find((c) => !c.knownBad)!.id]);
    expect(r.costUsd.mean).toBe(0.001);
  });

  it("effort levels are compared on the replay provider; effort is part of a request's fingerprint only when set", async () => {
    const base = { model: "m", maxOutputTokens: 10, messages: [] };
    expect(requestFingerprint(base)).toBe(requestFingerprint({ ...base, effort: undefined }));
    expect(requestFingerprint({ ...base, effort: "low" })).not.toBe(requestFingerprint({ ...base, effort: "high" }));
    const r = await coreEvals();
    expect(r.effort.map((e) => [e.effort, e.report.runs, Number(e.report.passRate.mean.toFixed(4))])).toEqual([["low", 3, 0.7], ["medium", 3, 1], ["high", 3, 1]]);
    // Cases every level passed: the short lists (the low level only fails long ones).
    expect(r.saturated).toEqual(EFFORT_CASES.filter((c) => c.numbers.length <= 2).map((c) => c.id));
    expect(saturatedCases([])).toEqual([]);
    expect(r.verifier.map((v) => [v.name, v.caught.mean, v.missed.mean, v.falseAlarms.mean])).toEqual([
      ["acceptance checks (deterministic)", 10, 0, 0],
      ["quorum of 3 fake voters (2 must agree)", 9, 1, 0],
    ]);
  });
});

describe("add-on F: golden sets, read-only to agents", () => {
  it("each domain's golden set has at least 10 examples with unique ids, and copies are frozen", () => {
    expect(SEEDED_CASES.length).toBeGreaterThanOrEqual(MIN_GOLDEN); // the core golden set
    const bi = loadGolden("shopify-bi");
    expect(bi.examples.length).toBeGreaterThanOrEqual(MIN_GOLDEN);
    expect(Object.isFrozen(bi.examples[0])).toBe(true);
    expect(() => {
      (bi.examples as unknown as unknown[]).push({ id: "x" });
    }).toThrow();
    expect(() => loadGolden("../secrets")).toThrow(/bad domain name/);
    // Fewer than 10 examples, or a duplicate id, is refused.
    const dir = mkdtempSync(join(tmpdir(), "golden-"));
    const write = (n: number, dup = false) =>
      writeFileSync(join(dir, "small.json"), JSON.stringify({ domain: "small", version: 1, note: "", examples: Array.from({ length: n }, (_, i) => ({ id: dup ? "same" : `e${i}` })) }));
    write(9);
    expect(() => loadGolden("small", dir)).toThrow();
    write(10, true);
    expect(() => loadGolden("small", dir)).toThrow(/duplicate ids/);
    write(10);
    expect(loadGolden("small", dir).examples).toHaveLength(10);
  });

  it("no tool and no agent definition can reach the golden folder", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts") || p.endsWith(".json")) files.push(p);
      }
    };
    for (const d of ["src/tools", "definitions/agents", ...readdirSync(join(ROOT, "domains")).flatMap((x) => [`domains/${x}/src/tools`, `domains/${x}/agents`])]) {
      try {
        walk(join(ROOT, d));
      } catch {
        /* a domain without that folder */
      }
    }
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect({ f, hit: /evals\/golden|GOLDEN_DIR|loadGolden|seeded-corpus/.test(text) }).toEqual({ f, hit: false });
    }
  });
});
