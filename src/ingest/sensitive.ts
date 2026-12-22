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
 */
const mask = (s: string, keep = 4) => {
  const alnum = s.replace(/[^0-9A-Za-z]/g, "");
  return `${"X".repeat(Math.max(4, alnum.length - keep))}${alnum.slice(-keep)}`;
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

export function maskSensitive(text: string): string {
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
    .replace(/\b([A-Za-z0-9._-]{3,})@([a-z]{2,15})\b(?!\.[a-z])/g, (_m, user: string, bank: string) => `${mask(user)}@${bank}`);
}

/** True if text still holds something that looks like an unmasked account, card or ID number. */
export function hasSensitive(text: string): boolean {
  return maskSensitive(text) !== text;
}
