/** Opens every page that can be reached by following links from `start`. */
export type Got = { status: number; text: string };

export async function crawl(get: (path: string) => Promise<Got>, start: string[], max = 400): Promise<Map<string, Got>> {
  const seen = new Map<string, Got>();
  const queue = [...start];
  while (queue.length && seen.size < max) {
    const path = queue.shift()!;
    if (seen.has(path) || /^\/(static|logout)\b|\/(download|pdf|docx|xlsx)$/.test(path)) continue;
    const page = await get(path);
    seen.set(path, page);
    for (const m of page.text.matchAll(/href="(\/[^"#]*)"/g)) queue.push(m[1]!.replaceAll("&amp;", "&"));
  }
  return seen;
}
