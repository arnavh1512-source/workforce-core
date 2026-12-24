import { z } from "zod";
import { csv, day, type Cell } from "./csv.ts";
import { ToolError, type Reading, type Tool, type ToolData } from "./types.ts";

/** Reads staff, attendance and leave from Keka. After sign-in only GET, never a change. */
const COMPANY = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DAYS = 90, SIZE = 200, MAX_PAGES = 500, BUSY_TRIES = 6;
/** What the pages could hold if each were as asked; a server can send more on one page. */
const MAX_ROWS = SIZE * MAX_PAGES;

const text = z.string().nullish();
const code = z.union([z.string(), z.number()]).nullish();
const punch = z.union([z.string(), z.object({ timestamp: text })]).nullish();
// Only these fields are kept: phone, email, birth date, address, place and salary are dropped here.
const Employee = z.object({ employeeNumber: text, firstName: text, lastName: text, joiningDate: text, employmentStatus: code, exitDate: text });
const Attendance = z.object({ employeeNumber: text, attendanceDate: text, dayType: code, totalGrossHours: z.number().nullish(), totalEffectiveHours: z.number().nullish(), firstInOfTheDay: punch, lastOutOfTheDay: punch });
const Leave = z.object({ employeeNumber: text, fromDate: text, toDate: text, status: z.number().int().nullish(), selection: z.array(z.object({ leaveTypeName: text, count: z.number().nullish() })).nullish() });

const ZONED = /(Z|[+-]\d\d:?\d\d)$/;
/** A time without a zone is taken as written, so that the server's own zone cannot move the day. */
const date = (s: string | null | undefined) => day(s && !ZONED.test(s) ? s.slice(0, 10) : s);
const CLOCK = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function clock(p: z.infer<typeof punch>): string {
  const s = typeof p === "string" ? p : p?.timestamp;
  if (!s) return "";
  if (!ZONED.test(s)) return /T(\d\d:\d\d)/.exec(s)?.[1] ?? "";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "" : CLOCK.format(d);
}

export function kekaTool(o: { wait?: (ms: number) => Promise<void> } = {}): Tool {
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function read({ settings, secret, http, now }: Reading): Promise<ToolData> {
    const company = settings.company ?? "";
    if (!COMPANY.test(company) || !settings.client_id || !secret.client_secret || !secret.api_key) throw new ToolError("settings");
    const login = await http("https://login.keka.com/connect/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": "Mozilla" },
      body: new URLSearchParams({ grant_type: "kekaapi", scope: "kekaapi", client_id: settings.client_id, client_secret: secret.client_secret, api_key: secret.api_key }).toString(),
      see: [400],
    });
    // A wrong key is answered with 400 here.
    if (login.status === 400) throw new ToolError("refused");
    const token = z.object({ access_token: z.string().min(1) }).safeParse(login.json());
    if (!token.success) throw new ToolError("changed");
    const headers = { authorization: `Bearer ${token.data.access_token}`, accept: "application/json", "user-agent": "Mozilla" };

    async function all<T>(path: string, item: z.ZodType<T>, range: Record<string, string> = {}): Promise<{ rows: T[]; cut: boolean }> {
      const shape = z.object({ succeeded: z.literal(true), data: z.array(item), totalPages: z.number().int() });
      const rows: T[] = [];
      for (let n = 1; ; n++) {
        let a;
        // Keka allows only so many requests in a minute, so a busy answer is worth a longer wait.
        for (let tries = 1; ; tries++) {
          a = await http(`https://${company}.keka.com/api/v1${path}`, { headers, query: { ...range, pageNumber: String(n), pageSize: String(SIZE) }, see: [429] });
          if (a.status !== 429) break;
          if (tries >= BUSY_TRIES) throw new ToolError("unreachable");
          await wait(15_000 * tries);
        }
        const r = shape.safeParse(a.json());
        if (!r.success) throw new ToolError("changed");
        for (const x of r.data.data.slice(0, MAX_ROWS - rows.length)) rows.push(x);
        if (rows.length >= MAX_ROWS && (r.data.data.length > SIZE || n < r.data.totalPages)) return { rows, cut: true };
        if (n >= r.data.totalPages) return { rows, cut: false };
        if (n >= MAX_PAGES) return { rows, cut: true };
      }
    }

    const from = new Date(now.getTime() - (DAYS - 1) * 86_400_000);
    const range = { from: from.toISOString(), to: now.toISOString() };
    const staff = await all("/hris/employees", Employee);
    const attendance = await all("/time/attendance", Attendance, range);
    const leave = await all("/time/leaverequests", Leave, range);

    const fullName = (e: z.infer<typeof Employee>) => [e.firstName, e.lastName].filter(Boolean).join(" ");
    const names = new Map(staff.rows.map((e) => [e.employeeNumber ?? "", fullName(e)]));
    const who = (n: string | null | undefined) => (n ? names.get(n) : "");
    const leaveRows: Cell[][] = leave.rows.flatMap((l) =>
      (l.selection?.length ? l.selection : [{ leaveTypeName: "", count: null }]).map((s): Cell[] => [l.employeeNumber, who(l.employeeNumber), date(l.fromDate), date(l.toDate), s.leaveTypeName, s.count, l.status]));

    return {
      files: [
        { name: "Keka staff.csv", data: csv(["Employee number", "Name", "Joined on", "Status in Keka", "Left on"], staff.rows.map((e) => [e.employeeNumber, fullName(e), date(e.joiningDate), e.employmentStatus, date(e.exitDate)])) },
        {
          name: "Keka attendance.csv",
          data: csv(["Employee number", "Name", "Date", "Day type in Keka", "Gross hours", "Effective hours", "First in", "Last out"],
            attendance.rows.map((a) => [a.employeeNumber, who(a.employeeNumber), date(a.attendanceDate), a.dayType, a.totalGrossHours, a.totalEffectiveHours, clock(a.firstInOfTheDay), clock(a.lastOutOfTheDay)])),
        },
        { name: "Keka leave.csv", data: csv(["Employee number", "Name", "From", "To", "Leave type", "Count in Keka", "Status number in Keka"], leaveRows) },
      ],
      about: [
        `Staff as Keka lists them now. Attendance and leave from ${day(from)} to ${day(now)} (the last ${DAYS} days).`,
        "Status number in Keka: we do not know what each number means. Do not call a leave approved or refused from it; check in Keka.",
        "Status in Keka and Day type in Keka are shown as Keka gives them. If they are numbers, we do not know what they mean.",
        "Phone numbers, emails, birth dates, addresses and salaries are not read into these files.",
        ...(staff.cut || attendance.cut || leave.cut ? ["There was more in Keka than we read, so some rows are missing."] : []),
      ],
      complete: !staff.cut && !attendance.cut && !leave.cut,
    };
  }

  return {
    id: "keka",
    name: "Keka",
    homes: ["hr"],
    gives: "Your staff list, and attendance and leave for the last 90 days.",
    steps: [
      "Sign in to Keka as an administrator. Your address looks like yourcompany.keka.com; the first part is your company.",
      "Find the settings for API access (developer or integration settings). If you do not see them, ask Keka support to turn API access on.",
      "Make an API key that may see employees, attendance and leave, and nothing more.",
      "Copy the client ID, client secret and API key here.",
    ],
    fields: [
      { name: "company", label: "Company name in your Keka address", secret: false, shape: COMPANY, help: "For yourcompany.keka.com, type yourcompany." },
      { name: "client_id", label: "Client ID", secret: false, shape: /^\S{8,200}$/ },
      { name: "client_secret", label: "Client secret", secret: true, shape: /^\S{8,200}$/ },
      { name: "api_key", label: "API key", secret: true, shape: /^\S{8,200}$/ },
    ],
    hosts: (s) => ["login.keka.com", ...(s.company && COMPANY.test(s.company) ? [`${s.company}.keka.com`] : [])],
    read,
  };
}

export const keka: Tool = kekaTool();
