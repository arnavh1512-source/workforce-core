import type { ResultData } from "./export/document.ts";
import type { Findable } from "./messenger.ts";
import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import type { Quote } from "../maker/owner.ts";
import type { Request } from "../maker/spec.ts";
import { callFn } from "../console/db.ts";
import type { ChangeReason, ToolReason } from "../connectors/types.ts";

/**
 * The workspace site's only way into the database (ADR-0042): one call per
 * wf.ws_* function, on a login that is a member of wf_member and nothing else.
 * Raw tokens stay here and in the browser; the database gets their SHA-256.
 */
export type Passwords = {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
};

export const newToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export type Department = { slug: string; name: string };
export type Me = { userId: string; company: string; companyName: string; email: string; name: string; isAdmin: boolean; csrf: string; departments: Department[]; /** switched off by the app's owner (0067); `mine`: I am in it */ offDepartments?: Array<Department & { mine: boolean }>; /** set by the site: passkeys work at this address */ passkeys?: boolean; /** set by the site: it has the town (ADR-0083) */ town?: boolean };
export type Person = { id: string; email: string; name: string; isAdmin: boolean; status: "invited" | "active" | "disabled"; departments: string[] };
export type State = { status?: string; isAdmin?: boolean; name?: string; departments?: string[]; department?: string; file?: string; parcel?: string; reason?: string; kind?: string | null; agent?: string; limit?: number; help?: string; files?: number; to?: string; rule?: string };
export type LeftPerson = { id: string; name: string; email: string; status: string; count: number };
export type Left = { person: { id: string; name: string; email: string; status: string }; count: number; shown: boolean; files: Array<{ kind: string; size: number; addedAt: string; id: string | null; name: string | null }> };
export type ParcelStatus = "new" | "accepted" | "returned" | "withdrawn";
type ParcelFacts = { id: string; kind: "file" | "request"; title: string; note: string; sender: string; sentAt: string; status: ParcelStatus; decidedBy: string | null; decidedAt: string | null; reason: string | null; answer: string | null };
export type ParcelRow = ParcelFacts & { from: string; to: string };
export type ParcelStep = { id: number; at: string; action: string; by: string; note: string | null; undoes: number | null; undoneBy: number | null };
/** `receiver` and `isSender`: which side the person is on. `copy` (the accepted file) is for the receiving side only. */
export type Parcel = ParcelFacts & { from: Department; to: Department; file: { name: string; kind: string; size: number } | null; receiver: boolean; isSender: boolean; copy: string | null; history: ParcelStep[] };
export type Courier = { department: Department; parcels: ParcelRow[]; more: boolean };
export type Activity = { at: string; action: string; title: string | null; file: string | null; parcel: string | null; by: string };
export type Dashboard = { department: Department; files: number; waiting: number; sentWaiting: number; activity: Activity[] };
/** Asking another department for a file (ADR-0074). `to`: the department named; `from`: where it came from. */
export type WantedState = "open" | "arrived" | "declined" | "none" | "withdrawn" | "expired" | "gone";
export type Wanted = { id: string; what: string; byAgent: boolean; at: string; state: WantedState; reason: string | null; to: string | null; from: string | null; parcel: string | null; file: string | null };
export type WantedWaiting = { id: string; from: string; asker: string; what: string; byAgent: boolean; at: string; around: boolean; fromSlug?: string };
export type WantedSent = { id: string; from: string; asker: string; what: string; at: string; name: string; parcel: string; undo: boolean };
export type StopStatus = { stopped: boolean; byOwner: boolean; byCompany: boolean; at: string | null; reason: string | null };
export type Notice = { id: number; at: string; kind: string; security: boolean; text: string; department: string | null };
export type Device = { id: string; name: string; added: string; lastUsed: string | null };
export type StoredKey = { publicKey: string; handle: string };
export type MyPasskeys = { email: string; name: string; handle: string; csrf: string; shared: boolean; enrolOnly: boolean; via: "password" | "passkey" | "code"; required: boolean; codesLeft: number; exclude: string[]; devices: Device[] };
export type SigninRules = { rule: "either" | "admin_passkey" | "passkey_only"; adminsWithout: string[] };
export type KeptDevices = { allowed: boolean; devices: Array<{ id: string; device: string; since: string; lastUsed: string; until: string; current: boolean }> };
export type Change = { id: number; at: string; action: string; by: string | null; target: string | null; before: State | null; after: State | null; undoes: number | null; undoneBy: number | null; undoable: boolean };

export type MyFeedback = { id: number; date: string; rating: number; topic: string; text: string; withdrawn: boolean; question: string | null; answer: string | null; inReview: boolean };
export type CompanyFeedback = { id: number; date: string; rating: number; topic: string; text: string | null; answer: string | null; withdrawn: boolean };

export type AiKeyState = { set: boolean; last4?: string; setAt?: string; status?: "untested" | "working" | "not_working"; testedAt?: string | null; testing?: boolean };

export type ToolState = { id: string; tool: string; settings: Record<string, string>; status: "new" | "working" | "not_working"; reason: "refused" | "no_access" | "not_found" | "unreachable" | "changed" | "too_big" | "settings" | "no_space" | "crashed" | null; syncedAt: string | null; reading: boolean; setAt: string; setBy: string; mayChange: boolean };
/** A change in a connected tool as wf._tc_json gives it (ADR-0070). `by`: who said yes or no. */
export type ToolChange = {
  id: string; tool: string; action: string; target: Record<string, string>; from: string; to: string; why: string;
  state: "prepared" | "approved" | "done" | "failed" | "declined";
  reason: ChangeReason | ToolReason | "crashed" | "not_allowed" | null;
  preparedAt: string; decidedAt: string | null; doneAt: string | null; by: string | null;
  isUndo: boolean; undone: "no" | "prepared" | "approved" | "done" | "failed" | "declined";
  /** Prepared more than a week ago. */
  old: boolean;
  /** The tool is still connected and may still be changed. */
  connected: boolean;
};

export type HelpStatus = { unread: number; outage: string | null };
export type HelpRow = { id: string; severity: string; state: "open" | "closed"; date: string; mine: boolean; by: string | null; first: string; unread: boolean };
export type HelpThreadView = {
  id: string; severity: string; state: "open" | "closed"; area: string; symptom: string; topic: string | null; asks: string[]; context: Record<string, string>;
  date: string; sent: boolean; closedBy: string | null; mine: boolean; by: string | null;
  known: { status: string; resolved: boolean } | null; file: { kind: string; size: number; deleted: boolean } | null;
  messages: Array<{ id: number; author: "person" | "owner"; text: string | null; at: string; read: boolean }>;
};

/** The AI money page (ADR-0059). Money is whole millionths of a dollar; the rupee rate is paise for one dollar. */
export type MoneyJob = {
  job: string; at: string; department: string; departmentName: string; micro: number; test: boolean; unknown: boolean; models: string[];
  state: "waiting" | "working" | "done" | "failed"; hidden: boolean; regular: boolean; question: string | null;
  results: Array<{ id: string; title: string; agent: string; level: string }>;
};
export type Money = {
  month: string; months: string[]; rate: { paise: number; day: string } | null;
  total: { monthMicro: number; allMicro: number; since: string | null; testJobs: number; unmatchedMicro: number } | null;
  limit: { capMicro: number; ceilingMicro: number; ownMicro: number | null; usedMicro: number; waiting: boolean; enforced: boolean } | null;
  credit: { how: "credit_loaded" | "credit_left"; amountMicro: number; day: string | null; at: string; usedMicro: number; leftMicro: number } | null;
  departments: Array<{ department: string; name: string; micro: number; jobs: number }>;
  jobs: MoneyJob[];
};
export type MoneyCost = { micro: number; test: boolean; unknown: boolean; shared: number };
/** Where this person is in the tour, what of the first things is done, and the practice tasks (ADR-0061). */
export type Tour = {
  state: "active" | "skipped" | "done"; step: string; dismissed: boolean;
  /** A company admin's list; null for everyone else. */
  checklist: { people: boolean; key: boolean; files: boolean; task: boolean; decision: boolean } | null;
  practice: Array<{ department: string; mine: boolean }>;
};

/** What a person said one result was worth, as wf._wo_json gives it (ADR-0071). Money is whole paise. */
export type WorthSaid = { id: string; result: string; minutes: number; moneyPaise: number | null; moneyKind: "saved" | "earned" | null; how: string | null; by: string; at: string; confirmed: boolean };
export type WorthOf = { ask: boolean; said: (WorthSaid & { mine: boolean }) | null };
export type WorthMonth = { month: string; answers: number; said: number; minutes: number; savedPaise: number; earnedPaise: number };
export type WorthItem = WorthSaid & { title: string; department: string; departmentName: string; month: string };
export type Worth = {
  months: WorthMonth[];
  items: WorthItem[];
  /** Both null for anyone but a company admin. `by` and `at` are missing when nothing was ever chosen. */
  costs: { ai: Array<{ month: string; micro: number }>; monthlyPaise: number | null } | null;
  sharing: { totals: boolean; mayName: boolean; quote: string | null; by?: string; at?: string } | null;
};

export class WorkspaceStore {
  private readonly pool: Pool;
  constructor(pool: Pool) {
    this.pool = pool;
  }

  private async call<T>(fn: string, ...args: unknown[]): Promise<T> {
    return callFn<T>(this.pool, fn, args);
  }

  async loginLookup(company: string, email: string): Promise<{ userId: string | null; passwordHash: string | null }> {
    const r = (await this.pool.query(`SELECT user_id, password_hash FROM wf.ws_login_lookup($1, $2)`, [company, email])).rows[0]!;
    return { userId: r.user_id, passwordHash: r.password_hash };
  }
  loginFailed = (company: string, why: "wrong" | "rate_limited") => this.call<void>("ws_login_failed", company, why);
  sessionCreate = (userId: string, passwordHash: string, token: string, csrf: string) => this.call<void>("ws_session_create", userId, passwordHash, tokenHash(token), csrf);
  invitePeek = (token: string) => this.call<{ company: string; companyName: string; email: string; purpose: "invite" | "reset" }>("ws_invite_peek", tokenHash(token));
  inviteAccept = (token: string, passwordHash: string) => this.call<void>("ws_invite_accept", tokenHash(token), passwordHash);

  /** A visitor's request (ADR-0085): no session, and it looks at no company. */
  accessAsk = (a: { company: string; name: string; email: string; departments: string[]; message: string }) => this.call<void>("ws_access_ask", a.company, a.name, a.email, a.departments, a.message);

  // Everything below is asked with the session token; the database works out who that is.
  me = (session: string) => this.call<Me>("ws_me", tokenHash(session));
  department = (session: string, slug: string) => this.call<Department>("ws_department", tokenHash(session), slug);
  sessionEnd = (session: string) => this.call<void>("ws_session_end", tokenHash(session));
  sessionEndAll = (session: string) => this.call<void>("ws_session_end_all", tokenHash(session));
  myPasswordHash = (session: string) => this.call<string>("ws_my_password_hash", tokenHash(session));
  changePassword = (session: string, oldHash: string, newHash: string) => this.call<void>("ws_change_password", tokenHash(session), oldHash, newHash);
  listUsers = (session: string) => this.call<Person[]>("ws_list_users", tokenHash(session));
  inviteUser = (session: string, email: string, name: string, departments: string[], admin: boolean, invite: string) => this.call<string>("ws_invite_user", tokenHash(session), email, name, departments, admin, tokenHash(invite));
  newLink = (session: string, user: string, invite: string) => this.call<"invite" | "reset">("ws_new_link", tokenHash(session), user, tokenHash(invite));
  setDepartments = (session: string, user: string, departments: string[]) => this.call<string>("ws_set_departments", tokenHash(session), user, departments);
  setAdmin = (session: string, user: string, admin: boolean) => this.call<string>("ws_set_admin", tokenHash(session), user, admin);
  renameUser = (session: string, user: string, name: string) => this.call<string>("ws_rename_user", tokenHash(session), user, name);
  disableUser = (session: string, user: string) => this.call<string>("ws_disable_user", tokenHash(session), user);
  enableUser = (session: string, user: string) => this.call<string>("ws_enable_user", tokenHash(session), user);
  myNotices = (session: string) => this.call<Notice[]>("ws_my_notices", tokenHash(session));
  /** I opened the department: its new files are not news any more. */
  filesSeen = (session: string, department: string) => this.call<void>("ws_files_seen", tokenHash(session), department);
  dismissNotice = (session: string, notice: number) => this.call<void>("ws_dismiss_notice", tokenHash(session), notice);
  listChanges = (session: string, before: number | null) => this.call<Change[]>("ws_list_changes", tokenHash(session), before);
  undo = (session: string, change: number) => this.call<string>("ws_undo", tokenHash(session), change);

  // ---- passkeys, backup codes, sign-in rules (ADR-0054). Challenges and codes arrive hashed. ----
  passkeyLoginStart = (challenge: string, browser: string) => this.call<void>("ws_passkey_login_start", tokenHash(challenge), tokenHash(browser));
  passkeyLookup = (challenge: string, browser: string, credential: string) => this.call<StoredKey | null>("ws_passkey_lookup", tokenHash(challenge), tokenHash(browser), credential);
  passkeySessionCreate = (challenge: string, browser: string, credential: string, counter: number, session: string, csrf: string, shared: boolean) =>
    this.call<"ok" | "clone">("ws_passkey_session_create", tokenHash(challenge), tokenHash(browser), credential, counter, tokenHash(session), csrf, shared);
  codeLogin = (company: string, email: string, codeHash: string, session: string, csrf: string, shared: boolean) =>
    this.call<boolean>("ws_code_login", company, email, codeHash, tokenHash(session), csrf, shared);
  invitePasskeys = (token: string) => this.call<{ required: boolean; devices: Device[] }>("ws_invite_passkeys", tokenHash(token));
  inviteAcceptRemoving = (token: string, passwordHash: string, remove: string[]) => this.call<void>("ws_invite_accept_removing", tokenHash(token), passwordHash, remove);
  sessionShare = (session: string) => this.call<void>("ws_session_share", tokenHash(session));
  passkeyMine = (session: string) => this.call<MyPasskeys>("ws_passkey_mine", tokenHash(session));
  passkeyMayAdd = (session: string) => this.call<void>("ws_passkey_may_add", tokenHash(session));
  passkeyChallenge = (session: string, purpose: "register" | "fresh", challenge: string, action = "", target = "") =>
    this.call<void>("ws_passkey_challenge", tokenHash(session), purpose, tokenHash(challenge), action, target);
  passkeyTakeRegister = (session: string, challenge: string) => this.call<void>("ws_passkey_take_register", tokenHash(session), tokenHash(challenge));
  passkeyAdd = (session: string, challenge: string, credential: string, publicKey: Buffer, counter: number, transports: string[], name: string) =>
    this.call<string>("ws_passkey_add", tokenHash(session), tokenHash(challenge), credential, publicKey, counter, transports, name);
  passkeyRemove = (session: string, id: string) => this.call<void>("ws_passkey_remove", tokenHash(session), id);
  codesMake = (session: string, hashes: string[]) => this.call<void>("ws_codes_make", tokenHash(session), hashes);
  passkeyConfirmKey = (session: string, challenge: string, credential: string) => this.call<StoredKey | null>("ws_passkey_confirm_key", tokenHash(session), tokenHash(challenge), credential);
  passkeyConfirmed = (session: string, challenge: string, credential: string, counter: number, action: string, target: string) =>
    this.call<"ok" | "clone">("ws_passkey_confirmed", tokenHash(session), tokenHash(challenge), credential, counter, action, target);
  passwordConfirmed = (session: string, passwordHash: string, action: string, target: string, passkeysOff: boolean) =>
    this.call<void>("ws_password_confirmed", tokenHash(session), passwordHash, action, target, passkeysOff);
  // ---- the company's AI key and what its agents work from (ADR-0057) ----
  aiKey = (session: string) => this.call<AiKeyState>("ws_ai_key", tokenHash(session));
  aiKeyOpen = (session: string) => this.call<void>("ws_ai_key_open", tokenHash(session));
  aiKeySet = (session: string, keyVersion: number, nonce: Buffer, sealed: Buffer, last4: string) => this.call<void>("ws_ai_key_set", tokenHash(session), keyVersion, nonce, sealed, last4);
  aiKeyRemove = (session: string) => this.call<void>("ws_ai_key_remove", tokenHash(session));
  aiKeyTest = (session: string) => this.call<void>("ws_ai_key_test", tokenHash(session));
  // ---- connected tools (ADR-0069). The key arrives sealed; no function gives it back. ----
  tools = (session: string, department: string) => this.call<ToolState[]>("ws_links", tokenHash(session), department);
  toolOpen = (session: string, department: string, tool: string) => this.call<void>("ws_link_open", tokenHash(session), department, tool);
  toolSet = (session: string, department: string, tool: string, settings: Record<string, string>, keyVersion: number, nonce: Buffer, sealed: Buffer) =>
    this.call<string>("ws_link_set", tokenHash(session), department, tool, JSON.stringify(settings), keyVersion, nonce, sealed);
  /** Both give back the department the tool belongs to. */
  toolRemove = (session: string, id: string) => this.call<string>("ws_link_remove", tokenHash(session), id);
  toolRead = (session: string, id: string) => this.call<string>("ws_link_read", tokenHash(session), id);
  // ---- changes in a connected tool, each with a person's yes (ADR-0070) ----
  toolAllow = (session: string, link: string, allow: boolean) => this.call<string>("ws_link_allow", tokenHash(session), link, allow);
  resultChanges = (session: string, result: string) => this.call<ToolChange[]>("ws_result_changes", tokenHash(session), result);
  toolChanges = (session: string, department: string) => this.call<ToolChange[]>("ws_tool_change_list", tokenHash(session), department);
  changeDecide = (session: string, ids: string[], yes: boolean) => this.call<number>("ws_change_decide", tokenHash(session), ids, yes);
  changeUndo = (session: string, id: string) => this.call<string>("ws_change_undo", tokenHash(session), id);
  spendCapEnforced = () => this.call<boolean>("ws_spend_cap_enforced");

  money = (session: string, month: string | null = null) => this.call<Money>("ws_money", tokenHash(session), month ? `${month}-01` : null);
  moneyResult = (session: string, result: string) => this.call<MoneyCost | null>("ws_money_result", tokenHash(session), result);
  moneyEstimate = (session: string, department: string) => this.call<{ jobs: number; averageMicro: number | null }>("ws_money_estimate", tokenHash(session), department);
  moneySet = (session: string, what: string, amount: number | null, day: string | null) => this.call<void>("ws_money_set", tokenHash(session), what, amount, day);
  moneyUndo = (session: string, what: string) => this.call<void>("ws_money_undo", tokenHash(session), what);

  // ---- what the work was worth (ADR-0071). Only what people said. ----
  worthOf = (session: string, result: string) => this.call<WorthOf>("ws_worth_of", tokenHash(session), result);
  worthSet = (session: string, result: string, minutes: number, paise: number | null, kind: "saved" | "earned" | null, how: string | null) =>
    this.call<string>("ws_worth_set", tokenHash(session), result, minutes, paise, kind, how);
  worthRemove = (session: string, result: string) => this.call<void>("ws_worth_remove", tokenHash(session), result);
  worthConfirm = (session: string, worth: string, yes: boolean) => this.call<void>("ws_worth_confirm", tokenHash(session), worth, yes);
  worth = (session: string) => this.call<Worth>("ws_worth", tokenHash(session));
  /** The sentence is masked before it gets here. */
  worthShare = (session: string, totals: boolean, mayName: boolean, quote: string | null) => this.call<void>("ws_worth_share", tokenHash(session), totals, mayName, quote);

  // ---- staying signed in (ADR-0085) ----
  sessionKeep = (session: string, device: string) => this.call<boolean>("ws_session_keep", tokenHash(session), device);
  keptList = (session: string) => this.call<KeptDevices>("ws_kept_list", tokenHash(session));
  keptEnd = (session: string, id: string) => this.call<boolean>("ws_kept_end", tokenHash(session), id);
  keepRule = (session: string) => this.call<boolean>("ws_keep_rule", tokenHash(session));
  setKeepRule = (session: string, allow: boolean) => this.call<void>("ws_keep_rule_set", tokenHash(session), allow);

  passkeyLeave = (session: string) => this.call<void>("ws_passkey_leave", tokenHash(session));
  passkeysOff = (session: string) => this.call<void>("ws_passkeys_off", tokenHash(session));
  passkeyCounts = (session: string) => this.call<Record<string, number>>("ws_passkey_counts", tokenHash(session));
  signinRules = (session: string) => this.call<SigninRules>("ws_signin_rules_get", tokenHash(session));
  setSigninRules = (session: string, rule: string) => this.call<void>("ws_signin_rules_set", tokenHash(session), rule);

  // ---- files left behind (ADR-0051) ----
  leftList = (session: string) => this.call<LeftPerson[]>("ws_left", tokenHash(session));
  leftPerson = (session: string, user: string) => this.call<Left>("ws_left_person", tokenHash(session), user);
  leftShow = (session: string, user: string) => this.call<void>("ws_left_show", tokenHash(session), user);
  leftHandover = (session: string, from: string, to: string) => this.call<string>("ws_left_handover", tokenHash(session), from, to);

  // ---- stop everything (ADR-0051) ----
  stopStatus = (session: string) => this.call<StopStatus>("ws_stop_status", tokenHash(session));
  stopAgents = (session: string, reason: string) => this.call<void>("ws_stop", tokenHash(session), reason);
  startAgents = (session: string, note: string) => this.call<void>("ws_start", tokenHash(session), note);

  // ---- department dashboards and the Courier (ADR-0047) ----
  dashboard = (session: string, department: string) => this.call<Dashboard>("ws_dashboard", tokenHash(session), department);
  parcelCounts = (session: string) => this.call<Record<string, number>>("ws_parcel_counts", tokenHash(session));
  courier = (session: string, department: string, box: "inbox" | "sent", before: string | null = null) => this.call<Courier>("ws_courier", tokenHash(session), department, box, before);
  parcelTargets = (session: string, from: string) => this.call<{ department: Department; targets: Department[] }>("ws_parcel_targets", tokenHash(session), from);
  parcel = (session: string, parcel: string) => this.call<Parcel>("ws_parcel", tokenHash(session), parcel);
  sendFile = (session: string, file: string, to: string, note: string) => this.call<string>("ws_parcel_send_file", tokenHash(session), file, to, note);
  sendRequest = (session: string, from: string, to: string, title: string, note: string) => this.call<string>("ws_parcel_send_request", tokenHash(session), from, to, title, note);
  acceptParcel = (session: string, parcel: string, answer: string | null) => this.call<{ file: string | null }>("ws_parcel_accept", tokenHash(session), parcel, answer);
  returnParcel = (session: string, parcel: string, reason: string) => this.call<void>("ws_parcel_return", tokenHash(session), parcel, reason);
  withdrawParcel = (session: string, parcel: string) => this.call<void>("ws_parcel_withdraw", tokenHash(session), parcel);
  undoParcel = (session: string, change: number) => this.call<string>("ws_parcel_undo", tokenHash(session), change);

  // ---- asking another department for a file (ADR-0074) ----
  wantedAsk = (session: string, from: string, to: string, what: string) => this.call<string>("ws_wanted_ask", tokenHash(session), from, to, what);
  wantedMine = (session: string, from: string) => this.call<Wanted[]>("ws_wanted_mine", tokenHash(session), from);
  wantedWithdraw = (session: string, id: string) => this.call<void>("ws_wanted_withdraw", tokenHash(session), id);
  wantedIncoming = (session: string, department: string) => this.call<{ waiting: WantedWaiting[]; sent: WantedSent[] }>("ws_wanted_incoming", tokenHash(session), department);
  wantedUnplaced = (session: string) => this.call<WantedWaiting[]>("ws_wanted_unplaced", tokenHash(session));
  wantedFiles = (session: string, department: string) => this.call<Findable[]>("ws_wanted_files", tokenHash(session), department);
  wantedSend = (session: string, id: string, file: string) => this.call<{ sent: boolean; from: string }>("ws_wanted_send", tokenHash(session), id, file);
  wantedAnswer = (session: string, id: string, department: string | null, how: string, reason: string | null) => this.call<void>("ws_wanted_answer", tokenHash(session), id, department, how, reason);
  wantedUndo = (session: string, id: string) => this.call<void>("ws_wanted_undo", tokenHash(session), id);
  wantedAllow = (session: string, file: string, allow: boolean) => this.call<void>("ws_wanted_allow", tokenHash(session), file, allow);
  wantedAllowed = (session: string, file: string) => this.call<{ allowed: boolean; possible: boolean }>("ws_wanted_allowed", tokenHash(session), file);

  // ---- the tour and practice tasks (ADR-0061) ----
  tour = (session: string) => this.call<Tour>("ws_tour", tokenHash(session));
  tourSet = (session: string, state: Tour["state"], step: string) => this.call<void>("ws_tour_set", tokenHash(session), state, step);
  checklistDismiss = (session: string) => this.call<void>("ws_checklist_dismiss", tokenHash(session));
  practiceStart = (session: string, department: string) => this.call<string>("ws_practice_start", tokenHash(session), department);
  practiceRemove = (session: string, department: string) => this.call<void>("ws_practice_remove", tokenHash(session), department);

  // ---- the Inbox, suggestions, questions and the Guide (ADR-0048) ----
  inbox = (session: string, department: string | null = null) => this.call<Inbox>("ws_inbox", tokenHash(session), department);
  inboxItem = (session: string, item: string) => this.call<InboxItem>("ws_inbox_item", tokenHash(session), item);
  inboxPlace = (session: string, item: string, department: string, name: string | null) => this.call<string>("ws_inbox_place", tokenHash(session), item, department, name);
  inboxRemove = (session: string, item: string) => this.call<void>("ws_inbox_remove", tokenHash(session), item);
  inboxRestore = (session: string, item: string) => this.call<void>("ws_inbox_restore", tokenHash(session), item);
  suggestions = (session: string, department: string | null = null) => this.call<Suggestion[]>("ws_suggestions", tokenHash(session), department);
  acceptSuggestion = (session: string, id: string) => this.call<Suggestion>("ws_suggestion_accept", tokenHash(session), id);
  declineSuggestion = (session: string, id: string) => this.call<void>("ws_suggestion_decline", tokenHash(session), id);
  undoSuggestion = (session: string, id: string) => this.call<void>("ws_suggestion_undo", tokenHash(session), id);
  questions = (session: string) => this.call<{ held: number; questions: Question[] }>("ws_questions", tokenHash(session));
  answerQuestion = (session: string, id: string, answer: string) => this.call<void>("ws_question_answer", tokenHash(session), id, answer);
  questionLater = (session: string, id: string) => this.call<void>("ws_question_later", tokenHash(session), id);
  questionNotNeeded = (session: string, id: string) => this.call<void>("ws_question_not_needed", tokenHash(session), id);
  agentPanel = (session: string, department: string) => this.call<AgentPanel>("ws_agent_panel", tokenHash(session), department);
  setFiling = (session: string, department: string, on: boolean) => this.call<void>("ws_agent_permission_set", tokenHash(session), department, "file_sorter", "file_place", on);
  setQuestionLimit = (session: string, department: string, perDay: number) => this.call<void>("ws_question_limit_set", tokenHash(session), department, perDay);
  sorterRunning = (session: string) => this.call<boolean>("ws_sorter_running", tokenHash(session));
  agentCounts = (session: string) => this.call<AgentCounts>("ws_agent_counts", tokenHash(session));
  guideSearch = (session: string, words: string[]) => this.call<GuideFound>("ws_guide_search", tokenHash(session), words);
  // ---- feedback (ADR-0049). The text is masked before it gets here. ----
  sendFeedback = (session: string, rating: number, topic: string, text: string) => this.call<string>("ws_feedback_send", tokenHash(session), rating, topic, text);
  myFeedback = (session: string) => this.call<MyFeedback[]>("ws_feedback_mine", tokenHash(session));
  companyFeedback = (session: string) => this.call<CompanyFeedback[]>("ws_feedback_company", tokenHash(session));
  withdrawFeedback = (session: string, id: number) => this.call<void>("ws_feedback_withdraw", tokenHash(session), id);
  answerFeedback = (session: string, id: number, text: string) => this.call<void>("ws_feedback_answer", tokenHash(session), id, text);

  // ---- the Agent Maker (ADR-0052). The text is masked before it gets here. ----
  proposeAgent = (session: string, r: Request) => this.call<string>("ws_maker_propose", tokenHash(session), JSON.stringify(r.spec), JSON.stringify(r.rights), r.departments, r.outside);
  saveAgentRequest = (session: string, id: string | null, r: Request) => this.call<string>("ws_maker_save", tokenHash(session), id, JSON.stringify(r.spec), JSON.stringify(r.rights), r.departments, r.outside);
  confirmAgentRequest = (session: string, id: string, aiUsd: number) => this.call<void>("ws_maker_confirm", tokenHash(session), id, aiUsd);
  cancelAgentRequest = (session: string, id: string) => this.call<void>("ws_maker_cancel", tokenHash(session), id);
  agentRequests = (session: string) => this.call<AgentRequestRow[]>("ws_maker_requests", tokenHash(session));
  agentRequest = (session: string, id: string) => this.call<AgentRequest>("ws_maker_request", tokenHash(session), id);
  madeAgents = (session: string) => this.call<MadeAgent[]>("ws_maker_agents", tokenHash(session));
  decideQuote = (session: string, quote: string, accept: boolean) => this.call<void>("ws_maker_quote_decide", tokenHash(session), quote, accept);
  switchOnAgent = (session: string, agent: string, department: string) => this.call<void>("ws_maker_switch_on", tokenHash(session), agent, department);
  // ---- Outcome: finished work, asked work and regular work (ADR-0055) ----
  outcome = (session: string, f: OutcomeFilter = {}) => this.call<OutcomePage>("ws_outcome", tokenHash(session), f.department ?? null, f.kind ?? null, f.q ?? null, f.from ?? null, f.to ?? null, f.before ?? null);
  result = (session: string, id: string) => this.call<Result>("ws_result", tokenHash(session), id);
  resultEvidence = (session: string, id: string, index: number) => this.call<Evidence>("ws_result_evidence", tokenHash(session), id, index);
  resultAccept = (session: string, id: string) => this.call<number>("ws_result_accept", tokenHash(session), id);
  resultNotRight = (session: string, id: string, reason: string) => this.call<number>("ws_result_not_right", tokenHash(session), id, reason);
  resultChange = (session: string, id: string, answer: string | null, next: string | null, text: string | null) => this.call<number>("ws_result_change", tokenHash(session), id, answer, next, text);
  resultUndo = (session: string, change: number) => this.call<string>("ws_result_undo", tokenHash(session), change);
  resultTaken = (session: string, id: string, how: "saved" | "sent") => this.call<void>("ws_result_taken", tokenHash(session), id, how);
  resultAsk = (session: string, id: string, question: string) => this.call<string>("ws_result_ask", tokenHash(session), id, question);
  /** A question about the whole company, for Ambrose; admins only (ADR-0068). */
  askAdvisor = (session: string, question: string) => this.call<string>("ws_ask_advisor", tokenHash(session), question);
  /** Any request, for the department's agent (ADR-0065). */
  askRole = (session: string, department: string, question: string) => this.call<string>("ws_ask_role", tokenHash(session), department, question);
  askCancel = (session: string, id: string) => this.call<void>("ws_ask_cancel", tokenHash(session), id);
  schedules = (session: string) => this.call<Schedule[]>("ws_schedules", tokenHash(session));
  scheduleSet = (session: string, department: string, question: string, every: string, day: number) => this.call<string>("ws_schedule_set", tokenHash(session), department, question, every, day);
  scheduleEnd = (session: string, id: string) => this.call<void>("ws_schedule_end", tokenHash(session), id);

  // ---- the Help Agent (ADR-0053). The text is masked before it gets here. ----
  helpSend = (session: string, severity: string, text: string, d: { area: string; symptom: string; topic: string | null; asks: string[] }, context: Record<string, string>) =>
    this.call<{ thread: string; appended: boolean; held: boolean }>("ws_help_send", tokenHash(session), severity, text, d.area, d.symptom, d.topic, d.asks, JSON.stringify(context));
  helpReply = (session: string, thread: string, text: string) => this.call<void>("ws_help_reply", tokenHash(session), thread, text);
  helpForward = (session: string, thread: string) => this.call<void>("ws_help_forward", tokenHash(session), thread);
  helpState = (session: string, thread: string, open: boolean) => this.call<void>("ws_help_state", tokenHash(session), thread, open);
  helpFileAdd = (session: string, thread: string, id: string, kind: string, version: number, nonce: Buffer, content: Buffer) => this.call<void>("ws_help_file_add", tokenHash(session), thread, id, kind, version, nonce, content);
  helpList = (session: string) => this.call<HelpRow[]>("ws_help_list", tokenHash(session));
  helpThread = (session: string, thread: string) => this.call<HelpThreadView>("ws_help_thread", tokenHash(session), thread);
  helpStatus = (session: string) => this.call<HelpStatus>("ws_help_status", tokenHash(session));
  helpSiteError = (session: string, ref: string) => this.call<void>("ws_help_site_error", tokenHash(session), ref);
  agentAct = (session: string, agent: string, act: "pause" | "resume" | "undo" | "remove") => this.call<void>("ws_maker_act", tokenHash(session), agent, act);
  // ---- goals (ADR-0073) ----
  goals = (session: string) => this.call<GoalRow[]>("ws_goal_list", tokenHash(session));
  goal = (session: string, id: string) => this.call<Goal>("ws_goal", tokenHash(session), id);
  goalCreate = (session: string, words: string, due: string | null, split: boolean) => this.call<string>("ws_goal_create", tokenHash(session), words, due, split);
  goalSplit = (session: string, id: string) => this.call<void>("ws_goal_split", tokenHash(session), id);
  goalGive = (session: string, id: string, parts: Array<{ department: string; task: string }>) => this.call<number>("ws_goal_give", tokenHash(session), id, JSON.stringify(parts));
  goalAdd = (session: string, id: string, department: string, task: string) => this.call<string>("ws_goal_add", tokenHash(session), id, department, task);
  goalTakeBack = (session: string, part: string) => this.call<string>("ws_goal_take_back", tokenHash(session), part);
  goalSendAgain = (session: string, part: string) => this.call<string>("ws_goal_send_again", tokenHash(session), part);
  goalClose = (session: string, id: string) => this.call<void>("ws_goal_close", tokenHash(session), id);
  goalReopen = (session: string, id: string) => this.call<void>("ws_goal_reopen", tokenHash(session), id);
  /** A department's parts of the open goals. Looking at them ends this person's notice about them. */
  goalTasks = (session: string, department: string) => this.call<GoalTask[]>("ws_goal_department", tokenHash(session), department);
  /** These three give back the department of the part. */
  goalDone = (session: string, part: string, note: string) => this.call<string>("ws_goal_done", tokenHash(session), part, note);
  goalStuck = (session: string, part: string, reason: string) => this.call<string>("ws_goal_stuck", tokenHash(session), part, reason);
  goalUndo = (session: string, part: string) => this.call<string>("ws_goal_undo", tokenHash(session), part);
}

export type GoalState = "waiting" | "working" | "ready" | "done" | "stuck" | "taken_back";
/** A part of a goal as wf._gl_state gives it. `why`: why it waits, or why the agent failed. `by`, `at`, `note`: of the person's mark. */
export type GoalPart = { id: string; department: string; departmentName: string; task: string; state: GoalState; why: string | null; result: string | null; by: string | null; at: string | null; note: string | null };
export type GoalTask = GoalPart & { words: string; due: string | null; late: boolean };
export type GoalRow = { id: string; words: string; due: string | null; state: "draft" | "open" | "closed"; at: string; total: number; done: number; stuck: number; late: boolean };
export type Goal = {
  id: string; words: string; due: string | null; state: "draft" | "open" | "closed"; at: string; by: string; late: boolean; parts: GoalPart[];
  proposal: { parts: Array<{ department: string; task: string }>; left: string } | null;
  /** The proposal was made without real AI. */
  standIn: boolean; stopped: boolean; noKey: boolean;
  split: { state: "none" | "waiting" | "working" | "done" | "failed"; why: string | null };
};

export type OutcomeFilter = { department?: string | null; kind?: string | null; q?: string | null; from?: string | null; to?: string | null; before?: string | null };
export type ResultRow = { practice: boolean; id: string; department: string; departmentName: string; kind: "report" | "list" | "text"; title: string; answer: string; agent: string; level: string; madeAt: string; arrivedAt: string; status: "new" | "accepted" | "not_right"; adminsOnly: boolean; changed: boolean; /** made without real AI (ADR-0057) */ standIn: boolean };
export type AskLine = { practice: boolean; id: string; department: string; departmentName: string; question: string; by: string; at: string; regular: boolean; state: "asked" | "working" | "being_carried" | "arrived" | "sent_back" | "cancelled" | "failed" | "nothing_new"; /** why it waits or failed (ADR-0057) */ why: string | null; result: string | null };
export type OutcomePage = { results: ResultRow[]; more: boolean; departments: Array<{ slug: string; name: string; count: number; new: number }>; asks: AskLine[]; testCompany: boolean };
export type ResultChange = { id: number; at: string; action: "accepted" | "changed" | "not_right" | "asked" | "saved" | "sent" | "undo"; note: string | null; by: string | null; undoes: number | null; undoneBy: number | null };
export type Result = ResultRow & ResultData & { history: ResultChange[]; receipt: number };
export type Evidence = { title: string; label: string; detail?: string; figures?: Array<{ label: string; value: unknown; unit: string | null; tool: string | null; calc: unknown; records: Array<{ file: string; row: number; data: unknown }> }> };
export type Schedule = { id: string; department: string; departmentName: string; question: string; every: "day" | "week" | "month"; day: number };

export type AgentRequestRow = { id: string; name: string; stage: string; date: string };
type Access = { permissions: string[]; proposes: string[] };
export type MadeAgent = { id: string; name: string; state: "being_made" | "live" | "paused" | "removed"; department: string | null; version: number | null; previous: number | null; switchedOn: string | null; suggestUntil: string | null; suggestOnly: boolean; latest: { version: number; access: Access } | null; live: Access | null };
export type AgentRequest = Request & { id: string; state: "proposed" | "draft" | "confirmed" | "cancelled"; stage: string; name: string; quote: Quote | null; agent: MadeAgent | null };

export type InboxItem = { id: string; department: string; departmentName: string; chosen: boolean; name: string; kind: string; size: number; addedAt: string; state: "waiting" | "placed" | "removed"; file: string | null; job: string | null; unreadable: string | null; suggestion: string | null; question: string | null };
export type Inbox = { department: Department | null; items: InboxItem[] };
export type Suggestion = { id: string; agent: string; kind: "file_place" | "file_send_by_courier"; from: string; to: string; name: string; was: string; item: string; why: string; sureness: "sure" | "unsure"; missing: string[]; state: "waiting" | "accepted" | "declined" | "done" | "undone"; automatic: boolean; createdAt: string; decidedBy: string | null; decidedAt: string | null; file: string | null; parcel: string | null };
export type Question = { id: string; agent: string; text: string; department: string; item: string; file: string; options: Array<{ slug: string; name: string; mine: boolean }> };
export type AgentPanel = { department: Department; working: number; filing: boolean; questionLimit: number };
export type AgentCounts = { suggestions: number; questions: number };
export type GuideHit = { id: string; title: string; where: string };
export type GuideFound = { files: GuideHit[]; parcels: GuideHit[]; suggestions: GuideHit[]; questions: GuideHit[]; inbox: GuideHit[] };

/**
 * Why this login may not run the workspace site or its agents. It must be a
 * member of its one role and of no other, own nothing in wf and have no table rights.
 */
export const memberLoginProblems = (pool: Pool) => roleLoginProblems(pool, "wf_member", "pnpm workspace:login");
/** The same for the process that runs the agents: wf_agent and nothing else (ADR-0048). */
export const agentLoginProblems = (pool: Pool) => roleLoginProblems(pool, "wf_agent", "pnpm workspace:login wf_workspace_agent agent");

/** And for the department agents' runner (ADR-0057): the runner's own functions, and the engine's worker and orchestrator roles. */
export const runnerLoginProblems = (pool: Pool) => roleLoginProblems(pool, "wf_runner", "pnpm workspace:login wf_workspace_runner runner", ["wf_worker", "wf_orchestrator"]);

/** And for Dash, who carries finished work to Outcome (ADR-0055): wf_carrier and nothing else. */
export const carrierLoginProblems = (pool: Pool) => roleLoginProblems(pool, "wf_carrier", "pnpm workspace:login wf_workspace_carrier carrier");

/** `also`: further roles the login needs (the engine's). Their table rights are what the engine uses, so tables are not counted then. */
async function roleLoginProblems(pool: Pool, role: "wf_member" | "wf_agent" | "wf_carrier" | "wf_runner", how: string, also: string[] = []): Promise<string[]> {
  const r = (
    await pool.query(`
      SELECT current_user AS u, r.rolsuper AS su, r.rolbypassrls AS bypass, r.rolcreaterole AS createrole, r.rolcreatedb AS createdb,
             (SELECT n.nspowner = r.oid FROM pg_namespace n WHERE n.nspname = 'wf') AS owner,
             COALESCE((SELECT pg_has_role(current_user, m.oid, 'MEMBER') FROM pg_roles m WHERE m.rolname = $1), false) AS member,
             ARRAY(SELECT o.rolname::text FROM pg_roles o WHERE o.rolname NOT IN (current_user, $1) AND NOT o.rolname = ANY ($2) AND pg_has_role(current_user, o.oid, 'MEMBER') ORDER BY 1) AS others,
             ARRAY(SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'wf' AND c.relkind IN ('r', 'v', 'm', 'p') AND has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE') ORDER BY 1) AS tables
        FROM pg_roles r WHERE r.rolname = current_user`, [role, also])
  ).rows[0] as { u: string; su: boolean; bypass: boolean; createrole: boolean; createdb: boolean; owner: boolean | null; member: boolean; others: string[]; tables: string[] };
  const fix = `create a login with: ${how}`;
  if (r.su) return [`${r.u} is a superuser; ${fix}`];
  const out: string[] = [];
  if (r.bypass || r.createrole || r.createdb) out.push(`${r.u} can bypass row security, create roles or create databases; ${fix}`);
  if (r.owner) out.push(`${r.u} owns the wf schema; ${fix}`);
  if (!r.member) out.push(`${r.u} is not a member of ${role}; ${fix}`);
  if (r.others.length) out.push(`${r.u} is also a member of ${r.others.slice(0, 5).join(", ")}; ${fix}`);
  for (const extra of also) if (!(await pool.query(`SELECT pg_has_role(current_user, $1, 'MEMBER') AS m`, [extra])).rows[0]!.m) out.push(`${r.u} is not a member of ${extra}; ${fix}`);
  if (r.tables.length && !also.length) out.push(`${r.u} has rights on tables (${r.tables.slice(0, 5).join(", ")}); ${fix}`);
  return out;
}
