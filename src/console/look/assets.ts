import { readFileSync } from "node:fs";

/**
 * The only files the console serves from disk: its stylesheet and the company site's own two
 * typefaces (SIL Open Font License, src/workspace/look/fonts). Every name is written here, so
 * no part of a request ever reaches the file system.
 */
export const CONSOLE_CSS = readFileSync(new URL("./console.css", import.meta.url), "utf8");

export const CONSOLE_FONTS: readonly string[] = [
  "fredoka-latin-600-normal.woff2",
  "fredoka-latin-ext-600-normal.woff2",
  "nunito-latin-400-normal.woff2",
  "nunito-latin-700-normal.woff2",
  "nunito-latin-ext-400-normal.woff2",
  "nunito-latin-ext-700-normal.woff2",
];

export const consoleFont = (name: string): Buffer => readFileSync(new URL(`../../workspace/look/fonts/${name}`, import.meta.url));
