import { csrfField, html, table, type Safe } from "../console/html.ts";
import type { FileChange, FileInfo, FilePage, FileState } from "./files.ts";
import type { Me } from "./store.ts";

/** The pages for company files (ADR-0043). Names are people's text: always escaped, kept apart with <bdi>. No scripts. */
export const PREVIEW_BYTES = 200 * 1024;
export const TEXT_KINDS: ReadonlySet<string> = new Set(["txt", "csv", "md"]);
export const IMAGE_KINDS: ReadonlySet<string> = new Set(["png", "jpg"]);

export const size = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const when = (at: string) => new Date(at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
const name = (s: string) => html`<bdi>${s}</bdi>`;
const post = (me: Me, action: string, inner: Safe) => html`<form class="inline" method="post" action="${action}">${csrfField(me.csrf)}${inner}</form>`;
const from = (path: string) => html`<input type="hidden" name="from" value="${path}">`;
const back = (slug: string, label: string) => html`<p><a href="/d/${slug}">Back to ${label}</a></p>`;
const departmentName = (me: Me, slug: string) => me.departments.find((d) => d.slug === slug)?.name ?? slug.replaceAll("_", " ");

export function departmentFilesPage(me: Me, page: FilePage, query: string, top?: Safe): Safe {
  const slug = page.department.slug;
  const rows = page.files.map((f) => [
    html`<a href="/files/${f.id}">${name(f.name)}</a>`, f.kind, size(f.size), f.addedBy, when(f.addedAt), html`<a href="/files/${f.id}/download">Download</a>`,
  ]);
  const last = page.files.at(-1);
  return html`${top ?? ""}<p>Original files are kept encrypted.</p>
    <form method="get" action="/d/${slug}"><label>Name contains <input type="text" name="q" value="${query}" maxlength="200"></label><button>Search this department</button></form>
    ${table(["Name", "Kind", "Size", "Added by", "When", ""], rows)}
    ${page.more && last ? html`<p><a href="/d/${slug}?${new URLSearchParams({ ...(query ? { q: query } : {}), before: last.id }).toString()}">Older files</a></p>` : ""}
    <h2>Add a file</h2><form method="post" action="/d/${slug}/files" enctype="multipart/form-data">${csrfField(me.csrf)}
      <label>File (pdf, docx, xlsx, csv, txt, md, png or jpg; 20 MB at most) <input type="file" name="file" required></label><button>Add</button></form>
    <p><a href="/d/${slug}/bin">Bin</a> · <a href="/">Back to your departments</a></p>`;
}

export function binPage(me: Me, page: FilePage): Safe {
  const slug = page.department.slug;
  const rows = page.files.map((f) => [
    html`<a href="/files/${f.id}">${name(f.name)}</a>`, f.kind, size(f.size), f.addedBy, when(f.addedAt),
    f.removeChange ? post(me, `/files/changes/${f.removeChange}/undo`, html`${from(`/d/${slug}/bin`)}<button>Put back</button>`) : "",
  ]);
  const last = page.files.at(-1);
  return html`<p>Removed files are kept here, still encrypted. Nothing is destroyed.</p>
    ${table(["Name", "Kind", "Size", "Added by", "When", ""], rows)}
    ${page.more && last ? html`<p><a href="/d/${slug}/bin?before=${last.id}">Older files</a></p>` : ""}${back(slug, page.department.name)}`;
}

export function textPreview(data: Buffer): Safe {
  const cut = data.length > PREVIEW_BYTES;
  const text = new TextDecoder("utf-8").decode(data.subarray(0, PREVIEW_BYTES));
  return html`${cut ? html`<p class="warn">Only the first 200 KB are shown. Download the file for all of it.</p>` : ""}<pre>${text}</pre>`;
}

export function filePage(me: Me, f: FileInfo, preview: Safe | null): Safe {
  const where = departmentName(me, f.department);
  const facts = html`<p>${f.kind}, ${size(f.size)}, added by ${f.addedBy} on ${when(f.addedAt)}, in ${where}.</p>
    <p><a href="/files/${f.id}/history">History and undo</a></p>`;
  if (f.state !== "active") return html`<h2>${name(f.name)}</h2>${facts}<p class="warn">This file is in the bin. Put it back to open or change it.</p><p><a href="/d/${f.department}/bin">Bin</a></p>`;
  const shown = preview ?? (IMAGE_KINDS.has(f.kind) ? html`<p><img src="/files/${f.id}/image" alt="the file" style="max-width:100%"></p>` : html`<p>This kind is not shown here. Download it to open it.</p>`);
  const others = me.departments.filter((d) => d.slug !== f.department);
  return html`<h2>${name(f.name)}</h2>${facts}<p><a href="/files/${f.id}/download">Download</a></p>${shown}
    <h2>Rename</h2>${post(me, `/files/${f.id}/rename`, html`<input type="text" name="name" value="${f.name}" maxlength="200" required><button>Rename</button>`)}
    <h2>Move</h2>${others.length
      ? post(me, `/files/${f.id}/move`, html`<select name="department" required><option value="">Choose a department</option>${others.map((d) => html`<option value="${d.slug}">${d.name}</option>`)}</select><button>Move</button>`)
      : html`<p class="empty">You are in no other department to move it to.</p>`}
    <p><a href="/d/${f.department}/courier/send?file=${f.id}">Send to another department</a></p>
    <h2>Copy or remove</h2>${post(me, `/files/${f.id}/duplicate`, html`<button>Duplicate</button>`)} ${post(me, `/files/${f.id}/remove`, html`<button>Remove to the bin</button>`)}
    ${back(f.department, where)}`;
}

const WHAT: Record<string, string> = { added: "Added", renamed: "Renamed", moved: "Moved", duplicated: "Made as a copy", received: "Received from the Courier", sorted: "Filed from the Inbox, suggested by the File Sorter", removed: "Removed to the bin", undo: "Undid a change" };

function words(me: Me, s: FileState): Safe {
  const out: Safe[] = [];
  if (s.name !== undefined) out.push(html`named ${name(s.name)}`);
  if (s.department !== undefined) out.push(html`in ${departmentName(me, s.department)}`);
  if (s.state !== undefined) out.push(s.state === "removed" ? html`not in the list` : html`in the list`);
  return html`${out.map((w, i) => html`${i ? "; " : ""}${w}`)}`;
}

export function historyPage(me: Me, file: FileInfo, changes: FileChange[]): Safe {
  const rows = changes.map((c) => [
    c.id, when(c.at), c.by, `${WHAT[c.action] ?? c.action}${c.undoes ? ` (change ${c.undoes})` : ""}`, words(me, c.before), words(me, c.after),
    c.undoneBy ? `Undone by change ${c.undoneBy}` : post(me, `/files/changes/${c.id}/undo`, html`${from(`/files/${file.id}/history`)}<button>Undo</button>`),
  ]);
  const last = changes.at(-1);
  return html`<h2>${name(file.name)}</h2><p>A change can be undone while the file is still as that change left it.</p>
    ${table(["No.", "When", "Who", "What", "Before", "After", "Undo"], rows)}
    ${changes.length === 100 && last ? html`<p><a href="/files/${file.id}/history?before=${last.id}">Older changes</a></p>` : ""}
    <p><a href="/files/${file.id}">Back to the file</a></p>`;
}
