import type { Report } from "./schema.ts";

/**
 * Renderers. Everything is escaped: report text is model-written, and models
 * read outside data, so it is treated as untrusted markup.
 */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function renderHtml(r: Report, meta: { client: string; version: number }): string {
  const claims = new Map(r.claims.map((c) => [c.id, c]));
  const body = (text: string) =>
    escapeHtml(text)
      .split(/\n{2,}/)
      .map((p) => `<p>${p.replace(/\[(n\d{1,3})\]/g, (_m, id: string) => (claims.has(id) ? `<sup><a href="#${id}">${id}</a></sup>` : `[${id}]`))}</p>`)
      .join("\n");
  return [
    "<!DOCTYPE html>",
    `<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${escapeHtml(r.title)}</title>`,
    "<style>body{font-family:system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;line-height:1.5}sup a{text-decoration:none}.src{font-size:.85em;color:#555}</style></head><body>",
    `<h1>${escapeHtml(r.title)}</h1>`,
    `<p class="src">${escapeHtml(r.type)} report, ${escapeHtml(r.period)}, version ${meta.version}</p>`,
    ...r.sections.map((s) => `<h2>${escapeHtml(s.heading)}</h2>\n${body(s.body)}`),
    r.dataUnavailable.length ? `<h2>Data unavailable</h2><ul>${r.dataUnavailable.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>` : "",
    `<h2>Sources</h2><ol class="src">${r.claims.map((c) => `<li id="${c.id}">${escapeHtml(c.id)}: ${escapeHtml(c.display)} from ${escapeHtml(c.computation)} (${escapeHtml(c.path)})</li>`).join("")}</ol>`,
    "</body></html>",
  ].join("\n");
}

/** Plain text of a report, one line per paragraph (used by the PDF renderer). */
export function reportLines(r: Report): string[] {
  const lines: string[] = [r.title, `${r.type} report, ${r.period}`, ""];
  for (const s of r.sections) {
    lines.push(s.heading, ...s.body.split(/\n+/), "");
  }
  if (r.dataUnavailable.length) lines.push("Data unavailable", ...r.dataUnavailable.map((d) => `- ${d}`), "");
  lines.push("Sources", ...r.claims.map((c) => `${c.id}: ${c.display} from ${c.computation} (${c.path})`));
  return lines;
}

/**
 * A minimal PDF 1.4 writer (no dependencies): Helvetica, A4, wrapped text.
 * Characters outside printable ASCII are replaced (the rupee sign becomes
 * "Rs."), because the standard PDF fonts cannot show them.
 */
export function renderPdf(lines: string[]): Buffer {
  const ascii = (s: string) => s.replace(/₹/g, "Rs.").replace(/[^\x20-\x7e]/g, "?");
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const wrapped: string[] = [];
  for (const l of lines.map(ascii)) {
    if (l.length === 0) wrapped.push("");
    for (let i = 0; i < l.length; i += 95) wrapped.push(l.slice(i, i + 95));
  }
  const perPage = 54;
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(1, wrapped.length); i += perPage) pages.push(wrapped.slice(i, i + perPage));
  const objects: string[] = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  pages.forEach((pl, i) => {
    const stream = ["BT", "/F1 10 Tf", "13 TL", "50 800 Td", ...pl.map((l) => `(${esc(l)}) Tj T*`), "ET"].join("\n");
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
