import { clean } from "../ingest/common.ts";
import { RECORD_SCHEMAS, type RecordData, type StoredRecord } from "../records.ts";
import { ids, type ComputeFn, type ComputeResult, type Figure, type Unit } from "./result.ts";

/**
 * Invoices and payments that may be on file more than once (ADR-0036). Pure
 * code, no model. It reports rows; it never removes or corrects one.
 *
 * certain   the same document number, the same named party, the same amount,
 *           dates at most nearDays apart, and nothing that explains it.
 * possible  the same money with something missing, different or explainable.
 *           It is a question for the owner, with the reason next to it.
 *
 * When in doubt it is possible. A number or name that was masked on ingest is
 * known by 4 characters only, so it can never make a certain duplicate.
 */
export type DuplicateKind = "sale_invoice" | "purchase_invoice" | "payment_out" | "payment_in";
export type DuplicateGroup = {
  kind: DuplicateKind; number: string | null; party: string | null;
  /** One copy, as a positive amount in paise. */
  amount: number;
  /** Every copy but the first. */
  atStake: number;
  copies: Array<{ date: string; rows: Array<{ file: string; row: number }> }>;
  recordIds: number[]; extraIds: number[];
  /** Why it is not certain. Empty for a certain one. */
  why: string[];
};
export type Duplicates = {
  certain: DuplicateGroup[]; possible: DuplicateGroup[];
  /** Rows that could be compared: with number and party (certain), or in any way (possible). */
  comparable: { certain: number[]; possible: number[] };
  /** Series left alone because they repeat at regular intervals. */
  recurring: number;
  skipped: ComputeResult["skipped"]; notes: string[]; invalid: string | null;
};
export type DuplicateParams = { nearDays?: number };

/** Below a week, so a weekly bill is never "near" the one before it. */
const NEAR_DAYS = 5, MAX_NEAR_DAYS = 6;
/** How long after the copies a reversal of the same amount may correct them. */
const REVERSAL_DAYS = 30;
const LISTED = 20, INTAKE_LISTED = 50, CHANGES_LISTED = 40, COPIES_LISTED = 10;
const KIND: Record<DuplicateKind, string> = { sale_invoice: "sale invoice", purchase_invoice: "purchase invoice", payment_out: "payment out", payment_in: "payment in" };

type Row = StoredRecord<"invoice"> | StoredRecord<"transaction">;
/** One document or payment: usually one row; for an invoice written on several lines, all of them. */
type Doc = {
  rows: Row[]; kind: DuplicateKind; date: string; day: number; amount: number;
  number: string | null; exact: string | null; numberMasked: boolean;
  party: string | null; strict: string | null; loose: string | null; partyMasked: boolean;
  /** For a payment with no party column: what the narration says, without numbers. */
  said: string | null; text: string; balance: number | null; file: string;
  doubts: string[];
  /** Set when a second equal row of the same file may be another line of this invoice. */
  maybeLine: boolean;
};

const dayNo = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const isDay = (d: string) => Number.isFinite(dayNo(d)) && new Date(dayNo(d) * 86_400_000).toISOString().slice(0, 10) === d;
const isMasked = (s: string | null) => s !== null && /X{4}/.test(s);
function group<T>(xs: readonly T[], key: (x: T) => string | null): T[][] {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    if (k === null) continue;
    const g = m.get(k);
    if (g) g.push(x);
    else m.set(k, [x]);
  }
  return [...m.values()];
}
const k = (...parts: Array<string | number | null>) => JSON.stringify(parts);

// ---- names and numbers -----------------------------------------------------------
/** Names that stand for "whoever paid": they do not tell two people apart. */
const NOBODY = /^(?:cash|cash (?:sales?|customer|account|party)|walk ?in(?: customer)?|counter(?: sales?)?|customer|customers|misc|miscellaneous|various|sundry|others?|unknown|na)$/;
function partyOf(raw: string | null): Pick<Doc, "party" | "strict" | "loose" | "partyMasked"> {
  const party = raw === null ? null : clean(raw) || null;
  const strict = (party ?? "").normalize("NFKC").toLowerCase().replace(/^\s*(?:m\/s\b\.?|messrs\b\.?)/, " ").replace(/&/g, " and ").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()
    .replace(/\bprivate\b/g, "pvt").replace(/\blimited\b/g, "ltd");
  if (!strict || NOBODY.test(strict)) return { party, strict: null, loose: null, partyMasked: false };
  const loose = strict.replace(/(?: (?:pvt|ltd|llp|opc|inc|co|company|and co))+$/, "").replace(/ /g, "");
  return { party, strict, loose, partyMasked: isMasked(party) };
}
const exactNumber = (s: string) => s.normalize("NFKC").toUpperCase().replace(/\s+/g, "");
/** The number without punctuation or leading zeros: INV-007, INV/7 and inv 7. */
const looseNumber = (s: string) => (s.match(/\p{L}+|\p{N}+/gu) ?? []).map((x) => x.replace(/^0+(?=\p{N})/u, "")).join("");

/**
 * The payment's own reference in a narration. A bill number is not one: two
 * payments towards one bill quote the same bill. Gateway ids keep their case.
 */
function paymentRef(text: string): string | null {
  const found = [
    ...[...text.matchAll(/\b(?:pay|rfnd|txn|trf|utr)_[A-Za-z0-9]{6,}\b/g)].map((m) => m[0]),
    ...[...text.matchAll(/\b(utr|rrn|cheque|chq|transaction id|txn id|payment id)\b\s*(?:no\b|number\b)?[\s.:#-]*([A-Za-z0-9/-]*\d[A-Za-z0-9/-]{3,})/gi)]
      .map((m) => `${m[1]!.toLowerCase().replace("chq", "cheque").replace(/^txn/, "transaction")} ${m[2]!.toUpperCase()}`),
  ];
  return found.length ? [...new Set(found)].sort().join(" + ") : null;
}
const FILLER = new Set("upi neft imps rtgs ach nach payment paid pay to from by transfer trf tfr ref no utr rrn cheque chq online mob mobile netbanking banking bank txn transaction id the of for dr cr ac acct account refund reversal reversed rev".split(" "));
/** Who or what a narration names. Numbers and UPI handles go; an account it names stays, so two accounts stay two. */
function saidIn(text: string): string | null {
  const account = /\b(?:a\/?c|acct|account)\b[^0-9A-Za-z]*(?:no\b[^0-9A-Za-z]*)?(X{4,}\w{1,4})/i.exec(text)?.[1];
  const words = (text.replace(/\S*@\S*/g, " ").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((w) => !/\p{N}/u.test(w) && !/x{4}/.test(w) && [...w].length > 1 && !FILLER.has(w));
  return words.length ? [...words, ...(account ? [account] : [])].join(" ") : null;
}

const REVERSAL = /\b(?:refund(?:ed)?|revers(?:al|ed)|rev|credit note|debit note|chargeback|return(?:ed)?|cancell?ed|bounced?)\b|\brfnd_/i;
const NOTE_NUMBER = /^(?:cn|crn|cdn|dn)(?!\p{L})/iu;
const INSTALMENT = /\b(?:emi|instal+ments?|part[ -]?pay(?:ment)?s?|partial|tranche|advance|\d{1,2} of \d{1,2})\b/i;
const PAY_TO_STAFF = /\b(?:salar(?:y|ies)|wages?|payroll|stipends?)\b/i;
/** What is left of a salary narration without these is a name. */
const STAFF_WORDS = /^(?:salar(?:y|ies)|wages?|payroll|stipends?|staff|employees?|monthly|month|advance|bonus|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;
const IS_REVERSAL = "it is a refund or reversal, a credit note or a negative amount";
const IS_PART = "it is described as an instalment, an advance or a part payment";

// ---- rows into documents -----------------------------------------------------------
function usable(records: readonly StoredRecord[], skipped: Duplicates["skipped"]): Row[] {
  const sorted = records.filter((r) => r.type === "invoice" || r.type === "transaction").map((r) => ({ r: r as Row, tie: JSON.stringify(r) })).sort((a, b) => a.r.id - b.r.id || (a.tie < b.tie ? -1 : 1));
  const seen = new Set<number>(), out: Row[] = [];
  for (const { r } of sorted) {
    const p = RECORD_SCHEMAS[r.type].safeParse(r.data);
    const why = !p.success ? `Impossible or missing value in: ${[...new Set(p.error.issues.map((i) => String(i.path[0] ?? "fields")))].sort().join(", ")}`
      : !isDay(r.data.date) ? "The date is not a real calendar day" : seen.has(r.id) ? "Another record has the same id" : null;
    if (why) skipped.push({ recordId: r.id, why });
    else {
      seen.add(r.id);
      out.push(r);
    }
  }
  return out;
}

function invoiceDoc(rows: Array<StoredRecord<"invoice">>, maybeLine = false): Doc {
  const d: RecordData["invoice"] = rows[0]!.data;
  const amount = rows.reduce((s, r) => s + r.data.total, 0), number = clean(d.number) || null;
  const doubts = amount < 0 || REVERSAL.test(d.number) || NOTE_NUMBER.test(d.number.trim()) ? [IS_REVERSAL] : [];
  if (rows.length === 1 && d.tax !== null && d.tax === d.total) doubts.push("the amount is all tax, so these may be the tax lines of one invoice");
  return {
    rows, kind: d.direction === "sale" ? "sale_invoice" : "purchase_invoice", date: d.date, day: dayNo(d.date), amount,
    number, exact: number && exactNumber(number), numberMasked: isMasked(number), ...partyOf(d.party), said: null, text: "", balance: null, file: rows[0]!.source.file, doubts, maybeLine,
  };
}

/** One invoice can take several rows (value, CGST, SGST; one per tax rate or item): those rows are one document. */
function invoiceDocs(rows: Array<StoredRecord<"invoice">>): Doc[] {
  const out: Doc[] = [];
  for (const file of group(rows, (r) => r.source.file)) {
    const place = new Map([...file].sort((a, b) => a.source.row - b.source.row || a.id - b.id).map((r, i) => [r.id, i]));
    const docs = group(file, (r) => k(r.data.direction, exactNumber(clean(r.data.number)), partyOf(r.data.party).strict, r.data.date));
    const repeated = docs.filter((d) => d.length > 1).length;
    // Half the invoices or more on two rows: that is how this file is laid out.
    const layout = repeated >= 2 && repeated * 2 >= docs.length;
    for (const d of docs) {
      const blocks: Array<typeof d> = [];
      for (const r of [...d].sort((a, b) => place.get(a.id)! - place.get(b.id)!)) {
        const last = blocks.at(-1);
        if (last && place.get(r.id)! === place.get(last.at(-1)!.id)! + 1) last.push(r);
        else blocks.push([r]);
      }
      const lines = (b: typeof d) => b.map((r) => k(r.data.total, r.data.tax)).sort().join();
      const repeats = blocks.every((b) => lines(b) === lines(blocks[0]!));
      // Blocks that differ are the lines of one invoice, spread over the file.
      if (repeats) out.push(...blocks.map((b) => invoiceDoc(b, layout)));
      else out.push(invoiceDoc(d));
    }
  }
  // Equal rows side by side: if the whole block is on file elsewhere, compare it whole. If not, row by row, in doubt.
  const whole = new Map<string, number>();
  const key = (d: Doc) => k(d.kind, d.exact, d.strict, d.amount);
  for (const d of out) whole.set(key(d), (whole.get(key(d)) ?? 0) + 1);
  return out.flatMap((d) => {
    const rs = d.rows as Array<StoredRecord<"invoice">>;
    const equal = rs.length > 1 && rs.every((r) => r.data.total === rs[0]!.data.total && r.data.tax === rs[0]!.data.tax);
    return equal && whole.get(key(d)) === 1 ? rs.map((r) => invoiceDoc([r], true)) : [d];
  });
}

function paymentDoc(r: StoredRecord<"transaction">): Doc {
  const d = r.data, text = clean(d.description), number = paymentRef(text), words = `${text} ${d.category ?? ""}`;
  return {
    rows: [r], kind: d.amount < 0 ? "payment_out" : "payment_in", date: d.date, day: dayNo(d.date), amount: d.amount,
    number, exact: number, numberMasked: isMasked(number), ...partyOf(d.counterparty), said: saidIn(text), text: text.toLowerCase(), balance: d.balance, file: r.source.file,
    doubts: [...(REVERSAL.test(words) ? [IS_REVERSAL] : []), ...(INSTALMENT.test(words) ? [IS_PART] : [])], maybeLine: false,
  };
}

// ---- dates -------------------------------------------------------------------------
/** True for a series such as daily, weekly, monthly or quarterly, also with up to two turns in a row missing. */
function isRegular(docs: readonly Doc[]): boolean {
  const days = [...new Set(docs.map((d) => d.day))].sort((a, b) => a - b);
  const gaps = days.slice(1).map((d, i) => d - days[i]!);
  if (gaps.length < 2) return false;
  const usual = [...gaps].sort((a, b) => a - b)[gaps.length >> 1]!;
  const [need, slack] = usual >= 7 ? [2, 3] : [3, 1];
  return gaps.length >= need && gaps.every((g) => { const n = Math.max(1, Math.round(g / usual)); return n <= 3 && Math.abs(g - n * usual) <= slack * n; });
}
/** Runs in which every date is at most `within` days after the first. */
function near(docs: readonly Doc[], within: number): Doc[][] {
  const out: Doc[][] = [];
  for (const d of docs) {
    const last = out.at(-1);
    if (last && d.day - last[0]!.day <= within) last.push(d);
    else out.push([d]);
  }
  return out.filter((g) => g.length > 1);
}

// ---- the search --------------------------------------------------------------------
export function findDuplicates(records: readonly StoredRecord[], params: DuplicateParams = {}): Duplicates {
  const nearDays = params.nearDays ?? NEAR_DAYS;
  const found: Duplicates = { certain: [], possible: [], comparable: { certain: [], possible: [] }, recurring: 0, skipped: [], notes: [], invalid: null };
  if (!Number.isInteger(nearDays) || nearDays < 0 || nearDays > MAX_NEAR_DAYS) return { ...found, invalid: `nearDays must be a whole number from 0 to ${MAX_NEAR_DAYS}` };
  const rows = usable(records, found.skipped);
  if (!rows.length) return { ...found, invalid: "No invoices or payments on file" };
  const every = [...invoiceDocs(rows.filter((r) => r.type === "invoice")), ...rows.filter((r) => r.type === "transaction").map(paymentDoc)];
  let docs = every.filter((d) => d.amount !== 0).sort((a, b) => a.day - b.day || a.rows[0]!.id - b.rows[0]!.id);

  // A salary row that names nobody cannot say whether it is one person twice or two people.
  const staff = docs.filter((d) => d.kind === "payment_out" && !d.loose && (d.said ?? "").split(" ").every((w) => !w || STAFF_WORDS.test(w)) && PAY_TO_STAFF.test(`${d.text} ${(d.rows[0] as StoredRecord<"transaction">).data.category ?? ""}`));
  const unnamed = new Set(staff);
  const who = (d: Doc) => d.loose ?? (d.kind === "payment_out" && d.said && !unnamed.has(d) ? `said ${d.said}` : null);
  const canBeCertain = (d: Doc) => d.exact !== null && !d.numberMasked && d.strict !== null && !d.partyMasked;
  const idsOf = (ds: readonly Doc[]) => ids(ds.flatMap((d) => d.rows.map((r) => r.id)));
  found.comparable = { certain: idsOf(docs.filter(canBeCertain)), possible: idsOf(docs.filter((d) => d.exact !== null || who(d) !== null || d.balance !== null)) };

  // The same amount the other way: a credit note, or money that came back.
  const sideOf = (d: Doc) => (d.kind.startsWith("payment") ? "payment" : d.kind);
  const back = new Map(group(docs, (d) => { const w = d.loose ?? d.said; return w === null ? null : k(sideOf(d), w, d.amount); }).map((g) => [k(sideOf(g[0]!), g[0]!.loose ?? g[0]!.said, g[0]!.amount), g]));
  const isReversed = (g: readonly Doc[]) => [...new Set(g.map((d) => k(sideOf(d), d.loose ?? d.said, -d.amount)))].some((key) => (back.get(key) ?? []).some((x) => x.day >= g[0]!.day && x.day <= g.at(-1)!.day + REVERSAL_DAYS));

  const doubtsOf = (g: readonly Doc[]): string[] => {
    const fromOneFile = group(g.filter((d) => d.maybeLine), (d) => d.file).some((x) => x.length > 1);
    return [...new Set([...g.flatMap((d) => d.doubts), ...(fromOneFile ? ["the rows are in one file and may be lines of one invoice"] : []), ...(isReversed(g) ? ["the same amount the other way is on file, so it may already be corrected"] : [])])];
  };
  /** Why a group is only possible: everything that is missing, different or explains it. */
  const whyNot = (g: readonly Doc[], extra: string[]): string[] => {
    const why = [...extra], numbers = new Set(g.map((d) => d.exact)), apart = g.at(-1)!.day - g[0]!.day;
    const word = g[0]!.kind.startsWith("payment") ? "document number or payment reference" : "document number";
    if (numbers.has(null)) why.push(numbers.size === 1 ? `there is no ${word}` : `one of them has no ${word}`);
    else if (numbers.size > 1) why.push(new Set(g.map((d) => looseNumber(d.exact!))).size === 1 ? "the numbers differ only in punctuation or zeros" : "the numbers are different");
    if (g.some((d) => d.numberMasked)) why.push("the number is masked: only its last characters are known");
    if (g.some((d) => d.partyMasked)) why.push("the party is masked: only its last characters are known");
    if (g.some((d) => d.strict === null)) why.push("the party is not given, or only as cash");
    else if (new Set(g.map((d) => d.strict)).size > 1) why.push("the party is written differently");
    if (g.every((d) => d.loose === null && d.said !== null) && new Set(g.map((d) => d.text)).size > 1) why.push("the narrations are alike, not the same");
    if (apart > nearDays) why.push(`they are ${apart} days apart`);
    return [...why, ...doubtsOf(g)];
  };
  const extras = new Set<Doc>();
  const report = (to: DuplicateGroup[], g: readonly Doc[], why: string[]): void => {
    const [first, ...rest] = g as [Doc, ...Doc[]];
    rest.forEach((d) => extras.add(d));
    to.push({
      kind: first.kind, number: first.number, party: first.party, amount: Math.abs(first.amount), atStake: rest.reduce((s, d) => s + Math.abs(d.amount), 0),
      copies: g.map((d) => ({ date: d.date, rows: d.rows.map((r) => ({ file: clean(r.source.file), row: r.source.row })) })),
      recordIds: idsOf(g), extraIds: idsOf(rest), why,
    });
  };
  /** A copy already reported is not compared again: its money counts once. */
  const next = () => { docs = docs.filter((d) => !extras.has(d)); };
  /** In a regular series only two on one day stand out. */
  const series = new Set<Doc>();
  const runs = (g: readonly Doc[], otherwise: (g: readonly Doc[]) => Doc[][]): Array<{ g: Doc[]; series: boolean }> => {
    if (g.length < 2) return [];
    if (!isRegular(g)) return otherwise(g).map((x) => ({ g: x, series: false }));
    series.add(g[0]!);
    return near(g, 0).map((x) => ({ g: x, series: true }));
  };

  // 1. Certain.
  for (const g of group(docs.filter(canBeCertain), (d) => k(d.kind, d.exact, d.strict, d.amount)))
    if (!isRegular(g)) for (const x of near(g, nearDays)) if (!doubtsOf(x).length) report(found.certain, x, []);
  next();
  // 2. The same number and amount, and no two different parties.
  for (const g of group(docs.filter((d) => d.exact !== null), (d) => k(d.kind, d.exact, d.amount))) {
    const named = group(g, (d) => d.loose), nameless = g.filter((d) => d.loose === null);
    for (const part of named.length < 2 ? [g] : [...named, nameless])
      for (const x of runs(part, (y) => [[...y]])) report(found.possible, x.g, whyNot(x.g, x.series ? ["the same number is used again and again"] : []));
  }
  next();
  // 3. The same bank line: narration, day, amount and running balance.
  for (const g of group(docs, (d) => (d.balance === null ? null : k(d.date, d.amount, d.balance, d.text, d.strict)))) if (g.length > 1) report(found.possible, g, ["the narration and the running balance are the same: the line may have been exported twice", ...whyNot(g, [])]);
  next();
  // 4. The same party and amount a few days apart.
  for (const g of group(docs, (d) => { const w = who(d); return w === null ? null : k(d.kind, w, d.amount); }))
    for (const x of runs(g, (y) => near(y, nearDays))) report(found.possible, x.g, whyNot(x.g, []));

  found.recurring = series.size;
  const order = (a: DuplicateGroup, b: DuplicateGroup) => b.atStake - a.atStake || a.recordIds[0]! - b.recordIds[0]! || a.extraIds[0]! - b.extraIds[0]!;
  found.certain.sort(order);
  found.possible.sort(order);
  const blind = docs.filter((d) => d.exact === null && who(d) === null && d.balance === null && !unnamed.has(d)).length, zero = every.length - every.filter((d) => d.amount !== 0).length;
  if (found.recurring) found.notes.push(`${found.recurring} series of equal amounts at regular intervals (such as rent or a subscription) left alone.`);
  if (staff.length) found.notes.push(`${staff.length} salary or wage rows name no person, so equal amounts were not compared by name.`);
  if (blind) found.notes.push(`${blind} rows have no number, party or balance to compare.`);
  if (zero) found.notes.push(`${zero} entries of zero were not compared.`);
  return found;
}

// ---- the two results ---------------------------------------------------------------
const ASSUMPTIONS = [
  "Nothing was removed or corrected. All figures still count every row.",
  "The first copy is taken as the real one only to work out the amount at stake.",
  "A duplicate here is the same entry on file more than once. It does not say that money was paid twice.",
];
const TIERS = {
  certain: {
    name: "certain", title: "Certain duplicates", tool: "computeDuplicateRecords", missing: "No row has both a document number and a named party, so no duplicate can be certain",
    confidence: { level: "high", reason: "The document number, the named party and the amount are the same" }, assumption: "Certain means the same document number, named party and amount, close in date, with no sign of an instalment, a reversal, a regular series or invoice lines.",
  },
  possible: {
    name: "possible", title: "Possible duplicates (not certain)", tool: "computePossibleDuplicates", missing: "No row has a number, a party or a balance to compare",
    confidence: { level: "low", reason: "A possible duplicate is a question for the owner, not a fact" }, assumption: "Possible means the same amount, with a number, party or date that is missing, different or explainable. Two real purchases can look like this.",
  },
} as const;
const describe = (g: DuplicateGroup) => `${KIND[g.kind]} ${g.number ? `${g.number.slice(0, 40)} ` : ""}${g.party ? `${g.party.slice(0, 60)} ` : ""}${g.copies[0]!.date}, on file ${g.copies.length} times`;

function result(tier: keyof typeof TIERS, records: readonly StoredRecord[], params: DuplicateParams): ComputeResult {
  const t = TIERS[tier], d = findDuplicates(records, params), groups = d[tier], compared = d.comparable[tier];
  const unknown = d.invalid ?? (compared.length ? null : t.missing);
  const put = (key: string, label: string, value: number, unit: Unit, recordIds: number[]): Figure => (unknown ? { key, label, value: null, unit, recordIds: [], unknown } : { key, label, value, unit, recordIds });
  const rows = groups.length ? ids(groups.flatMap((g) => g.recordIds)) : compared;
  return {
    tool: t.tool, params: { nearDays: params.nearDays ?? NEAR_DAYS },
    figures: [
      put(`${t.name}_groups`, `${t.title}: entries on file more than once`, groups.length, "count", rows),
      put(`${t.name}_at_stake`, `${t.title}: amount of the extra copies`, groups.reduce((s, g) => s + g.atStake, 0), "paise", rows),
      ...groups.slice(0, LISTED).map((g) => put(`${t.name}:${g.recordIds[0]!}:at_stake`, `${tier === "possible" ? "Possible duplicate" : "Certain duplicate"}: ${describe(g)}`, g.atStake, "paise", g.recordIds)),
    ],
    confidence: unknown ? { level: "low", reason: unknown } : t.confidence,
    assumptions: [t.assumption, ...ASSUMPTIONS], skipped: d.skipped,
    notes: [...(groups.length > LISTED ? [`${groups.length - LISTED} more, smaller ones are in the totals but not listed one by one.`] : []), ...d.notes],
  };
}
export const computeDuplicateRecords: ComputeFn<DuplicateParams> = (records, params) => result("certain", records, params);
export const computePossibleDuplicates: ComputeFn<DuplicateParams> = (records, params) => result("possible", records, params);

// ---- what would change -------------------------------------------------------------
export type Change = { tool: string; key: string; label: string; unit: Unit; now: number | null; /** Null: it could no longer be worked out. */ without: number | null };
export type PlannedCompute = { tool: string; params: object; compute: (records: readonly StoredRecord[], params: never) => ComputeResult };

/** Every figure that would differ if the extra rows were not there. Worked out by running the same code again; no record is touched. */
export function figuresWithout(records: readonly StoredRecord[], extraIds: readonly number[], plan: readonly PlannedCompute[]): Change[] {
  const gone = new Set(extraIds);
  if (!gone.size) return [];
  const rest = records.filter((r) => !gone.has(r.id));
  const out: Change[] = [];
  const kindOf = (r: StoredRecord): DuplicateKind | null => (r.type === "invoice" ? (r.data.direction === "sale" ? "sale_invoice" : "purchase_invoice") : r.type === "transaction" ? (r.data.amount < 0 ? "payment_out" : "payment_in") : null);
  const total = (rs: readonly StoredRecord[], kind: DuplicateKind) => rs.filter((r) => kindOf(r) === kind).reduce((s, r) => s + (r.type === "invoice" ? r.data.total : r.type === "transaction" ? Math.abs(r.data.amount) : 0), 0);
  for (const kind of Object.keys(KIND) as DuplicateKind[]) {
    const [now, without] = [total(records, kind), total(rest, kind)];
    if (now !== without) out.push({ tool: "records", key: `total:${kind}`, label: `Total of ${KIND[kind].replace(/^(\w+ invoice|payment)/, "$1s")} on file`, unit: "paise", now, without });
  }
  for (const p of plan) {
    const after = new Map(p.compute(rest, p.params as never).figures.map((f) => [f.key, f.value]));
    for (const f of p.compute(records, p.params as never).figures) {
      const without = after.get(f.key) ?? null;
      if (without !== f.value) out.push({ tool: p.tool, key: f.key, label: f.label, unit: f.unit, now: f.value, without });
    }
  }
  return out;
}

/** A group as it is kept with the report: the first copies, and how many there are in all. */
export type ListedGroup = Omit<DuplicateGroup, "recordIds" | "extraIds"> & { onFile: number };
export type DuplicateSummary = { groups: number; atStake: number | null; /** Why it could not be worked out. */ unknown?: string; list: ListedGroup[]; changes: Change[]; moreChanges: number };
export type IntakeDuplicates = { certain: DuplicateSummary; possible: DuplicateSummary; notes: string[] };
/** What the owner is told about duplicates by code, whatever the agents write. */
export function intakeDuplicates(records: readonly StoredRecord[], plan: readonly PlannedCompute[]): IntakeDuplicates {
  const d = findDuplicates(records);
  const one = (tier: keyof typeof TIERS): DuplicateSummary => {
    const unknown = d.invalid ?? (d.comparable[tier].length ? null : TIERS[tier].missing), groups = d[tier];
    const changes = figuresWithout(records, groups.flatMap((g) => g.extraIds), plan);
    return { groups: groups.length, atStake: unknown ? null : groups.reduce((s, g) => s + g.atStake, 0), ...(unknown ? { unknown } : {}), list: groups.slice(0, INTAKE_LISTED).map(({ recordIds: _r, extraIds: _e, ...g }) => ({ ...g, onFile: g.copies.length, copies: g.copies.slice(0, COPIES_LISTED) })), changes: changes.slice(0, CHANGES_LISTED), moreChanges: Math.max(0, changes.length - CHANGES_LISTED) };
  };
  return { certain: one("certain"), possible: one("possible"), notes: d.notes };
}
