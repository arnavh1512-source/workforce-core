/**
 * The masking rules as they were before the H2 fix (commit 18cf285), copied
 * word for word. Only for tests: the new rules may never show a digit that
 * these hid. Do not "improve" this file.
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

export function maskSensitiveBefore(text: string): string {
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


const last4 = (s: string) => {
  const a = s.replace(/[^0-9A-Za-z]/g, "");
  return `${"X".repeat(Math.max(4, a.length - 4))}${a.slice(-4)}`;
};
export function cleanBefore(raw: string): string {
  let t = raw.replace(/[\p{Cf}\0]/gu, "").replace(/\s+/g, " ").trim();
  // Longer than any field keeps. A word cut in two is dropped, so no half number is left bare.
  if (t.length > 4000) t = t.slice(0, 4000).replace(/ [^ ]*$/, "");
  const pre = t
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
  return maskSensitiveBefore(pre);
}
