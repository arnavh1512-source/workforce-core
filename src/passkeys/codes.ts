import { createHash, randomInt } from "node:crypto";

/** Ten one-time codes: shown once, only their SHA-256 is kept. About 79 random bits each. */
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const CODES = 10;

export function makeCodes(): string[] {
  return Array.from({ length: CODES }, () => Array.from({ length: 16 }, (_, i) => (i && i % 4 === 0 ? "-" : "") + ALPHABET[randomInt(ALPHABET.length)]).join(""));
}

/** Typed with or without dashes, spaces or capitals. */
export const codeHash = (typed: string) => createHash("sha256").update(typed.toLowerCase().replace(/[\s-]/g, "").slice(0, 64)).digest("hex");
