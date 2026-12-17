import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { catalogueMarkdown } from "../../src/catalogue.ts";

it("the committed tools catalogue matches the tool definitions (regenerate with src/cli/write-catalogue.ts)", async () => {
  expect(await readFile(join(import.meta.dirname, "../../../../docs/bi-tools-catalogue.md"), "utf8")).toBe(catalogueMarkdown());
});
