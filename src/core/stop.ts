import { WorkforceError } from "./errors.ts";

/**
 * "Stop everything" (ADR-0051). The database is what refuses; these are what a
 * program uses to notice it and to stop at its next safe point.
 */
export class StoppedError extends WorkforceError {
  /** The same code the database uses, so both are recognised alike. */
  readonly sqlState = "WF190";
  constructor() {
    super("stopped", "agents are stopped");
    this.name = "StoppedError";
  }
}

export const isStoppedError = (err: unknown): boolean => {
  const e = err as { sqlState?: string; code?: string } | null;
  return e?.sqlState === "WF190" || e?.code === "WF190";
};

/** Fail closed: a switch that cannot be read counts as on. No check given (tests with stand-ins): off. */
export async function readStopped(check: (() => Promise<boolean>) | undefined): Promise<boolean> {
  if (!check) return false;
  try {
    return (await check()) !== false;
  } catch {
    return true;
  }
}
