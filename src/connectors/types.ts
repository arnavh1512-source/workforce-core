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
  /** What may be changed out there, each time with a person's yes (ADR-0070). None: the tool only reads. */
  actions?: readonly Action[];
  /** What an admin must know before changes are allowed: which extra right the key needs. */
  changeNote?: string;
  /** Carries out one approved change. See Changing. */
  change?(r: Changing): Promise<void>;
};

export type ActionId = "set_price" | "set_stock" | "set_status" | "set_campaign";
/**
 * One thing that can be changed. What it applies to and its value now are looked up in a file this
 * tool gave, by code: an agent names the row and the new value, and cannot invent the old one.
 */
export type Action = {
  id: ActionId;
  /** Said to the agent and to people: "Change a product's price". */
  does: string;
  file: string;
  /** Which columns name the row. All of them together must fit exactly one row. */
  target: ReadonlyArray<{ name: string; column: string }>;
  /** The column with the value now. */
  value: string;
  /** What the new value must look like. The database checks the same (wf._tc_ok). */
  shape: RegExp;
  /** The shape in words, for the agent: "an amount such as 1299 or 1299.50". */
  as: string;
};
/** One approved change. `from` is what it was when the person saw it. */
export type Changing = {
  settings: Readonly<Record<string, string>>;
  secret: Readonly<Record<string, string>>;
  http: Http;
  change: { action: ActionId; target: Readonly<Record<string, string>>; from: string; to: string };
  /** The same for a request that is sent again because its answer was lost, for tools that take such a key. */
  key: string;
};
/**
 * moved: the value out there is no longer `from`, so nothing was changed. not_one: the row was not found, or more than one fits.
 * many_places: the stock lies in more than one place. rejected: the tool said no to the change itself.
 *
 * What `change` must do: find the one thing, look at its value now; if it is already `to`, return (an earlier try did it);
 * if it is not `from`, throw "moved"; then change it, once, and only that value.
 */
export type ChangeReason = "moved" | "not_one" | "many_places" | "rejected";
export class ChangeError extends Error {
  readonly reason: ChangeReason;
  constructor(reason: ChangeReason) {
    super(`the change was not made (${reason})`);
    this.reason = reason;
  }
}
/** A change an agent prepared, as it goes to the database. */
export type PreparedChange = { link: string; action: ActionId; target: Record<string, string>; from: string; to: string; why: string };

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
