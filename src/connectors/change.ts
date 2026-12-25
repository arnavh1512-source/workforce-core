import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { isStoppedError } from "../core/stop.ts";
import { openToolKey, readKeyRing, unwrapDataKey } from "../workspace/file-crypto.ts";
import { toolHttp, type Fetch } from "./http.ts";
import { ChangeError, ToolError, type Changing, type Tool } from "./types.ts";

/**
 * Carries out the changes people said yes to (ADR-0070), one at a time per tool. A change is
 * held by a lease and a fence. It says what the value was, and the tool looks again just
 * before: so a change that was tried twice is made once, and one that no longer fits is not
 * made at all. Logs carry ids and reasons, never a value, a name or a key.
 */
export type ChangeOptions = { pool: Pool; masterKeyFile: string; tools: readonly Tool[]; fetch?: Fetch; worker?: string; leaseSeconds?: number; log?: (line: string) => void };
type Claim = { change: string; fence: number; company: string; tool: string; settings: Record<string, string> } & Pick<Changing["change"], "action" | "target" | "from" | "to">;
type KeyRow = { company: string; key_version: number; nonce: Buffer; sealed: Buffer; wrapped: Buffer; master_version: number };

/** Makes everything that was approved. Returns how many ended, well or not. */
export async function makeChanges(o: ChangeOptions): Promise<number> {
  const worker = o.worker ?? `changes-${randomUUID().slice(0, 8)}`, lease = o.leaseSeconds ?? 300;
  let n = 0;
  for (; n < 500; n++) {
    const c = (await o.pool.query<{ v: Claim | null }>(`SELECT wf.wr_change_claim($1, $2) AS v`, [worker, lease])).rows[0]!.v;
    if (!c) break;
    await makeOne(o, c, lease);
  }
  return n;
}

async function makeOne(o: ChangeOptions, c: Claim, lease: number): Promise<void> {
  let reason: string | null = null;
  try {
    const tool = o.tools.find((t) => t.id === c.tool);
    if (!tool?.change || !tool.actions?.some((a) => a.id === c.action)) throw new ToolError("settings");
    const k = (await o.pool.query<KeyRow>(`SELECT * FROM wf.wr_change_key($1, $2)`, [c.change, c.fence])).rows[0]!;
    const dataKey = unwrapDataKey(readKeyRing(o.masterKeyFile), k.company, k.wrapped, k.master_version);
    const secret = JSON.parse(openToolKey(dataKey, k.company, c.tool, k.key_version, k.nonce, k.sealed).toString("utf8")) as Record<string, string>;
    // Given up before the lease runs out, so that two programs never change the same thing at once.
    const signal = AbortSignal.timeout(Math.max(50, lease * 800));
    // One try for each request: whether a lost one arrived is found out by looking, not by sending it again.
    const http = toolHttp({ hosts: tool.hosts(c.settings), signal, tries: 1, maxBytes: 5 * 1024 * 1024, ...(o.fetch ? { fetch: o.fetch } : {}) });
    // For both tries of this round; a later round, after a new yes, is a new request.
    const key = randomUUID();
    const once = () => tool.change!({ settings: c.settings, secret, http, change: { action: c.action, target: c.target, from: c.from, to: c.to }, key });
    try {
      await once();
    } catch (err) {
      if (!(err instanceof ToolError) || err.reason !== "unreachable" || signal.aborted) throw err;
      await once(); // looks at the value first
    }
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (isStoppedError(err) || code === "WF303") return o.log?.(`change ${c.change}: ended (${code ?? "stopped"})`);
    if (!(err instanceof ToolError) && !(err instanceof ChangeError)) return o.log?.(`change ${c.change}: not made (${code ?? (err as Error).name}); it will be looked at again`);
    reason = err.reason;
  }
  o.log?.(`change ${c.change}: ${reason ? `not made (${reason})` : "made"}`);
  await o.pool.query(`SELECT wf.wr_change_done($1, $2, $3)`, [c.change, c.fence, reason]).catch((e: { code?: string }) => {
    if (e.code !== "WF303") throw e;
  });
}
