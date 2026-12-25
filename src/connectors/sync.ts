import { createHmac, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { isStoppedError } from "../core/stop.ts";
import { openToolKey, readKeyRing, sealBlob, unwrapDataKey } from "../workspace/file-crypto.ts";
import { fileKind } from "../workspace/file-kind.ts";
import { day } from "./csv.ts";
import { toolHttp, type Fetch } from "./http.ts";
import { ToolError, type Tool, type ToolData } from "./types.ts";

/**
 * Reads connected tools (ADR-0069): one reading at a time per tool, held by a lease and a
 * fence, only when somebody wants the data. The key is opened in memory for that one reading.
 * What comes back is stored sealed, as files of the tool's department. Logs carry ids and
 * reasons, never a key, a name or a word of content.
 */
export type SyncOptions = {
  pool: Pool;
  masterKeyFile: string;
  tools: readonly Tool[];
  fetch?: Fetch;
  worker?: string;
  leaseSeconds?: number;
  now?: () => Date;
  log?: (line: string) => void;
};
type Claim = { link: string; fence: number; company: string; department: string; tool: string; settings: Record<string, string> };
type KeyRow = { company: string; key_version: number; nonce: Buffer; sealed: Buffer; wrapped: Buffer; master_version: number };

/** Reads everything that is wanted now. Returns how many readings ended, well or not. */
export async function readTools(o: SyncOptions): Promise<number> {
  const worker = o.worker ?? `tools-${randomUUID().slice(0, 8)}`, lease = o.leaseSeconds ?? 600;
  let n = 0;
  for (; n < 500; n++) {
    const c = (await o.pool.query<{ v: Claim | null }>(`SELECT wf.wr_link_claim($1, $2) AS v`, [worker, lease])).rows[0]!.v;
    if (!c) break;
    await readOne(o, c, lease);
  }
  return n;
}

async function readOne(o: SyncOptions, c: Claim, lease: number): Promise<void> {
  const done = (reason: string | null, names: string[] | null) => o.pool.query(`SELECT wf.wr_link_done($1, $2, $3, $4)`, [c.link, c.fence, reason, names]);
  try {
    const tool = o.tools.find((t) => t.id === c.tool);
    if (!tool) throw new ToolError("settings");
    const k = (await o.pool.query<KeyRow>(`SELECT * FROM wf.wr_link_key($1, $2)`, [c.link, c.fence])).rows[0]!;
    const dataKey = unwrapDataKey(readKeyRing(o.masterKeyFile), k.company, k.wrapped, k.master_version);
    const secret = JSON.parse(openToolKey(dataKey, k.company, c.tool, k.key_version, k.nonce, k.sealed).toString("utf8")) as Record<string, string>;
    const now = (o.now ?? (() => new Date()))();
    // Given up before the lease runs out, so that two programs never read for the same tool.
    const signal = AbortSignal.timeout(Math.max(50, lease * 900));
    const http = toolHttp({ hosts: tool.hosts(c.settings), signal, ...(o.fetch ? { fetch: o.fetch } : {}) });
    const data = await tool.read({ settings: c.settings, secret, http, now });
    const names: string[] = [];
    for (const f of [...data.files, aboutFile(tool, data, now)]) {
      const mac = createHmac("sha256", dataKey).update("wf-tool-file\0").update(f.data).digest("hex");
      const blob = randomUUID(), sealed = sealBlob(dataKey, k.company, blob, k.key_version, f.data);
      let kind: string;
      try {
        kind = fileKind(f.name, f.data);
      } catch {
        continue; // its content is not what its name says: the site would refuse it from a person too
      }
      await o.pool.query(`SELECT wf.wr_link_file($1, $2, $3, $4, $5, $6, $7, $8)`, [c.link, c.fence, f.name, kind, blob, sealed.nonce, sealed.content, mac]);
      names.push(f.name);
    }
    await done(null, data.complete ? names : null);
  } catch (err) {
    const code = (err as { code?: string }).code;
    // Stopped, disconnected or taken over meanwhile: there is nothing left to say about this reading.
    if (isStoppedError(err) || code === "WF301") return o.log?.(`tool ${c.link}: the reading was ended (${code ?? "stopped"})`);
    const reason = err instanceof ToolError ? err.reason : code === "WF161" ? "no_space" : null;
    if (!reason) {
      o.log?.(`tool ${c.link}: not read (${code ?? (err as Error).name}); it will be tried again`);
      if (code === undefined && (err as Error).name === "KeyFileError") throw err;
      return;
    }
    o.log?.(`tool ${c.link}: not read (${reason})`);
    await done(reason, null).catch((e: { code?: string }) => {
      if (e.code !== "WF301") throw e;
    });
  }
}

/** The agents and people read here where the numbers come from and what they leave out. It changes once a day, not at each reading. */
function aboutFile(tool: Tool, data: ToolData, now: Date): { name: string; data: Buffer } {
  const lines = [`${tool.name}: about this data`, `Read from the company's own ${tool.name} account on ${day(now)}. Do not edit these files: the next reading replaces them.`, ...data.about,
    ...(data.complete ? [] : ["There was more than we could read, so these files are not everything."])];
  return { name: `${tool.name.replace(/[/\\]/g, "-")} - about this data.txt`, data: Buffer.from(`${lines.join("\n")}\n`) };
}
