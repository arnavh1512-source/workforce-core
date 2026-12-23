import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

  it("is only ever loaded by the owner's town, and only when it is there", () => {
    const tracked = execFileSync("git", ["grep", "-l", "private-skins", "--", "apps", "src", "domains"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    for (const file of tracked) expect(file.startsWith("apps/owner-town/")).toBe(true);
    expect(readFileSync(root + "apps/owner-town/js/main.js", "utf8")).not.toMatch(/from ['"][^'"]*private-skins/);
  });
});
