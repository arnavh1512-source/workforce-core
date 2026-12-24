import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Domain boundaries (ADR-0032; Sales batch 0).
 * - The engine (src/**) imports nothing from domains/.
 * - A domain imports nothing from another domain. Each may import the engine.
 * - Only a composition root in apps/ may import several domains (ADR-0033);
 *   neither the engine nor a domain imports apps/.
 * Checked on every static import, dynamic import() and require() in .ts files.
 */
const ROOT = resolve(import.meta.dirname, "../..");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    if (f === "node_modules" || f.startsWith(".")) return [];
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });
const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;
export function importsOf(file: string): string[] {
  const src = readFileSync(file, "utf8");
  return [...src.matchAll(SPEC)].map((m) => m[1]!).filter((s) => s.startsWith("."));
}
const target = (file: string, spec: string) => relative(ROOT, resolve(dirname(file), spec));
const domains = readdirSync(join(ROOT, "domains")).filter((d) => statSync(join(ROOT, "domains", d)).isDirectory());

describe("domain boundaries", () => {
  it("finds the import forms it checks (self-test)", () => {
    const src = `import a from "./a.ts";\nimport "./side.ts";\nexport { b } from "../b.ts";\nconst c = await import("../../c.ts");\nimport x from "zod";`;
    expect([...src.matchAll(SPEC)].map((m) => m[1])).toEqual(["./a.ts", "./side.ts", "../b.ts", "../../c.ts", "zod"]);
  });

  it("there are domains to check, inbound among them", () => {
    expect(domains).toEqual(expect.arrayContaining(["diagnosis", "inbound", "sales", "shopify-bi"]));
  });

  it("the engine imports nothing from domains/ or apps/", () => {
    const bad = walk(join(ROOT, "src")).flatMap((f) => importsOf(f).map((s) => [relative(ROOT, f), target(f, s)] as const)).filter(([, t]) => t.startsWith("domains/") || t.startsWith("apps/"));
    expect(bad).toEqual([]);
  });

  it("sales and shopify-bi never import each other (Sales batch 0, by name)", () => {
    const crossing = (from: string, to: string) => walk(join(ROOT, "domains", from)).flatMap((f) => importsOf(f).map((s) => target(f, s))).filter((t) => t.startsWith(`domains/${to}/`));
    expect(crossing("sales", "shopify-bi")).toEqual([]);
    expect(crossing("shopify-bi", "sales")).toEqual([]);
  });

  it("no domain imports another domain", () => {
    const bad: string[] = [];
    for (const d of domains) {
      for (const f of walk(join(ROOT, "domains", d))) {
        for (const s of importsOf(f)) {
          const t = target(f, s);
          if ((t.startsWith("domains/") && !t.startsWith(`domains/${d}/`)) || t.startsWith("apps/")) bad.push(`${relative(ROOT, f)} -> ${t}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
