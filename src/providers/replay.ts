import { readFile, writeFile } from "node:fs/promises";
import { Cassette, requestFingerprint, type CassetteEntry, type Provenance } from "./cassette.ts";
import { ProviderError, type GenerateRequest, type GenerateResponse, type ModelProvider } from "./types.ts";

/**
 * Replays a cassette. Matching is by request fingerprint and, for repeated
 * identical requests, by order of occurrence. An unmatched request is an
 * error: replay never invents a response.
 */
export class ReplayProvider implements ModelProvider {
  readonly id = "replay";
  readonly live = false;
  readonly provenance: Provenance;
  private readonly byFingerprint = new Map<string, CassetteEntry[]>();

  constructor(cassette: Cassette) {
    const parsed = Cassette.parse(cassette);
    this.provenance = parsed.provenance;
    parsed.entries.forEach((entry, i) => {
      // R9: a stored fingerprint must match its stored request, or the
      // cassette was edited or corrupted and cannot be trusted.
      const actual = requestFingerprint(entry.request as GenerateRequest);
      if (actual !== entry.requestFingerprint) {
        throw new Error(`ReplayProvider: cassette entry ${i} fingerprint does not match its request (stored ${entry.requestFingerprint}, computed ${actual})`);
      }
      const list = this.byFingerprint.get(entry.requestFingerprint) ?? [];
      list.push(entry);
      this.byFingerprint.set(entry.requestFingerprint, list);
    });
  }

  static async fromFile(path: string): Promise<ReplayProvider> {
    return new ReplayProvider(Cassette.parse(JSON.parse(await readFile(path, "utf8"))));
  }

  async generate(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse> {
    if (options?.signal?.aborted) throw new ProviderError("cancelled", "request aborted before start");
    const fp = requestFingerprint(request);
    const entry = this.byFingerprint.get(fp)?.shift();
    if (!entry) throw new Error(`ReplayProvider: no cassette entry for request fingerprint ${fp}`);
    if ("error" in entry.outcome) {
      const e = entry.outcome.error;
      throw new ProviderError(e.kind, e.message, { status: e.status });
    }
    return structuredClone(entry.outcome.response) as GenerateResponse;
  }
}

/**
 * Wraps a live provider and records every exchange. The provenance is fixed
 * to "recorded" because the data comes from a real call.
 */
export class RecordingProvider implements ModelProvider {
  readonly id: string;
  readonly live: boolean;
  readonly countTokens?: NonNullable<ModelProvider["countTokens"]>;
  private readonly entries: CassetteEntry[] = [];
  private readonly inner: ModelProvider;

  constructor(inner: ModelProvider) {
    if (!inner.live) {
      throw new Error(`RecordingProvider refuses to record non-live provider "${inner.id}": its output is not a recording`);
    }
    this.inner = inner;
    this.live = true;
    this.id = `recording:${inner.id}`;
    if (inner.countTokens) this.countTokens = (request, options) => inner.countTokens!(request, options);
  }

  async generate(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse> {
    const requestFp = requestFingerprint(request);
    try {
      const response = await this.inner.generate(request, options);
      this.entries.push({ requestFingerprint: requestFp, request, outcome: { response } });
      return response;
    } catch (err) {
      if (err instanceof ProviderError) {
        this.entries.push({
          requestFingerprint: requestFp,
          request,
          outcome: { error: { kind: err.kind, message: err.message, status: err.status } },
        });
      }
      throw err;
    }
  }

  toCassette(note?: string): Cassette {
    return Cassette.parse({
      format: "workforce-cassette/v1",
      provenance: "recorded",
      provider: this.inner.id,
      createdAt: new Date().toISOString(),
      note,
      entries: this.entries,
    });
  }

  async save(path: string, note?: string): Promise<void> {
    await writeFile(path, JSON.stringify(this.toCassette(note), null, 2) + "\n", "utf8");
  }
}
