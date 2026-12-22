/**
 * Runs f and fails if it took over 4 seconds. For hostile input sized so that
 * linear work takes milliseconds and quadratic work far longer than the
 * bound, so the outcome does not depend on the machine's speed.
 */
export const QUICK_MS = 4_000;
export function quick<T>(what: string, f: () => T): T {
  const start = performance.now();
  const out = f();
  const ms = performance.now() - start;
  if (ms > QUICK_MS) throw new Error(`${what}: took ${Math.round(ms)} ms`);
  return out;
}
