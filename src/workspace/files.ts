import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { maskAll } from "./extract.ts";
import { CHECK_VERSION, type Checked } from "./file-check.ts";
import type { TableShape } from "./file-questions.ts";
import { checkInThread, readAndMask } from "./read-file.ts";
import { newDataKey, openBlob, readKeyRing, rowSketchKey, sealAiKey, sealBlob, sealToolKey, unwrapDataKey, wrapDataKey } from "./file-crypto.ts";
import { fileKind, type Kind } from "./file-kind.ts";
import { tokenHash, type Department } from "./store.ts";
import { callFn } from "../console/db.ts";

/**
 * Company files (ADR-0043): the only place content is encrypted and opened.
 * The pages use it, and later steps (File Sorter, Courier) can too. Every call
 * takes the person's session token; the database decides what they may do.
 */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_NAME = 200;

export type FileInfo = { id: string; department: string; name: string; kind: Kind; size: number; addedBy: string; addedAt: string; state: "active" | "removed"; removeChange?: number | null };
export type FilePage = { department: Department; files: FileInfo[]; more: boolean };
export type FileState = { name?: string; department?: string; state?: string };
export type FileChange = { id: number; at: string; action: string; by: string; before: FileState; after: FileState; undoes: number | null; undoneBy: number | null };

export class FileTooLarge extends Error {}

type KeyRow = { company: string; version: number; wrapped: Buffer; master_version: number };

export class WorkspaceFiles {
  private readonly pool: Pool;
  private readonly keyFile: string;
  constructor(pool: Pool, keyFile: string) {
    this.pool = pool;
    this.keyFile = keyFile;
  }

  private async call<T>(fn: string, ...args: unknown[]): Promise<T> {
    return callFn<T>(this.pool, fn, args);
  }

  list = (session: string, department: string, query: string | null = null, before: string | null = null) => this.call<FilePage>("ws_file_list", tokenHash(session), department, query, before);
  bin = (session: string, department: string, before: string | null = null) => this.call<FilePage>("ws_file_bin", tokenHash(session), department, before);
  info = (session: string, file: string) => this.call<FileInfo>("ws_file_info", tokenHash(session), file);
  history = (session: string, file: string, before: number | null = null) => this.call<{ file: FileInfo; changes: FileChange[] }>("ws_file_history", tokenHash(session), file, before);
  rename = (session: string, file: string, name: string) => this.call<string>("ws_file_rename", tokenHash(session), file, name);
  move = (session: string, file: string, department: string) => this.call<string>("ws_file_move", tokenHash(session), file, department);
  duplicate = (session: string, file: string) => this.call<string>("ws_file_duplicate", tokenHash(session), file);
  remove = (session: string, file: string) => this.call<string>("ws_file_remove", tokenHash(session), file);
  undo = (session: string, change: number) => this.call<string>("ws_file_undo", tokenHash(session), change);

  /** The company's data key, made and stored (wrapped) the first time one is needed. */
  private async dataKey(session: string): Promise<{ company: string; version: number; key: Buffer }> {
    const ring = readKeyRing(this.keyFile); // read each time, so a rotation needs no restart
    const hash = tokenHash(session);
    let row = (await this.pool.query<KeyRow>(`SELECT * FROM wf.ws_file_key($1)`, [hash])).rows[0];
    if (!row) {
      const { company } = await this.call<{ company: string }>("ws_me", hash);
      const made = wrapDataKey(ring, company, newDataKey());
      // Two first uploads at once: the database keeps one key and hands that one to both.
      row = (await this.pool.query<KeyRow>(`SELECT * FROM wf.ws_file_key_set($1, $2, $3)`, [hash, made.wrapped, made.masterVersion])).rows[0]!;
    }
    // Read again: if the key file changed while we were busy, fail now rather than store content under a lost key.
    return { company: row.company, version: row.version, key: unwrapDataKey(readKeyRing(this.keyFile), row.company, row.wrapped, row.master_version) };
  }

  /** Seals the company's AI key for storing (ADR-0057). Nothing here can read it back from the database. */
  async sealAiKey(session: string, plain: string): Promise<{ version: number; nonce: Buffer; content: Buffer }> {
    const { company, version, key } = await this.dataKey(session);
    return { version, ...sealAiKey(key, company, version, Buffer.from(plain)) };
  }

  /** Seals a connected tool's key for storing (ADR-0069). The site has no way to get it back. */
  async sealToolKey(session: string, tool: string, plain: string): Promise<{ version: number; nonce: Buffer; content: Buffer }> {
    const { company, version, key } = await this.dataKey(session);
    return { version, ...sealToolKey(key, company, tool, version, Buffer.from(plain)) };
  }

  /** Decides the kind from content and name, encrypts, stores, and checks whether it can be trusted. Returns the file's id. */
  async add(session: string, department: string, name: string, data: Buffer): Promise<string> {
    if (data.length > MAX_FILE_BYTES) throw new FileTooLarge("a file is 20 MB at most");
    const kind = fileKind(name, data);
    const { company, version, key } = await this.dataKey(session);
    const blob = randomUUID();
    const sealed = sealBlob(key, company, blob, version, data);
    const id = await this.call<string>("ws_file_add", tokenHash(session), department, name, kind, blob, version, sealed.nonce, sealed.content);
    await this.check(session, id, kind, data, key);
    return id;
  }

  /**
   * Puts a file in the person's Inbox (ADR-0048): encrypted like any file, with
   * its masked text for the File Sorter. `department` null: dropped on the home page.
   */
  async addToInbox(session: string, department: string | null, name: string, data: Buffer): Promise<string> {
    if (data.length > MAX_FILE_BYTES) throw new FileTooLarge("a file is 20 MB at most");
    const kind = fileKind(name, data);
    const read = await readAndMask(kind, data);
    const { company, version, key } = await this.dataKey(session);
    const blob = randomUUID();
    const sealed = sealBlob(key, company, blob, version, data);
    const safeName = maskAll(name.trim()) ?? `file.${kind}`;
    const id = await this.call<string>("ws_inbox_add", tokenHash(session), department, name, kind, blob, version, sealed.nonce, sealed.content, safeName.slice(0, 300), read.text, read.unreadable);
    await this.check(session, id, kind, data, key);
    return id;
  }

  /** Checks a file and keeps the result with its content. The file is already stored, so nothing here may fail its upload. */
  private async check(session: string, id: string, kind: Kind, data: Buffer, key: Buffer): Promise<Checked | null> {
    try {
      const c = await checkInThread(kind, data, rowSketchKey(key));
      return await this.call<Checked>("ws_file_check_set", tokenHash(session), id, c.version, c.readable, c.rows, JSON.stringify(c.findings), c.period && JSON.stringify(c.period), c.head, c.sketch, c.columns && JSON.stringify(c.columns));
    } catch (err) {
      console.error(`workspace file check error: ${(err as { code?: string }).code ?? (err as Error).name}`);
      return null;
    }
  }

  /** What the check found in a file or in one's own Inbox file; one that was never checked (older, or from a connected tool) is checked now. */
  async checked(session: string, id: string, inbox = false): Promise<Checked> {
    const had = await this.call<Checked>("ws_file_check", tokenHash(session), id);
    if ((had.check && had.check.version >= CHECK_VERSION) || !had.mayCheck) return had;
    try {
      const f = await (inbox ? this.openItem(session, id) : this.open(session, id));
      return (await this.check(session, id, f.kind, f.data, (await this.dataKey(session)).key)) ?? had;
    } catch {
      return had; // its page must still open, to rename it or take it away
    }
  }

  /** What the newest tables hold, of one department or of all I may open; never which file. */
  tables = (session: string, department: string | null = null) => this.call<TableShape[]>("ws_file_questions", tokenHash(session), department);

  /** How many problems each of these files has; one that is not there was not checked. */
  problems = (session: string, ids: string[]) => this.call<Record<string, number>>("ws_file_checks", tokenHash(session), ids);

  /** An Inbox file in the clear, for the person who added it. */
  openItem = (session: string, item: string) => this.opened("ws_inbox_content", session, item);

  /** A file left waiting in someone else's Inbox, for an admin who pressed "Show". */
  openLeft = (session: string, item: string) => this.opened("ws_left_content", session, item);

  /** The content in the clear. For an admin from outside the department the database records this. */
  open = (session: string, file: string) => this.opened("ws_file_content", session, file);

  /** A list for the figures of "Find my money" (ADR-0095): for an admin, and written in Changes once when they are made. */
  openForFigures = (session: string, file: string) => this.opened("ws_find_content", session, file);

  /** One stored thing for the company's own copy (ADR-0099): an admin, within two hours of confirming it is them. By its contents' id. */
  openForCopy = async (session: string, blob: string): Promise<Buffer> => (await this.opened("ws_leave_file", session, blob)).data;

  /** A parcel's snapshot in the clear, for the receiving department only (ADR-0047). */
  openParcel = (session: string, parcel: string) => this.opened("ws_parcel_content", session, parcel);

  private async opened(fn: "ws_file_content" | "ws_find_content" | "ws_leave_file" | "ws_parcel_content" | "ws_inbox_content" | "ws_left_content", session: string, id: string): Promise<{ name: string; kind: Kind; data: Buffer }> {
    const r = (
      await this.pool.query<{ company: string; blob_id: string; key_version: number; wrapped: Buffer; master_version: number; nonce: Buffer; content: Buffer; name: string; kind: Kind }>(
        `SELECT * FROM wf.${fn}($1, $2)`, [tokenHash(session), id])
    ).rows[0]!;
    const key = unwrapDataKey(readKeyRing(this.keyFile), r.company, r.wrapped, r.master_version);
    return { name: r.name, kind: r.kind, data: openBlob(key, r.company, r.blob_id, r.key_version, r.nonce, r.content) };
  }
}
