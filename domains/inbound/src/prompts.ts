import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Prompt versioning for the responder (add-on G; ADR-0032). Versions are
 * files (prompts/responder/vN.md). A version is used for a client only after
 * it passed staging (static checks and the inbound golden set) and a person
 * promoted it; rollback returns to the previous version. State (active
 * version, history, staging results) is kept in a JSON file.
 *
 * Safety never depends on the prompt: urgent symptoms, opt-outs, medical
 * advice and facts are enforced in code and by the reply checks. Staging
 * guards quality and shape, not safety.
 */
export const PROMPT_DIR = join(import.meta.dirname, "../prompts/responder");
export const MAX_PROMPT_WORDS = 200;

export type StagingResult = { version: string; hash: string; at: string; passed: boolean; problems: string[]; goldenPassRate: number | null };
type ClientState = { active: string; history: Array<{ version: string; at: string; by: string; note: string }>; staged: StagingResult[] };
type State = Record<string, ClientState>;

/** Shape rules a prompt version must meet: short, goal-based, no facts or example dialogues in it. */
export function staticPromptProblems(text: string): string[] {
  const p: string[] = [];
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words > MAX_PROMPT_WORDS) p.push(`${words} words; keep it under ${MAX_PROMPT_WORDS} (goal-based and short)`);
  if (!/^# Goal\b/m.test(text)) p.push('it needs a "# Goal" section');
  if (/₹\s?\d|\brs\.?\s?\d|\b\d{1,2}:\d{2}\b/i.test(text)) p.push("it states prices or times: facts come from the knowledge base, never the prompt");
  if (/\+?\d[\d\s-]{8,}\d|[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) p.push("it contains a phone number or email");
  if (/^\s*(customer|user|assistant|agent)\s*:/im.test(text)) p.push("it contains example dialogue (few-shot examples are not used)");
  return p;
}

export class PromptRegistry {
  private readonly dir: string;
  private readonly statePath: string;
  private readonly now: () => Date;
  constructor(opts: { statePath: string; dir?: string; now?: () => Date }) {
    this.dir = opts.dir ?? PROMPT_DIR;
    this.statePath = opts.statePath;
    this.now = opts.now ?? (() => new Date());
  }
  private load(): State {
    return existsSync(this.statePath) ? (JSON.parse(readFileSync(this.statePath, "utf8")) as State) : {};
  }
  private save(s: State): void {
    writeFileSync(this.statePath, JSON.stringify(s, null, 2), { mode: 0o600 });
  }
  private client(s: State, clientId: string): ClientState {
    return (s[clientId] ??= { active: "v1", history: [{ version: "v1", at: this.now().toISOString(), by: "default", note: "first version" }], staged: [] });
  }
  versions(): string[] {
    return readdirSync(this.dir).filter((f) => /^v\d+\.md$/.test(f)).map((f) => f.slice(0, -3)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  }
  text(version: string): string {
    if (!/^v\d+$/.test(version)) throw new Error(`bad version ${version}`);
    return readFileSync(join(this.dir, `${version}.md`), "utf8");
  }
  hash(version: string): string {
    return createHash("sha256").update(this.text(version)).digest("hex");
  }
  active(clientId: string): { version: string; text: string } {
    const v = this.load()[clientId]?.active ?? "v1";
    return { version: v, text: this.text(v) };
  }
  history(clientId: string): ClientState["history"] {
    return this.load()[clientId]?.history ?? [];
  }
  /** Staging: static checks, then the golden run the caller supplies (the responder on the inbound golden set). */
  async stage(clientId: string, version: string, golden: (promptText: string) => Promise<{ passRate: number; failures: string[] }>): Promise<StagingResult> {
    const text = this.text(version);
    const problems = staticPromptProblems(text);
    let goldenPassRate: number | null = null;
    if (!problems.length) {
      const g = await golden(text);
      goldenPassRate = g.passRate;
      if (g.passRate < 1) problems.push(`golden set: ${g.failures.length} case(s) failed: ${g.failures.slice(0, 5).join(", ")}`);
    }
    const r: StagingResult = { version, hash: this.hash(version), at: this.now().toISOString(), passed: problems.length === 0, problems, goldenPassRate };
    const s = this.load();
    this.client(s, clientId).staged.push(r);
    this.save(s);
    return r;
  }
  /** A person promotes a version that passed staging, as it is now (same text), within the last 7 days. */
  promote(clientId: string, version: string, by: string, note: string): void {
    if (!by.trim() || !note.trim()) throw new Error("promoting a prompt needs who and why");
    const s = this.load();
    const c = this.client(s, clientId);
    const hash = this.hash(version);
    const ok = c.staged.some((r) => r.version === version && r.hash === hash && r.passed && this.now().getTime() - new Date(r.at).getTime() < 7 * 86_400_000);
    if (!ok) throw new Error(`${version} has not passed staging as it is now; stage it first`);
    c.active = version;
    c.history.push({ version, at: this.now().toISOString(), by, note });
    this.save(s);
  }
  /** Back to the version before the current one. */
  rollback(clientId: string, by: string, reason: string): string {
    if (!by.trim() || !reason.trim()) throw new Error("a rollback needs who and why");
    const s = this.load();
    const c = this.client(s, clientId);
    const previous = [...c.history].reverse().find((h) => h.version !== c.active);
    if (!previous) throw new Error("there is no earlier version to roll back to");
    c.active = previous.version;
    c.history.push({ version: previous.version, at: this.now().toISOString(), by, note: `rollback: ${reason}` });
    this.save(s);
    return previous.version;
  }
}
