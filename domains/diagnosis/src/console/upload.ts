import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { BadRequest } from "../../../../src/console/body.ts";
import { humanAct } from "../../../../src/console/db.ts";
import { csrfField, html, table, type Safe } from "../../../../src/console/html.ts";
import type { DomainRoute, PageContext } from "../../../../src/console/pages.ts";
import { intakeDuplicates } from "../compute/duplicates.ts";
import { accounting, APPOINTMENTS, CUSTOMERS, invoices, items as itemLines, REVIEWS, SETTLEMENTS, TRANSACTIONS } from "../ingest/kinds.ts";
import {
  PRESETS, readAccountingExport, readAppointments, readBankStatement, readPaymentSettlements, readPdfInvoice, readPosExport, readReviews, readSpreadsheet, SIZE_CAP_BYTES, TABLE_KINDS,
  type Direction, type IngestResult, type ItemKind, type Preset, type TableKind, type Upload,
} from "../ingest/readers.ts";
import type { StoredRecord } from "../records.ts";
import { consentWarning, refusal } from "./consent.ts";
import type { SourceInput } from "../store.ts";
import { amount, duplicates, fields, items, notFound, outside, PROJECT, wellFormed, type Clients } from "./show.ts";

/**
 * Upload, preview, confirm. The file is read in memory and shown first;
 * nothing is stored until the operator confirms. What waits for a decision is
 * kept only in this process, under a random token that works for one operator,
 * one client and 15 minutes. The file's bytes are never written anywhere.
 */
export const PENDING_MS = 15 * 60_000;
export const MAX_PENDING = 10;
const PREVIEW_ROWS = 20;
const STORED_ERRORS = 500;

const ITEM_KINDS: readonly ItemKind[] = ["sale", "purchase", "wastage", "stock"];
const DIRECTIONS: readonly Direction[] = ["sale", "purchase"];
const DATE_ORDERS = ["dmy", "mdy"] as const;
type Choices = { preset?: Preset; as?: TableKind; itemKind?: ItemKind; direction?: Direction; dateOrder?: (typeof DATE_ORDERS)[number]; mapping?: string[] };
type Reader = { label: string; read: (u: Upload, o: Choices) => IngestResult; fields: (o: Choices) => readonly string[] };
const READERS: Record<string, Reader> = {
  read_bank_statement: { label: "Bank statement (CSV)", read: readBankStatement, fields: () => TRANSACTIONS.fields },
  read_payment_settlements: { label: "Payment settlements, Razorpay or UPI style (CSV, Excel)", read: readPaymentSettlements, fields: () => SETTLEMENTS.fields },
  read_pos_export: { label: "Restaurant till export (CSV, Excel)", read: readPosExport, fields: () => itemLines("sale").fields },
  read_appointments: { label: "Appointments or bookings (CSV, Excel)", read: readAppointments, fields: () => APPOINTMENTS.fields },
  read_reviews: { label: "Google reviews (CSV, Excel, JSON)", read: readReviews, fields: () => REVIEWS.fields },
  read_accounting_export: { label: "Accounting export (CSV, Excel): choose the software below", read: readAccountingExport, fields: (o) => (o.preset ? accounting(o.preset, o.direction ?? "sale").fields : []) },
  read_pdf_invoice: { label: "One invoice (PDF with text)", read: readPdfInvoice, fields: () => [] },
  read_spreadsheet: {
    label: "Any other table (CSV, Excel): choose what the rows are below", read: (u, o) => readSpreadsheet(u, { ...o, as: o.as! }),
    fields: (o) => (o.as === "transactions" ? TRANSACTIONS : o.as === "items" ? itemLines(o.itemKind ?? "sale") : o.as === "invoices" ? invoices(o.direction ?? "sale") : CUSTOMERS).fields,
  },
};
export const toolLabel = (tool: string): string => READERS[tool]?.label.split(/[:(]/)[0]!.trim() ?? tool;

type Pending = { operator: string; client: string; at: number; tool: string; choices: Choices; result: IngestResult; /** Kept only while the operator may still change the mapping. */ remap: { upload: Upload; headers: string[]; chosen: string[] } | null };

export class PendingUploads {
  private readonly map = new Map<string, Pending>();
  private readonly now: () => Date;
  constructor(now: () => Date) {
    this.now = now;
  }
  private prune(): void {
    for (const [k, v] of this.map) if (this.now().getTime() - v.at > PENDING_MS) this.map.delete(k);
  }
  /** The oldest makes room when there are too many. */
  add(p: Omit<Pending, "at">): string {
    this.prune();
    while (this.map.size >= MAX_PENDING) this.map.delete(this.map.keys().next().value!);
    const token = randomBytes(16).toString("hex");
    this.map.set(token, { ...p, at: this.now().getTime() });
    // Dropped on time even if nobody opens the page again.
    setTimeout(() => this.map.delete(token), PENDING_MS).unref();
    return token;
  }
  get(token: string, operator: string, client: string): Pending | null {
    this.prune();
    const p = this.map.get(token);
    return p && p.operator === operator && p.client === client ? p : null;
  }
  /** The client was erased: what waits for it here goes too. */
  forget(client: string): void {
    for (const [k, v] of this.map) if (v.client === client) this.map.delete(k);
  }
  delete(token: string): void {
    this.map.delete(token);
  }
}

const option = (value: string, label: string, chosen = false) => html`<option value="${value}"${chosen ? html` selected` : ""}>${label}</option>`;
const dateOrderSelect = (current?: string) => html`<label>Dates such as 03/04/2026 are <select name="dateOrder">${option("", "not stated (unclear dates are reported)")}${option("dmy", "day first", current === "dmy")}${option("mdy", "month first", current === "mdy")}</select></label>`;

function uploadForm(c: PageContext, client: string, notice?: Safe, status = 200): void {
  c.page(`Upload a file: ${client}`, html`${notice ?? ""}
    <p>The file is read here and shown to you first. Nothing is stored until you confirm. Account, card, ID and phone numbers are masked. At most ${SIZE_CAP_BYTES / 1024 / 1024} MB.</p>
    <form method="post" action="/diagnosis/upload/${client}" enctype="multipart/form-data">${csrfField(c.csrf)}
      <label>Kind of file <select name="tool">${Object.entries(READERS).map(([id, r]) => option(id, r.label))}</select></label>
      <label>Accounting software (accounting export only) <select name="preset">${option("", "choose")}${PRESETS.map((p) => option(p, p.replace("_", " ")))}</select></label>
      <label>Rows are (any other table only) <select name="as">${option("", "choose")}${TABLE_KINDS.map((k) => option(k, k))}</select></label>
      <label>Item lines are (if the file does not say) <select name="itemKind">${option("", "not stated")}${ITEM_KINDS.map((k) => option(k, k))}</select></label>
      <label>Invoices are (if the file does not say) <select name="direction">${option("", "not stated")}${DIRECTIONS.map((k) => option(k, k))}</select></label>
      ${dateOrderSelect()}
      <label>File <input type="file" name="file" required></label><button>Read and preview</button></form>
    <p><a href="/diagnosis?client=${client}">Back</a></p>`, status);
}

/** An empty choice is "not stated"; a value that was never offered is refused. */
function pick<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  if (!value) return undefined;
  if (!(allowed as readonly string[]).includes(value)) throw new BadRequest("unknown choice in the form");
  return value as T;
}

function preview(c: PageContext, token: string | null, p: Omit<Pending, "at">, notice?: Safe): void {
  const r = p.result;
  const can = token !== null && r.records.length > 0;
  const hidden = html`${csrfField(c.csrf)}<input type="hidden" name="client" value="${p.client}">`;
  const byType = new Map<string, number>();
  for (const x of r.records) byType.set(x.type, (byType.get(x.type) ?? 0) + 1);
  // Numbered here only for the comparison: these rows are not stored yet.
  const repeats = intakeDuplicates(r.records.map((x, i) => ({ ...x, id: i + 1 }) as StoredRecord), []);
  const known = READERS[p.tool]!.fields(p.choices);
  const form = token === null ? "" : p.remap
    ? html`<h2>Which column is which?</h2><p>The choices already made are suggestions from the column names. Check each one: nothing is used until you press a button.</p>
      <form method="post" action="/diagnosis/confirm/${token}">${hidden}
        ${table(["Column in the file", "Holds"], p.remap.headers.map((h, i) => [outside(h || "(no name)"), html`<select name="col_${i}">${option("ignore", "ignore")}${known.map((f) => option(f, f, p.remap!.chosen[i] === f))}</select>`]))}
        ${dateOrderSelect(p.choices.dateOrder)}
        <button name="action" value="preview">Preview with these columns</button> <button name="action" value="store">Store with these columns</button></form>`
    : can ? html`<form method="post" action="/diagnosis/confirm/${token}">${hidden}<button name="action" value="store">Store these ${r.records.length} records</button></form>` : "";
  c.page(`Preview: ${p.client}`, html`${notice ?? ""}
    <p><strong>Nothing is stored yet.</strong> ${toolLabel(p.tool)} · file ${outside(r.file.name)} · ${amount(r.file.bytes, "count")} bytes</p>
    <p>Rows read: ${amount(r.rowsRead, "count")} · records: ${amount(r.records.length, "count")}${byType.size ? ` (${[...byType].map(([k, n]) => `${n} ${k}`).join(", ")})` : ""} · problems: ${amount(r.errors.length, "count")}</p>
    ${r.truncated ? html`<p class="warn">The file is longer than the row limit: only the first rows were read.</p>` : ""}
    ${r.notes.length ? items(r.notes.map(outside)) : ""}
    ${token !== null ? html`<p>Read the preview before you store. A stored file cannot be changed, and the same file cannot be imported again. This preview is kept for 15 minutes.</p>` : html`<p class="warn">Nothing in this file can be used, so there is nothing to store.</p>`}
    ${form}
    ${r.errors.length ? html`<h2>Rows that cannot be used</h2><p>They are left out; the other rows are used.${r.errors.length > STORED_ERRORS ? ` The first ${STORED_ERRORS} are kept with the file.` : ""}</p>${table(["Row", "Column", "Problem"], r.errors.map((e) => [e.row === 0 ? "whole file" : e.row, e.column === null ? "-" : outside(e.column), outside(e.problem)]))}` : ""}
    ${repeats.certain.groups + repeats.possible.groups ? html`<h2>Entries that may be in this file more than once</h2><p>Only this file is compared here; a report compares all files. Storing keeps every row.</p>${duplicates(repeats)}` : ""}
    ${r.records.length ? html`<h2>First ${Math.min(PREVIEW_ROWS, r.records.length)} records</h2>${table(["Row", "Kind", "Record"], r.records.slice(0, PREVIEW_ROWS).map((x) => [x.source.row, x.type, fields(x.data)]))}` : ""}
    <p><a href="/diagnosis/upload/${p.client}">Upload another file instead</a></p>`);
}

const json = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (typeof x === "string" ? wellFormed(x) : x));

async function store(pool: Pool, client: string, operator: string, r: IngestResult): Promise<{ sourceId: number; duplicate: boolean; records: number; consentProblems: string[] }> {
  const source: SourceInput = { tool: r.tool, fileName: r.file.name, sha256: r.file.sha256, bytes: r.file.bytes, rowsRead: r.rowsRead, errors: r.errors.slice(0, STORED_ERRORS), truncated: r.truncated };
  const records = r.records.map((x) => ({ row: x.source.row, type: x.type, data: x.data }));
  return humanAct(pool, async (q) => (await q.query(`SELECT wf.diag_import_by_person($1, $2, $3::jsonb, $4::jsonb) AS r`, [client, operator, json(source), json(records)])).rows[0].r);
}

export function uploadRoutes(pool: Pool, clients: Clients, pending: PendingUploads): DomainRoute[] {
  return [
    {
      method: "GET", path: new RegExp(`^\\/diagnosis\\/upload\\/${PROJECT}$`), handler: async (c) => {
        const client = c.params[0]!;
        return (await clients()).includes(client) ? uploadForm(c, client, await consentWarning(pool, client)) : notFound(c, "client");
      },
    },
    {
      method: "POST", path: new RegExp(`^\\/diagnosis\\/upload\\/${PROJECT}$`), handler: async (c) => {
        // A little over the limit for the form itself; the reader checks the file's own size.
        const up = await c.multipart(SIZE_CAP_BYTES + 64 * 1024);
        if (!up) return;
        const client = c.params[0]!;
        if (!(await clients()).includes(client)) return notFound(c, "client");
        const tool = pick(up.fields.get("tool"), Object.keys(READERS));
        if (!tool || !up.file?.fileName) return uploadForm(c, client, html`<p class="warn">Choose a kind and a file.</p>`, 400);
        const preset = pick(up.fields.get("preset"), PRESETS), as = pick(up.fields.get("as"), TABLE_KINDS);
        const itemKind = pick(up.fields.get("itemKind"), ITEM_KINDS), direction = pick(up.fields.get("direction"), DIRECTIONS), dateOrder = pick(up.fields.get("dateOrder"), DATE_ORDERS);
        if (tool === "read_accounting_export" && !preset) return uploadForm(c, client, html`<p class="warn">Choose which accounting software the export is from.</p>`, 400);
        if (tool === "read_spreadsheet" && !as) return uploadForm(c, client, html`<p class="warn">Choose what the rows of the table are.</p>`, 400);
        const choices: Choices = { ...(preset ? { preset } : {}), ...(as ? { as } : {}), ...(itemKind ? { itemKind } : {}), ...(direction ? { direction } : {}), ...(dateOrder ? { dateOrder } : {}) };
        const upload: Upload = { fileName: up.file.fileName, data: up.file.data };
        const result = READERS[tool]!.read(upload, choices);
        const need = result.needsMapping;
        const p = { operator: c.operator, client, tool, choices, result, remap: need ? { upload, headers: need.headers, chosen: need.suggested } : null };
        return preview(c, need || result.records.length ? pending.add(p) : null, p);
      },
    },
    {
      method: "POST", path: /^\/diagnosis\/confirm\/([0-9a-f]{32})$/, handler: async (c) => {
        const f = await c.form();
        if (!f) return;
        const token = c.params[0]!, client = f.get("client")?.[0] ?? "", action = f.get("action")?.[0] ?? "store";
        const p = pending.get(token, c.operator, client);
        if (!p || !(await clients()).includes(client)) return c.page("Upload expired", html`<p class="warn">This upload has expired, or it is not yours or not this company's. Nothing was stored. Upload the file again.</p><p><a href="/diagnosis">Diagnosis</a></p>`, 410);
        if (action !== "store" && action !== "preview") throw new BadRequest("unknown choice in the form");
        if (p.remap) {
          const allowed = ["ignore", ...READERS[p.tool]!.fields(p.choices)];
          const mapping = p.remap.headers.map((_, i) => pick(f.get(`col_${i}`)?.[0], allowed) ?? "ignore");
          const dateOrder = pick(f.get("dateOrder")?.[0], DATE_ORDERS);
          const { dateOrder: _old, ...rest } = p.choices;
          p.choices = { ...rest, ...(dateOrder ? { dateOrder } : {}) };
          p.remap.chosen = mapping;
          p.result = READERS[p.tool]!.read(p.remap.upload, { ...p.choices, mapping });
        }
        if (!p.result.records.length) return preview(c, token, p, html`<p class="warn">Nothing was stored: no row can be read with these columns.</p>`);
        if (action === "preview") return preview(c, token, p);
        const { result } = p;
        const done = await store(pool, client, c.operator, result).catch((err: unknown) => refusal(err, ["WF136"]));
        // The preview is kept: once consent is recorded, the same button works.
        if ("refused" in done) {
          await c.audit("diagnosis_import_refused", client, { tool: result.tool, reason: "consent" });
          return c.page("Not stored", html`<p class="warn">Nothing was stored: ${done.refused}.</p><p><a href="/diagnosis/consent/${client}">Consent for ${client}</a></p>`, 409);
        }
        pending.delete(token);
        const details = { tool: result.tool, sha256: result.file.sha256, sourceId: done.sourceId, records: done.records, errors: result.errors.length, consentProblems: done.consentProblems.length };
        if (done.duplicate) {
          await c.audit("diagnosis_import_duplicate", client, details);
          return c.page("Already imported", html`<p class="warn">This file was already imported for ${client}. Nothing was changed and nothing was counted twice.</p><p><a href="/diagnosis?client=${client}">Back to ${client}</a></p>`);
        }
        await c.audit("diagnosis_import", client, details);
        c.redirect(`/diagnosis?client=${client}`);
      },
    },
  ];
}
