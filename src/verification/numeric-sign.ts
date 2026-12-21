/** Keep a sign outside the matched number from silently changing the cited value.
 * Include Unicode dashes and ignore spacing and invisible formatting marks. */
export function numericSignBefore(text: string, offset: number): string {
  let i = offset;
  while (i > 0 && /[\s\p{Cf}]/u.test(text[i - 1]!)) i--;
  if (i === 0) return "";
  const sign = text[i - 1]!;
  if (/\p{Dash}/u.test(sign)) return "-";
  return /[+＋﹢]/u.test(sign) ? "+" : "";
}
