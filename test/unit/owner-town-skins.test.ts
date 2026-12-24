import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

// the pieces that draw are stood in for: only what the helper is told to show is looked at
vi.mock("three", () => ({}));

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

// what a private pack adds to the screen helper, run as data: nothing of it is named here
describe.skipIf(!existsSync(root + FOLDER + "/screen.js"))("a private pack's own moves on the screen", () => {
  it("can all be shown from start to end, with numbers that make sense, in every form", async () => {
    vi.doMock(root + FOLDER + "/index.js", () => ({ HAIR: {}, gi: () => {}, robe: () => {}, longcoat: () => {}, locks: () => () => {}, scalp: () => {} }));
    const at = (p: string): Promise<any> => import(pathToFileURL(root + p).href);
    const acts = await at("apps/crawler/js/activities.js"), scenes = await at("apps/crawler/js/scenes.js"), { helper } = await at("apps/crawler/js/stage.js");
    const before = acts.ACTIVITIES.length;
    const { screen } = await at(FOLDER + "/screen.js");
    const made = screen({ THREE: {}, createChar: () => ({}), createSlime: () => ({}), toy: {}, build: new Proxy({}, { get: () => () => ({}) }), acts, scenes });
    const own = acts.ACTIVITIES.slice(before), roles = Object.keys(made.roles);
    expect(own.length).toBeGreaterThan(20);
    expect(roles.length).toBe(4);
    const finite = (v: unknown): boolean => typeof v === "number" ? Number.isFinite(v) : Array.isArray(v) ? v.every(finite) : v && typeof v === "object" ? Object.values(v).every(finite) : true;
    for (const def of own) {
      for (const who of [def.who].flat().filter((w: string) => roles.includes(w))) {
        for (let i = 0; i <= 80; i++) {
          const len = (def.len[0] + def.len[1]) / 2, friends = roles.filter((r) => r !== who);
          const ids = [who, ...(def.needs ? [def.needs].flat().flatMap((n: any) => (typeof n === "function" ? n(who) : n)) : def.two ? [friends[0]] : [])];
          const all = ids.map(() => helper()), [s] = all;
          all.forEach((a: any, n) => Object.assign(a, { t: (len * i) / 80, len, u: i / 80, seed: 7, slime: ids[n] === roles[3], id: ids[n], at: def.places?.[n] ?? 0, toward: n ? -1 : 1, data: { dir: i % 2 ? 1 : -1, side: 1, win: i % 2, gap: def.gap || 0, grown: 0.5, color: "#ffd23d" } }));
          s.others = all.slice(1); s.other = s.others[0] || null;
          def.frame(s);
          for (const a of all) expect(finite([a.arm.filter(Boolean), a.leg.filter(Boolean), a.body.x, a.body.y, a.body.sq, a.ops.flat(3).filter((x: unknown) => typeof x === "number")]) && a.ops.length < 260, `${def.id} ${i}`).toBe(true);
        }
      }
    }
    for (const role of roles) {
      for (const form of made.roles[role].forms) {
        if (!form.cast) continue;
        expect(typeof made.cast[form.cast]).toBe("function");
        for (let i = 0; i < 40 && form.worn; i++) {
          const s = helper(); Object.assign(s, { t: i * 0.3, resting: true, calm: i % 2 === 0, slime: false, id: form.cast });
          form.worn(s);
          expect(finite(s.ops.flat(3).filter((x: unknown) => typeof x === "number")) && s.ops.length < 120).toBe(true);
        }
      }
      const beam = made.roles[role].beam;
      if (beam) expect(own.some((a: any) => a.id === beam && a.rare === "big")).toBe(true);
    }
  });
});
