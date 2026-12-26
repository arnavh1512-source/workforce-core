import { foldText, mask as last4, maskMore, maskPlain } from "./sensitive.ts";

// ---- masking -------------------------------------------------------------------
/**
 * The shared maskSensitive, after shapes it leaves alone on purpose or by
 * position: phone numbers with spaces, account numbers joined to a dash,
 * underscore, comma, full stop or "A/C", spaced account numbers, short or
 * upper-case UPI handles, email addresses, and lower-case PAN and GSTIN.
 */
const maskShapes = (t: string) => t
    .replace(/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@((?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,})/g, "XXXX@$1")
    .replace(/(?<![A-Za-z0-9._-])[A-Za-z0-9._-]{1,7}@([A-Za-z]{2,15})\b/g, "XXXX@$1")
    .replace(/(?<![A-Za-z0-9._-])([A-Za-z0-9._-]{8,64})@([A-Za-z]{2,15})\b/g, (_m, u: string, b: string) => `${last4(u)}@${b}`)
    .replace(/(?<![A-Za-z0-9])\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z](?![A-Za-z0-9])/gi, last4)
    .replace(/(?<![A-Za-z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Za-z0-9])/gi, last4)
    .replace(/\+\d(?:[ -]?\d){7,14}(?!\d)/g, last4)
    .replace(/(?<![A-Za-z0-9])\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,4})?(?!\d)/g, last4)
    .replace(/(?<![A-Za-z0-9])(?:91[ -]?|0)?[6-9]\d{4}[ -]?\d{5}(?!\d)/g, last4)
    .replace(/(?<![A-Za-z0-9])(?:91[ -])?[6-9]\d{2}[ -]\d{3}[ -]\d{4}(?!\d)/g, last4)
    .replace(/(?<!\d)\(?0[1-9]\d{1,3}\)?[ -]\d{3,4}[ -]?\d{3,4}(?!\d)/g, last4)
    .replace(/\b(a\/?c|acct|account)(\s*(?:no)?[.:]?\s*)(\d{9,18})(?!\d)/gi, (_m, a: string, sep: string, n: string) => `${a}${sep}${last4(n)}`)
    .replace(/(?<![A-Za-z0-9₹]|\d[.,])\d{9,18}(?![A-Za-z0-9]|\.\d{1,2}(?!\d))/g, last4)
    // Stuck to a word: MOB9876543210, NEFTINB50100123456789. Not document numbers that start with a year (INV2026000123).
    .replace(/(?<=[A-Za-z])(?!20\d{2})\d{9,18}(?!\d)/g, last4);
/** Masked by the rules as written, then once more on the folded text (foldText) for what other scripts, dashes and separators hid. */
export function clean(raw: string): string {
  let t = raw.replace(/[\p{Cf}\0]/gu, "").replace(/\s+/g, " ").trim();
  // Longer than any field keeps. A word cut in two is dropped, so no half number is left bare.
  if (t.length > 4000) t = t.slice(0, 4000).replace(/ [^ ]*$/, "");
  const plain = maskPlain(maskShapes(t)), folded = foldText(plain);
  const masked = maskMore(folded === plain ? plain : maskPlain(maskShapes(folded)));
  return masked === folded ? plain : masked;
}
