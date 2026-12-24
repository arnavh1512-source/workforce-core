import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const FOLDER = "apps/owner-town/private-skins";
const skins = async (): Promise<any> => import(pathToFileURL(root + "apps/owner-town/js/skins.js").href);

describe("the owner's town without a private skin pack", () => {
  it("has no file of a private pack in git, and git ignores the folder", () => {
    expect(execFileSync("git", ["ls-files", "--", FOLDER], { cwd: root, encoding: "utf8" })).toBe("");
    expect(readFileSync(root + ".gitignore", "utf8").split("\n")).toContain(FOLDER + "/");
  });

  it("finds no pack when the folder is not there, and keeps the usual characters", async () => {
    const { loadPack, withPack } = await skins();
    expect(await loadPack("../no-such-folder/index.js")).toBeNull();
    expect(await loadPack("x", async () => ({}))).toBeNull();
    const base = { owner: { name: "a", color: "b" }, trainer: { name: "c" } };
    expect(withPack(base, undefined)).toEqual(base);
    expect(withPack(base, { owner: { name: "z" } })).toEqual({ owner: { name: "z", color: "b" }, trainer: { name: "c" } });
  });

  it("is only ever loaded by the owner's town, or packed into the owner's own copy of the screen helper when asked for", () => {
    const tracked = execFileSync("git", ["grep", "-l", "private-skins", "--", "apps", "src", "domains"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    const HELPER = ["apps/crawler/desktop/logic.js", "apps/crawler/desktop/pack.mjs"];
    for (const file of tracked) expect(file.startsWith("apps/owner-town/") || HELPER.includes(file), file).toBe(true);
    const pack = readFileSync(root + "apps/crawler/desktop/pack.mjs", "utf8");
    expect(pack.indexOf("if (ownNames.length) {")).toBeGreaterThan(0);
    expect(pack.indexOf("private-skins")).toBeGreaterThan(pack.indexOf("if (ownNames.length) {"));
    expect(readFileSync(root + "apps/crawler/desktop/logic.js", "utf8")).not.toMatch(/PACKED = [^;]*private-skins/);
    expect(readFileSync(root + "apps/crawler/desktop/config.json", "utf8")).not.toContain("own-");
    expect(readFileSync(root + "apps/owner-town/js/main.js", "utf8")).not.toMatch(/from ['"][^'"]*private-skins/);
  });

  // the names are read from the folder itself, so none is written here: without the folder there is nothing to look for
  it.skipIf(!existsSync(root + FOLDER + "/screen.js"))("has none of a private pack's names, forms or moves in anything committed", () => {
    const pack = readFileSync(root + FOLDER + "/index.js", "utf8"), more = readFileSync(root + FOLDER + "/screen.js", "utf8");
    const found = (code: string, re: RegExp) => [...code.matchAll(re)].map((m) => m[1]!);
    // who the characters are (a plain English word among them is no give-away), and the titles of their own moves
    const who = found(pack, /name: '([A-Za-z]+)', title:/g).filter((n) => n !== "Shadow");
    // titles of three words and more, as written: shorter ones are everyday words the town already uses
    const moves = found(more, /(?:activity|slimeMove|scene)\((?:'[^']+', )'([^']+ [^']+ [^']+)'/g);
    expect(who.length).toBeGreaterThan(2);
    expect(moves.length).toBeGreaterThan(8);
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const grep = (args: string[]) => { try { return execFileSync("git", args, { cwd: root, encoding: "utf8" }); } catch { return ""; } };
    const where = ["--", "apps", "test", "docs", "src", "domains"];
    expect(grep(["grep", "-n", "-i", "-w", "-E", who.map(esc).join("|"), ...where])).toBe("");
    expect(grep(["grep", "-n", "-w", "-E", moves.map(esc).join("|"), ...where])).toBe("");
    expect(grep(["log", "--oneline", "-i", "-E", `--grep=\\b(${who.map(esc).join("|")})\\b`])).toBe("");
  });
});
