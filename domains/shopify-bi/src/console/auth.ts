import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";

/**
 * One operator account (ADR-0025). The password is stored only as an scrypt
 * hash in a file outside the repository and the web root. Login is rate
 * limited per client address and overall; sessions expire after idle time
 * and after an absolute lifetime; every session has its own CSRF token.
 */
function scrypt(pw: string, salt: Buffer, len: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(pw, salt, len, opts, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

const PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12) throw new Error("the operator password must be at least 12 characters");
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, PARAMS);
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, key] = stored.split("$");
  if (alg !== "scrypt" || !n || !r || !p || !salt || !key) return false;
  const expected = Buffer.from(key, "base64");
  const got = await scrypt(password, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export const OperatorFile = z.strictObject({ username: z.string().regex(/^[a-z][a-z0-9_-]{2,30}$/), passwordHash: z.string().startsWith("scrypt$") });
export type Operator = z.infer<typeof OperatorFile>;

export async function loadOperator(path: string): Promise<Operator> {
  return OperatorFile.parse(JSON.parse(await readFile(path, "utf8")));
}

/** Failed logins per key in a sliding window; locked once the limit is reached. */
export class LoginLimiter {
  private readonly failures = new Map<string, number[]>();
  private readonly o: { perKey: number; global: number; windowMs: number; now: () => number };
  constructor(o: Partial<{ perKey: number; global: number; windowMs: number; now: () => number }> = {}) {
    this.o = { perKey: 5, global: 20, windowMs: 15 * 60_000, now: Date.now, ...o };
  }
  private recent(key: string): number[] {
    const cut = this.o.now() - this.o.windowMs;
    const xs = (this.failures.get(key) ?? []).filter((t) => t > cut);
    this.failures.set(key, xs);
    return xs;
  }
  blocked(key: string): boolean {
    return this.recent(key).length >= this.o.perKey || this.recent("*").length >= this.o.global;
  }
  fail(key: string): void {
    this.recent(key).push(this.o.now());
    this.recent("*").push(this.o.now());
  }
  succeed(key: string): void {
    this.failures.delete(key);
  }
}

export type Session = { id: string; username: string; csrf: string; createdAt: number; lastSeen: number };

export class Sessions {
  private readonly byId = new Map<string, Session>();
  private readonly o: { idleMs: number; absoluteMs: number; now: () => number };
  constructor(o: Partial<{ idleMs: number; absoluteMs: number; now: () => number }> = {}) {
    this.o = { idleMs: 30 * 60_000, absoluteMs: 8 * 3600_000, now: Date.now, ...o };
  }
  create(username: string): Session {
    const now = this.o.now();
    const s = { id: randomBytes(32).toString("base64url"), username, csrf: randomBytes(32).toString("base64url"), createdAt: now, lastSeen: now };
    this.byId.set(s.id, s);
    return s;
  }
  get(id: string | undefined): Session | null {
    if (!id) return null;
    const s = this.byId.get(id);
    if (!s) return null;
    const now = this.o.now();
    if (now - s.lastSeen > this.o.idleMs || now - s.createdAt > this.o.absoluteMs) {
      this.byId.delete(id);
      return null;
    }
    s.lastSeen = now;
    return s;
  }
  destroy(id: string): void {
    this.byId.delete(id);
  }
  /** Everywhere this person is signed in, except here. */
  destroyOthers(username: string, keepId: string): void {
    for (const s of this.byId.values()) if (s.username === username && s.id !== keepId) this.byId.delete(s.id);
  }
}

/** Constant-time comparison of two tokens. */
export function sameToken(a: string | undefined, b: string): boolean {
  if (typeof a !== "string") return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
