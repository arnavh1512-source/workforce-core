/**
 * One owner per lead, in memory (add-on A semantics: lease, fence, takeover
 * after the lease). For tests and single-process use; a deployment passes the
 * database-backed Queue (wf.ownerships) instead.
 */
export class MemoryOwnership {
  private readonly rows = new Map<string, { owner: string; fence: number; until: number }>();
  private fences = 0;
  async ownClaim(scope: string, project: string, key: string, owner: string, ttlSeconds: number): Promise<string | null> {
    const k = `${scope}|${project}|${key}`;
    const r = this.rows.get(k);
    if (r && r.until > Date.now() && r.owner !== owner) return null;
    if (r && r.until > Date.now() && r.owner === owner) return null; // the same owner already holds it: no re-entry
    const fence = ++this.fences;
    this.rows.set(k, { owner, fence, until: Date.now() + ttlSeconds * 1000 });
    return String(fence);
  }
  async ownRelease(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean> {
    const k = `${scope}|${project}|${key}`;
    const r = this.rows.get(k);
    if (!r || r.owner !== owner || String(r.fence) !== fence) return false;
    this.rows.delete(k);
    return true;
  }
}
