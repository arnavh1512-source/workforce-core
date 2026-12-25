/** Reads the files of one Google Drive folder that the company shared with its own service account (ADR-0069). */
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { z } from "zod";
import { day } from "./csv.ts";
import { ToolError, type Http, type HttpAnswer, type Tool, type ToolFile } from "./types.ts";

const NAME = "Google Drive folder";
// Fixed here: an address inside the key file could send our signed request anywhere.
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3/files";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const MB = 1024 * 1024;
const MAX_FILES = 50, MAX_FILE = 20 * MB, MAX_ALL = 100 * MB, MAX_PAGES = 20;

const EXPORTS: Record<string, { type: string; ending: string }> = {
  "application/vnd.google-apps.spreadsheet": { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ending: ".xlsx" },
  "application/vnd.google-apps.document": { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ending: ".docx" },
};
const DOWNLOADS = /\.(csv|xlsx|pdf|docx|txt|md)$/i;

// Only these letters, so that an ID is safe in an address and in a search.
const ID = "[A-Za-z0-9_-]{8,200}";
const LINK = new RegExp(`^(?:(${ID})|https://drive\\.google\\.com/drive/(?:u/\\d+/)?folders/(${ID})/?(?:\\?[^\\s#]*)?)$`);
export function driveFolderId(typed: string): string | null {
  const m = LINK.exec(typed.trim());
  return m?.[1] ?? m?.[2] ?? null;
}

const KeyFile = z.object({ type: z.literal("service_account"), client_email: z.string().min(3), private_key: z.string().min(1) });
const Token = z.object({ access_token: z.string().regex(/^[\x21-\x7e]+$/) });
const Folder = z.object({ name: z.string(), mimeType: z.string() });
const Item = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/), name: z.string(), mimeType: z.string(), size: z.string().regex(/^\d+$/).optional() });
const List = z.object({ files: z.array(Item), nextPageToken: z.string().optional(), incompleteSearch: z.boolean().optional() });
const Refusal = z.object({ error: z.object({ errors: z.array(z.object({ reason: z.string().optional() })).optional() }) });

function fit<T>(shape: z.ZodType<T>, value: unknown): T {
  const r = shape.safeParse(value);
  if (!r.success) throw new ToolError("changed");
  return r.data;
}

function account(text: string): { email: string; key: KeyObject } {
  try {
    const f = KeyFile.parse(JSON.parse(text));
    const key = createPrivateKey(f.private_key);
    if (key.asymmetricKeyType !== "rsa") throw new Error("not rsa");
    return { email: f.client_email, key };
  } catch {
    // The parser's own words can quote the key, so they stop here.
    throw new ToolError("settings");
  }
}

async function signIn(http: Http, keyFile: string, now: Date): Promise<string> {
  const { email, key } = account(keyFile);
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const iat = Math.floor(now.getTime() / 1000);
  const signed = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: TOKEN_URL, iat, exp: iat + 3600 })}`;
  const assertion = `${signed}.${sign("RSA-SHA256", Buffer.from(signed), key).toString("base64url")}`;
  const a = await http(TOKEN_URL, {
    method: "POST", see: [400], headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  });
  if (a.status === 400) throw new ToolError("refused");
  return fit(Token, a.json()).access_token;
}

/** Google also says "too many requests" with 403. That is not a refusal: taking it for one would bin good files. */
function checkBusy(a: HttpAnswer): void {
  let body: unknown;
  try {
    body = a.json();
  } catch {
    return;
  }
  const r = Refusal.safeParse(body);
  if (r.success && r.data.error.errors?.some((e) => /ratelimit|quota/i.test(e.reason ?? ""))) throw new ToolError("unreachable");
}

/** A name the workspace accepts (wf._ws_file_name_ok): no line breaks, slashes or letters that turn the reading order. */
function clean(name: string): string {
  return name
    .replace(/\p{Surrogate}/gu, "")
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[/\\]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}
/** At most 200 characters, the ending kept. */
function fileName(base: string, mark: string, ending: string): string {
  const tail = `${mark}${ending}`;
  const head = [...base].slice(0, 200 - [...tail].length).join("").trim();
  return `${head || "file"}${tail}`;
}

type Entry = { id: string; base: string; ending: string; size: number; exportAs: string | null };

/** Same file, same name, whatever order Google lists them in. */
function uniqueNames(entries: readonly Entry[]): Map<string, string> {
  const marks = [() => "", (id: string) => ` (${id.slice(-6)})`, (id: string) => ` (${id})`];
  const level = new Map(entries.map((e) => [e.id, 0]));
  const name = (e: Entry) => fileName(e.base, marks[level.get(e.id)!]!(e.id), e.ending);
  // Our own "about" file has this name already.
  const reserved = `${NAME} - about this data.txt`.toLowerCase();
  for (let round = 1; round < marks.length; round++) {
    const seen = new Map<string, number>([[reserved, 1]]);
    for (const e of entries) seen.set(name(e).toLowerCase(), (seen.get(name(e).toLowerCase()) ?? 0) + 1);
    const twice = entries.filter((e) => seen.get(name(e).toLowerCase())! > 1);
    for (const e of twice) level.set(e.id, round);
  }
  return new Map(entries.map((e) => [e.id, name(e)]));
}

const SKIPPED = {
  folder: ["folder (we do not look inside it)", "folders (we do not look inside them)"],
  photo: ["photo", "photos"],
  video: ["video", "videos"],
  slides: ["slide show", "slide shows"],
  shortcut: ["shortcut", "shortcuts"],
  other: ["file of a kind we cannot read", "files of a kind we cannot read"],
  large: ["file over 20 MB", "files over 20 MB"],
  refused: ["file Google did not let us read (Google files over 10 MB cannot be taken)", "files Google did not let us read (Google files over 10 MB cannot be taken)"],
  gone: ["file that was gone", "files that were gone"],
} as const;
type Skip = keyof typeof SKIPPED;

function kindOf(type: string): Skip {
  if (type === FOLDER_TYPE) return "folder";
  if (type === "application/vnd.google-apps.shortcut") return "shortcut";
  if (/presentation|powerpoint/.test(type)) return "slides";
  if (type.startsWith("image/")) return "photo";
  if (type.startsWith("video/")) return "video";
  return "other";
}

export const googleDrive: Tool = {
  id: "google_drive",
  name: NAME,
  homes: "any",
  gives: "The files in one folder of your Google Drive.",
  steps: [
    "Open console.cloud.google.com with your company's Google account. Make a new project, or pick your company's own.",
    "In that project, turn on the Google Drive API.",
    "In that project, make a service account. It is a robot account that only reads what you share with it.",
    "Open the service account, make a new key of type JSON, and keep the file that downloads.",
    "In Google Drive, share only the one folder you want us to read with the service account's email address, as Viewer.",
    "Copy the folder's link into the box here. Open the key file, copy everything in it, and paste it into the key box.",
  ],
  warn: "Keep the key file private. It can open whatever you share with this robot account, so share only this one folder.",
  fields: [
    { name: "folder", label: "Folder link", secret: false, shape: LINK, help: "Open the folder in Google Drive and copy the address from the top of the page." },
    { name: "account", label: "Key file (JSON)", secret: true, long: true, shape: /^(?=[\s\S]{2,15000}$)\{[\s\S]*\}$/, help: "Paste everything in the key file, from { to }." },
  ],
  hosts: () => ["oauth2.googleapis.com", "www.googleapis.com"],
  async read({ settings, secret, http, now }) {
    const folder = driveFolderId(settings["folder"] ?? "");
    if (!folder) throw new ToolError("settings");
    const token = await signIn(http, secret["account"] ?? "", now);
    const get = async (url: string, query: Record<string, string>, see: number[] = []) => {
      const a = await http(url, { headers: { authorization: `Bearer ${token}` }, query, see: [403, ...see] });
      if (a.status === 403) {
        checkBusy(a);
        if (!see.includes(404)) throw new ToolError("no_access");
      }
      return a;
    };

    const meta = fit(Folder, (await get(`${API}/${folder}`, { fields: "id,name,mimeType", supportsAllDrives: "true" })).json());
    if (meta.mimeType !== FOLDER_TYPE) throw new ToolError("not_found");

    const skipped = new Map<Skip, number>();
    const skip = (k: Skip) => skipped.set(k, (skipped.get(k) ?? 0) + 1);
    const entries: Entry[] = [];
    let complete = true, page: string | undefined;
    for (let n = 1; ; n++) {
      const list = fit(List, (await get(API, {
        q: `'${folder}' in parents and trashed = false`,
        fields: "nextPageToken,incompleteSearch,files(id,name,mimeType,size,modifiedTime)",
        pageSize: "100", orderBy: "modifiedTime desc", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
        ...(page ? { pageToken: page } : {}),
      })).json());
      if (list.incompleteSearch) complete = false;
      for (const f of list.files) {
        const name = clean(f.name), size = Number(f.size ?? 0);
        const native = Object.hasOwn(EXPORTS, f.mimeType) ? EXPORTS[f.mimeType]! : null;
        if (native) {
          const base = name.toLowerCase().endsWith(native.ending) ? name.slice(0, -native.ending.length) : name;
          entries.push({ id: f.id, base, ending: native.ending, size: 0, exportAs: native.type });
          continue;
        }
        const ending = DOWNLOADS.exec(name)?.[0];
        if (!ending || f.mimeType.startsWith("application/vnd.google-apps.")) skip(kindOf(f.mimeType));
        else if (size > MAX_FILE) skip("large");
        else entries.push({ id: f.id, base: name.slice(0, -ending.length), ending, size, exportAs: null });
      }
      page = list.nextPageToken;
      if (!page) break;
      if (n >= MAX_PAGES) {
        complete = false;
        break;
      }
    }

    const names = uniqueNames(entries);
    const files: ToolFile[] = [];
    let all = 0, left = 0;
    for (const [i, e] of entries.entries()) {
      if (files.length >= MAX_FILES || all + e.size > MAX_ALL) {
        left = entries.length - i;
        break;
      }
      let a: HttpAnswer;
      try {
        a = e.exportAs
          ? await get(`${API}/${e.id}/export`, { mimeType: e.exportAs }, [404])
          : await get(`${API}/${e.id}`, { alt: "media", supportsAllDrives: "true" }, [404]);
      } catch (err) {
        if (!(err instanceof ToolError) || err.reason !== "too_big") throw err;
        skip("large");
        continue;
      }
      if (a.status === 403) skip("refused");
      else if (a.status === 404) skip("gone");
      else if (a.bytes.length > MAX_FILE) skip("large");
      else if (all + a.bytes.length > MAX_ALL) {
        left = entries.length - i;
        break;
      } else {
        all += a.bytes.length;
        files.push({ name: names.get(e.id)!, data: a.bytes });
      }
    }
    // A file we could not take may be one we took before: that copy stays.
    if (left || skipped.has("refused") || skipped.has("large")) complete = false;

    const about = [
      `These are files from the Google Drive folder "${clean(meta.name).slice(0, 100)}", as they were on ${day(now)}.`,
      "Only files right inside this folder are read. Google Sheets come as Excel files and Google Docs as Word files.",
    ];
    if (skipped.size) about.push(`Left out: ${(Object.keys(SKIPPED) as Skip[]).filter((k) => skipped.has(k)).map((k) => `${skipped.get(k)} ${SKIPPED[k][skipped.get(k) === 1 ? 0 : 1]}`).join(", ")}.`);
    if (left) about.push(`We read the newest files first and stop at ${MAX_FILES} files or 100 MB. ${left} more ${left === 1 ? "file was" : "files were"} not read.`);
    return { files, about, complete };
  },
};
