import { indiaDay, indiaTime } from "../core/india.ts";

/**
 * The company's copy as folders and lists (ADR-0099): what each file in it is called, and the lists
 * as CSV that Excel opens. Pure: no database, no files. The words are for somebody who opens it in
 * ten years without this product.
 */
type Row = Record<string, unknown>;
export type Taken = {
  company: string;
  departments: Array<{ slug: string; name: string; on: boolean }>;
  files: Array<{ blob: string; name: string; kind: string; size: number; department: string | null; place: "files" | "bin" | "inbox" | "courier"; by: string | null; at: string }>;
  results: Array<{ id: string; department: string; title: string; at: string }>;
  howto: Array<{ department: string; body: string }>;
} & Record<"people" | "changes" | "fileChanges" | "asks" | "decisions" | "goals" | "regular" | "told" | "parcels" | "wanted" | "cases" | "worth" | "tools" | "spend" | "leads" | "dnc", Row[]>;

/** Safe on Windows, Mac and Linux, and never a path of its own. */
export function part(s: string, most = 100): string {
  const t = s.normalize("NFC").replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "_").replace(/[. ]+$/, "");
  const short = [...t].slice(0, most).join("").replace(/[. ]+$/, "");
  return !short ? "without a name" : /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(short) ? `_${short}` : short;
}
/** Two of the same name in one folder: "a.pdf", "a (2).pdf". Capital letters do not make a difference on Windows. */
export function namer(): (folder: string, name: string) => string {
  const seen = new Set<string>();
  return (folder, name) => {
    const ext = /(?<=.)\.[A-Za-z0-9]{1,5}$/.exec(name)?.[0] ?? "", base = part(ext ? name.slice(0, -ext.length) : name, 110);
    for (let i = 1; ; i++) {
      const path = `${folder}/${base}${i > 1 ? ` (${i})` : ""}${ext}`;
      if (!seen.has(path.toLowerCase())) { seen.add(path.toLowerCase()); return path; }
    }
  };
}

/** A cell that a spreadsheet would run as a formula gets an apostrophe, as in every other download. */
const cell = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "object" ? JSON.stringify(v) : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
/** With a mark at the start, so that Excel reads the letters of every language right. */
export const csv = (columns: readonly string[], rows: readonly (readonly unknown[])[]): Buffer =>
  Buffer.from(`\ufeff${[columns, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`, "utf8");

const time = (v: unknown) => (typeof v === "string" ? indiaTime(v) : "");
const day = (v: unknown) => (typeof v === "string" ? (/^\d{4}-\d\d-\d\d$/.test(v) ? v : indiaDay(v)) : "");
const rupees = (v: unknown) => (typeof v === "number" ? (v / 100).toFixed(2) : "");

export const PLACES: Record<Taken["files"][number]["place"], string> = { files: "Files", bin: "Bin (removed files)", inbox: "Not filed yet", courier: "Sent between departments" };

export type Plan = {
  /** What is ready now: lists and texts. */
  ready: Array<[path: string, data: Buffer]>;
  files: Array<{ path: string; blob: string; at: Date }>;
  results: Array<{ path: string; id: string; at: Date }>;
};

/** `says` puts an action of the history into words. */
export function planCopy(t: Taken, says: (action: string) => string, now: Date): Plan {
  const name = new Map(t.departments.map((d) => [d.slug, d.name])), dept = (s: unknown) => (typeof s === "string" ? name.get(s) ?? s : "");
  const called = namer();
  const files = t.files.map((f) => ({ path: called(`${PLACES[f.place]}/${part(dept(f.department) || "No department")}`, f.place === "courier" && !f.name.toLowerCase().endsWith(`.${f.kind}`) ? `${f.name}.${f.kind}` : f.name), blob: f.blob, at: new Date(f.at) }));
  const results = t.results.map((r) => ({ path: called(`Answers/${part(dept(r.department))}`, `${indiaDay(r.at)} ${part(r.title, 90)}.docx`), id: r.id, at: new Date(r.at) }));
  const where = new Map(files.map((f, i) => [t.files[i]!, f.path])), found = new Map(results.map((r) => [r.id, r.path]));
  const lists: Array<[string, string[], unknown[][]]> = [
    ["People", ["Name", "Email", "Company admin", "State", "Since", "Departments"], t.people.map((p) => [p.name, p.email, p.admin, p.status, day(p.since), String(p.departments ?? "").split(", ").filter(Boolean).map(dept).join(", ")])],
    ["Departments", ["Department", "In use"], t.departments.map((d) => [d.name, d.on])],
    ["Files", ["File in this copy", "Name", "Department", "Where it was", "Bytes", "Added by", "Added"], t.files.map((f) => [where.get(f), f.name, dept(f.department), PLACES[f.place], f.size, f.by, time(f.at)])],
    ["History of files", ["When", "Who", "File", "What", "Before", "After"], t.fileChanges.map((c) => [time(c.at), c.who, c.file, says(String(c.action)), c.before, c.after])],
    ["Answers", ["File in this copy", "Department", "Title", "Arrived"], t.results.map((r) => [found.get(r.id), dept(r.department), r.title, time(r.at)])],
    ["Decisions about answers", ["When", "Who", "Department", "Answer", "What", "Note"], t.decisions.map((c) => [time(c.at), c.who, dept(c.department), c.result, says(String(c.action)), c.note])],
    ["Requests", ["When", "Who", "Department", "What was asked", "State", "Practice"], t.asks.map((a) => [time(a.at), a.who, dept(a.department), a.question, a.state, a.practice])],
    ["Regular work", ["Department", "What", "Every", "Since", "Ended"], t.regular.map((s) => [dept(s.department), s.question, s.every, day(s.since), day(s.ended)])],
    ["Goals", ["When", "Who", "Goal", "Done by", "State", "Department", "Task", "Mark", "Note"], t.goals.map((g) => [time(g.at), g.who, g.goal, day(g.due), g.state, dept(g.department), g.task, g.mark, g.note])],
    ["What the agents were told", ["When", "Department", "Question", "Reply", "Who"], t.told.map((x) => [time(x.at), dept(x.department), x.question, x.reply, x.who])],
    ["Sent between departments", ["When", "Who", "From", "To", "Kind", "Title", "Note", "State", "Reason", "Answer"], t.parcels.map((p) => [time(p.at), p.who, dept(p.from), dept(p.to), p.kind, p.title, p.note, p.status, p.reason, p.answer])],
    ["Files asked for", ["When", "Who", "Department", "What", "State"], t.wanted.map((w) => [time(w.at), w.who, dept(w.department), w.what, w.state])],
    ["Find my money", ["Week", "Kind", "Case", "Rupees now", "Rupees at most", "Who", "Due", "Outcome", "On", "Note"], t.cases.map((c) => [day(c.week), c.kind, c.title, rupees(c.paise), rupees(c.peak), c.who, day(c.due), c.outcome, day(c.on), c.note])],
    ["What it was worth", ["When", "Who", "Answer", "Minutes", "Rupees", "How"], t.worth.map((w) => [time(w.at), w.who, w.result, w.minutes, rupees(w.paise), w.how])],
    ["Connected tools", ["Department", "Tool", "Since", "Disconnected"], t.tools.map((x) => [dept(x.department), x.tool, day(x.since), day(x.removed)])],
    ["AI money", ["Month", "Department", "Dollars"], t.spend.map((s) => [s.month, dept(s.department), (Number(s.micro) / 1_000_000).toFixed(4)])],
    ["Sales leads", ["When", "Business", "Category", "City", "Website", "State"], t.leads.map((l) => [day(l.at), l.name, l.category, l.city, l.site, l.status])],
    ["Do not contact", ["When", "Kind", "Value", "Reason"], t.dnc.map((x) => [day(x.at), x.kind, x.value, x.reason])],
    ["History of changes", ["When", "Who", "What", "About", "Department"], t.changes.map((c) => [time(c.at), c.who, says(String(c.action)), c.about, dept(c.department)])],
  ];
  const kept = lists.filter(([n, , rows]) => rows.length || n === "People");
  const readme = `${t.company}: a copy of your company's data
Made on ${indiaTime(now.toISOString())} (Indian time)

WHAT IS IN HERE
  Files/                      your files as you added them, by department (${t.files.filter((f) => f.place === "files").length})
  Bin (removed files)/        files somebody removed and nobody brought back (${t.files.filter((f) => f.place === "bin").length})
  Not filed yet/              files that were added and not put anywhere yet (${t.files.filter((f) => f.place === "inbox").length})
  Sent between departments/   copies the Courier carried, where the file itself is gone (${t.files.filter((f) => f.place === "courier").length})
  Answers/                    every answer the agents gave, as Word files (${t.results.length})
  How we work/                the way of working you approved, by department (${t.howto.length})
  Lists/                      everything else as lists that Excel opens (${kept.length})

GOOD TO KNOW
  - The lists open with a double click in Excel, LibreOffice or Google Sheets.
  - Times are Indian time.
  - In the answers, long account, card and ID numbers are masked, as they were on the site.
    Your own files are exactly as you added them.

WHAT IS NOT IN HERE
  - Passwords, passkeys and the keys of your AI account and connected tools. Nobody can
    read these out, not even we.
  - What each person wrote to us under Get help and Feedback: that is theirs.

KEEP THIS FILE SAFE. Everything of your company is in it, and it is not locked.
`;
  return {
    ready: [
      ["READ ME.txt", Buffer.from(readme.replaceAll("\n", "\r\n"), "utf8")],
      ...kept.map(([n, columns, rows]) => [`Lists/${n}.csv`, csv(columns, rows)] as [string, Buffer]),
      ...t.howto.map((h) => [`How we work/${part(dept(h.department))}.txt`, Buffer.from(h.body, "utf8")] as [string, Buffer]),
    ],
    files, results,
  };
}
