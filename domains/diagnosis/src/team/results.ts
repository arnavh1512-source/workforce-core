import { randomUUID } from "node:crypto";
import type { ComputeResult, Figure, Unit } from "../compute/result.ts";

/**
 * Results of one run (batch 4). Tools add results; agents cite them by id and
 * figure key; code stores them with the findings. calculate is the only
 * arithmetic an agent has: it works on cited figures, and every other
 * constant must be a named assumption with a reason.
 */
export type CalcInput = { name: string; resultId: string; key: string };
export type CalcAssumption = { name: string; value: number; reason: string };
export type CalcRequest = { label: string; expression: string; unit: Unit; inputs: CalcInput[]; assumptions: CalcAssumption[] };
export type StoredResult = ComputeResult & { calc?: CalcRequest };

const NAME = /^[a-z][a-z0-9_]{0,30}$/;
/** Fixed unit conversions that need no assumption. */
const FIXED = new Set([12, 100]);

/** + - * / and parentheses over names and numbers. Our own parser: nothing is evaluated as code. */
export function evaluate(expression: string, vars: ReadonlyMap<string, number>): { value: number; constants: number[]; used: Set<string> } {
  const tokens = expression.match(/\d+(?:\.\d+)?|[a-z][a-z0-9_]*|[-+*/()]|\S/g) ?? [];
  if (!tokens.length || tokens.length > 200) throw new Error("the expression is empty or too long");
  const constants: number[] = [];
  const used = new Set<string>();
  let i = 0;
  const factor = (): number => {
    const t = tokens[i++];
    if (t === "(") {
      const v = sum();
      if (tokens[i++] !== ")") throw new Error("missing )");
      return v;
    }
    if (t === "-") return -factor();
    if (t !== undefined && /^\d/.test(t)) {
      constants.push(Number(t));
      return Number(t);
    }
    if (t !== undefined && vars.has(t)) {
      used.add(t);
      return vars.get(t)!;
    }
    throw new Error(`unexpected "${t ?? "end"}"`);
  };
  const product = (): number => {
    let v = factor();
    while (tokens[i] === "*" || tokens[i] === "/") {
      const op = tokens[i++];
      const r = factor();
      if (op === "/" && r === 0) throw new Error("division by zero");
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (tokens[i] === "+" || tokens[i] === "-") v = tokens[i++] === "+" ? v + product() : v - product();
    return v;
  };
  const value = sum();
  if (i !== tokens.length) throw new Error(`unexpected "${tokens[i]}"`);
  if (!Number.isFinite(value)) throw new Error("the result is not a number");
  return { value, constants, used };
}

export class RunResults {
  private readonly map = new Map<string, StoredResult>();
  add(r: StoredResult): string {
    const id = randomUUID();
    this.map.set(id, structuredClone(r));
    return id;
  }
  get(id: string): StoredResult | undefined {
    const r = this.map.get(id);
    return r && structuredClone(r);
  }
  figure(id: string, key: string): Figure | undefined {
    return this.get(id)?.figures.find((f) => f.key === key);
  }
  entries(): Array<[string, StoredResult]> {
    return [...this.map].map(([k, v]) => [k, structuredClone(v)]);
  }

  /** Arithmetic on earlier figures. An unknown input makes the answer unknown, never 0. */
  calculate(q: CalcRequest): StoredResult {
    const vars = new Map<string, number>();
    const recordIds: number[] = [];
    const missing: string[] = [];
    for (const n of [...q.inputs, ...q.assumptions]) if (!NAME.test(n.name) || [...q.inputs, ...q.assumptions].filter((x) => x.name === n.name).length > 1) throw new Error(`bad or repeated name "${n.name}"`);
    for (const x of q.inputs) {
      const f = this.figure(x.resultId, x.key);
      if (!f) throw new Error(`no figure ${x.key} in result ${x.resultId}`);
      if (f.value === null) missing.push(`${f.label}: ${f.unknown ?? "unknown"}`);
      vars.set(x.name, f.value ?? 1);
      recordIds.push(...f.recordIds);
    }
    for (const a of q.assumptions) {
      if (!a.reason.trim()) throw new Error(`assumption "${a.name}" needs a reason`);
      vars.set(a.name, a.value);
    }
    let value: number | null = null;
    try {
      const e = evaluate(q.expression, vars);
      const loose = e.constants.filter((c) => !FIXED.has(c));
      if (loose.length) throw new Error(`the constant ${loose[0]} must be a named assumption with a reason`);
      if (!q.inputs.some((x) => e.used.has(x.name))) throw new Error("the expression uses no figure from a result");
      value = q.unit === "paise" || q.unit === "bp" || q.unit === "count" ? Math.sign(e.value) * Math.round(Math.abs(e.value)) : Math.round(e.value * 10) / 10;
    } catch (err) {
      if (!missing.length || !/division by zero/.test((err as Error).message)) throw err;
    }
    // No surer than the weakest figure that went in; the report's check holds the writer to the same rule.
    const inputs = q.inputs.map((x) => this.map.get(x.resultId)!.confidence);
    const weakest = inputs.find((c) => c.level === "low") ?? inputs.find((c) => c.level === "medium");
    const confidence: StoredResult["confidence"] = weakest?.level === "low" ? { level: "low", reason: `rests on a low-confidence figure: ${weakest.reason}`.slice(0, 300) }
      : q.assumptions.length ? { level: "medium", reason: "rests on stated assumptions" }
      : weakest ? { level: "medium", reason: `rests on a medium-confidence figure: ${weakest.reason}`.slice(0, 300) }
      : { level: "high", reason: "arithmetic on recorded figures" };
    return {
      tool: "calculate", params: { expression: q.expression, unit: q.unit },
      figures: [{ key: "value", label: q.label, value: missing.length ? null : value, unit: q.unit, recordIds: [...new Set(recordIds)].sort((a, b) => a - b), ...(missing.length ? { unknown: missing.join("; ") } : {}) }],
      confidence,
      assumptions: q.assumptions.map((a) => `${a.name} = ${a.value}: ${a.reason}`), skipped: [], notes: [], calc: structuredClone(q),
    };
  }
}
