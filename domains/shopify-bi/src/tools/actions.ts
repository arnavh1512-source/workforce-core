import { createHash } from "node:crypto";
import { readStopped, StoppedError } from "../../../../src/core/stop.ts";
import { z } from "zod";
import type { TaskServices, ToolAdapter, ToolContext } from "../../../../src/tools/types.ts";
import * as F from "../compute/functions.ts";
import { mask, renderTemplate, safeFirstName, type TemplateId } from "../fakes/messaging.ts";
import { type BiHost, type ClientRuntime } from "../host.ts";
import { addDays, Day } from "../model.ts";
import { isUnavailable } from "../sources.ts";

/**
 * ACTION TOOLS (batch 4), ADR-0023.
 *  - DRAFT tools (draft_whatsapp_winback, draft_cart_nudge,
 *    draft_reorder_purchase_order) only write a proposal document of the
 *    task's own client. They contact nobody and change no store; they need no
 *    approval because they do nothing outside. Opt-in is checked in code.
 *  - SEND tools (send_whatsapp_report, send_email_report, send_approved_draft)
 *    are external_write with requiresApproval: the gateway runs them only
 *    under an APPROVED, unused approval of the exact action (tool + arguments,
 *    which pin the page, PDF or proposal version). Recipients come from the
 *    client's settings or the approved proposal, never from the model.
 *  - Send-once: the provider key is derived from the approval id, so a retry
 *    after a crash reuses it (WhatsApp deduplicates; email is looked up first).
 * No tool here can refund, cancel, change prices or edit products: the store
 * is reachable only through read-only sources.
 */

const Type = z.enum(["weekly", "monthly", "alert", "review"]);
const Period = z.string().regex(/^(\d{4}-W\d{2}|\d{4}-\d{2}|\d{4}-\d{2}-\d{2})$/);
const sha = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");

function docs(ctx: ToolContext): NonNullable<TaskServices["documents"]> {
  if (!ctx.services?.documents) throw new Error("document services are not available to this run");
  return ctx.services.documents;
}
function approvalOf(ctx: ToolContext): string {
  // The gateway sets this only for an approved, unused approval; without it, never act.
  if (!ctx.approval) throw new Error("no approval for this action; refusing to send");
  return ctx.approval.id;
}
function approvedTemplate(c: ClientRuntime, id: TemplateId): TemplateId {
  if (!c.settings.whatsappTemplates.includes(id)) throw new Error(`template ${id} is not approved for this client`);
  return id;
}
async function putNext(ctx: ToolContext, kind: string, key: string, content: unknown): Promise<number> {
  const head = (await docs(ctx).get(kind, key))?.version ?? 0;
  return (await docs(ctx).put(kind, key, head, content)).version;
}

export type Proposal = {
  action: "whatsapp_template";
  template: TemplateId;
  /** Template parameters shared by all recipients (per-recipient ones are filled at send time). */
  params: Record<string, string>;
  recipients: Array<{ customerId: string; checkoutId?: string }>;
  excluded: { noOptIn: number; noCustomer: number };
  contentHash: string;
};

export function actionTools(host: BiHost): ToolAdapter[] {
  const draftBase = {
    intent: "write" as const,
    sideEffects: "internal_write" as const,
    idempotency: "reconcilable" as const,
    outputTrust: "trusted" as const,
    interruptible: false,
    timeoutMs: 20_000,
    requiredPermissions: ["drafts:write"],
  };
  const reconcileProposal = (kind: string) => async (key: string, ctx: ToolContext) => {
    const d = await docs(ctx).get(kind, key);
    return d && d.sourceTask === ctx.identity.taskId ? { found: true as const, result: { kind, key, version: d.version } } : { found: false as const };
  };

  // ---- draft_whatsapp_winback ---------------------------------------------------------
  const winbackInput = z.strictObject({ asOf: Day, lapsedDays: z.number().int().min(30).max(365).optional(), offerId: z.string().regex(/^[a-z0-9_]{1,40}$/), maxRecipients: z.number().int().min(1).max(1000).optional() });
  const draftWinback: ToolAdapter<z.infer<typeof winbackInput>, unknown> = {
    ...draftBase,
    name: "draft_whatsapp_winback",
    description: "DRAFT ONLY: propose a WhatsApp win-back message (approved template winback_v1) to lapsed customers who opted in to WhatsApp. Writes a proposal; sends nothing. Sending is a separate step that a person must approve.",
    inputSchema: winbackInput,
    async execute(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      approvedTemplate(c, "winback_v1");
      const offer = c.settings.offers[input.offerId];
      if (!offer) throw new Error(`offer ${input.offerId} is not configured for this client`);
      if (!c.sources.shopify) throw new Error("data unavailable: shopify is not connected");
      const [orders, customers] = await Promise.all([c.sources.shopify.orders({ from: addDays(input.asOf, -364), to: input.asOf }), c.sources.shopify.customers()]);
      if (isUnavailable(orders) || isUnavailable(customers)) throw new Error("data unavailable: orders or customers did not answer");
      const seg = F.customerSegments({ asOf: input.asOf, lapsedDays: input.lapsedDays ?? 90 }, { orders }) as { lapsedCustomers: { recordIds: string[] } };
      const optIn = new Map(customers.map((x) => [x.id, x.optIn.whatsapp]));
      const lapsed = seg.lapsedCustomers.recordIds;
      const ok = lapsed.filter((id) => optIn.get(id) === true).slice(0, input.maxRecipients ?? 1000);
      const body = { action: "whatsapp_template" as const, template: "winback_v1" as const, params: { offer: offer.text, code: offer.code }, recipients: ok.map((customerId) => ({ customerId })), excluded: { noOptIn: lapsed.length - lapsed.filter((id) => optIn.get(id) === true).length, noCustomer: 0 } };
      const proposal: Proposal = { ...body, contentHash: sha(body) };
      const key = `winback/${input.asOf}`;
      const version = await putNext(ctx, "proposal", key, proposal);
      return { kind: "proposal", key, version, recipients: ok.length, excludedNoOptIn: proposal.excluded.noOptIn, sent: 0 };
    },
    reconcile: (input, ctx) => reconcileProposal("proposal")(`winback/${input.asOf}`, ctx),
  };

  // ---- draft_cart_nudge -------------------------------------------------------------------
  const nudgeInput = z.strictObject({ from: Day, to: Day }).refine((r) => r.from <= r.to, "from must not be after to");
  const draftNudge: ToolAdapter<z.infer<typeof nudgeInput>, unknown> = {
    ...draftBase,
    name: "draft_cart_nudge",
    description: "DRAFT ONLY: propose WhatsApp cart reminders (approved template cart_nudge_v1) for unrecovered abandoned checkouts whose customers opted in. Writes a proposal; sends nothing.",
    inputSchema: nudgeInput as unknown as z.ZodType<z.infer<typeof nudgeInput>>,
    async execute(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      approvedTemplate(c, "cart_nudge_v1");
      if (!c.sources.shopify) throw new Error("data unavailable: shopify is not connected");
      const [abandoned, customers] = await Promise.all([c.sources.shopify.abandonedCheckouts(input), c.sources.shopify.customers()]);
      if (isUnavailable(abandoned) || isUnavailable(customers)) throw new Error("data unavailable: checkouts or customers did not answer");
      const optIn = new Map(customers.map((x) => [x.id, x.optIn.whatsapp]));
      const open = abandoned.filter((a) => a.recoveredOrderId === null);
      const noCustomer = open.filter((a) => a.customerId === null).length;
      const withCustomer = open.filter((a) => a.customerId !== null);
      const ok = withCustomer.filter((a) => optIn.get(a.customerId!) === true);
      const body = { action: "whatsapp_template" as const, template: "cart_nudge_v1" as const, params: {}, recipients: ok.map((a) => ({ customerId: a.customerId!, checkoutId: a.id })), excluded: { noOptIn: withCustomer.length - ok.length, noCustomer } };
      const proposal: Proposal = { ...body, contentHash: sha(body) };
      const key = `cart_nudge/${input.from}_${input.to}`;
      const version = await putNext(ctx, "proposal", key, proposal);
      return { kind: "proposal", key, version, recipients: ok.length, excludedNoOptIn: body.excluded.noOptIn, excludedNoCustomer: noCustomer, sent: 0 };
    },
    reconcile: (input, ctx) => reconcileProposal("proposal")(`cart_nudge/${input.from}_${input.to}`, ctx),
  };

  // ---- draft_reorder_purchase_order ---------------------------------------------------
  const poInput = z.strictObject({ asOf: Day, leadTimeDays: z.number().int().min(1).max(120).optional(), targetCoverDays: z.number().int().min(7).max(180).optional() });
  const draftPo: ToolAdapter<z.infer<typeof poInput>, unknown> = {
    ...draftBase,
    name: "draft_reorder_purchase_order",
    description: "DRAFT ONLY: propose a purchase order for products at risk of stocking out: quantity = velocity x (lead time + target cover) - stock, rounded up, computed in code. Writes a proposal; nothing is sent to any supplier.",
    inputSchema: poInput,
    async execute(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      if (!c.sources.shopify) throw new Error("data unavailable: shopify is not connected");
      const lead = input.leadTimeDays ?? 14;
      const target = input.targetCoverDays ?? 30;
      const [orders, products] = await Promise.all([c.sources.shopify.orders({ from: addDays(input.asOf, -27), to: input.asOf }), c.sources.shopify.products()]);
      if (isUnavailable(orders) || isUnavailable(products)) throw new Error("data unavailable: orders or products did not answer");
      const risk = F.inventoryRisk({ asOf: input.asOf, leadTimeDays: lead }, { orders, products }) as { products: Array<{ productId: string; status: string; inventory: { value: number }; velocity: { value: number; recordIds: string[] } }> };
      const lines = risk.products
        .filter((p) => p.status === "stocked_out" || p.status === "stock_out_risk")
        .map((p) => ({
          productId: p.productId,
          currentStock: p.inventory.value,
          unitsPerDay: p.velocity.value,
          orderQuantity: Math.max(0, Math.ceil(p.velocity.value * (lead + target)) - Math.max(0, p.inventory.value)),
          recordIds: p.velocity.recordIds,
        }))
        .filter((l) => l.orderQuantity > 0);
      const body = { action: "purchase_order_draft" as const, method: `ceil(units per day x (${lead} lead days + ${target} cover days)) - stock`, lines };
      const key = `reorder/${input.asOf}`;
      const version = await putNext(ctx, "proposal", key, { ...body, contentHash: sha(body) });
      return { kind: "proposal", key, version, lines: lines.length, sent: 0, note: "draft only: there is no tool that sends purchase orders" };
    },
    reconcile: (input, ctx) => reconcileProposal("proposal")(`reorder/${input.asOf}`, ctx),
  };

  // ---- send tools ----------------------------------------------------------------------
  const sendBase = {
    intent: "communicate" as const,
    sideEffects: "external_write" as const,
    requiresApproval: true,
    outputTrust: "trusted" as const,
    interruptible: false,
    timeoutMs: 30_000,
  };

  const waReportInput = z.strictObject({ type: Type, period: Period, pageVersion: z.number().int().min(1), templateId: z.literal("report_ready_v1") });
  const pageLink = async (ctx: ToolContext, type: string, period: string, version: number) => {
    const page = await docs(ctx).get("page", `${type}/${period}`, version);
    if (!page) throw new Error(`no rendered page for ${type} ${period} version ${version}`);
    return `https://reports.example.invalid/share/${(page.content as { shareToken: string }).shareToken}`;
  };
  const sendWhatsappReport: ToolAdapter<z.infer<typeof waReportInput>, unknown> = {
    ...sendBase,
    name: "send_whatsapp_report",
    description: "Send the store owner (the number in the client's settings) an approved WhatsApp template linking a rendered report page. Needs a person's approval of this exact message; sent at most once per approval.",
    inputSchema: waReportInput,
    requiredPermissions: ["messages:send_whatsapp"],
    idempotency: "native",
    reviewRisk: "client_facing",
    // Batch 5.3: right before sending, the page must still exist and be the latest rendering.
    async recheck(input, ctx) {
      const latest = await docs(ctx).get("page", `${input.type}/${input.period}`);
      if (!latest) return { code: "stale_item", message: `The page for ${input.type} ${input.period} is gone.` };
      if (latest.version !== input.pageVersion) return { code: "stale_item", message: `Page version ${input.pageVersion} is no longer the latest (now ${latest.version}).` };
      return null;
    },
    async actionContent(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      const page = await docs(ctx).get("page", `${input.type}/${input.period}`, input.pageVersion);
      const body = renderTemplate(approvedTemplate(c, input.templateId), { type: input.type, period: input.period, link: await pageLink(ctx, input.type, input.period, input.pageVersion) });
      const to = c.settings.ownerWhatsapp;
      const reportVersion = (page?.content as { fromReportVersion?: number } | undefined)?.fromReportVersion ?? null;
      const meta = { client: c.clientId, template: input.templateId, reportType: input.type, period: input.period, pageVersion: input.pageVersion, reportVersion };
      return {
        content: { ...meta, channel: "whatsapp", to, body },
        view: { ...meta, channel: "whatsapp", recipient: mask(to), body },
        summary: `WhatsApp to the store owner ${mask(to)}: "${body}"`,
      };
    },
    async execute(input, ctx) {
      const approval = approvalOf(ctx);
      const c = host.forIdentity(ctx.identity);
      const body = renderTemplate(approvedTemplate(c, input.templateId), { type: input.type, period: input.period, link: await pageLink(ctx, input.type, input.period, input.pageVersion) });
      const r = await c.outbound.whatsapp.send({ key: `wa:${approval}`, to: c.settings.ownerWhatsapp, body });
      return { sent: 1, messageId: r.messageId, to: mask(c.settings.ownerWhatsapp) };
    },
  };

  const emailInput = z.strictObject({ type: Type, period: Period, pdfVersion: z.number().int().min(1) });
  const sendEmailReport: ToolAdapter<z.infer<typeof emailInput>, unknown> = {
    ...sendBase,
    name: "send_email_report",
    description: "Email the client's configured report recipients the stored PDF of a report. Needs a person's approval of this exact email; sent at most once per approval.",
    inputSchema: emailInput,
    requiredPermissions: ["messages:send_email"],
    // The provider does not deduplicate: the tool looks the approval's key up before sending.
    idempotency: "reconcilable",
    reviewRisk: "client_facing",
    // Batch 5.3: right before sending, the PDF must still exist and be the latest.
    async recheck(input, ctx) {
      const latest = await docs(ctx).get("pdf", `${input.type}/${input.period}`);
      if (!latest) return { code: "stale_item", message: `The PDF for ${input.type} ${input.period} is gone.` };
      if (latest.version !== input.pdfVersion) return { code: "stale_item", message: `PDF version ${input.pdfVersion} is no longer the latest (now ${latest.version}).` };
      return null;
    },
    async actionContent(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      const pdf = await docs(ctx).get("pdf", `${input.type}/${input.period}`, input.pdfVersion);
      const body = `Your ${input.type} report for ${input.period} is attached.`;
      const attachment = { name: `${input.type}-${input.period}.pdf`, bytes: (pdf?.content as { bytes?: number } | undefined)?.bytes ?? null, pdfVersion: input.pdfVersion, reportVersion: (pdf?.content as { fromReportVersion?: number } | undefined)?.fromReportVersion ?? null };
      const meta = { client: c.clientId, template: "email_report", reportType: input.type, period: input.period };
      return {
        content: { ...meta, channel: "email", to: c.settings.reportEmails, body, attachment },
        view: { ...meta, channel: "email", recipient: c.settings.reportEmails.join(", "), body, attachment },
        summary: `Email "${input.type} report ${input.period}" with the PDF (version ${input.pdfVersion}) to ${c.settings.reportEmails.join(", ")}: "${body}"`,
      };
    },
    async execute(input, ctx) {
      const approval = approvalOf(ctx);
      const c = host.forIdentity(ctx.identity);
      const key = `email:${approval}`;
      const already = await c.outbound.email.lookup(key);
      if (already) return { sent: 1, messageId: already.messageId, reconciled: true };
      const pdf = await docs(ctx).get("pdf", `${input.type}/${input.period}`, input.pdfVersion);
      if (!pdf) throw new Error(`no PDF for ${input.type} ${input.period} version ${input.pdfVersion}`);
      const r = await c.outbound.email.send({
        key, to: c.settings.reportEmails.join(","), body: `Your ${input.type} report for ${input.period} is attached.`,
        attachment: { name: `${input.type}-${input.period}.pdf`, bytes: (pdf.content as { bytes: number }).bytes },
      });
      return { sent: 1, messageId: r.messageId };
    },
    async reconcile(_input, ctx) {
      if (!ctx.approval) return { found: false };
      const r = await host.forIdentity(ctx.identity).outbound.email.lookup(`email:${ctx.approval.id}`);
      return r ? { found: true, result: { sent: 1, messageId: r.messageId, reconciled: true } } : { found: false };
    },
  };

  const draftSendInput = z.strictObject({ proposalKey: z.string().regex(/^(winback|cart_nudge)\/[0-9_-]{10,21}$/), version: z.number().int().min(1) });
  const loadProposal = async (ctx: ToolContext, i: z.infer<typeof draftSendInput>) => {
    const d = await docs(ctx).get("proposal", i.proposalKey, i.version);
    if (!d) throw new Error(`no proposal ${i.proposalKey} version ${i.version}`);
    return d.content as Proposal;
  };
  const sendApprovedDraft: ToolAdapter<z.infer<typeof draftSendInput>, unknown> = {
    ...sendBase,
    name: "send_approved_draft",
    description: "Send a drafted WhatsApp proposal (win-back or cart reminder) exactly as drafted. Needs a person's approval of this exact proposal version; opt-in is checked again at send time; each recipient gets it at most once.",
    inputSchema: draftSendInput,
    requiredPermissions: ["messages:send_whatsapp"],
    idempotency: "native",
    // Batch 5.5: a bulk send to customers needs two people (when gate risk_review enforces).
    reviewRisk: "bulk_or_money",
    // Batch 5.3: right before sending, the proposal must still be the latest version
    // and the customer source must answer (each recipient's opt-in is then checked one by one).
    async recheck(input, ctx) {
      const latest = (await docs(ctx).get("proposal", input.proposalKey))?.version;
      if (latest !== input.version) return { code: "stale_item", message: `Proposal ${input.proposalKey} version ${input.version} is not the latest (${latest ?? "gone"}).` };
      const c = host.forIdentity(ctx.identity);
      if (!c.sources.shopify) return { code: "source_unreachable", message: "The customer source is not connected, so opt-in cannot be re-checked." };
      const customers = await c.sources.shopify.customers();
      if (isUnavailable(customers)) return { code: "source_unreachable", message: `The customer source did not answer (${customers.reason}), so opt-in cannot be re-checked.` };
      return null;
    },
    // Review C1: only the latest version of a proposal can be sent. A person's
    // edit (for example removing a recipient) writes a new version, so a pinned
    // older version must never reach an approval request or a send.
    async checkPreconditions(input, ctx) {
      const latest = (await docs(ctx).get("proposal", input.proposalKey))?.version;
      if (latest !== undefined && latest !== input.version) {
        return { code: "stale_version", message: `Proposal ${input.proposalKey} version ${input.version} is not the latest; a person edited it (now version ${latest}). Send version ${latest} instead; nothing was sent and no approval was requested.` };
      }
      return null;
    },
    async actionContent(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      const p = await loadProposal(ctx, input);
      const latest = (await docs(ctx).get("proposal", input.proposalKey))?.version ?? input.version;
      const customers = c.sources.shopify ? await c.sources.shopify.customers() : { unavailable: true as const, reason: "not connected" };
      const byId = new Map(isUnavailable(customers) ? [] : customers.map((x) => [x.id, x]));
      const recipients = p.recipients.map((r) => {
        const cust = byId.get(r.customerId);
        const body = renderTemplate(p.template, { first_name: cust ? safeFirstName(cust.name) : "there", link: `${c.settings.storeUrl}/checkouts/${r.checkoutId ?? ""}`, ...p.params });
        return { customerId: r.customerId, phone: cust?.phone ?? null, body };
      });
      const meta = { client: c.clientId, template: p.template, proposalKey: input.proposalKey, proposalVersion: input.version, latestProposalVersion: latest };
      const sample = renderTemplate(p.template, { first_name: "<first name>", link: "<checkout link>", ...p.params });
      return {
        content: { ...meta, channel: "whatsapp", recipients },
        view: { ...meta, channel: "whatsapp", body: sample, recipientCount: recipients.length, recipients: recipients.map((r) => ({ customerId: r.customerId, recipient: r.phone ? mask(r.phone) : "no phone", body: r.body })) },
        summary: `WhatsApp template ${p.template} to ${recipients.length} opted-in customers (proposal ${input.proposalKey} v${input.version}${latest !== input.version ? `; latest is v${latest}` : ""}): "${sample}"`,
      };
    },
    async execute(input, ctx) {
      const approval = approvalOf(ctx);
      const c = host.forIdentity(ctx.identity);
      const p = await loadProposal(ctx, input);
      const latest = (await docs(ctx).get("proposal", input.proposalKey))?.version ?? input.version;
      if (latest !== input.version) throw new Error(`proposal ${input.proposalKey} version ${input.version} is not the latest (version ${latest}); nothing was sent`);
      approvedTemplate(c, p.template);
      if (!c.sources.shopify) throw new Error("data unavailable: shopify is not connected");
      const customers = await c.sources.shopify.customers();
      if (isUnavailable(customers)) throw new Error("data unavailable: customers did not answer");
      const byId = new Map(customers.map((x) => [x.id, x]));
      let sent = 0;
      let skipped = 0;
      for (const r of p.recipients) {
        const cust = byId.get(r.customerId);
        if (!cust || !cust.optIn.whatsapp) {
          skipped++; // opted out since the draft: never send
          continue;
        }
        const body = renderTemplate(p.template, { first_name: safeFirstName(cust.name), link: `${c.settings.storeUrl}/checkouts/${r.checkoutId ?? ""}`, ...p.params });
        // ADR-0051: between two recipients is a safe point. Sent ones carry a key, so a later run does not repeat them.
        if (await readStopped(ctx.services?.stopped)) throw new StoppedError();
        await c.outbound.whatsapp.send({ key: `wa:${approval}:${r.customerId}`, to: cust.phone, body });
        sent++;
      }
      return { sent, skippedOptedOut: skipped };
    },
  };

  return [draftWinback, draftNudge, draftPo, sendWhatsappReport, sendEmailReport, sendApprovedDraft] as ToolAdapter[];
}

export const DRAFT_TOOL_NAMES = ["draft_whatsapp_winback", "draft_cart_nudge", "draft_reorder_purchase_order"] as const;
export const SEND_TOOL_NAMES = ["send_whatsapp_report", "send_email_report", "send_approved_draft"] as const;
