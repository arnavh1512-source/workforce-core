import { describe, expect, it } from "vitest";
import { newDataKey, openAiKey, openBlob, sealAiKey, sealBlob } from "../../src/workspace/file-crypto.ts";
import { deskInfo, salesInfo } from "../../src/workspace/agent-info.ts";

/** The sealed AI key is bound to its company, its key version and its purpose (ADR-0057). */
describe("the sealed AI key", () => {
  const key = newDataKey();
  const sealed = sealAiKey(key, "alpha", 1, Buffer.from("made-up-key"));
  it("opens only as what it was sealed", () => {
    expect(openAiKey(key, "alpha", 1, sealed.nonce, sealed.content).toString()).toBe("made-up-key");
    expect(() => openAiKey(key, "beta", 1, sealed.nonce, sealed.content)).toThrow();
    expect(() => openAiKey(key, "alpha", 2, sealed.nonce, sealed.content)).toThrow();
  });
  it("is not a file, and a file is not it", () => {
    expect(() => openBlob(key, "alpha", "1", 1, sealed.nonce, sealed.content)).toThrow();
    const file = sealBlob(key, "alpha", "1", 1, Buffer.from("x"));
    expect(() => openAiKey(key, "alpha", 1, file.nonce, file.content)).toThrow();
  });
});

describe("what a company writes for its agents", () => {
  it("is refused with the line that is wrong", () => {
    expect(() => salesInfo("Name: a\nnonsense")).toThrow(/line 2/);
    expect(() => salesInfo("Name: a\nBusiness: b\nCity: c\nService: something good | 0")).toThrow(/price/);
    expect(() => deskInfo("co", "Kind: cafe")).toThrow();
  });
});
