import { createHmac } from "node:crypto";
import { inspect } from "node:util";

/**
 * A key for hashing things that are few enough to guess (phone numbers, a
 * store's customer ids). A plain hash of one gives it back by trying them all;
 * HMAC with a key kept away from the database does not. Used by Sales contact
 * hashes and BI customer references.
 */
export class ContactSecret {
  readonly #key: Buffer;
  constructor(hexKey: string) {
    this.#key = Buffer.from(hexKey, "hex");
  }
  hash(text: string): string {
    return createHmac("sha256", this.#key).update(text).digest("hex");
  }
  /** It never prints, serialises or lists its value. */
  toString(): string {
    return "[contact secret]";
  }
  toJSON(): string {
    return this.toString();
  }
  [inspect.custom](): string {
    return this.toString();
  }
}

/** 32 or more random bytes in hex (`openssl rand -hex 32`). Refuses anything else; the message never holds the value. */
export function keyedSecret(raw: string | null | undefined, name: string, without: string): ContactSecret {
  const v = (raw ?? "").trim();
  if (!/^(?:[0-9a-f]{2}){32,}$/i.test(v) || new Set(v.toLowerCase()).size < 8) throw new Error(`${name} must be set to at least 32 random bytes in hex; ${without}`);
  return new ContactSecret(v);
}
