/**
 * Connected tools (ADR-0069). A tool reads what one company has in its own account and gives
 * it back as files of the department the tool belongs to; the agents then answer from files,
 * as always. A tool never changes anything out there, never sees another company and never
 * keeps anything: settings and key come in, files go out.
 */
export type Department = string;
export type Field = {
  name: string;
  label: string;
  /** Sealed, never shown again, never logged. Everything else is shown on the page. */
  secret: boolean;
  optional?: boolean;
  /** A text of many lines, such as a key file. */
  long?: boolean;
  help?: string;
  /** The whole value, trimmed. What does not match is refused before anything is stored. */
  shape: RegExp;
};
export type ToolFile = { name: string; data: Buffer };
export type ToolData = {
  files: ToolFile[];
  /** Plain sentences for the agent and the reader: what this is, from when until when, what is left out. */
  about: string[];
  /** False: there was more than could be read, so a file that is missing now may still exist. */
  complete: boolean;
};
export type Reading = { settings: Readonly<Record<string, string>>; secret: Readonly<Record<string, string>>; http: Http; now: Date };
export type Tool = {
  id: string;
  name: string;
  /** Where it may be connected; "any" is every department with files. The database has the same rule (wf._lk_home). */
  homes: readonly Department[] | "any";
  /** One line: what the department gets. */
  gives: string;
  /** How a person without technical knowledge gets the key, step by step. */
  steps: readonly string[];
  /** Said before the key is typed, where a key can do more than read. */
  warn?: string;
  fields: readonly Field[];
  /** The only hosts a reading may talk to. */
  hosts(settings: Readonly<Record<string, string>>): readonly string[];
  read(r: Reading): Promise<ToolData>;
};

/**
 * refused: the key is wrong or withdrawn. no_access: the key works but may not read this.
 * not_found: no such shop, folder or account. unreachable: no answer, busy, or their fault; try later.
 * changed: an answer we do not understand. too_big: more than we take. settings: what was typed cannot work.
 */
export type ToolReason = "refused" | "no_access" | "not_found" | "unreachable" | "changed" | "too_big" | "settings";
/** Carries a reason and nothing else: an outside answer may quote the key, so its words go no further. */
export class ToolError extends Error {
  readonly reason: ToolReason;
  constructor(reason: ToolReason) {
    super(`the tool could not be read (${reason})`);
    this.reason = reason;
  }
}

export type HttpRequest = {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** Added to the address, encoded. */
  query?: Record<string, string>;
  body?: string;
  /** Status codes the tool wants to see itself; otherwise every answer that is not 2xx throws a ToolError. */
  see?: readonly number[];
};
export type HttpAnswer = { status: number; headers: Headers; bytes: Buffer; /** Throws ToolError("changed") when it is not JSON. */ json(): unknown };
export type Http = (url: string, r?: HttpRequest) => Promise<HttpAnswer>;
