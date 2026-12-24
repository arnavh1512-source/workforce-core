import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { TOOLS } from "../../src/connectors/index.ts";

const sql = readFileSync(resolve(import.meta.dirname, "../../migrations/0056_connected_tools.up.sql"), "utf8");

it("the list of tools and the database agree on where each tool belongs", () => {
  const rule = Object.fromEntries([...sql.matchAll(/WHEN '(\w+)' THEN p_department (=|<>) '(\w+)'/g)].map((m) => [m[1], m[2] === "=" ? [m[3]] : "any"]));
  expect(Object.fromEntries(TOOLS.map((t) => [t.id, t.homes]))).toEqual(rule);
});

it("every tool explains itself, hides its key and names its hosts", () => {
  for (const t of TOOLS) {
    expect(t.steps.length, t.id).toBeGreaterThanOrEqual(3);
    expect(t.fields.some((f) => f.secret), t.id).toBe(true);
    // The whole of what was typed is checked, not a part of it.
    for (const f of t.fields) expect(f.shape.source, `${t.id}.${f.name}`).toMatch(/^\^[\s\S]*\$$/);
    // Something that looks like a key must not end up on the page.
    for (const f of t.fields) if (/secret|token|key$|account file/i.test(f.name)) expect(f.secret, `${t.id}.${f.name}`).toBe(true);
    for (const h of t.hosts({ shop: "a.myshopify.com", company: "acme" })) expect(h).toMatch(/^[a-z0-9.-]+\.(com)$/);
  }
});
