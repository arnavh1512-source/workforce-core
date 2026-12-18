import { existsSync } from "node:fs";
import { ConfigError } from "./errors.ts";

/**
 * Add-on C (ADR-0027): agents that touch real client data must run inside an
 * isolation boundary (a container or VM with no host mounts and a network
 * allowlist). This code cannot prove isolation from the inside, so it needs a
 * deployment's attestation, WF_SANDBOX set to one of the known kinds, and
 * reports any container hint it sees only as a hint.
 *
 * Gate "sandbox_required" ships in observe mode: a missing attestation is
 * logged. Once a person promotes it to enforce, a runner refuses to start
 * while any real-data client is configured and no attestation is present.
 */
export const SANDBOX_KINDS = ["container", "vm", "gvisor", "firecracker"] as const;

export type SandboxStatus = { attested: (typeof SANDBOX_KINDS)[number] | null; hints: string[] };

export function sandboxStatus(env: Record<string, string | undefined> = process.env, exists: (p: string) => boolean = existsSync): SandboxStatus {
  const raw = env.WF_SANDBOX?.trim();
  const attested = (SANDBOX_KINDS as readonly string[]).includes(raw ?? "") ? (raw as SandboxStatus["attested"]) : null;
  const hints = ["/.dockerenv", "/run/.containerenv"].filter((p) => exists(p)).map((p) => `found ${p}`);
  if (raw && !attested) hints.push(`WF_SANDBOX="${raw.slice(0, 40)}" is not a known kind (${SANDBOX_KINDS.join(", ")})`);
  return { attested, hints };
}

export type SandboxDecision = { ok: true; warnings: string[] } | { ok: false; reason: string };

/** Pure decision: real-data projects need an attested sandbox; enforce refuses, observe warns. */
export function sandboxDecision(realDataProjects: readonly string[], status: SandboxStatus, mode: "observe" | "enforce"): SandboxDecision {
  if (!realDataProjects.length || status.attested) return { ok: true, warnings: [] };
  const reason = `real client data (${realDataProjects.join(", ")}) needs an attested sandbox (WF_SANDBOX=${SANDBOX_KINDS.join("|")}); none is set${status.hints.length ? ` (hints: ${status.hints.join("; ")})` : ""}`;
  return mode === "enforce" ? { ok: false, reason } : { ok: true, warnings: [reason] };
}

/**
 * Run before a runner starts work. Reads the gate, records what it found, and
 * throws in enforce mode. An unknown or missing gate row counts as enforce:
 * the safe reading when the database cannot say.
 */
export async function preflightSandbox(
  queue: { gateMode(gate: string): Promise<string | null>; audit(action: string, subject: string, detail: Record<string, unknown>, as?: "worker" | "orchestrator"): Promise<void> },
  realDataProjects: readonly string[],
  status: SandboxStatus = sandboxStatus(),
): Promise<{ warnings: string[] }> {
  if (!realDataProjects.length) return { warnings: [] };
  const mode = (await queue.gateMode("sandbox_required")) === "observe" ? "observe" : "enforce";
  const d = sandboxDecision(realDataProjects, status, mode);
  await queue.audit(d.ok && !d.warnings.length ? "sandbox_attested" : d.ok ? "sandbox_required_observed" : "sandbox_required_refused", "sandbox_required", {
    attested: status.attested, hints: status.hints, projects: realDataProjects, mode,
  }, "orchestrator");
  if (!d.ok) throw new ConfigError(`refusing to start: ${d.reason}`);
  return { warnings: d.warnings };
}
