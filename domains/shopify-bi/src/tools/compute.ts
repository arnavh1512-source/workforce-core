import type { z } from "zod";
import type { ToolAdapter } from "../../../../src/tools/types.ts";
import { COMPUTATION_NAMES, COMPUTATIONS, runComputation, type ComputationName } from "../compute/registry.ts";
import { withCostRecording, type BiHost } from "../host.ts";
import type { ClientSources } from "../sources.ts";

/**
 * COMPUTE TOOLS (batch 2). sideEffects none, outputTrust TRUSTED: they fetch
 * records host-side, compute in code, and return only numbers, ids, dates,
 * pincodes and courier slugs, never outside free text. That claim is checked
 * on every call: any untrusted string from the client's records found in the
 * output fails the call (fail closed), so a trusted tool cannot become a
 * channel for injected text (ADR-0023).
 */

/** Every outside free-text value in the client's records that a model must not see through a trusted tool. */
export async function untrustedStrings(s: ClientSources): Promise<Set<string>> {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string" && v.trim().length >= 6) out.add(v);
  };
  const wide = { from: "1970-01-01", to: "2999-12-31" };
  const grab = async <T>(fn: (() => Promise<T[] | { unavailable: true }>) | undefined, f: (x: T) => unknown[]) => {
    if (!fn) return;
    const r = await fn();
    if (Array.isArray(r)) for (const x of r) for (const v of f(x)) Array.isArray(v) ? v.forEach(add) : add(v);
  };
  await grab(s.shopify && (() => s.shopify!.orders(wide)), (o) => [o.note, o.tags]);
  await grab(s.shopify && (() => s.shopify!.products()), (p) => [p.title]);
  await grab(s.shopify && (() => s.shopify!.customers()), (c) => [c.name, c.email, c.phone]);
  await grab(s.shopify && (() => s.shopify!.abandonedCheckouts(wide)), (a) => [a.note]);
  await grab(s.courier && (() => s.courier!.shipments(wide)), (x) => [x.rtoReason, x.remarks]);
  await grab(s.metaAds && (() => s.metaAds!.rows(wide)), (x) => [x.campaignName]);
  await grab(s.googleAds && (() => s.googleAds!.rows(wide)), (x) => [x.campaignName]);
  await grab(s.analytics && (() => s.analytics!.traffic(wide)), (x) => [x.source]);
  return out;
}

export class UntrustedTextLeak extends Error {
  constructor(tool: string) {
    super(`${tool} would have returned outside free text from the client's records; the result was withheld`);
    this.name = "UntrustedTextLeak";
  }
}

export function assertNoUntrustedText(tool: string, output: unknown, untrusted: Set<string>): void {
  const text = JSON.stringify(output);
  for (const u of untrusted) if (text.includes(JSON.stringify(u).slice(1, -1))) throw new UntrustedTextLeak(tool);
}

export function computeTools(host: BiHost, opts: { guard?: boolean } = {}): ToolAdapter[] {
  return COMPUTATION_NAMES.map((name: ComputationName): ToolAdapter => {
    const c = COMPUTATIONS[name];
    return {
      name,
      description: `${c.description} Every number comes with its method and the ids of the records behind it; quote numbers only as their "display" text.`,
      intent: "compute",
      inputSchema: c.input as unknown as z.ZodType<unknown>,
      requiredPermissions: ["bi:compute"],
      sideEffects: "none",
      idempotency: "not_applicable",
      outputTrust: "trusted",
      interruptible: true,
      timeoutMs: 30_000,
      async execute(input, ctx) {
        const client = host.forIdentity(ctx.identity);
        const result = await withCostRecording(client, ctx, name, () => runComputation(name, input, client.sources));
        if (opts.guard !== false) assertNoUntrustedText(name, result, await untrustedStrings(client.sources));
        return { computation: name, params: input, result };
      },
    };
  });
}
