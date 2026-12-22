import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  addKeyVersion, createKeyFile, KeyFileError, masterKeyPath, newDataKey, openBlob, readKeyRing, removeKeyVersions, sealBlob, unwrapDataKey, wrapDataKey,
} from "../../src/workspace/file-crypto.ts";

const dir = mkdtempSync(join(tmpdir(), "wf-key-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const path = () => join(dir, `k${++n}`, "workspace-master.key");
const made = () => {
  const p = path();
  createKeyFile(p);
  return p;
};

describe("the master key file", () => {
  it("is created private, once, and never overwritten", () => {
    const p = made();
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(statSync(join(p, "..")).mode & 0o777).toBe(0o700);
    const before = readFileSync(p);
    expect(() => createKeyFile(p)).toThrow(KeyFileError);
    expect(readFileSync(p)).toEqual(before);
    expect(readKeyRing(p).current).toBe(1);
  });

  it("two files hold different keys", () => {
    expect(readFileSync(made())).not.toEqual(readFileSync(made()));
  });

  it("refuses when missing, readable by others, the wrong size, not a file, or a link to one that is", () => {
    expect(() => readKeyRing(path())).toThrow(/does not exist/);
    for (const mode of [0o640, 0o604, 0o660, 0o666, 0o700 | 0o010]) {
      const p = made();
      chmodSync(p, mode);
      expect(() => readKeyRing(p), mode.toString(8)).toThrow(/others can read|permissions/);
    }
    const good = readFileSync(made());
    for (const bytes of [Buffer.alloc(0), good.subarray(1), Buffer.concat([good, Buffer.from([0])]), Buffer.concat([good, good])]) {
      const p = made();
      writeFileSync(p, bytes);
      expect(() => readKeyRing(p), String(bytes.length)).toThrow(KeyFileError);
    }
    expect(() => readKeyRing(dir)).toThrow(KeyFileError);
    const open = made();
    chmodSync(open, 0o644);
    const link = join(dir, "link");
    symlinkSync(open, link);
    expect(() => readKeyRing(link)).toThrow(KeyFileError);
  });

  it("may not live inside the repository", () => {
    expect(() => createKeyFile(resolve(import.meta.dirname, "../../workspace-master.key"))).toThrow(/outside the repository/);
    expect(() => readKeyRing(resolve(import.meta.dirname, "../../package.json"))).toThrow(/outside the repository/);
  });

  it("is under the home directory unless told otherwise", () => {
    expect(masterKeyPath({ HOME: "/home/x" })).toBe("/home/x/.workforce/workspace-master.key");
    expect(masterKeyPath({ WF_WORKSPACE_MASTER_KEY: "/secure/k" })).toBe("/secure/k");
  });

  it("an error never holds key bytes", () => {
    const p = made();
    const secret = readFileSync(p);
    chmodSync(p, 0o644);
    try {
      readKeyRing(p);
    } catch (e) {
      for (const enc of ["hex", "base64"] as const) expect(String((e as Error).stack)).not.toContain(secret.subarray(4).toString(enc));
    }
  });
});

describe("data keys and blobs", () => {
  const ring = readKeyRing(made());

  it("a data key is wrapped for one company and opens only there, with that master key", () => {
    const key = newDataKey();
    expect(key.length).toBe(32);
    const w = wrapDataKey(ring, "acme", key);
    expect(w.masterVersion).toBe(1);
    expect(w.wrapped.includes(key)).toBe(false);
    expect(unwrapDataKey(ring, "acme", w.wrapped, 1)).toEqual(key);
    expect(() => unwrapDataKey(ring, "beta", w.wrapped, 1)).toThrow(KeyFileError);
    expect(() => unwrapDataKey(readKeyRing(made()), "acme", w.wrapped, 1)).toThrow(KeyFileError);
    expect(() => unwrapDataKey(ring, "acme", w.wrapped, 2)).toThrow(KeyFileError);
    const bad = Buffer.from(w.wrapped);
    bad[bad.length - 1]! ^= 1;
    expect(() => unwrapDataKey(ring, "acme", bad, 1)).toThrow(KeyFileError);
  });

  it("content opens only for the same company, blob, version and key, untouched", () => {
    const key = newDataKey();
    const id = randomUUID();
    const plain = Buffer.from("salary list, confidential");
    const s = sealBlob(key, "acme", id, 1, plain);
    expect(s.content.length).toBe(plain.length + 16);
    expect(s.content.includes(plain.subarray(0, 8))).toBe(false);
    expect(openBlob(key, "acme", id, 1, s.nonce, s.content)).toEqual(plain);
    expect(() => openBlob(key, "beta", id, 1, s.nonce, s.content)).toThrow();
    expect(() => openBlob(key, "acme", randomUUID(), 1, s.nonce, s.content)).toThrow();
    expect(() => openBlob(key, "acme", id, 2, s.nonce, s.content)).toThrow();
    expect(() => openBlob(newDataKey(), "acme", id, 1, s.nonce, s.content)).toThrow();
    for (const i of [0, s.content.length - 1]) {
      const t = Buffer.from(s.content);
      t[i]! ^= 1;
      expect(() => openBlob(key, "acme", id, 1, s.nonce, t)).toThrow();
    }
    expect(() => openBlob(key, "acme", id, 1, s.nonce, s.content.subarray(0, s.content.length - 1))).toThrow();
  });

  it("uses a fresh nonce every time", () => {
    const key = newDataKey();
    const id = randomUUID();
    const seen = new Set(Array.from({ length: 50 }, () => sealBlob(key, "acme", id, 1, Buffer.from("x")).nonce.toString("hex")));
    expect(seen.size).toBe(50);
    expect(wrapDataKey(ring, "acme", key).wrapped).not.toEqual(wrapDataKey(ring, "acme", key).wrapped);
  });
});

describe("rotation of the master key", () => {
  it("adds a version that new wraps use, keeps old ones readable, and removes only what is asked", () => {
    const p = made();
    const key = newDataKey();
    const old = wrapDataKey(readKeyRing(p), "acme", key);
    expect(addKeyVersion(p)).toBe(2);
    expect(statSync(p).mode & 0o777).toBe(0o600);
    const ring = readKeyRing(p);
    expect(ring.current).toBe(2);
    expect(unwrapDataKey(ring, "acme", old.wrapped, 1)).toEqual(key);
    const fresh = wrapDataKey(ring, "acme", key);
    expect(fresh.masterVersion).toBe(2);
    expect(() => removeKeyVersions(p, [2])).toThrow(KeyFileError); // never the current one
    expect(removeKeyVersions(p, [1])).toEqual([1]);
    const after = readKeyRing(p);
    expect(() => unwrapDataKey(after, "acme", old.wrapped, 1)).toThrow(KeyFileError);
    expect(unwrapDataKey(after, "acme", fresh.wrapped, 2)).toEqual(key);
    expect(addKeyVersion(p)).toBe(3);
  });
});
