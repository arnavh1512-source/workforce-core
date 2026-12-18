import type { AgentDefinition } from "../agents/loader.ts";
import { fingerprint } from "../core/canonical.ts";
import type { CheckRegistry } from "../verification/checks.ts";

/**
 * Add-on D: the verifier's rules are its definition (instructions, schemas,
 * model, tools, permissions) and the code of every registered check. Their
 * fingerprint is compared with (1) the copy taken when the orchestrator
 * started, before every judgement, and (2) the copy a person locked in the
 * database (gate "locked_rules"), at preflight.
 */
export const VERIFIER_RULES = "verifier_rules";

export function rulesFingerprint(verifier: AgentDefinition | undefined, checks: CheckRegistry): string {
  const def = verifier
    ? Object.fromEntries(
        Object.entries(verifier)
          .filter(([k]) => k !== "resolvedTools" && k !== "sourceFile")
          .map(([k, v]) => [k, v && typeof v === "object" && "json" in (v as object) && "zod" in (v as object) ? (v as { json: unknown }).json : v]),
      )
    : null;
  const code = [...checks.entries()].map(([name, fn]) => [name, String(fn)]).sort(([a], [b]) => String(a).localeCompare(String(b)));
  return fingerprint({ verifier: def, checks: code });
}
