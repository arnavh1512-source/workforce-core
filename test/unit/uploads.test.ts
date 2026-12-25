import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { BadRequest, readUploads, TooLarge } from "../../src/console/body.ts";

/** The reader for many files in one request: one file in memory at a time. */
const part = (name: string, value: string, file?: string) =>
  `--b\r\nContent-Disposition: form-data; name="${name}"${file === undefined ? "" : `; filename="${file}"`}\r\n\r\n${value}\r\n`;
const limits = { perFile: 10, total: 10_000, parts: 10 };

async function read(body: string, chunk: number, o = limits) {
  const bytes = Buffer.from(body);
  const pieces = Array.from({ length: Math.ceil(bytes.length / chunk) }, (_, i) => bytes.subarray(i * chunk, (i + 1) * chunk));
  const req = Object.assign(Readable.from(pieces), { headers: { "content-type": "multipart/form-data; boundary=b" } }) as unknown as IncomingMessage;
  const files: Array<[string, string | null, string | undefined]> = [];
  const fields = await readUploads(req, o, async (f, sent) => void files.push([f.fileName, f.data?.toString() ?? null, sent.get("_csrf")]));
  return { files, fields };
}

describe("readUploads", () => {
  const body = `${part("_csrf", "t")}${part("file", "0123456789", "ten.txt")}${part("file", "0123456789x", "eleven.txt")}${part("file", "a\r\n--c\r\n", "odd.txt")}${part("file", "", "")}--b--\r\n`;

  it("hands over each file with the fields before it, however the bytes are cut up", async () => {
    for (const chunk of [1, 2, 3, 7, 64, 100_000]) {
      expect((await read(body, chunk)).files, `chunks of ${chunk}`).toEqual([
        ["ten.txt", "0123456789", "t"], ["eleven.txt", null, "t"], ["odd.txt", "a\r\n--c\r\n", "t"], ["", "", "t"],
      ]);
    }
  });

  it("stops at its limits and refuses what is cut off or not well formed", async () => {
    await expect(read(body, 5, { ...limits, total: 100 })).rejects.toBeInstanceOf(TooLarge);
    await expect(read(body, 5, { ...limits, parts: 2 })).rejects.toBeInstanceOf(BadRequest);
    for (const bad of [body.slice(0, 80), "no boundary at all", `${part("file", "x", "a.txt")}`, "--b\r\nnothing\r\n\r\nx\r\n--b--\r\n", "--bXX"]) {
      await expect(read(bad, 9), bad).rejects.toBeInstanceOf(BadRequest);
    }
  });
});
