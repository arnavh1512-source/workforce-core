import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decideOnInvalidOutput, reaskMessage } from "../../src/agents/output-policy.ts";
import { compileSchema, validateAgainst } from "../../src/agents/schema.ts";

const schema = compileSchema(
  {
    type: "object",
    additionalProperties: false,
    required: ["status", "items"],
    properties: {
      status: { enum: ["ok", "partial"] },
      items: { type: "array", maxItems: 3, items: { type: "integer", minimum: 0 } },
    },
  },
  "test",
);

describe("structured output validation", () => {
  it("accepts valid output", () => {
    expect(validateAgainst(schema, { status: "ok", items: [1, 2] })).toEqual({ ok: true, value: { status: "ok", items: [1, 2] } });
  });

  it("reports plain-language issues with paths for invalid output", () => {
    const r = validateAgainst(schema, { status: "done", items: [1, -1], extra: true });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.join("\n")).toMatch(/at \/status/);
      expect(r.issues.join("\n")).toMatch(/at \/items\/1/);
      expect(r.issues.join("\n")).toMatch(/extra/);
      expect(reaskMessage(r.issues)).toMatch(/did not match the required output schema/);
    }
  });
});

describe("invalid-output policy (bounded re-ask)", () => {
  it("re-asks twice by default, charging provider_attempt, then charges task_attempt", () => {
    let state = { schemaReasksUsed: 0, maxSchemaReasks: 2, providerAttempt: 0, maxProviderAttempts: 5 };
    const decisions: string[] = [];
    for (let i = 0; i < 5; i++) {
      const d = decideOnInvalidOutput(state);
      decisions.push(d.action);
      if (d.action !== "reask") {
        expect(d).toMatchObject({ chargeTo: "task_attempt", reason: "schema_reasks_exhausted" });
        break;
      }
      state = { ...state, ...d.next };
    }
    expect(decisions).toEqual(["reask", "reask", "fail_execution"]);
    expect(state.providerAttempt).toBe(2);
  });

  it("stops early when provider_attempt is exhausted", () => {
    const d = decideOnInvalidOutput({ schemaReasksUsed: 0, maxSchemaReasks: 2, providerAttempt: 5, maxProviderAttempts: 5 });
    expect(d).toEqual({ action: "fail_execution", chargeTo: "task_attempt", reason: "provider_attempts_exhausted" });
  });

  it("property: from any state, repeated invalid output ends in fail_execution within maxSchemaReasks + 1 steps", async () => {
    await fc.assert(
      fc.property(
        fc.nat(5),
        fc.nat(5),
        fc.nat(10),
        fc.nat(10),
        (used, maxR, pa, maxP) => {
          let s = { schemaReasksUsed: used, maxSchemaReasks: maxR, providerAttempt: pa, maxProviderAttempts: maxP };
          let steps = 0;
          let reasks = 0;
          for (;;) {
            const d = decideOnInvalidOutput(s);
            steps++;
            if (d.action === "fail_execution") break;
            reasks++;
            expect(d.next.providerAttempt).toBe(s.providerAttempt + 1); // each re-ask charges provider_attempt
            expect(d.next.providerAttempt).toBeLessThanOrEqual(maxP);
            s = { ...s, ...d.next };
            expect(steps).toBeLessThanOrEqual(maxR + 1);
          }
          expect(reasks).toBeLessThanOrEqual(Math.max(0, maxR - used));
        },
      ),
    );
  });

  it("rejects nonsense counters", () => {
    expect(() => decideOnInvalidOutput({ schemaReasksUsed: -1, maxSchemaReasks: 2, providerAttempt: 0, maxProviderAttempts: 1 })).toThrow(RangeError);
  });
});
