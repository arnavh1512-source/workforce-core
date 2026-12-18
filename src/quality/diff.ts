/**
 * A small line diff (improvement pass, batch 1): what changed in the work since
 * the previous output version, so a later review round looks at the change.
 * It is about the work only; earlier verdicts never reach the verifier (ADR-0016).
 */
export function changedLines(previous: string, next: string, max = 20_000): string {
  const a = previous.split("\n");
  const b = next.split("\n");
  // Longest common subsequence on lines (inputs are capped at 40k characters upstream).
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) return `(too large to compare line by line: ${n} -> ${m} lines)`;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < m && (i === n || dp[i]![j + 1]! >= dp[i + 1]![j]!)) out.push(`+ ${b[j++]}`);
    else out.push(`- ${a[i++]}`);
  }
  return out.join("\n").slice(0, max);
}
