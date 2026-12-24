/** A table as a CSV file that a spreadsheet opens without running anything in it. */
export type Cell = string | number | null | undefined;

const cell = (v: Cell): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  // A name that starts like a formula is text; a plain negative number stays a number.
  const s = /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csv = (columns: readonly string[], rows: ReadonlyArray<readonly Cell[]>): Buffer => Buffer.from([columns, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n");

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
/** The day in India, as 2026-12-24. Empty for nothing or for what is no date. */
export function day(at: string | number | Date | null | undefined): string {
  if (at === null || at === undefined || at === "") return "";
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : DAY.format(d);
}
/** 12345 paise -> "123.45", exactly, for whatever the currency's smallest unit is. */
export function fromSmallest(amount: number, currency: string): string {
  let digits = 2;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch { /* an unknown currency code: two digits, as almost all have */ }
  const s = String(Math.abs(Math.trunc(amount))).padStart(digits + 1, "0");
  return `${amount < 0 ? "-" : ""}${digits ? `${s.slice(0, -digits)}.${s.slice(-digits)}` : s}`;
}
