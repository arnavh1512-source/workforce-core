/**
 * Sensitive numbers in imported financial files (ADR-0036). Bank account,
 * card and ID numbers are masked on ingest, keeping the last 4 characters
 * only, before anything is stored, logged or shown to a model. The raw value
 * is never kept.
 *
 *  - card numbers: 13 to 19 digits, spaced or dashed, passing the Luhn check;
 *  - bank account numbers: 9 to 18 digits in a row (after "a/c", "account" or
 *    on their own), not part of a longer number or an amount;
 *  - Aadhaar: 12 digits as 4-4-4;
 *  - PAN: AAAAA9999A; GSTIN: 15 characters with a PAN inside;
 *  - UPI IDs: the part before "@" is masked (it is often a phone number).
 * IFSC codes (branch codes) and amounts with separators are left alone.
 *
 * maskPlain holds those rules. After it, the text is folded (foldText), so
 * digits of any script, full-width letters, long dashes and invisible
 * characters do not hide a number, and maskMore masks what is still written in
 * another way. The later steps see only what maskPlain left, so they can mask
 * more, never less. Text with nothing more to mask is not changed.
 */
/** Only the last 4 characters stay. One argument on purpose: it is passed straight to String.replace. */
export const mask = (s: string) => {
  const alnum = s.replace(/[^0-9A-Za-z]/g, "");
  return `${"X".repeat(Math.max(4, alnum.length - 4))}${alnum.slice(-4)}`;
};

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

// ---- the folded form -------------------------------------------------------------
const NAMED: Record<string, string> = { "\u2212": "-", "\u2043": "-", "\u2215": "/", "\u2044": "/", "\u00b7": ".", "\u2022": ".", "\u2219": ".", "\u2027": ".", "\u066b": ".", "\u066c": "," };
function foldChar(c: string): string {
  if (NAMED[c]) return NAMED[c];
  if (/\p{Pd}/u.test(c)) return "-";
  const n = c.normalize("NFKC");
  if (/^[ -~]$/.test(n)) return n;
  if (!/\p{Nd}/u.test(c)) return c;
  // Unicode keeps every script's digits in runs of ten, so the place in the run is the value.
  const cp = c.codePointAt(0)!;
  let before = 0;
  while (before < 60 && /\p{Nd}/u.test(String.fromCodePoint(cp - before - 1))) before++;
  return String(before % 10);
}
/** Digits of any script, full-width characters, dashes and odd spaces as plain ASCII; invisible characters removed. For matching. */
export function foldText(text: string): string {
  return text.replace(/[\p{Cf}\p{DI}\u20e3\0-\x08\x0e-\x1f\x7f-\x9f]/gu, "").replace(/[^\0-\x7f]/gu, foldChar);
}

export function maskSensitive(text: string): string {
  const plain = maskPlain(text), folded = foldText(plain);
  const masked = maskMore(folded === plain ? plain : maskPlain(folded));
  return masked === folded ? plain : masked;
}

/** The rules as they were first written. Whatever they mask stays masked. */
export function maskPlain(text: string): string {
  return text
    // GSTIN before PAN (it contains one).
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/gi, (m) => mask(m))
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, (m) => mask(m))
    // Cards: 13-19 digits with optional single spaces or dashes, Luhn-valid.
    .replace(/(?<![\d.,])\d(?:[ -]?\d){11,18}(?![\d.,]\d)/g, (m) => {
      const d = m.replace(/\D/g, "");
      if (d.length >= 13 && d.length <= 19 && luhn(d)) return mask(d);
      // A card followed by another number ("4111 1111 1111 1111 1234"): the longest Luhn-valid prefix that ends a group.
      const groups = m.split(/[ -]/);
      for (let k = groups.length - 1; k >= 1; k--) {
        const head = groups.slice(0, k).join("");
        if (head.length >= 13 && head.length <= 19 && luhn(head)) return `${mask(head)}${m.slice(groups.slice(0, k).join(" ").length)}`;
      }
      // Aadhaar 4-4-4
      if (/^\d{4}[ -]\d{4}[ -]\d{4}$/.test(m)) return mask(d);
      return m;
    })
    // Bank account numbers: 9-18 digits in a row, not an amount or part of a longer token.
    .replace(/(?<![\w₹]|\d[.,])\d{9,18}(?!\w|[.,]\d)/g, (m) => mask(m))
    // Phone numbers written with a gap: 98765 43210, +91 98765-43210.
    .replace(/(?<![\w]|\d[.,])(?:\+?91[ -]?)?[6-9]\d{4}[ -]\d{5}(?!\w|[.,]\d)/g, (m) => mask(m))
    // UPI IDs: mask the handle.
    .replace(/(?:(?<![A-Za-z0-9._-])|(?<=@[a-z]{2,15})\b)([A-Za-z0-9._-]{3,})@([a-z]{2,15})\b(?!\.[a-z])/g, (_m, user: string, bank: string) => `${mask(user)}@${bank}`);
}

// ---- what the plain rules leave ----------------------------------------------------
const DATE = `(?<!\\d)(?:${["-", "/", "[.]", "_"].map((x) => String.raw`(?:19|20)\d\d${x}(?:0?[1-9]|1[0-2])${x}(?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])${x}(?:0?[1-9]|[12]\d|3[01])${x}(?:19|20)\d\d`).join("|")})(?!\\d)`;
/** Numbers written in groups: at most three spaces, dots, dashes, slashes, underscores or brackets between two groups. A date ends it. */
const CHAIN = String.raw`\d+(?:[ ._/()-]{1,3}(?!${DATE})\d+)*`;
type Groups = { g: string[]; /** The separator after each group, "" after the last. */ s: string[] };
const groupsOf = (chain: string): Groups => {
  const g: string[] = [], s: string[] = [];
  for (const m of chain.matchAll(/(\d+)(\D*)/g)) { g.push(m[1]!); s.push(m[2]!); }
  return { g, s };
};
const size = (g: readonly string[]) => g.reduce((n, x) => n + x.length, 0);
/** "8500 1200": amounts or quantities side by side. */
const areRound = (g: readonly string[]) => g.every((x) => x.endsWith("0"));
const isYear = (x: string | undefined) => /^(?:19|20)\d\d$/.test(x ?? "");
const isCard = (d: string) => d.length >= 13 && d.length <= 19 && luhn(d);
const isMobile = (d: string) => /^(?:0{0,2}91|0)?[6-9]\d{9}$/.test(d);

/** How people group a ten-digit mobile number. Fewer ways where the separator is also common between amounts (8330 292338), or in bill numbers. */
const MOBILE: Record<"space" | "dash" | "dot" | "glued", ReadonlySet<string>> = {
  space: new Set(["55", "334", "433", "343", "532", "22222"]),
  dash: new Set(["55", "334", "433", "343", "244", "442", "46", "64", "37", "28", "532", "523", "22222"]),
  dot: new Set(["55", "334", "433", "343", "244", "442", "22222"]),
  glued: new Set(["55", "334", "433"]),
};
/** What stands before a number that is a document's, not a phone's. */
const DOCUMENT = /(?:inv(?:oice)?|bill|order|p\.?o|grn|challan|vou?ch(?:er)?|hsn|sac)[ .:#/_-]{0,3}(?:no[ .:#-]{0,2})?$/i;
/** `before` is the text in front of the first group; `seps` the separators between the groups. */
function looksPersonal(g: string[], seps: string[], before: string): boolean {
  const d = g.join(""), n = d.length, between = seps.join("");
  if (n < 10 || n > 19 || seps.some((x) => x.includes(". "))) return false;
  // 7758 - 3458.02 ends in an amount; INV-2026-0103 - 144761 starts in a document number.
  if (seps.at(-1) === "." && g.at(-1)!.length <= 2 && seps.some((x) => x !== ".")) return false;
  const joined = /\d[ ._/-]?[._/-] ?$/.test(before);
  if (/\+\(?$/.test(before) && n <= 15) return true;
  const only = (cls: RegExp) => cls.test(between);
  // Cards as 4-4-4-4 and Aadhaar as 4-4-4. With slashes or " - " it may be a list of codes, and 2026_0041_0012 is a document number.
  const spread = /\/| [._-]|[._-] /.test(between);
  if (g.length >= 3 && g.length <= 4 && g.every((x) => x.length === 4) && !(isYear(g[0]) && /^[_.]*$/.test(between)) && (isCard(d) || (!spread && (g.length === 3 ? /^[2-9]/.test(d) : !only(/^[ -]*$/))))) return true;
  // Landlines with the city code in brackets or before a dot.
  if (!joined && /^0[1-9]\d{1,3}$/.test(g[0]!) && n >= 10 && n <= 11 && g.length <= 3 && g.slice(1).every((x) => x.length >= 3) && only(/^[ .()-]*$/)) return true;
  if (isMobile(d) && !between.includes("/") && !joined && !DOCUMENT.test(before)) {
    const rest = /^(?:0{0,2}91|0)$/.test(g[0]!) ? g.slice(1) : g;
    const kind = /[A-Za-z]$/.test(before) ? "glued" : only(/^ *$|^(?: - )+$/) ? "space" : only(/^[^.]*$/) ? "dash" : "dot";
    if (MOBILE[kind].has(rest.map((x) => x.length).join("")) && !((kind === "space" || kind === "dash") && areRound(g))) return true;
  }
  // Other card layouts. Between spaces only the usual ones: any three amounts pass the check digit one time in ten.
  if (new Set(seps).size > 1 || / \S|\S /.test(seps[0]!) || !isCard(d)) return false;
  return seps[0]!.trim() ? g.every((x, i) => x.length >= 3 || i === g.length - 1) : /^(?:88|465|464)$/.test(g.map((x) => x.length).join(""));
}
function maskChain(chain: string, before: string): string {
  const { g, s } = groupsOf(chain);
  const out: string[] = [];
  let front = before;
  for (let i = 0; i < g.length;) {
    let k = Math.min(g.length - i, 7); // the longest shape is a prefix and five pairs
    // Never a part of an amount (9876 543 210.50), nor 4-4-4 out of 4-4-4-4.
    const cut = (n: number) => (s[i + n - 1] === "." && g[i + n]!.length <= 2) || (n === 3 && g.slice(i, i + 4).every((x) => x.length === 4) && s.slice(i, i + 3).every((x) => x === " " || x === "-") && i + 3 < g.length);
    while (k > 1 && (cut(k) || !looksPersonal(g.slice(i, i + k), s.slice(i, i + k - 1), front))) k--;
    out.push((k > 1 ? mask(g.slice(i, i + k).join("")) : g[i]!) + s[i + k - 1]!);
    front = `${front}${out.at(-1)!}`.slice(-24);
    i += k;
  }
  return out.join("");
}

/** A number that says what it is: "a/c 12345678", "Aadhaar 234123 412346", "mobile 98 765 43210". */
const LABEL = String.raw`(?<![\p{L}])(a[/.\\]c|acc(?:oun)?t|acc|ac(?= ?(?:no|num|[:#_]|\d{8}))|खाता|aa?dh?aa?r|uid(?:ai)?|card|mob(?:ile)?|ph(?:one)?|tel(?:ephone)?|landline|whats ?app|contact)(\.?(?: ?(?:number|num|nos?|संख्या)(?![\p{L}]))?(?: is)?[ .:#=_()/-]{0,4}[*x]{0,12})`;
const LABELLED = new RegExp(`${LABEL}(${CHAIN})`, "giu"), LABELLED_END = new RegExp(`${LABEL}$`, "iu");
function maskLabelled(label: string, gap: string, chain: string, after: string): string | null {
  const { g, s } = groupsOf(chain);
  // The number ends before an amount with paise (the last dot of "5010.0123.45" is not one).
  const paise = g.findIndex((_x, i) => s[i] === "." && s[i - 1] !== "." && g[i + 1]!.length <= 2 && s[i + 1] !== ".");
  const whole = paise < 0 ? g.length : paise;
  // How many groups from the left belong to the number. 0: none.
  const first = (ok: (d: string, k: number) => boolean) => {
    for (let k = 1, d = ""; k <= Math.min(whole, 10); k++) if (ok((d += g[k - 1]!), k)) return k;
    return 0;
  };
  const l = label.toLowerCase();
  let k = 0;
  if (/^a.?c|^खाता/.test(l)) {
    // The number ends before a time, an amount with paise, or a spaced dash or slash.
    let end = Math.min(whole, /^:\d/.test(after) ? g.length - 1 : g.length);
    for (let i = 1; i < end; i++) if (/ [/-] /.test(s[i - 1]!)) end = i;
    const min = /n(?:o|um)|संख्या/i.test(gap) ? 5 : 8;
    while (k < end && size(g.slice(0, k + 1)) <= 18 && (k === 0 || g[0]!.length < 9) && !(size(g.slice(0, k)) >= min && areRound([g[k]!]))) k++;
    if (size(g.slice(0, k)) < min || (k > 1 && areRound(g.slice(0, k)))) k = 0;
  } else if (/^a|^uid/.test(l)) k = first((d) => d.length === 12 || d.length === 16);
  else if (l === "card") k = first((d) => isCard(d)) || first((d) => d.length === 16);
  else {
    k = first((d) => isMobile(d));
    if (!k && /^(?:ph|tel|land)/.test(l)) k = first((d, n) => d.length === 8 && /^[2-7]/.test(d) && g.slice(0, n).every((x) => x.length >= 4) && !areRound(g.slice(0, n)));
  }
  if (!k) return null;
  const used = g.slice(0, k).reduce((n, x, i) => n + x.length + (i < k - 1 ? s[i]!.length : 0), 0);
  return `${label}${gap}${mask(g.slice(0, k).join(""))}${chain.slice(used)}`;
}

const AMOUNT = String.raw`(?<![\d,])\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?(?![\d,])`;
const DONE = String.raw`X{4,}[0-9A-Za-z]{4}(?!\d)`;
const NUMBERS = new RegExp(`(${DONE}|${AMOUNT}|${DATE})|(${CHAIN})`, "g");
/** Also a date written with spaces ("06 04 2021"): after a label it is still a date. */
const STARTS_WITH_DATE = new RegExp(`^(?:${DATE}|(?:0?[1-9]|[12]\\d|3[01]) (?:0?[1-9]|1[0-2]) (?:19|20)\\d\\d(?!\\d))`);

const BANK = "(?:ok|wa|pt|rm)?(?:axis|sbi|hdfc|icici|yes|idfc|kotak|baroda|federal|indus|rbl|au|hsbc|citi|union)(?:bank|b|pay)?|ybl|ibl|axl|paytm|upi|apl|yapl|fbl|pnb|cnrb|boi|jupiteraxis|freecharge|airtel|ikwik|barodampay|naviaxis|slice|jio|postbank";
const SPACED_UPI = new RegExp(`(?<![A-Za-z0-9._-])([A-Za-z0-9._-]{2,64}) ?(?:@|[([]at[)\\]]) ?(${BANK})(?![A-Za-z0-9])`, "gi");
/** These name a payment app, not a place: "floor @ sbi" is one, "ravi @ okaxis" is not. */
const APP_HANDLE = /^(?:(?:ok|wa|pt|rm).+|ybl|ibl|axl|paytm|apl|yapl|fbl|.+bank)$/i;
/** 20 and seven to ten more digits after one of these is an account, not a document number that starts with a year. */
const MONEY_WORD = /(?:neft|imps|rtgs|upi|trf|tfr|inb|acct?|account|acno|(?:^|[^a-z])ac)$/i;

/** Runs after maskPlain and works only on what that left. Every pattern takes time in proportion to the text. */
export function maskMore(text: string): string {
  return text
    // GSTIN and PAN stuck to a word or written in pieces.
    .replace(/\d{2}[ ._/-]{0,3}(?!X{4})[A-Z]{5}[ ._/-]{0,3}\d{4}[ ._/-]{0,3}[A-Z][ ._/-]{0,3}[0-9A-Z]Z[0-9A-Z](?![0-9A-Z])/gi, (m) => mask(m))
    .replace(/(?<=pan(?:[ .:#_-]{0,2}(?:no|number|card))?[ .:#_-]{0,3})(?!.?X{4})[A-Z]{5}[ ._/-]{0,3}\d{4}[ ._/-]{0,3}[A-Z](?![A-Z])/gi, (m) => mask(m))
    .replace(/(?!.?X{4})[A-Z]{5}(?!(?:19|20)\d\d)\d{4}[A-Z]/gi, (m, at: number, all: string) => (/(?:invoice|order|booking|voucher|receipt|challan)$/i.test(all.slice(Math.max(0, at - 5), at + 5)) ? m : mask(m)))
    .replace(/(?<![A-Za-z0-9])(?!.?X{4})[A-Z]{3}[ABCFGHJLPT][A-Z][ ._/-]{0,3}(?!(?:19|20)\d\d)\d{4}[ ._/-]{0,3}[A-Z](?![A-Za-z0-9])/g, (m) => mask(m))
    // UPI IDs with a gap or "(at)": only known bank handles, so "2 chairs @ rs 500" stays.
    .replace(SPACED_UPI, (m, user: string, bank: string) => (m.includes(`${user}@${bank}`) || !(APP_HANDLE.test(bank) || /[\d._]/.test(user)) ? m : `${user.length < 8 ? "XXXXXXXX" : mask(user)}@${bank}`))
    // An account number that a spreadsheet turned into a number: 5.0100123456789E13 and 501001234567.0
    .replace(/(?<![\d.,])\d\.\d{7,17}E\+?\d{2}(?!\d)/gi, (m) => mask(m.replace(/E.*$/i, "")))
    .replace(/(?<![\d.,]|(?:₹|\brs\.?|\binr) ?)\d{9,12}\.0(?!\d)/gi, (m) => mask(m.slice(0, -2)))
    .replace(LABELLED, (m, label: string, gap: string, chain: string, at: number, all: string) => (STARTS_WITH_DATE.test(chain) ? m : maskLabelled(label, gap, chain, all.slice(at + m.length, at + m.length + 2)) ?? m))
    // 13 digits in a row are never an amount, 9 are never a part of one after a comma, nor are 9 decimals. A short number with a long tail (0.30000000000000004) is a sum.
    .replace(/(?<![\d.])\d{3,}\.\d{9,}|(?<=\d,)\d{9,}|(?<![A-Za-z\d]|(?<!\d)\d{1,2}\.)\d{13,}/g, (m) => mask(m))
    // Stuck to a word. A document number that starts with a year (INV2026111600042) stays, unless a payment word comes before it.
    .replace(/(?<=[A-Za-z])(?:20\d{7,}|\d{13,})/g, (m, at: number, all: string) => (/^20[1-3]/.test(m) && !MONEY_WORD.test(all.slice(Math.max(0, at - 8), at)) ? m : mask(m)))
    .replace(/(?<=^|[^\d.,])[6-9]([ .-])\d(?:\1\d){8}(?!\d)/g, (m) => mask(m))
    .replace(/(?<![\d,])\d{4}(?: ?[,|:*~] ?\d{4}){3}(?![\d,])/g, (m) => (isCard(m.replace(/\D/g, "")) ? mask(m) : m))
    .replace(NUMBERS, (m, done: string | undefined, _chain: unknown, at: number, all: string) => (done ? m : maskChain(m, all.slice(Math.max(0, at - 24), at))));
}

/** Two cells that hold one number between them ("a/c 50100123" and "456789"), with that number masked. Null if they do not. */
export function maskSplit(left: string, right: string): [string, string] | null {
  const a = foldText(left).trimEnd(), b = foldText(right).trimStart();
  const tail = /\d(?:[ ._/()-]{0,3}\d){0,30}$/.exec(a.slice(-70))?.[0], head = /^\(?\d(?:[ ._/()-]{0,3}\d){0,30}/.exec(b)?.[0];
  if (!tail || !head) return null;
  const digits = (t: string) => t.replace(/\D/g, ""), front = a.slice(0, -tail.length), context = front.slice(-40), n = digits(tail).length, m = digits(head).length;
  // Each half must be nothing by itself: a whole number next to a cell that starts with an amount is not split.
  if (/X{4}[0-9A-Za-z]{0,3}$/.test(front) || n + m < 9 || n > 15 || hasSensitive(tail) || hasSensitive(head)) return null;
  const spaced = `${context.replace(LABELLED_END, "")}${tail} ${head}`, joined = `${context}${digits(tail)}${digits(head)}`;
  const labelled = LABELLED_END.test(context) && m >= (n < 8 ? 3 : 5) && hasSensitive(joined);
  // Without a label, a round second number is an amount ("Advance 90000" beside "60000"), and a number after "Invoice" or "HSN" is that.
  const ordinary = head.endsWith("000") || DOCUMENT.test(context);
  return labelled || (!ordinary && hasSensitive(spaced)) ? [`${front}XXXX`, `XXXX${digits(head).slice(-4)}${b.slice(head.length)}`] : null;
}

/** True if text still holds something that looks like an unmasked account, card or ID number. */
export function hasSensitive(text: string): boolean {
  return maskSensitive(text) !== text;
}
