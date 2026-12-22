import { ofType, RECORD_SCHEMAS, type StoredRecord } from "../records.ts";
import { bp, ids, type ComputeFn, type Confidence, type Figure } from "./result.ts";

export type NoshowRateParams = { from: string; to: string };

const LOW_SAMPLE = 10;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** A real calendar day (the schema only checks the shape, so 31 February passes it). */
function realDay(day: unknown): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** Why a record cannot be used, or null. Names the field, never its content. */
function problem(r: StoredRecord): string | null {
  const parsed = RECORD_SCHEMAS[r.type].safeParse(r.data);
  if (!parsed.success) return `invalid ${parsed.error.issues[0]?.path.join(".") || "record"}`;
  return "date" in r.data && !realDay(r.data.date) ? "date is not a real calendar day" : null;
}

const nameKey = (name: string): string => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
/** 0 is Monday. */
const weekday = (day: string): number => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

type Appointment = StoredRecord<"appointment">;

/** Share of appointments the customer did not turn up for. */
export const computeNoshowRate: ComputeFn<NoshowRateParams> = (records, { from, to }) => {
  const skipped: Array<{ recordId: number; why: string }> = [];
  const notes: string[] = [];
  const periodOk = realDay(from) && realDay(to) && from <= to;
  if (!periodOk) notes.push("The period is not valid, so nothing could be computed.");

  const all: Appointment[] = [];
  for (const r of periodOk ? ofType(records, "appointment") : []) {
    if (realDay(r.data?.date) && (r.data.date < from || r.data.date > to)) continue;
    const why = problem(r) ?? (nameKey(r.data.service) === "" ? "service name is blank" : null);
    if (why) skipped.push({ recordId: r.id, why });
    else all.push(r);
  }

  const none = all.length === 0 ? "no usable appointments in the period" : undefined;
  const withStatus = (list: Appointment[], ...statuses: Array<Appointment["data"]["status"]>) => list.filter((a) => statuses.includes(a.data.status));
  const idsOf = (list: Appointment[]): number[] => ids(list.map((a) => a.id));
  const count = (key: string, label: string, status: Appointment["data"]["status"]): Figure => {
    const list = withStatus(all, status);
    return { key, label, value: none ? null : list.length, unit: "count", recordIds: idsOf(list.length ? list : all), ...(none ? { unknown: none } : {}) };
  };
  const rate = (key: string, where: string, list: Appointment[]): Figure => {
    const base = withStatus(list, "attended", "no_show");
    const missed = withStatus(base, "no_show").length;
    const unknown = none ?? (base.length === 0 ? "no attended or missed appointments to compare" : undefined);
    const low = base.length < LOW_SAMPLE ? ", low sample" : "";
    return { key, label: `No-show rate${where} (${missed} of ${base.length}${low})`, value: unknown ? null : bp(missed, base.length), unit: "bp", recordIds: idsOf(base), ...(unknown ? { unknown } : {}) };
  };

  const figures: Figure[] = [
    rate("noshow_rate", "", all),
    count("attended", "Appointments attended", "attended"),
    count("no_show", "Appointments missed", "no_show"),
    count("cancelled", "Appointments cancelled (not in the rate)", "cancelled"),
    count("unknown_status", "Appointments with an unknown outcome (not in the rate)", "unknown"),
  ];
  WEEKDAYS.forEach((name, i) => {
    const list = all.filter((a) => weekday(a.data.date) === i);
    if (list.length) figures.push(rate(`weekday:${name.slice(0, 3).toLowerCase()}`, `, ${name}`, list));
  });
  for (let hour = 0; hour < 24; hour++) {
    const list = all.filter((a) => a.data.hour === hour);
    const hh = String(hour).padStart(2, "0");
    if (list.length) figures.push(rate(`hour:${hh}`, `, ${hh}:00`, list));
  }
  const noHour = all.filter((a) => a.data.hour === null);
  if (noHour.length) figures.push(rate("hour:unknown", ", hour not recorded", noHour));
  for (const service of [...new Set(all.map((a) => nameKey(a.data.service)))].sort()) figures.push(rate(`service:${service}`, `, ${service}`, all.filter((a) => nameKey(a.data.service) === service)));

  const n = withStatus(all, "attended", "no_show").length;
  const unclear = withStatus(all, "unknown").length;
  if (unclear) notes.push(`${unclear} appointment${unclear === 1 ? " has" : "s have"} an unknown outcome; the true rate could be higher or lower.`);
  if (figures.some((f) => f.label.includes("low sample)"))) notes.push(`Groups marked "low sample" have fewer than ${LOW_SAMPLE} appointments; do not read much into them.`);
  const basis = `${n} appointment${n === 1 ? "" : "s"} attended or missed`;
  const confidence: Confidence =
    n < 30 ? { level: "low", reason: `Only ${basis}; fewer than 30 is a thin sample.` }
    : unclear > n ? { level: "low", reason: `${basis}, but more than that have an unknown outcome.` }
    : n < 100 || unclear * 5 > n ? { level: "medium", reason: `${basis}, ${unclear} with an unknown outcome.` }
    : { level: "high", reason: `${basis}.` };
  const assumptions = ["The status in the file is right; cancelled appointments are not counted as no-shows, however late they were cancelled."];
  skipped.sort((a, b) => a.recordId - b.recordId);
  return { tool: "noshow-rate", params: { from, to }, figures, confidence, assumptions, skipped, notes };
};
