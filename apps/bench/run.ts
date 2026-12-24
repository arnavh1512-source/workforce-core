import { AnthropicProvider } from "../../src/providers/anthropic.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { Ledger, SESSION_LIMIT_USD } from "./meter.ts";
import type { RunStore } from "./store.ts";

/** Real AI only with the owner's switch, and always under the session's spending limit; without it a scripted stand-in runs, which proves the wiring and says nothing about a model. */
export type Setup = { real: ModelProvider | null; ledger: Ledger | null };
export type Env = Record<string, string | undefined>;

export function setup(store: RunStore, env: Env = process.env, limitUsd: number = SESSION_LIMIT_USD): Setup {
  if (env.WF_AGENTS_REAL_AI !== "1") return { real: null, ledger: null };
  if (!env.ANTHROPIC_API_KEY) throw new Error("WF_AGENTS_REAL_AI is on, but there is no ANTHROPIC_API_KEY");
  return { real: new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY }), ledger: new Ledger(store.ledgerFile, limitUsd) };
}
