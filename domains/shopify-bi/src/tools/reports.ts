import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { TaskServices, ToolAdapter, ToolContext } from "../../../../src/tools/types.ts";
import { count, percent, type Metric } from "../compute/metric.ts";
import { renderHtml, renderPdf, reportLines } from "../report/render.ts";
import { Report, reportKey } from "../report/schema.ts";

/**
 * REPORT AND STORAGE TOOLS (batch 3). sideEffects internal_write: they write
 * versioned documents of the task's own client (project) through fenced
 * database functions; the client is never an input (ADR-0024). Writes name
 * the version they expect, and a timed-out write is reconciled by checking
 * for a version with the same content written by this task.
 */

const Type = z.enum(["weekly", "monthly", "alert", "review"]);
const Period = z.string().regex(/^(\d{4}-W\d{2}|\d{4}-\d{2}|\d{4}-\d{2}-\d{2})$/);

function docs(ctx: ToolContext): NonNullable<TaskServices["documents"]> {
  if (!ctx.services?.documents) throw new Error("document services are not available to this run");
  return ctx.services.documents;
}

const sha = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");

/**
 * Put the next version of a document; returns its version. If the latest
 * version already has the same content hash, nothing is written and that
 * version is returned, so a task rerun (for example after an approval)
 * converges on the same versions instead of creating new ones.
 */
async function putNext(ctx: ToolContext, kind: string, key: string, content: { contentHash: string } & Record<string, unknown>): Promise<number> {
  const d = docs(ctx);
  const latest = await d.get(kind, key);
  if (latest && (latest.content as { contentHash?: string }).contentHash === content.contentHash) return latest.version;
  return (await d.put(kind, key, latest?.version ?? 0, content)).version;
}

/** For reconcilable writes: did this task already write a version with exactly this content? */
async function alreadyWritten(ctx: ToolContext, kind: string, key: string, contentHash: string): Promise<{ found: true; result: unknown } | { found: false }> {
  const latest = await docs(ctx).get(kind, key);
  if (latest && latest.sourceTask === ctx.identity.taskId && (latest.content as { contentHash?: string })?.contentHash === contentHash) {
    return { found: true, result: { kind, key, version: latest.version } };
  }
  return { found: false };
}

const base = {
  intent: "write" as const,
  sideEffects: "internal_write" as const,
  idempotency: "reconcilable" as const,
  outputTrust: "trusted" as const,
  interruptible: false,
  timeoutMs: 15_000,
};

export function reportTools(): ToolAdapter[] {
  // ---- report_store -------------------------------------------------------
  const storeInput = z.strictObject({ type: Type, period: Period, fromArtifact: z.strictObject({ name: z.string().max(128), version: z.number().int().min(1) }) });
  const reportStore: ToolAdapter<z.infer<typeof storeInput>, { kind: string; key: string; version: number }> = {
    ...base,
    name: "report_store",
    description:
      "Archive a verified report for this client and period. Copies the named artifact version verbatim (no report text is taken from you), validates it, and stores the next version under type/period.",
    inputSchema: storeInput,
    requiredPermissions: ["reports:write"],
    async execute(input, ctx) {
      const art = await ctx.services!.artifacts!.read(input.fromArtifact.name, input.fromArtifact.version);
      const raw = typeof art.content === "string" ? JSON.parse(art.content) : art.content;
      const report = Report.parse(raw);
      if (report.type !== input.type || report.period !== input.period) throw new Error(`the artifact holds a ${report.type} report for ${report.period}, not ${input.type} ${input.period}`);
      const contentHash = sha(report);
      const key = reportKey(report);
      // Batch 6: the report stores the exact prompt, template and client-note versions its draft used.
      const versionsUsed = (await ctx.services?.runVersions?.())?.draft ?? {};
      const version = await putNext(ctx, "report", key, { report, contentHash, source: { artifact: art.name, version: art.version }, versionsUsed });
      return { kind: "report", key, version };
    },
    async reconcile(input, ctx) {
      const art = await ctx.services!.artifacts!.read(input.fromArtifact.name, input.fromArtifact.version);
      const report = Report.parse(typeof art.content === "string" ? JSON.parse(art.content) : art.content);
      return alreadyWritten(ctx, "report", reportKey(report), sha(report));
    },
  };

  // ---- report_compare -----------------------------------------------------
  const compareInput = z.strictObject({ type: Type, periodA: Period, periodB: Period });
  const reportCompare: ToolAdapter<z.infer<typeof compareInput>, unknown> = {
    name: "report_compare",
    description: "Compare two stored reports of this client (for example month over month): for every metric both quote, the two values and the change, computed in code.",
    intent: "compute",
    inputSchema: compareInput,
    requiredPermissions: ["reports:read"],
    sideEffects: "none",
    idempotency: "not_applicable",
    outputTrust: "trusted",
    resultTrust: (o) => ((o as { trust?: string }).trust === "untrusted" ? "untrusted" : "trusted"),
    interruptible: true,
    timeoutMs: 15_000,
    async execute(input, ctx) {
      const [a, b] = await Promise.all([docs(ctx).get("report", `${input.type}/${input.periodA}`), docs(ctx).get("report", `${input.type}/${input.periodB}`)]);
      const missing = [!a && input.periodA, !b && input.periodB].filter(Boolean);
      if (missing.length) return { status: "data_unavailable", reason: `no stored ${input.type} report for ${missing.join(" and ")}` };
      const ra = Report.parse((a!.content as { report: unknown }).report);
      const rb = Report.parse((b!.content as { report: unknown }).report);
      const keyOf = (c: Report["claims"][number]) => `${c.computation}:${c.path}`;
      const bm = new Map(rb.claims.map((c) => [keyOf(c), c]));
      const rows: Array<{ computation: string; path: string; a: { display: string; value: number | null }; b: { display: string; value: number | null }; change: Metric }> = [];
      for (const ca of ra.claims) {
        const cb = bm.get(keyOf(ca));
        if (!cb || ca.unit !== cb.unit) continue;
        const ids = [`report:${input.type}/${input.periodA}@${a!.version}#${ca.id}`, `report:${input.type}/${input.periodB}@${b!.version}#${cb.id}`];
        const change =
          ca.value === null || cb.value === null
            ? { value: null, unit: "percent" as const, display: "data unavailable", recordIds: ids, method: "relative change", unavailable: "a value is unavailable" }
            : ca.unit === "percent"
              ? { value: Math.round((cb.value - ca.value) * 100) / 100, unit: "percent" as const, display: `${(Math.round((cb.value - ca.value) * 100) / 100).toFixed(2)} points`, recordIds: ids, method: "B - A in percentage points" }
              : percent(cb.value - ca.value, ca.value, ids, "(B - A) / A");
        rows.push({ computation: ca.computation, path: ca.path, a: { display: ca.display, value: ca.value }, b: { display: cb.display, value: cb.value }, change });
      }
      return {
        status: "ok",
        trust: a!.trust === "untrusted" || b!.trust === "untrusted" ? "untrusted" : "trusted",
        a: { period: input.periodA, version: a!.version },
        b: { period: input.periodB, version: b!.version },
        compared: count(rows.length, rows.map((r) => `${r.computation}:${r.path}`), "metrics quoted in both reports with the same unit"),
        rows,
      };
    },
  };

  // ---- report_render_page / report_render_pdf ---------------------------------
  const renderInput = z.strictObject({ type: Type, period: Period, version: z.number().int().min(1).optional() });
  const loadReport = async (ctx: ToolContext, i: z.infer<typeof renderInput>) => {
    const d = await docs(ctx).get("report", `${i.type}/${i.period}`, i.version);
    if (!d) throw new Error(`no stored ${i.type} report for ${i.period}${i.version ? ` version ${i.version}` : ""}`);
    return { doc: d, report: Report.parse((d.content as { report: unknown }).report) };
  };
  const renderPage: ToolAdapter<z.infer<typeof renderInput>, unknown> = {
    ...base,
    name: "report_render_page",
    description: "Render a stored report as a standalone, escaped HTML page and store it as a shareable version with a share token. (No hosting is built: the token identifies the page for a future share service.)",
    inputSchema: renderInput,
    requiredPermissions: ["reports:write"],
    async execute(input, ctx) {
      const { doc, report } = await loadReport(ctx, input);
      const html = renderHtml(report, { client: ctx.identity.projectId, version: doc.version });
      const contentHash = sha(html);
      const key = `${input.type}/${input.period}`;
      const version = await putNext(ctx, "page", key, { html, contentHash, shareToken: randomBytes(16).toString("hex"), fromReportVersion: doc.version });
      return { kind: "page", key, version, bytes: Buffer.byteLength(html) };
    },
    async reconcile(input, ctx) {
      const { doc, report } = await loadReport(ctx, input);
      return alreadyWritten(ctx, "page", `${input.type}/${input.period}`, sha(renderHtml(report, { client: ctx.identity.projectId, version: doc.version })));
    },
  };
  const renderPdfTool: ToolAdapter<z.infer<typeof renderInput>, unknown> = {
    ...base,
    name: "report_render_pdf",
    description: "Render a stored report as a PDF and store it for this client and period.",
    inputSchema: renderInput,
    requiredPermissions: ["reports:write"],
    async execute(input, ctx) {
      const { doc, report } = await loadReport(ctx, input);
      const pdf = renderPdf(reportLines(report));
      const contentHash = createHash("sha256").update(pdf).digest("hex");
      const key = `${input.type}/${input.period}`;
      const version = await putNext(ctx, "pdf", key, { base64: pdf.toString("base64"), bytes: pdf.length, contentHash, fromReportVersion: doc.version });
      return { kind: "pdf", key, version, bytes: pdf.length };
    },
    async reconcile(input, ctx) {
      const { report } = await loadReport(ctx, input);
      return alreadyWritten(ctx, "pdf", `${input.type}/${input.period}`, createHash("sha256").update(renderPdf(reportLines(report))).digest("hex"));
    },
  };

  // ---- cost_tracker -------------------------------------------------------------
  const periodInput = z.strictObject({ type: Type, period: Period });
  /** USD strings with up to 8 decimals -> integer units of 1e-8, so sums are exact. */
  const units = (usd: string) => {
    const [i, f = ""] = usd.split(".");
    return Number(i) * 1e8 + Number((f + "00000000").slice(0, 8)) * (usd.startsWith("-") ? -1 : 1);
  };
  const usd = (u: number) => `$${(u / 1e8).toFixed(8)}`;
  const costTracker: ToolAdapter<z.infer<typeof periodInput>, unknown> = {
    ...base,
    name: "cost_tracker",
    description: "Record what producing this client's report cost: model spend and outside-call (tool) spend for this objective, summed in code, with the records behind each total.",
    inputSchema: periodInput,
    requiredPermissions: ["costs:read", "reports:write"],
    async execute(input, ctx) {
      const s = await ctx.services!.costs!.objectiveSpend();
      const model = s.usage.reduce((t, u) => t + units(u.costUsd), 0);
      const tools = s.toolCosts.reduce((t, c) => t + units(c.costUsd), 0);
      const agentUnits = new Map<string, number>();
      for (const u of s.usage) agentUnits.set(u.agent, (agentUnits.get(u.agent) ?? 0) + units(u.costUsd));
      const byAgent = Object.fromEntries([...agentUnits].sort(([a], [b]) => a.localeCompare(b)).map(([a, v]) => [a, usd(v)]));
      const summary = {
        objectiveId: s.objectiveId,
        modelSpend: { value: model / 1e8, display: usd(model), recordIds: s.usage.map((u) => `usage_${u.id}`), method: "sum of usage records of this objective" },
        toolSpend: { value: tools / 1e8, display: usd(tools), recordIds: s.toolCosts.map((c) => `toolcost_${c.id}`), method: "sum of recorded outside-call costs of this objective" },
        total: { value: (model + tools) / 1e8, display: usd(model + tools), recordIds: [...s.usage.map((u) => `usage_${u.id}`), ...s.toolCosts.map((c) => `toolcost_${c.id}`)], method: "model spend + tool spend" },
        byAgent,
      };
      const key = `${input.type}/${input.period}`;
      const version = await putNext(ctx, "cost", key, { ...summary, contentHash: sha(summary) });
      return { kind: "cost", key, version, ...summary };
    },
    async reconcile(input, ctx) {
      const latest = await docs(ctx).get("cost", `${input.type}/${input.period}`);
      return latest && latest.sourceTask === ctx.identity.taskId ? { found: true, result: { kind: "cost", key: latest.key, version: latest.version } } : { found: false };
    },
  };

  // ---- quality_log ----------------------------------------------------------------
  const qualityLog: ToolAdapter<z.infer<typeof periodInput>, unknown> = {
    ...base,
    name: "quality_log",
    description: "Record the verifier and check rejections for this client's report (this objective): counts by gate and decision, and each rejection's reasons.",
    inputSchema: periodInput,
    requiredPermissions: ["quality:read", "reports:write"],
    // Reasons can quote what a model wrote: treat the result as untrusted.
    outputTrust: "untrusted",
    async execute(input, ctx) {
      const vs = await ctx.services!.verdicts!.objective();
      const rejected = vs.filter((v) => v.decision !== "pass" && v.decision !== "accepted_with_caveats");
      const byGate: Record<string, Record<string, number>> = {};
      for (const v of vs) {
        const g = (byGate[`${v.gate ?? "unknown"}${v.enforced ? "" : " (observe)"}`] ??= {});
        g[v.decision ?? "unknown"] = (g[v.decision ?? "unknown"] ?? 0) + 1;
      }
      const log = {
        verdicts: count(vs.length, vs.map((v) => `verdict_${v.id}`), "verdicts on this objective's tasks"),
        rejections: count(rejected.length, rejected.map((v) => `verdict_${v.id}`), "verdicts other than pass or accepted with caveats"),
        byGate,
        entries: rejected.map((v) => ({ verdictId: v.id, taskId: v.taskId, outputVersion: v.outputVersion, gate: v.gate, enforced: v.enforced, decision: v.decision, failedCriteria: v.failedCriteria, reasons: v.reasons })),
      };
      const key = `${input.type}/${input.period}`;
      const version = await putNext(ctx, "quality", key, { ...log, contentHash: sha(log) });
      return { kind: "quality", key, version, ...log };
    },
    async reconcile(input, ctx) {
      const latest = await docs(ctx).get("quality", `${input.type}/${input.period}`);
      return latest && latest.sourceTask === ctx.identity.taskId ? { found: true, result: { kind: "quality", key: latest.key, version: latest.version } } : { found: false };
    },
  };

  return [reportStore, reportCompare, renderPage, renderPdfTool, costTracker, qualityLog] as ToolAdapter[];
}

export const REPORT_TOOL_NAMES = ["report_store", "report_compare", "report_render_page", "report_render_pdf", "cost_tracker", "quality_log"] as const;
