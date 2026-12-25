import type { Pool } from "pg";

/**
 * Dash as the messenger (ADR-0074): which files fit a request for a file. Rules only, no AI:
 * words of the request against a file's name, kind, department and what the File Sorter
 * knows of it. A request's words are only matched; nothing in them is an instruction.
 * The second half is Dash's round, on the carrier's login.
 */
export type Findable = { id: string; name: string; kind: string; department: string; departmentName: string; /** What the File Sorter wrote about it. */ known: string | null; /** A company admin lets other departments have it without asking. */ auto: boolean };

/** One thing under its names: English, Hindi and Gujarati, as sorter-rules.ts has them. */
const THINGS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["price_list", ["price list", "rate card", "मूल्य सूची", "ભાવ યાદી"]],
  ["invoice", ["tax invoice", "gst invoice", "invoice", "bill", "इनवॉइस", "बिल", "ઇન્વૉઇસ", "બિલ"]],
  ["quotation", ["quotation", "quote", "estimate", "कोटेशन", "भाव पत्र", "ભાવપત્રક", "કોટેશન"]],
  ["bank_statement", ["bank statement", "account statement", "statement of account", "बैंक स्टेटमेंट", "खाता विवरण", "બેંક સ્ટેટમેન્ટ"]],
  ["payslip", ["payslip", "pay slip", "salary slip", "वेतन पर्ची", "પગાર સ્લિપ", "સેલરી સ્લિપ"]],
  ["cv", ["curriculum vitae", "resume", "cv", "बायोडाटा", "બાયોડેટા"]],
  ["offer_letter", ["offer letter", "letter of offer", "appointment letter", "नियुक्ति पत्र", "નિમણૂક પત્ર"]],
  ["contract", ["contract", "agreement", "अनुबंध", "करार", "કરાર"]],
  ["purchase_order", ["purchase order", "खरीद आदेश", "क्रय आदेश", "ખરીદી ઓર્ડર", "ખરીદ ઓર્ડર"]],
  ["stock", ["stock", "inventory", "स्टॉक", "સ્ટોક"]],
  ["marketing_plan", ["marketing plan", "campaign plan", "विपणन योजना", "માર્કેટિંગ પ્લાન"]],
  ["report", ["report", "रिपोर्ट", "રિપોર્ટ"]],
  ["visitor", ["visitor", "आगंतुक", "મુલાકાતી"]],
  ["leave", ["leave", "holiday", "छुट्टी", "રજા"]],
  ["logo", ["logo", "लोगो", "લોગો"]],
];
/** Words that say nothing about which file. */
const EMPTY = new Set(("a an the of for to from in on at by and or is are be we us our i me my you your it its this that these those some any need needs needed want send sent give get please pls file files copy document documents latest new department team can could would do does have has with about " +
  "की का के को है हैं चाहिए भेजें भेजो कृपया हमें मुझे वाली फाइल फ़ाइल ની નો ના ને છે જોઈએ મોકલો કૃપા કરીને અમને મને ફાઇલ ફાઈલ").split(" "));
/** A way of saying a kind of file. It helps a little; it never finds one. */
const KINDS: Record<string, readonly string[]> = { pdf: ["pdf"], excel: ["xlsx", "csv"], sheet: ["xlsx", "csv"], spreadsheet: ["xlsx", "csv"], csv: ["csv"], word: ["docx"], photo: ["png", "jpg"], picture: ["png", "jpg"], image: ["png", "jpg"] };

const LETTER = "[\\p{L}\\p{M}\\p{N}]";
const PATTERNS = THINGS.map(([thing, names]) => [thing, new RegExp(`(?<!${LETTER})(?:${[...names].sort((a, b) => b.length - a.length).map((n) => n.normalize("NFKC").replaceAll(" ", "[\\s_.-]+")).join("|")})s?(?!${LETTER})`, "gu")] as const);
/** Plural "s" off, so that "lists" is "list". */
const stem = (w: string) => (/^[a-z]{4,}$/.test(w) && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/** The words that count, each once; a known thing becomes one word whatever it was called. */
export function tokens(text: string): string[] {
  let t = text.normalize("NFKC").toLowerCase();
  const found: string[] = [];
  for (const [thing, re] of PATTERNS) t = t.replace(re, () => (found.push(`=${thing}`), " "));
  const words = t.split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length >= 2 && !EMPTY.has(w)).map(stem);
  return [...new Set([...found, ...words])];
}

/** How well one file fits. Only its name and what is known of it can find it; kind and department only rank. */
function score(asked: readonly string[], f: Findable): number {
  const name = new Set(tokens(f.name.replace(/\.[^.]*$/, ""))), known = new Set(tokens(f.known ?? "")), department = new Set(tokens(`${f.department.replaceAll("_", " ")} ${f.departmentName}`));
  let found = 0, extra = 0;
  for (const w of asked) {
    const thing = w.startsWith("=");
    if (name.has(w)) found += thing ? 6 : 3;
    if (known.has(w)) found += thing ? 3 : 1;
    if (department.has(w)) extra += 2;
    if (KINDS[w]?.includes(f.kind)) extra += 1;
  }
  return found ? found + extra : 0;
}

const ranked = <F extends Findable>(what: string, files: readonly F[]) => {
  const asked = tokens(what);
  return files.map((f) => ({ f, n: score(asked, f) })).filter((x) => x.n >= 3).sort((a, b) => b.n - a.n);
};

/** At most five files that fit, best first. */
export const candidates = <F extends Findable>(what: string, files: readonly F[]): F[] => ranked(what, files).slice(0, 5).map((x) => x.f);
/** For "I do not know which department": at most two, those with the best files. */
export const bestDepartments = (what: string, files: readonly Findable[]): string[] => [...new Set(ranked(what, files).map((x) => x.f.department))].slice(0, 2);
/** The one file a request clearly means: a high score and well ahead of the next. Give it only the files that may go without asking. */
export function clearOne<F extends Findable>(what: string, files: readonly F[]): F | null {
  const [best, next] = ranked(what, files);
  return best && best.n >= 6 && best.n - (next?.n ?? 0) >= 3 ? best.f : null;
}

// ---- Dash's round (wf_carrier) ------------------------------------------------------
type Waiting = { id: string; what: string; to: string | null; stopped: boolean; files: Findable[] };

/**
 * Finds a department for requests that named none, sends at once what may go without
 * asking, and closes what nobody answered. Returns how many requests it dealt with.
 */
export async function fetchOnce(pool: Pool, log: (line: string) => void = () => {}): Promise<number> {
  const call = async <T>(fn: string, args: unknown[]) => (await pool.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as T;
  await call("wc_wanted_close", [null]);
  const seen: string[] = [];
  while (seen.length < 200) {
    const w = await call<Waiting | null>("wc_wanted_next", [seen]);
    if (!w) break;
    seen.push(w.id);
    try {
      // Weighed only among the files that may go: what else there is must not change what happens.
      const send = w.stopped ? null : clearOne(w.what, w.files.filter((f) => f.auto));
      await call("wc_wanted_place", [w.id, w.to === null ? bestDepartments(w.what, w.files) : [], send?.id ?? null]);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (!code) throw err;
      log(`request ${w.id} was not dealt with (${code}); it will be tried again`);
    }
  }
  return seen.length;
}
