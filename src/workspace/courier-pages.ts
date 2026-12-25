import { csrfField, html, postForm, type Safe } from "../console/html.ts";
import { table } from "./ui.ts";
import { IMAGE_KINDS, size, when } from "./file-pages.ts";
import type { FileInfo } from "./files.ts";
import type { Activity, Courier, Dashboard, Department, Me, Parcel, ParcelRow, ParcelStep } from "./store.ts";

/** Department dashboards and the Courier (ADR-0047). Titles, notes and reasons are people's text: always escaped. No scripts. */
const name = (s: string) => html`<bdi>${s}</bdi>`;
const post = (me: Me, action: string, inner: Safe) => postForm(me.csrf, action, inner);
const lines = (s: string) => html`<pre>${s}</pre>`;
const STATUS: Record<string, string> = { new: "New", accepted: "Accepted", returned: "Returned", withdrawn: "Withdrawn" };

const DID: Record<string, string> = {
  added: "added", received: "received from the Courier", sorted: "filed, as the File Sorter suggested,", renamed: "renamed", moved: "moved here", duplicated: "made a copy", removed: "removed to the bin", undo: "undid a change to",
  parcel_sent: "sent", parcel_accepted: "accepted", parcel_returned: "returned", parcel_withdrawn: "withdrew", parcel_undo_accept: "took back the acceptance of", parcel_undo_return: "took back the return of",
};

/** For a department's page, under its files: what waits in the Courier, and the newest activity. */
export function summary(d: Dashboard): { counts: Safe; activity: Safe } {
  const slug = d.department.slug;
  const rows = d.activity.map((a: Activity) => [
    when(a.at), a.by, DID[a.action] ?? a.action,
    html`<a href="${a.parcel ? `/parcels/${a.parcel}` : `/files/${a.file}`}">${a.title === null ? "a file now in the bin" : name(a.title)}</a>`,
  ]);
  return {
    counts: html`<p>Files: ${d.files} · <a href="/d/${slug}/courier">Courier</a>: ${d.waiting} new waiting here, <a href="/d/${slug}/courier?box=sent">${d.sentWaiting} sent and waiting</a></p>`,
    activity: html`<details class="fold activity"><summary>Newest activity</summary><div class="in">${table(["When", "Who", "Did", "What"], rows)}</div></details>`,
  };
}

const tabs = (slug: string) => html`<p><a href="/d/${slug}/courier">Inbox</a> · <a href="/d/${slug}/courier?box=sent">Sent</a> · <a href="/d/${slug}/courier/send">Send</a> · <a href="/d/${slug}">Back to the department</a></p>`;

export function courierPage(c: Courier, box: "inbox" | "sent", asked?: Safe, ask?: Safe): Safe {
  const slug = c.department.slug;
  const what = (p: ParcelRow) => html`<a href="/parcels/${p.id}">${name(p.title)}</a> (${p.kind})`;
  const rows = c.parcels.map((p) => box === "inbox"
    ? [STATUS[p.status], what(p), p.from, p.sender, when(p.sentAt), name(p.note)]
    : [STATUS[p.status], what(p), p.to, p.sender, when(p.sentAt), name(p.note), p.decidedBy ?? "", name(p.reason ?? p.answer ?? "")]);
  const last = c.parcels.at(-1);
  return html`${tabs(slug)}${asked ?? ""}<h2>${box === "inbox" ? "Inbox" : "Sent"}</h2>
    ${box === "inbox" ? html`<p>Only what other departments sent here.</p>` : ""}
    ${table(box === "inbox" ? ["Status", "What", "From", "By", "Sent", "Note"] : ["Status", "What", "To", "By", "Sent", "Note", "Decided by", "Reason or answer"], rows)}
    ${c.more && last ? html`<p><a href="/d/${slug}/courier?${new URLSearchParams({ box, before: last.id }).toString()}">Older parcels</a></p>` : ""}${ask ?? ""}`;
}

/** `only`: the file the person came from; otherwise they choose among the department's newest files. */
export function sendPage(me: Me, department: Department, targets: Department[], files: FileInfo[], only: FileInfo | null): Safe {
  const slug = department.slug;
  const to = html`<label>To department <select name="to" required><option value="">Choose a department</option>${targets.map((t) => html`<option value="${t.slug}">${t.name}</option>`)}</select></label>
    <label>Note (optional, 2,000 characters at most) <textarea name="note" maxlength="2000" rows="4"></textarea></label>`;
  const chosen = only
    ? html`<p>${name(only.name)}</p><input type="hidden" name="file" value="${only.id}">`
    : html`<label>File <select name="file">${files.map((f) => html`<option value="${f.id}">${f.name}</option>`)}</select></label>`;
  return html`${tabs(slug)}<p>The other department gets what you send, and nothing else of yours. What you send stays as it is now, even if you later rename, change or remove your file. You can withdraw it until they accept it.</p>
    <h2>Send a file</h2>${only || files.length
      ? post(me, `/d/${slug}/courier/file`, html`${chosen}${to}<button>Send the file</button>`)
      : html`<p class="empty">This department has no file to send.</p>`}
    ${files.length === 50 ? html`<p>Only the 50 newest files are listed. For another, open it and press Send to another department.</p>` : ""}
    ${only ? "" : html`<h2>Send a request</h2>${post(me, `/d/${slug}/courier/request`, html`<label>What do you need? <input type="text" name="title" maxlength="200" required></label>${to}<button>Send the request</button>`)}`}`;
}

const STEP: Record<string, string> = { sent: "Sent", accepted: "Accepted", returned: "Returned", withdrawn: "Withdrawn", undo_accept: "Took back the acceptance", undo_return: "Took back the return" };

export function parcelPage(me: Me, p: Parcel, preview: Safe | null): Safe {
  const openable = p.receiver && p.file && (p.status === "new" || p.status === "accepted");
  const content = !openable
    ? ""
    : html`<p><a href="/parcels/${p.id}/download">Download</a></p>${preview ?? (IMAGE_KINDS.has(p.file!.kind) ? html`<p><img src="/parcels/${p.id}/image" alt="the file"></p>` : html`<p>This kind is not shown here. Download it to open it.</p>`)}`;
  const decide = p.receiver && p.status === "new"
    ? html`<h2>Accept</h2>${post(me, `/parcels/${p.id}/accept`, p.kind === "file"
        ? html`<p>A copy is added to ${p.to.name}'s files.</p><button>Accept</button>`
        : html`<label>Answer (optional) <textarea name="answer" maxlength="2000" rows="4"></textarea></label><button>Accept</button>`)}
      <h2>Return</h2>${post(me, `/parcels/${p.id}/return`, html`<label>Why does it go back? <input type="text" name="reason" maxlength="500" required></label><button>Return it</button>`)}`
    : "";
  const withdraw = p.isSender && p.status === "new"
    ? html`<h2>Withdraw</h2>${post(me, `/parcels/${p.id}/withdraw`, html`<p>${p.to.name} no longer sees it. To undo this, send it again.</p><button>Withdraw</button>`)}`
    : "";
  const undo = (s: ParcelStep) =>
    s.undoneBy ? `Undone by step ${s.undoneBy}`
      : p.receiver && (s.action === "accepted" || s.action === "returned")
        ? post(me, `/parcels/changes/${s.id}/undo`, html`<input type="hidden" name="parcel" value="${p.id}"><button>Undo</button>`)
        : "";
  const rows = p.history.map((s) => [s.id, when(s.at), s.by, STEP[s.action] ?? s.action, name(s.note ?? ""), undo(s)]);
  return html`<h2>${name(p.title)}</h2>
    <p>${p.kind === "file" ? html`A file (${p.file!.kind}, ${size(p.file!.size)})` : "A request"} from ${p.from.name} to ${p.to.name}, sent by ${p.sender}, ${when(p.sentAt)}.</p>
    <p><strong>${STATUS[p.status]}</strong>${p.decidedBy ? html` by ${p.decidedBy}, ${when(p.decidedAt!)}` : ""}.</p>
    ${p.note ? html`<h2>Note</h2>${lines(p.note)}` : ""}
    ${p.reason ? html`<h2>Reason for the return</h2>${lines(p.reason)}` : ""}
    ${p.answer ? html`<h2>Answer</h2>${lines(p.answer)}` : ""}
    ${content}
    ${p.copy ? html`<p><a href="/files/${p.copy}">The copy in ${p.to.name}'s files</a></p>` : ""}
    ${decide}${withdraw}
    <h2>History</h2><p>Accepting can be undone while the copy is unchanged; returning, until the sender sends it again. Sending is undone by withdrawing.</p>
    ${table(["No.", "When", "Who", "What", "Words", "Undo"], rows)}
    <p>${p.receiver ? html`<a href="/d/${p.to.slug}/courier">${p.to.name} inbox</a> ` : ""}${p.isSender ? html`<a href="/d/${p.from.slug}/courier?box=sent">${p.from.name} sent</a>` : ""}</p>`;
}
