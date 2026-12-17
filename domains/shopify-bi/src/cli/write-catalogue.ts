import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { catalogueMarkdown } from "../catalogue.ts";

const path = resolve(import.meta.dirname, "../../../../docs/bi-tools-catalogue.md");
await writeFile(path, catalogueMarkdown());
console.log(`wrote ${path}`);
