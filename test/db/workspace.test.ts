import { makers } from "./outcome-helpers.ts";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { asRole, baseConfig, freshDb, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { agents, calls, fakePassword, files, newHash } from "./workspace-helpers.ts";

let db: TestDb;
let api: ReturnType<typeof calls>;
type Who = { token: string; id: string; email: string; company: string };
let a: Who, b: Who, aSales: Who, aHr: Who, bSales: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  a = await api.company("acme");
  b = await api.company("beta");
  aSales = await api.person(a, "sam", ["sales"]);
  aHr = await api.person(a, "hana", ["hr", "finance"]);
  bSales = await api.person(b, "sid", ["sales"]);
  // A department only beta has, to tell "another company's" from "another department's".
  await db.pool.query(`INSERT INTO wf.ws_departments (company, slug, name, position) VALUES ('beta', 'secret_lab', 'Secret lab', 99)`);
});
afterAll(async () => db?.drop());

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;

// Every function, with how to call it. The catalog test below fails if one is missing here.
const X = () => ({ uid: b.id, invite: newHash(), pw: fakePassword() });
type Signed = { args: () => unknown[]; adminOnly?: boolean; /** arguments naming another company's thing */ cross?: () => unknown[] };
const SIGNED: Record<string, Signed> = {
  ws_me: { args: () => [] },
  ws_department: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_session_end: { args: () => [] },
  ws_session_end_all: { args: () => [] },
  ws_my_password_hash: { args: () => [] },
  ws_change_password: { args: () => [X().pw, X().pw] },
  ws_list_users: { args: () => [], adminOnly: true },
  ws_list_changes: { args: () => [null], adminOnly: true },
  ws_invite_user: { args: () => ["new@acme.test", "New", ["sales"], false, newHash()], adminOnly: true, cross: () => ["new@acme.test", "New", ["secret_lab"], false, newHash()] },
  ws_new_link: { args: () => [aSales.id, newHash()], adminOnly: true, cross: () => [bSales.id, newHash()] },
  ws_set_departments: { args: () => [aSales.id, ["hr"]], adminOnly: true, cross: () => [bSales.id, ["hr"]] },
  ws_set_admin: { args: () => [aSales.id, true], adminOnly: true, cross: () => [bSales.id, true] },
  ws_rename_user: { args: () => [aSales.id, "X"], adminOnly: true, cross: () => [bSales.id, "X"] },
  ws_disable_user: { args: () => [aSales.id], adminOnly: true, cross: () => [bSales.id] },
  ws_enable_user: { args: () => [aSales.id], adminOnly: true, cross: () => [bSales.id] },
  ws_undo: { args: () => [1], adminOnly: true, cross: () => [bChange] },
  // Files (0037); their own rules are in workspace-files.test.ts.
  ws_file_list: { args: () => ["sales", null, null], cross: () => ["secret_lab", null, null] },
  ws_file_bin: { args: () => ["sales", null], cross: () => ["secret_lab", null] },
  ws_file_info: { args: () => [bFile.id], cross: () => [bFile.id] },
  ws_file_check: { args: () => [bFile.id], cross: () => [bFile.id] },
  ws_file_check_set: { args: () => [bFile.id, 1, true, null, "[]", null, null, [], null], cross: () => [bFile.id, 1, true, null, "[]", null, null, [], null] },
  ws_departments_used: { args: () => [], adminOnly: true },
  ws_file_questions: { args: () => [null], cross: () => ["secret_lab"] },
  ws_file_checks: { args: () => [[bFile.id]] },
  ws_file_content: { args: () => [bFile.id], cross: () => [bFile.id] },
  ws_file_key: { args: () => [] },
  ws_file_key_set: { args: () => [Buffer.alloc(60), 1] },
  ws_file_add: { args: () => ["sales", "a.txt", "txt", bFile.id, 1, Buffer.alloc(12), Buffer.alloc(20)], cross: () => ["secret_lab", "a.txt", "txt", bFile.id, 1, Buffer.alloc(12), Buffer.alloc(20)] },
  ws_file_rename: { args: () => [bFile.id, "b.txt"], cross: () => [bFile.id, "b.txt"] },
  ws_file_move: { args: () => [bFile.id, "hr"], cross: () => [bFile.id, "hr"] },
  ws_file_duplicate: { args: () => [bFile.id], cross: () => [bFile.id] },
  ws_file_remove: { args: () => [bFile.id], cross: () => [bFile.id] },
  ws_file_history: { args: () => [bFile.id, null], cross: () => [bFile.id, null] },
  ws_file_undo: { args: () => [1], cross: () => [bFile.change] },
  ws_my_notices: { args: () => [] },
  ws_files_seen: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_dismiss_notice: { args: () => [1], cross: () => [bNotice] },
  // 0039: department dashboards and the Courier.
  ws_parcel_send_file: { args: () => [bFile.id, "hr", ""], cross: () => [bFile.id, "hr", ""] },
  ws_parcel_send_request: { args: () => ["sales", "hr", "t", ""], cross: () => ["secret_lab", "hr", "t", ""] },
  ws_parcel_targets: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_courier: { args: () => ["sales", "inbox", null], cross: () => ["secret_lab", "inbox", null] },
  ws_parcel: { args: () => [bParcel.id], cross: () => [bParcel.id] },
  ws_parcel_content: { args: () => [bParcel.id], cross: () => [bParcel.id] },
  ws_parcel_accept: { args: () => [bParcel.id, null], cross: () => [bParcel.id, null] },
  ws_parcel_return: { args: () => [bParcel.id, "no"], cross: () => [bParcel.id, "no"] },
  ws_parcel_withdraw: { args: () => [bParcel.id], cross: () => [bParcel.id] },
  ws_parcel_undo: { args: () => [1], cross: () => [bParcel.change] },
  ws_parcel_counts: { args: () => [] },
  ws_dashboard: { args: () => ["sales"], cross: () => ["secret_lab"] },
  // 0041: the Inbox, suggestions, questions, a department's agents and the Guide.
  ws_inbox_add: { args: () => inboxArgs("sales"), cross: () => inboxArgs("secret_lab") },
  ws_inbox: { args: () => [null], cross: () => ["secret_lab"] },
  ws_inbox_item: { args: () => [bAgent.item], cross: () => [bAgent.item] },
  ws_inbox_content: { args: () => [bAgent.item], cross: () => [bAgent.item] },
  ws_inbox_place: { args: () => [bAgent.item, "hr", null], cross: () => [bAgent.item, "hr", null] },
  ws_inbox_remove: { args: () => [bAgent.item], cross: () => [bAgent.item] },
  ws_inbox_restore: { args: () => [bAgent.item], cross: () => [bAgent.item] },
  ws_suggestions: { args: () => [null], cross: () => ["secret_lab"] },
  ws_suggestion_accept: { args: () => [bAgent.suggestion], cross: () => [bAgent.suggestion] },
  ws_suggestion_decline: { args: () => [bAgent.suggestion], cross: () => [bAgent.suggestion] },
  ws_suggestion_undo: { args: () => [bAgent.suggestion], cross: () => [bAgent.suggestion] },
  ws_questions: { args: () => [] },
  ws_question_answer: { args: () => [bAgent.question, "hr"], cross: () => [bAgent.question, "hr"] },
  ws_question_later: { args: () => [bAgent.question], cross: () => [bAgent.question] },
  ws_question_not_needed: { args: () => [bAgent.question], cross: () => [bAgent.question] },
  ws_agent_panel: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_agent_permission_set: { args: () => ["sales", "file_sorter", "file_place", true], adminOnly: true, cross: () => ["secret_lab", "file_sorter", "file_place", true] },
  ws_question_limit_set: { args: () => ["sales", 5], adminOnly: true, cross: () => ["secret_lab", 5] },
  ws_agent_counts: { args: () => [] },
  ws_guide_search: { args: () => [["beta"]] },
  // 0052: the tour and practice tasks; their own rules are in workspace-tour.test.ts.
  ws_tour: { args: () => [] },
  ws_tour_set: { args: () => ["active", "home"] },
  ws_checklist_dismiss: { args: () => [], adminOnly: true },
  ws_practice_start: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_practice_remove: { args: () => ["sales"], cross: () => ["secret_lab"] },
  // 0053: any request, for the department's agent; its own rules are in workspace-roles.test.ts.
  ws_ask_role: { args: () => ["sales", "what next?"], cross: () => ["secret_lab", "what next?"] },
  // 0055: Ambrose.
  ws_ask_advisor: { args: () => ["what next?"], adminOnly: true },
  // 0064: Ambrose's regular report; its own rules are in workspace-advisor-schedule.test.ts.
  ws_schedule_set_advisor: { args: () => ["a report", "week", 1], adminOnly: true },
  ws_advisor_schedules: { args: () => [], adminOnly: true },
  // 0077: Find my money; its own rules are in find-money.test.ts.
  ws_find_sources: { args: () => [], adminOnly: true },
  ws_find_content: { args: () => [bFile.id], adminOnly: true, cross: () => [bFile.id] },
  ws_find_skip: { args: () => [bFile.id, true], adminOnly: true, cross: () => [bFile.id, true] },
  ws_find_save: { args: () => ["m", "{}", "[]", "{}", "[]"], adminOnly: true },
  ws_find_page: { args: () => [] },
  ws_find_case: { args: () => [X().uid], cross: () => [X().uid] },
  ws_find_give: { args: () => [X().uid, null, null], adminOnly: true, cross: () => [X().uid, null, null] },
  ws_find_say: { args: () => [X().uid, "paid", null, ""], cross: () => [X().uid, "paid", null, ""] },
  ws_find_undo: { args: () => [1], cross: () => [1] },
  ws_find_home: { args: () => [] },
  // 0078: taking the data and being erased; their own rules are in leaving.test.ts.
  ws_leave_state: { args: () => [], adminOnly: true },
  ws_leave_take: { args: () => [], adminOnly: true },
  ws_leave_file: { args: () => [bFile.id], adminOnly: true, cross: () => [bFile.id] },
  ws_leave_result: { args: () => [bResult.id], adminOnly: true, cross: () => [bResult.id] },
  ws_leave_ask: { args: () => ["acme"], adminOnly: true },
  ws_leave_cancel: { args: () => [], adminOnly: true },
  // 0061: goals; their own rules are in goals.test.ts.
  ws_goal_create: { args: () => ["a made-up goal", null, false], adminOnly: true },
  ws_goal_split: { args: () => [bGoal.id], adminOnly: true, cross: () => [bGoal.id] },
  ws_goal_list: { args: () => [], adminOnly: true },
  ws_goal: { args: () => [bGoal.id], adminOnly: true, cross: () => [bGoal.id] },
  ws_goal_give: { args: () => [bGoal.id, "[]"], adminOnly: true, cross: () => [bGoal.id, "[]"] },
  ws_goal_add: { args: () => [bGoal.id, "sales", "x y z"], adminOnly: true, cross: () => [bGoal.id, "sales", "x y z"] },
  ws_goal_take_back: { args: () => [bGoal.part], adminOnly: true, cross: () => [bGoal.part] },
  ws_goal_send_again: { args: () => [bGoal.part], adminOnly: true, cross: () => [bGoal.part] },
  ws_goal_close: { args: () => [bGoal.id], adminOnly: true, cross: () => [bGoal.id] },
  ws_goal_reopen: { args: () => [bGoal.id], adminOnly: true, cross: () => [bGoal.id] },
  ws_goal_department: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_goal_done: { args: () => [bGoal.part, ""], cross: () => [bGoal.part, ""] },
  ws_goal_stuck: { args: () => [bGoal.part, "why"], cross: () => [bGoal.part, "why"] },
  ws_goal_undo: { args: () => [bGoal.part], cross: () => [bGoal.part] },
  // 0042: feedback; its own rules are in workspace-feedback.test.ts.
  ws_feedback_send: { args: () => [3, "files", "text"] },
  ws_feedback_mine: { args: () => [] },
  ws_feedback_company: { args: () => [], adminOnly: true },
  ws_feedback_withdraw: { args: () => [bFeedback], cross: () => [bFeedback] },
  ws_feedback_answer: { args: () => [bFeedback, "answer"], cross: () => [bFeedback, "answer"] },
  // 0071: repeated work; its own rules are in repeats.test.ts.
  ws_repeat_look: { args: () => [] },
  ws_repeat_note: { args: () => ["[]"] },
  ws_repeat_plan: { args: () => [] },
  ws_repeat_card: { args: () => [bRepeat.id], cross: () => [bRepeat.id] },
  ws_repeats: { args: () => [] },
  ws_repeat_answer: { args: () => [bRepeat.id, "yes", null, null], cross: () => [bRepeat.id, "yes", null, null] },
  ws_repeat_dismiss: { args: () => [bRepeat.id, "never"], cross: () => [bRepeat.id, "never"] },
  ws_repeat_take: { args: () => [bRepeat.id, "week", 1], cross: () => [bRepeat.id, "week", 1] },
  ws_repeat_stop: { args: () => [bRepeat.id], cross: () => [bRepeat.id] },
  ws_repeat_now: { args: () => [bRepeat.id], cross: () => [bRepeat.id] },
  ws_repeat_switch: { args: () => [false] },
  ws_repeat_company: { args: () => [false], adminOnly: true },
  // 0044: stop everything. They name no company or department: the session says whose.
  ws_stop_status: { args: () => [] },
  // 0047: whether a File Sorter checked in; names no company: the session says whose.
  ws_sorter_running: { args: () => [] },
  ws_stop: { args: () => ["why"], adminOnly: true },
  ws_start: { args: () => [""], adminOnly: true },
  // 0044: files left behind.
  ws_left: { args: () => [], adminOnly: true },
  ws_left_person: { args: () => [aSales.id], adminOnly: true, cross: () => [bSales.id] },
  ws_left_show: { args: () => [aSales.id], adminOnly: true, cross: () => [bSales.id] },
  ws_left_content: { args: () => [bAgent.item], adminOnly: true, cross: () => [bAgent.item] },
  ws_left_handover: { args: () => [aSales.id, aHr.id], adminOnly: true, cross: () => [bSales.id, aHr.id] },
  // 0045: the Help Agent; its own rules are in workspace-help.test.ts.
  ws_help_send: { args: () => ["question", "made-up", "other", "other", null, [], "{}"] },
  ws_help_reply: { args: () => [bHelp, "more"], cross: () => [bHelp, "more"] },
  ws_help_forward: { args: () => [bHelp], cross: () => [bHelp] },
  ws_help_state: { args: () => [bHelp, false], cross: () => [bHelp, false] },
  ws_help_file_add: { args: () => [bHelp, bHelp, "png", 1, Buffer.alloc(12), Buffer.alloc(20)], cross: () => [bHelp, bHelp, "png", 1, Buffer.alloc(12), Buffer.alloc(20)] },
  ws_help_list: { args: () => [] },
  ws_help_thread: { args: () => [bHelp], cross: () => [bHelp] },
  ws_help_status: { args: () => [] },
  ws_help_site_error: { args: () => ["0a1b2c3d"] },
  // 0046: passkeys, backup codes, sign-in rules; their own rules are in workspace-passkeys.test.ts.
  ws_session_share: { args: () => [] },
  ws_passkey_mine: { args: () => [] },
  ws_passkey_may_add: { args: () => [] },
  ws_passkey_challenge: { args: () => ["fresh", newHash(), "stop", ""] },
  ws_passkey_take_register: { args: () => [newHash()] },
  ws_passkey_add: { args: () => [newHash(), "c".repeat(20), Buffer.alloc(40), 0, [], "Phone"] },
  ws_passkey_remove: { args: () => [bKey], cross: () => [bKey] },
  ws_codes_make: { args: () => [Array.from({ length: 10 }, newHash)] },
  ws_passkey_confirm_key: { args: () => [newHash(), "c".repeat(20)] },
  ws_passkey_confirmed: { args: () => [newHash(), "c".repeat(20), 1, "stop", ""] },
  ws_password_confirmed: { args: () => [X().pw, "stop", "", false] },
  ws_passkey_leave: { args: () => [] },
  ws_passkeys_off: { args: () => [] },
  ws_passkey_counts: { args: () => [], adminOnly: true },
  ws_signin_rules_get: { args: () => [], adminOnly: true },
  ws_signin_rules_set: { args: () => ["passkey_only"], adminOnly: true },
  // 0070: staying signed in; their own rules are in front-access.test.ts.
  ws_session_keep: { args: () => ["x"] },
  ws_kept_list: { args: () => [] },
  ws_kept_end: { args: () => [bKept], cross: () => [bKept] },
  ws_keep_rule: { args: () => [], adminOnly: true },
  ws_keep_rule_set: { args: () => [false], adminOnly: true },
  // 0047: the Outcome department; its own rules are in workspace-outcome.test.ts.
  ws_outcome: { args: () => [null, null, null, null, null, null], cross: () => ["secret_lab", null, null, null, null, null] },
  ws_result: { args: () => [bResult.id], cross: () => [bResult.id] },
  ws_result_evidence: { args: () => [bResult.id, 0], cross: () => [bResult.id, 0] },
  ws_result_accept: { args: () => [bResult.id], cross: () => [bResult.id] },
  ws_result_not_right: { args: () => [bResult.id, "no"], cross: () => [bResult.id, "no"] },
  ws_result_change: { args: () => [bResult.id, "x", null, null], cross: () => [bResult.id, "x", null, null] },
  ws_result_undo: { args: () => [1], cross: () => [bResult.change] },
  ws_result_taken: { args: () => [bResult.id, "saved"], cross: () => [bResult.id, "saved"] },
  ws_result_ask: { args: () => [bResult.id, "why"], cross: () => [bResult.id, "why"] },
  ws_ask: { args: () => ["sales", "q"], cross: () => ["secret_lab", "q"] },
  ws_ask_cancel: { args: () => [bResult.ask], cross: () => [bResult.ask] },
  ws_schedule_set: { args: () => ["sales", "q", "week", 1], adminOnly: true, cross: () => ["secret_lab", "q", "week", 1] },
  ws_schedule_end: { args: () => [bResult.schedule], adminOnly: true, cross: () => [bResult.schedule] },
  ws_schedules: { args: () => [] },
  // 0048: the company's AI key and what each agent works from; their own rules are in workspace-runner.test.ts.
  ws_ai_key: { args: () => [], adminOnly: true },
  ws_ai_key_open: { args: () => [], adminOnly: true },
  ws_ai_key_set: { args: () => [1, Buffer.alloc(12), Buffer.alloc(60), "abcd"], adminOnly: true },
  ws_ai_key_remove: { args: () => [], adminOnly: true },
  ws_ai_key_test: { args: () => [], adminOnly: true },
  ws_runner_setup: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_runner_setup_set: { args: () => ["sales", [], "info", ""], adminOnly: true, cross: () => ["secret_lab", [], "info", ""] },
  ws_runner_setup_undo: { args: () => ["sales"], adminOnly: true, cross: () => ["secret_lab"] },
  ws_sales_leads: { args: () => [], adminOnly: true },
  ws_sales_lead_dnc: { args: () => [noLead, "why"], adminOnly: true, cross: () => [noLead, "why"] },
  ws_sales_lead_remove: { args: () => [noLead, "why"], adminOnly: true, cross: () => [noLead, "why"] },
  // 0051: the AI money page; its own rules are in workspace-money.test.ts.
  ws_money: { args: () => [null] },
  ws_money_result: { args: () => [bResult.id], cross: () => [bResult.id] },
  ws_money_estimate: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_money_set: { args: () => ["limit", 1000000, null], adminOnly: true },
  ws_money_undo: { args: () => ["limit"], adminOnly: true },
  // 0056: connected tools; their pages are tried in workspace-tools-http.test.ts.
  ws_links: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_link_open: { args: () => ["sales", "shopify"], adminOnly: true, cross: () => ["secret_lab", "google_drive"] },
  ws_link_set: { args: () => ["sales", "shopify", "{}", 1, Buffer.alloc(12), Buffer.alloc(20)], adminOnly: true, cross: () => ["secret_lab", "google_drive", "{}", 1, Buffer.alloc(12), Buffer.alloc(20)] },
  ws_link_remove: { args: () => [bTool.id], adminOnly: true, cross: () => [bTool.id] },
  ws_link_read: { args: () => [bTool.id], cross: () => [bTool.id] },
  // 0057: changes in a connected tool; the rules are in tool-changes.test.ts.
  ws_link_allow: { args: () => [bTool.id, true], adminOnly: true, cross: () => [bTool.id, true] },
  ws_result_changes: { args: () => [bResult.id], cross: () => [bResult.id] },
  ws_tool_change_list: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_change_decide: { args: () => [[bTool.change], true], adminOnly: true, cross: () => [[bTool.change], true] },
  ws_change_undo: { args: () => [bTool.change], adminOnly: true, cross: () => [bTool.change] },
  // 0058: what the work was worth; the rules are in worth.test.ts.
  ws_worth_of: { args: () => [bResult.id], cross: () => [bResult.id] },
  ws_worth_set: { args: () => [bResult.id, 60, null, null, null], cross: () => [bResult.id, 60, null, null, null] },
  ws_worth_remove: { args: () => [bResult.id], cross: () => [bResult.id] },
  ws_worth_confirm: { args: () => [bWorth, true], adminOnly: true, cross: () => [bWorth, true] },
  ws_worth: { args: () => [] },
  ws_worth_share: { args: () => [false, false, null], adminOnly: true },
  // 0063: What's new and the kind of business; their own rules are in workspace-news.test.ts.
  ws_news: { args: () => [] },
  ws_news_read: { args: () => [bNotice], cross: () => [bNotice] },
  ws_news_read_all: { args: () => [] },
  ws_news_prefs: { args: () => [] },
  ws_news_prefs_set: { args: () => [true, true, true] },
  // 0068: the town's one reading; its own rules are in town-feed.test.ts.
  ws_town: { args: () => [] },
  ws_business: { args: () => [] },
  ws_business_set: { args: () => ["manufacturing"], adminOnly: true },
  ws_business_hide: { args: () => [], adminOnly: true },
  // 0062: asking another department for a file; the rules are in messenger.test.ts.
  // 0069: seasons and small fun; its own rules are in workspace-look.test.ts.
  ws_look: { args: () => [] },
  ws_look_set: { args: () => ["off"] },
  ws_look_company_set: { args: () => ["quiet"], adminOnly: true },
  ws_wanted_ask: { args: () => ["sales", "hr", "a file"], cross: () => ["secret_lab", "hr", "a file"] },
  ws_wanted_mine: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_wanted_withdraw: { args: () => [bWanted], cross: () => [bWanted] },
  ws_wanted_incoming: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_wanted_unplaced: { args: () => [], adminOnly: true },
  ws_wanted_files: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_wanted_send: { args: () => [bWanted, bFile.id], cross: () => [bWanted, bFile.id] },
  ws_wanted_answer: { args: () => [bWanted, "hr", "none", null], cross: () => [bWanted, "hr", "none", null] },
  ws_wanted_undo: { args: () => [bWanted], cross: () => [bWanted] },
  ws_wanted_allow: { args: () => [bFile.id, true], adminOnly: true, cross: () => [bFile.id, true] },
  ws_wanted_allowed: { args: () => [bFile.id], adminOnly: true, cross: () => [bFile.id] },
  // 0065: a department's way of working and kept answers; their own rules are in company-memory.test.ts.
  ws_howto: { args: () => ["sales"], cross: () => ["secret_lab"] },
  ws_howto_save: { args: () => ["sales", "x"], adminOnly: true, cross: () => ["secret_lab", "x"] },
  ws_howto_use: { args: () => ["sales", "x"], adminOnly: true, cross: () => ["secret_lab", "x"] },
  ws_howto_draft: { args: () => ["sales"], adminOnly: true, cross: () => ["secret_lab"] },
  ws_howto_discard: { args: () => ["sales"], adminOnly: true, cross: () => ["secret_lab"] },
  ws_howto_stop: { args: () => ["sales"], adminOnly: true, cross: () => ["secret_lab"] },
  ws_howto_back: { args: () => ["sales"], adminOnly: true, cross: () => ["secret_lab"] },
  ws_answer_edit: { args: () => [bAnswer, "x"], cross: () => [bAnswer, "x"] },
  ws_answer_delete: { args: () => [bAnswer], cross: () => [bAnswer] },
  ws_answers_of_result: { args: () => [bResult.id], cross: () => [bResult.id] },
};
/** A lead id that is not the asker's: "not found", like one that is not there. */
const noLead = "00000000-0000-4000-8000-000000000000";
const bResult = { id: "", change: 0, ask: "", schedule: "" };
const bRepeat = { id: "" };
const bTool = { id: "", change: "" };
const bGoal = { id: "", part: "" };
let bWorth = "";
let bWanted = "";
let bHelp = "";
const inboxArgs = (dept: string) => [dept, "a.txt", "txt", bFile.id, 1, Buffer.alloc(12), Buffer.alloc(20), "a.txt", "x", null];
const bAgent = { item: "", suggestion: "", question: "" };
const UNSIGNED = ["ws_login_lookup", "ws_login_failed", "ws_session_create", "ws_invite_peek", "ws_invite_accept",
  "ws_passkey_login_start", "ws_passkey_lookup", "ws_passkey_session_create", "ws_code_login", "ws_invite_passkeys", "ws_invite_accept_removing", "ws_spend_cap_enforced", "ws_access_ask"];
const OWNER = ["ws_owner_create_company", "ws_owner_invite_admin", "ws_owner_cancel_invite", "ws_owner_disable_company", "ws_owner_enable_company", "ws_owner_companies", "ws_owner_list_admins", "ws_owner_reset_link", "ws_owner_file_totals", "ws_owner_ai_keys", "ws_owner_ai_money",
  "ws_owner_feedback_items", "ws_owner_feedback_check", "ws_owner_review_make", "ws_owner_proposal_set", "ws_owner_decide", "ws_owner_decision_undo",
  "ws_owner_plan_set", "ws_owner_plan_undo", "ws_owner_payment_record", "ws_owner_dashboard",
  "ws_owner_help_box", "ws_owner_help_thread", "ws_owner_help_reply", "ws_owner_help_take_back", "ws_owner_help_state", "ws_owner_help_known", "ws_owner_help_unknown",
  "ws_owner_help_outage", "ws_owner_help_alert_state", "ws_owner_help_event", "ws_owner_help_file", "ws_owner_help_sweep", "ws_owner_help_pages",
  "ws_owner_passkey_state", "ws_owner_passkey_handle", "ws_owner_challenge", "ws_owner_passkey_key", "ws_owner_passkey_used", "ws_owner_passkey_add", "ws_owner_passkey_remove",
  "ws_owner_codes_make", "ws_owner_code_use", "ws_owner_password_confirmed", "ws_owner_fresh_has", "ws_owner_fresh_take",
  "ws_owner_create_test_company", "ws_owner_work", "ws_owner_test_companies", "ws_owner_worth",
  "ws_owner_create_company_with", "ws_owner_department_set", "ws_owner_overview", "ws_owner_company_work", "ws_owner_leave_ask", "ws_owner_leaving",
  "ws_owner_access_list", "ws_owner_access_answer", "ws_owner_access_delete", "ws_owner_access_sweep", "ws_owner_repeats"];
/** The Agent Maker, withdrawn (0071): the functions stay and no role may call them. */
const WITHDRAWN = [...["propose", "save", "confirm", "cancel", "requests", "request", "agents", "quote_decide", "switch_on", "act"].map((f) => `ws_maker_${f}`),
  ...["price_set", "price_undo", "quote_draft", "quote_edit", "quote_send", "waive", "unwaive", "build", "check", "approve", "overview"].map((f) => `ws_owner_maker_${f}`)];
let bFeedback: number;
let bAnswer: string;
let bKey: string;
let bKept: string;
let bChange: number;
let bNotice: number;
const bFile = { id: "", change: 0 };
const bParcel = { id: "", change: 0 };
beforeAll(async () => {
  bFile.id = await files(api).add(b.token, "sales", "beta.txt");
  bFile.change = Number((await rows(`SELECT max(id) AS id FROM wf.ws_file_changes WHERE company = 'beta'`))[0].id);
  bNotice = Number((await rows(`SELECT wf._ws_notify($1, 'file_arrived', 'for sid') AS id`, [bSales.id]))[0].id);
  bParcel.id = (await api.member("ws_parcel_send_file", b.token, bFile.id, "hr", "")) as string;
  bParcel.change = Number((await rows(`SELECT max(id) AS id FROM wf.ws_parcel_changes WHERE company = 'beta'`))[0].id);
  const x = agents(db.pool, api);
  bAgent.item = await x.drop(b.token, "sales", "beta-inbox.txt");
  bAgent.suggestion = (await x.suggest((await x.claim())!, "sales")).suggestion;
  await x.drop(b.token, "sales", "beta-asked.txt");
  bAgent.question = await x.ask((await x.claim())!, ["sales", "hr"]);
  bFeedback = Number(await api.member("ws_feedback_send", b.token, 2, "files", "made-up complaint"));
  bHelp = ((await api.member("ws_help_send", bSales.token, "annoying", "made-up trouble", "other", "other", null, [], "{}")) as { thread: string }).thread;
  const out = makers(db.pool);
  await out.draft("beta");
  await out.dash.run();
  bResult.id = (await rows(`SELECT id FROM wf.ws_results WHERE company = 'beta' AND department = 'sales' LIMIT 1`))[0].id;
  bResult.change = Number(await api.member("ws_result_accept", bSales.token, bResult.id));
  bResult.ask = (await api.member("ws_ask", bSales.token, "sales", "made-up request")) as string;
  bResult.schedule = (await api.member("ws_schedule_set", b.token, "sales", "made-up regular request", "week", 1)) as string;
  bTool.id = (await rows(`INSERT INTO wf.ws_links (company, department, tool, settings, key_version, nonce, sealed, set_by)
     SELECT company, 'sales', 'shopify', '{}', version, $2, $3, $1 FROM wf.ws_file_keys WHERE company = 'beta' LIMIT 1 RETURNING id`, [b.id, Buffer.alloc(12), Buffer.alloc(20)]))[0].id;
  bTool.change = (await rows(`INSERT INTO wf.ws_tool_changes (company, link_id, department, job_id, position, tool, action, target, from_value, to_value, why, admins_only)
     SELECT company, $1, 'sales', id, 1, 'shopify', 'set_price', '{}', '100', '90', '', false FROM wf.ws_jobs WHERE company = 'beta' LIMIT 1 RETURNING id`, [bTool.id]))[0].id;
  bWorth = (await rows(`INSERT INTO wf.ws_worth (company, result_id, who, minutes, money_paise, money_kind, how) VALUES ('beta', $1, $2, 60, 100, 'saved', 'made-up') RETURNING id`, [bResult.id, bSales.id]))[0].id;
  bGoal.id = (await api.member("ws_goal_create", b.token, "made-up goal", null, false)) as string;
  await api.member("ws_goal_give", b.token, bGoal.id, JSON.stringify([{ department: "sales", task: "made-up task" }]));
  bGoal.part = (await rows(`SELECT id FROM wf.ws_goal_parts WHERE company = 'beta'`))[0].id;
  await api.member("ws_rename_user", b.token, bSales.id, "Sid B");
  bChange = Number((await rows(`SELECT max(id) AS id FROM wf.ws_changes WHERE company = 'beta'`))[0].id);
  bWanted = (await api.member("ws_wanted_ask", bSales.token, "sales", "hr", "made-up need")) as string;
  bAnswer = (await rows(`INSERT INTO wf.ws_company_answers (company, department, question, reply, by_user, by_role, ask_id, result_id)
     VALUES ('beta', 'sales', 'q', 'r', $1, 'someone in Sales', gen_random_uuid(), $2) RETURNING id`, [bSales.id, bResult.id]))[0].id;
  const keptToken = await api.signIn("beta", bSales.email);
  await api.member("ws_session_keep", keptToken, "Sid phone");
  bKept = (await api.member("ws_kept_list", keptToken)).devices[0].id;
  bRepeat.id = (await rows(`INSERT INTO wf.ws_repeats (company, department, person, ask_ids, state) VALUES ('beta', 'sales', $1, ARRAY[$2::uuid], 'shown') RETURNING id`, [bSales.id, bResult.ask]))[0].id;
  bKey = (await rows(`INSERT INTO wf.ws_passkeys (user_id, company, credential_id, public_key, counter, name) VALUES ($1, 'beta', $2, $3, 0, 'Sid phone') RETURNING id`, [bSales.id, newHash(), Buffer.alloc(40)]))[0].id;
});

describe("which role can call what", () => {
  it("every workspace function is covered by a test table, and each role can call exactly its own", async () => {
    const all = await rows(
      `SELECT p.proname, has_function_privilege('wf_member', p.oid, 'EXECUTE') AS wf_member, has_function_privilege('wf_human', p.oid, 'EXECUTE') AS wf_human,
              has_function_privilege('wf_worker', p.oid, 'EXECUTE') AS wf_worker, has_function_privilege('wf_orchestrator', p.oid, 'EXECUTE') AS wf_orchestrator,
              has_function_privilege('wf_verifier', p.oid, 'EXECUTE') AS wf_verifier
         FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace`);
    const ws = all.filter((r) => /^_?ws_/.test(r.proname) && r.proname !== "ws_changes_append_only");
    const callable = ws.filter((r) => !r.proname.startsWith("_"));
    expect(callable.map((r) => r.proname).sort()).toEqual([...Object.keys(SIGNED), ...UNSIGNED, ...OWNER, ...WITHDRAWN].sort());
    for (const r of all) {
      const member = Object.keys(SIGNED).includes(r.proname) || UNSIGNED.includes(r.proname);
      expect({ fn: r.proname, who: "wf_member", can: r.wf_member }).toEqual({ fn: r.proname, who: "wf_member", can: member });
      if (/^_?ws_/.test(r.proname)) {
        expect({ fn: r.proname, human: r.wf_human, others: [r.wf_worker, r.wf_orchestrator, r.wf_verifier] }).toEqual({ fn: r.proname, human: OWNER.includes(r.proname), others: [false, false, false] });
      }
    }
    // Really refused, not only by the catalog.
    for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier", "wf_human"]) expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT wf.ws_me($1)`, [a.token])))).toBe("42501");
    expect(await asRole(db.pool, "wf_member", (c) => code(c.query(`SELECT wf.ws_owner_companies()`)))).toBe("42501");
    expect(await asRole(db.pool, "wf_member", (c) => code(c.query(`SELECT wf._ws_me($1)`, [a.token])))).toBe("42501");
  });

  it("wf_member has no privilege on any table or sequence, and nothing in wf but its functions", async () => {
    const granted = await rows(
      `SELECT c.relname, p.priv FROM pg_class c CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(priv)
        WHERE c.relnamespace = 'wf'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p') AND has_table_privilege('wf_member', c.oid, p.priv)`);
    expect(granted).toEqual([]);
    expect(await rows(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'wf'::regnamespace AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('wf_member', c.oid, 'USAGE, SELECT, UPDATE') ELSE false END`)).toEqual([]);
    expect(await rows(`SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'wf'::regnamespace AND a.attacl::text LIKE '%wf_member%'`)).toEqual([]);
    for (const t of ["ws_users", "ws_sessions", "ws_companies", "audit_log"]) expect(await asRole(db.pool, "wf_member", (c) => code(c.query(`SELECT * FROM wf.${t}`)))).toBe("42501");
  });

  it("the other roles have no access to the workspace tables (the operator sees counts only)", async () => {
    for (const role of ["wf_human", "wf_worker", "wf_orchestrator", "wf_verifier"]) {
      for (const t of ["ws_companies", "ws_departments", "ws_users", "ws_memberships", "ws_invites", "ws_sessions", "ws_changes", "ws_notices"]) {
        expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT * FROM wf.${t}`))), `${role} ${t}`).toBe("42501");
      }
    }
  });
});

describe("the session token is the only proof of who is asking", () => {
  const deaths: Array<[string, (w: Who) => Promise<string>]> = [
    ["unknown", async () => newHash()],
    ["a raw token or nonsense instead of the hash", async () => "not-a-hash"],
    ["null", async () => null as unknown as string],
    ["idle for 30 minutes", async (w) => (await db.pool.query(`UPDATE wf.ws_sessions SET last_seen = clock_timestamp() - interval '30 minutes 1 second' WHERE token_hash = $1`, [w.token]), w.token)],
    ["8 hours old", async (w) => (await db.pool.query(`UPDATE wf.ws_sessions SET created_at = clock_timestamp() - interval '8 hours 1 second' WHERE token_hash = $1`, [w.token]), w.token)],
    ["revoked", async (w) => (await api.member("ws_session_end", w.token), w.token)],
    ["of a disabled person", async (w) => (await db.pool.query(`UPDATE wf.ws_users SET status = 'disabled' WHERE id = $1`, [w.id]), w.token)],
    ["of a disabled company", async (w) => (await api.owner("ws_owner_disable_company", "owner", w.company), w.token)],
  ];
  for (const [i, [why, kill]] of deaths.entries()) {
    it(`every signed-in function refuses a token that is ${why}`, async () => {
      const admin = await api.company(`dead${i}`);
      const token = await kill(admin);
      for (const [fn, s] of Object.entries(SIGNED)) expect(await code(api.member(fn, token, ...s.args())), fn).toBe("WF150");
    });
  }

  it("activity keeps a session alive; the refusal message is the same for every reason", async () => {
    const w = await api.signIn("acme", aSales.email);
    await db.pool.query(`UPDATE wf.ws_sessions SET last_seen = clock_timestamp() - interval '29 minutes' WHERE token_hash = $1`, [w]);
    await api.member("ws_me", w);
    expect((await rows(`SELECT last_seen > clock_timestamp() - interval '1 minute' AS fresh FROM wf.ws_sessions WHERE token_hash = $1`, [w]))[0].fresh).toBe(true);
    const msg = async (t: string) => api.member("ws_me", t).catch((e: Error) => e.message);
    await api.member("ws_session_end", w);
    expect(await msg(w)).toBe(await msg(newHash()));
  });

  it("admin functions refuse everyone else", async () => {
    for (const [fn, s] of Object.entries(SIGNED).filter(([, s]) => s.adminOnly)) {
      expect(await code(api.member(fn, aHr.token, ...s.args())), fn).toBe("WF152");
      expect(await code(api.member(fn, bSales.token, ...s.args())), fn).toBe("WF152");
    }
  });

  it("another company's things are not found, exactly like missing ones", async () => {
    const before = JSON.stringify(await rows(`SELECT id, status, is_admin, display_name, wf._ws_departments_of(id) FROM wf.ws_users WHERE company = 'beta' ORDER BY id`));
    for (const [fn, s] of Object.entries(SIGNED).filter(([, s]) => s.cross)) {
      const err = await api.member(fn, a.token, ...s.cross!()).then(() => null, (e: { code: string; message: string }) => e);
      expect({ fn, code: err?.code, message: err?.message }).toEqual({ fn, code: "WF151", message: "not found" });
    }
    expect(await code(api.member("ws_new_link", a.token, "00000000-0000-0000-0000-000000000000", newHash()))).toBe("WF151");
    expect(await code(api.member("ws_undo", a.token, 999999))).toBe("WF151");
    expect(JSON.stringify(await rows(`SELECT id, status, is_admin, display_name, wf._ws_departments_of(id) FROM wf.ws_users WHERE company = 'beta' ORDER BY id`))).toBe(before);
  });

  it("lists show only the own company", async () => {
    const users = await api.member("ws_list_users", a.token);
    expect(users.map((u: { email: string }) => u.email).every((e: string) => e.endsWith("@acme.test"))).toBe(true);
    const changes = await api.member("ws_list_changes", a.token, null);
    expect(JSON.stringify(changes)).not.toContain("beta.test");
    expect(changes.map((c: { id: number }) => c.id)).not.toContain(bChange);
  });
});

describe("departments", () => {
  const slugs = async (w: Who) => (await api.member("ws_me", w.token)).departments.map((d: { slug: string }) => d.slug);

  it("each company is seeded with its thirteen departments and Outcome", async () => {
    expect(await slugs(a)).toEqual(["hr", "finance", "sales", "customer_support", "legal", "it", "procurement", "marketing", "invoices", "reports", "front_desk", "inventory", "operations", "outcome"]);
  });

  it("a person sees only their own; another department is not found; an admin sees all of their company only", async () => {
    expect(await slugs(aSales)).toEqual(["sales"]);
    expect(await slugs(aHr)).toEqual(["hr", "finance"]);
    expect(await api.member("ws_department", aSales.token, "sales")).toEqual({ slug: "sales", name: "Sales" });
    for (const s of ["hr", "secret_lab", "nope", "SALES", null]) expect(await code(api.member("ws_department", aSales.token, s)), String(s)).toBe("WF151");
    expect(await api.member("ws_department", a.token, "hr")).toMatchObject({ slug: "hr" });
    expect(await code(api.member("ws_department", a.token, "secret_lab"))).toBe("WF151");
    expect(await api.member("ws_department", b.token, "secret_lab")).toMatchObject({ slug: "secret_lab" });
  });

  it("the database refuses to join a person to another company's department", async () => {
    expect(await code(db.pool.query(`INSERT INTO wf.ws_memberships (user_id, company, department) VALUES ($1, 'beta', 'secret_lab')`, [aSales.id]))).toBe("23503");
    expect(await code(db.pool.query(`INSERT INTO wf.ws_memberships (user_id, company, department) VALUES ($1, 'acme', 'secret_lab')`, [aSales.id]))).toBe("23503");
  });

  it("the reusable checks: member or admin, of the own company", async () => {
    const q = async (email: string, slug: string) => (await rows(`SELECT wf._ws_in_department(u, $2) AS v FROM wf.ws_users u WHERE u.email = $1`, [email, slug]))[0].v;
    expect([await q(aSales.email, "sales"), await q(aSales.email, "hr"), await q(a.email, "hr"), await q(a.email, "secret_lab"), await q(b.email, "secret_lab")]).toEqual([true, false, true, false, true]);
  });

  it("is called Legal/Compliance, with the slug legal", async () => {
    expect(await api.member("ws_department", a.token, "legal")).toEqual({ slug: "legal", name: "Legal/Compliance" });
  });

  describe("an admin opening a department they are not in", () => {
    let boss: Who;
    const views = async (dept: string) =>
      (await rows(`SELECT who, target, before, after, undoable FROM wf.ws_changes WHERE company = 'views' AND action = 'viewed_department' AND after->>'department' = $1`, [dept]));
    beforeAll(async () => {
      boss = await api.company("views");
    });

    it("is recorded once an hour per department, without undo, and listed", async () => {
      for (let i = 0; i < 3; i++) await api.member("ws_department", boss.token, "hr");
      expect(await views("hr")).toEqual([{ who: boss.id, target: null, before: null, after: { department: "hr" }, undoable: false }]);
      await api.member("ws_department", boss.token, "legal");
      expect(await views("legal")).toHaveLength(1);
      const top = (await api.member("ws_list_changes", boss.token, null))[0];
      expect(top).toMatchObject({ action: "viewed_department", undoable: false, after: { department: "legal" } });
      expect(await code(api.member("ws_undo", boss.token, top.id))).toBe("WF157");
      // An hour later it is recorded again. (The history refuses edits, so the clock is moved by taking the guard off.)
      await db.pool.query(`ALTER TABLE wf.ws_changes DISABLE TRIGGER ws_changes_append_only`);
      await db.pool.query(`UPDATE wf.ws_changes SET at = at - interval '61 minutes' WHERE company = 'views'`);
      await db.pool.query(`ALTER TABLE wf.ws_changes ENABLE TRIGGER ws_changes_append_only`);
      await api.member("ws_department", boss.token, "hr");
      expect(await views("hr")).toHaveLength(2);
    });

    it("counts each admin separately, and nobody who is a member", async () => {
      const second = await api.person(boss, "second", ["sales"], true);
      const staff = await api.person(boss, "staff", ["finance"]);
      await api.member("ws_department", second.token, "it");
      await api.member("ws_department", boss.token, "it");
      expect((await views("it")).map((r) => r.who).sort()).toEqual([boss.id, second.id].sort());
      await api.member("ws_department", second.token, "sales");
      await api.member("ws_department", staff.token, "finance");
      expect(await code(api.member("ws_department", staff.token, "it"))).toBe("WF151");
      expect(await code(api.member("ws_department", boss.token, "nope"))).toBe("WF151");
      expect([await views("sales"), await views("finance"), await views("nope")]).toEqual([[], [], []]);
      expect(await views("it")).toHaveLength(2);
    });

    it("requests at the same moment record it once", async () => {
      const c = await db.pool.connect();
      try {
        const other = await api.signIn("views", boss.email);
        await c.query("BEGIN");
        await c.query("SET LOCAL ROLE wf_member");
        await c.query("SELECT wf.ws_department($1, 'marketing')", [boss.token]);
        const second = api.member("ws_department", other, "marketing");
        await sleep(300);
        await c.query("COMMIT");
        await second;
        expect(await views("marketing")).toHaveLength(1);
      } finally {
        c.release();
      }
    });

    it("does not wait for, or deadlock with, an admin's change that holds the company", async () => {
      const second = await api.person(boss, "blocker", [], true);
      const c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL ROLE wf_member");
        await c.query("SELECT wf.ws_rename_user($1, $2, 'Renamed')", [second.token, second.id]);
        await Promise.race([api.member("ws_department", boss.token, "reports"), sleep(3000).then(() => Promise.reject(new Error("blocked")))]);
        await c.query("COMMIT");
        expect(await views("reports")).toHaveLength(1);
      } finally {
        await c.query("ROLLBACK").catch(() => {});
        c.release();
      }
    });
  });

  it("removing a department takes effect on the next call", async () => {
    const w = await api.person(a, "temp1", ["legal", "it"]);
    await api.member("ws_set_departments", a.token, w.id, ["it"]);
    expect(await code(api.member("ws_department", w.token, "legal"))).toBe("WF151");
    expect(await slugs(w)).toEqual(["it"]);
  });
});

describe("links", () => {
  const invite = async (name: string) => {
    const h = newHash();
    const id = await api.member("ws_invite_user", a.token, `${name}@acme.test`, name, ["sales"], false, h) as string;
    return { h, id };
  };
  const dead = async (h: string) => {
    expect(await code(api.member("ws_invite_peek", h))).toBe("WF156");
    expect(await code(api.member("ws_invite_accept", h, fakePassword()))).toBe("WF156");
  };

  it("work once, and say only what the person needs", async () => {
    const { h } = await invite("once");
    expect(await api.member("ws_invite_peek", h)).toEqual({ company: "acme", companyName: "Company acme", email: "once@acme.test", purpose: "invite" });
    await api.member("ws_invite_accept", h, fakePassword());
    await dead(h);
  });

  it("guessed, expired, replaced and cancelled links are refused", async () => {
    await dead(newHash());
    await dead("x");
    const e = await invite("late");
    expect((await rows(`SELECT round(extract(epoch FROM expires_at - created_at) / 3600) AS h FROM wf.ws_invites WHERE token_hash = $1`, [e.h]))[0].h).toBe("168");
    await db.pool.query(`UPDATE wf.ws_invites SET expires_at = clock_timestamp() - interval '1 second' WHERE token_hash = $1`, [e.h]);
    await dead(e.h);
    const second = newHash();
    expect(await api.member("ws_new_link", a.token, e.id, second)).toBe("invite");
    const third = newHash();
    await api.member("ws_new_link", a.token, e.id, third);
    await dead(second);
    await api.member("ws_disable_user", a.token, e.id);
    await dead(third);
    expect(await code(api.member("ws_new_link", a.token, e.id, newHash()))).toBe("WF158");
  });

  it("a reset link lasts a day, changes the password, and ends the old sessions", async () => {
    const w = await api.person(a, "reset", ["sales"]);
    const h = newHash();
    await api.confirmed(a.token, "reset_link", w.id);
    expect(await api.member("ws_new_link", a.token, w.id, h)).toBe("reset");
    expect((await rows(`SELECT round(extract(epoch FROM expires_at - created_at) / 3600) AS h FROM wf.ws_invites WHERE token_hash = $1`, [h]))[0].h).toBe("24");
    await api.member("ws_me", w.token); // nothing changes until it is used
    const [before] = await api.lookup("acme", w.email);
    await api.member("ws_invite_accept", h, fakePassword());
    await dead(h); // once only
    expect(await code(api.member("ws_me", w.token))).toBe("WF150");
    expect((await api.lookup("acme", w.email))[0]!.password_hash).not.toBe(before!.password_hash);
  });

  it("links made by someone who stops being admin, or is disabled, die", async () => {
    for (const [n, stop] of [["g1", "ws_set_admin"], ["g2", "ws_disable_user"]] as const) {
      const boss2 = await api.person(a, n, [], true);
      const w = await api.person(a, `${n}-victim`, ["sales"]);
      const h = newHash();
      await api.confirmed(boss2.token, "reset_link", w.id);
      await api.member("ws_new_link", boss2.token, w.id, h);
      await api.member(stop, a.token, boss2.id, ...(stop === "ws_set_admin" ? [false] : []));
      await dead(h);
    }
  });

  it("two people using one link at once: one gets in", async () => {
    const { h } = await invite("twice");
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE wf_member");
      await c.query("SELECT wf.ws_invite_accept($1, $2)", [h, fakePassword()]);
      const second = code(api.member("ws_invite_accept", h, fakePassword()));
      await sleep(300);
      await c.query("COMMIT");
      expect(await second).toBe("WF156");
    } finally {
      c.release();
    }
  });
});

describe("signing in", () => {
  it("lookup has one shape for everything, and only an active person gets a hash", async () => {
    await api.member("ws_invite_user", a.token, "notyet@acme.test", "Not yet", [], false, newHash());
    const off = await api.person(a, "off", []);
    await api.member("ws_disable_user", a.token, off.id);
    for (const [c, e] of [["nope", a.email], ["acme", "nobody@acme.test"], ["beta", a.email], ["acme", "notyet@acme.test"], ["acme", off.email], [null, null]] as const) {
      expect(await api.lookup(c as string, e as string)).toEqual([{ user_id: null, password_hash: null }]);
    }
    expect((await api.lookup("acme", `  ${a.email.toUpperCase()} `))[0]!.user_id).toBe(a.id);
  });

  it("a session needs the current password hash and an active person", async () => {
    const [u] = await api.lookup("acme", aSales.email);
    expect(await code(api.member("ws_session_create", u!.user_id, fakePassword(), newHash(), "c".repeat(43)))).toBe("WF150");
    expect(await code(api.member("ws_session_create", u!.user_id, null, newHash(), "c".repeat(43)))).toBe("WF150");
    expect(await code(api.member("ws_session_create", u!.user_id, u!.password_hash, "raw-token", "c".repeat(43)))).toBe("WF153");
  });

  it("changing the password ends the other sessions and needs the old hash", async () => {
    const w = await api.person(a, "pw", []);
    const other = await api.signIn("acme", w.email);
    const old = await api.member("ws_my_password_hash", w.token);
    expect(await code(api.member("ws_change_password", w.token, fakePassword(), fakePassword()))).toBe("WF158");
    expect(await code(api.member("ws_change_password", w.token, old, "plain password"))).toBe("WF153");
    await api.member("ws_change_password", w.token, old, fakePassword());
    await api.member("ws_me", w.token);
    expect(await code(api.member("ws_me", other))).toBe("WF150");
  });

  it("sign out everywhere ends all of my sessions and nobody else's", async () => {
    const w = await api.person(a, "everywhere", []);
    const other = await api.signIn("acme", w.email);
    await api.member("ws_session_end_all", other);
    expect([await code(api.member("ws_me", w.token)), await code(api.member("ws_me", other))]).toEqual(["WF150", "WF150"]);
    await api.member("ws_me", a.token);
  });
});

describe("disabling a person", () => {
  it("ends their sessions for good: enabling them again brings none back", async () => {
    const w = await api.person(a, "backagain", ["sales"]);
    await api.member("ws_disable_user", a.token, w.id);
    await api.member("ws_enable_user", a.token, w.id);
    expect(await code(api.member("ws_me", w.token))).toBe("WF150");
    await api.signIn("acme", w.email);
  });
});

describe("the last admin", () => {
  it("cannot be disabled or stop being admin", async () => {
    const s = await api.company("solo");
    expect(await code(api.member("ws_set_admin", s.token, s.id, false))).toBe("WF155");
    expect(await code(api.member("ws_disable_user", s.token, s.id))).toBe("WF155");
    await api.member("ws_me", s.token);
    // An admin who has not accepted yet does not count.
    await api.member("ws_invite_user", s.token, "second@solo.test", "Second", [], true, newHash());
    expect(await code(api.member("ws_set_admin", s.token, s.id, false))).toBe("WF155");
  });

  /** Two transactions at once: the second starts while the first still holds its change. */
  async function race(first: [string, unknown[]], second: [string, unknown[]]) {
    const one = new pg.Client({ ...baseConfig(), database: db.name });
    const two = new pg.Client({ ...baseConfig(), database: db.name });
    await one.connect();
    await two.connect();
    try {
      for (const c of [one, two]) await c.query("BEGIN; SET LOCAL ROLE wf_member");
      const call = (c: pg.Client, [fn, args]: [string, unknown[]]) => c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")})`, args);
      await call(one, first);
      const pending = code(call(two, second));
      await sleep(300);
      await one.query("COMMIT");
      const result = await pending;
      await two.query("ROLLBACK");
      return result;
    } finally {
      await one.end();
      await two.end();
    }
  }
  const admins = async (c: string) => (await rows(`SELECT wf._ws_admins($1) AS n`, [c]))[0].n;

  it("two admins stepping down at once: one stays", async () => {
    const x = await api.company("race1");
    const y = await api.person(x, "y", [], true);
    expect(await race(["ws_set_admin", [x.token, x.id, false]], ["ws_set_admin", [y.token, y.id, false]])).toBe("WF155");
    expect(await admins("race1")).toBe(1);
  });

  it("two admins disabling each other at once: the second is already out", async () => {
    const x = await api.company("race2");
    const y = await api.person(x, "y", [], true);
    expect(await race(["ws_disable_user", [x.token, y.id]], ["ws_disable_user", [y.token, x.id]])).toBe("WF150");
    expect(await admins("race2")).toBe(1);
  });

  it("an admin demoted while their request waits cannot finish it", async () => {
    const x = await api.company("race3");
    const y = await api.person(x, "y", [], true);
    expect(await race(["ws_set_admin", [x.token, y.id, false]], ["ws_set_admin", [y.token, x.id, false]])).toBe("WF152");
    expect(await admins("race3")).toBe(1);
  });
});

describe("history and undo", () => {
  let boss: Who, w: Who;
  beforeAll(async () => {
    boss = await api.company("undo");
    w = await api.person(boss, "uma", ["sales", "hr"]);
  });
  const state = async (id: string) => (await rows(`SELECT status, is_admin, display_name, wf._ws_departments_of(id) AS d FROM wf.ws_users WHERE id = $1`, [id]))[0];
  const changes = async () => api.member("ws_list_changes", boss.token, null) as Promise<Array<Record<string, any>>>;
  const undo = (id: number) => api.member("ws_undo", boss.token, id) as Promise<string>;

  const kinds: Array<[string, () => unknown[]]> = [
    ["ws_set_departments", () => [["legal"]]],
    ["ws_set_departments", () => [[]]],
    ["ws_set_admin", () => [true]],
    ["ws_rename_user", () => ["Uma Two"]],
    ["ws_disable_user", () => []],
  ];
  for (const [fn, args] of kinds) {
    it(`${fn} ${JSON.stringify(args())}: undo puts back the exact earlier state, once, and the undo can be undone`, async () => {
      const before = await state(w.id);
      const id = Number(await api.member(fn, boss.token, w.id, ...args()));
      const after = await state(w.id);
      expect(after).not.toEqual(before);
      const u = Number(await undo(id));
      expect(await state(w.id)).toEqual(before);
      expect(await code(undo(id))).toBe("WF157");
      const redo = Number(await undo(u));
      expect(await state(w.id)).toEqual(after);
      const list = await changes();
      expect(list.find((c) => c.id === u)).toMatchObject({ action: "undo", undoes: id, undoneBy: redo, undoable: false });
      expect(list.find((c) => c.id === id)).toMatchObject({ undoneBy: u, undoable: false });
      // The person is again as the first change left them, but it has been undone already.
      expect(await code(undo(id))).toBe("WF157");
      await undo(redo);
      expect(await state(w.id)).toEqual(before);
    });
  }

  it("enabling is undone by disabling again", async () => {
    const off = Number(await api.member("ws_disable_user", boss.token, w.id));
    const on = Number(await api.member("ws_enable_user", boss.token, w.id));
    expect(await code(api.member("ws_enable_user", boss.token, w.id))).toBe("WF158");
    await undo(on);
    expect((await state(w.id)).status).toBe("disabled");
    expect(await code(undo(off))).toBe("no-error");
    expect((await state(w.id)).status).toBe("active");
  });

  it("refuses when the person has changed since, and changes nothing", async () => {
    const id = Number(await api.member("ws_rename_user", boss.token, w.id, "First"));
    await api.member("ws_rename_user", boss.token, w.id, "Second");
    expect(await code(undo(id))).toBe("WF157");
    expect((await state(w.id)).display_name).toBe("Second");
  });

  it("refuses to give back a state the person's password no longer fits", async () => {
    const h = newHash();
    const id = await api.member("ws_invite_user", boss.token, "vic@undo.test", "Vic", [], false, h) as string;
    const off = Number(await api.member("ws_disable_user", boss.token, id));
    const on = Number(await api.member("ws_enable_user", boss.token, id));
    expect(on).toBeGreaterThan(off);
    const h2 = newHash();
    await api.member("ws_new_link", boss.token, id, h2);
    await api.member("ws_invite_accept", h2, fakePassword());
    await api.member("ws_disable_user", boss.token, id);
    expect(await code(undo(off))).toBe("WF157"); // it would make them "invited" again, with a password
  });

  it("an invite is undone by cancelling it: disabled, link dead; and that can be undone", async () => {
    const h = newHash();
    const id = await api.member("ws_invite_user", boss.token, "ian@undo.test", "Ian", ["it"], true, h) as string;
    const invited = (await changes())[0]!;
    expect(invited).toMatchObject({ action: "invited", undoable: true, after: { status: "invited", departments: ["it"], isAdmin: true, name: "Ian" } });
    const u = Number(await undo(invited.id));
    expect((await state(id)).status).toBe("disabled");
    expect(await code(api.member("ws_invite_accept", h, fakePassword()))).toBe("WF156");
    await undo(u);
    expect((await state(id)).status).toBe("invited");
    expect(await code(api.member("ws_invite_accept", h, fakePassword()))).toBe("WF156"); // a dead link stays dead
  });

  it("an accepted invite cannot be cancelled by undo", async () => {
    const h = newHash();
    await api.member("ws_invite_user", boss.token, "abe@undo.test", "Abe", [], false, h);
    const id = (await changes())[0]!.id;
    await api.member("ws_invite_accept", h, fakePassword());
    expect(await code(undo(id))).toBe("WF157");
  });

  it("an undo may not remove the last admin", async () => {
    const solo = await api.company("undolast");
    const h = newHash();
    const id = await api.member("ws_invite_user", solo.token, "z@undolast.test", "Z", [], false, h) as string;
    const promote = Number(await api.member("ws_set_admin", solo.token, id, true));
    await api.member("ws_invite_accept", h, fakePassword());
    const z = await api.signIn("undolast", "z@undolast.test");
    await api.member("ws_set_admin", z, solo.id, false);
    expect(await code(api.member("ws_undo", z, promote))).toBe("WF155");
  });

  it("nothing that changes nothing is logged; bad input is refused", async () => {
    const n = (await changes()).length;
    expect(await code(api.member("ws_set_admin", boss.token, boss.id, true))).toBe("WF158");
    expect(await code(api.member("ws_set_departments", boss.token, w.id, null))).toBe("WF153");
    expect(await code(api.member("ws_rename_user", boss.token, w.id, "  "))).toBe("WF153");
    expect(await code(api.member("ws_rename_user", boss.token, w.id, "a\nb"))).toBe("WF153");
    expect(await code(api.member("ws_invite_user", boss.token, "not-an-email", "N", [], false, newHash()))).toBe("WF153");
    expect(await code(api.member("ws_invite_user", boss.token, ` ${w.email.toUpperCase()}`, "N", [], false, newHash()))).toBe("WF154");
    expect(await code(api.member("ws_invite_user", boss.token, "raw@undo.test", "N", [], false, "raw-token"))).toBe("WF153");
    expect((await changes()).length).toBe(n);
  });

  it("sign-ins and passwords are listed as events without undo", async () => {
    await api.signIn("undo", boss.email);
    const [top] = await changes();
    expect(top).toMatchObject({ action: "signed_in", undoable: false, before: null });
    expect(await code(undo(top!.id))).toBe("WF157");
  });

  it("the history cannot be edited or deleted, even by the database owner", async () => {
    for (const sql of [`UPDATE wf.ws_changes SET action = 'x'`, `UPDATE wf.ws_changes SET before = '{}', undone_by = id WHERE undone_by IS NULL`, `DELETE FROM wf.ws_changes`, `UPDATE wf.ws_changes SET undone_by = NULL WHERE undone_by IS NOT NULL`]) {
      expect(await code(db.pool.query(sql)), sql).toBe("WF159");
    }
  });

  it("older history can be paged", async () => {
    const all = await changes();
    const older = await api.member("ws_list_changes", boss.token, all[2]!.id);
    expect(older[0].id).toBe(all[3]!.id);
  });
});

describe("the operator", () => {
  it("creates a company once, with a well-formed id", async () => {
    await api.owner("ws_owner_create_company", "op", "own1", "Own One");
    expect(await code(api.owner("ws_owner_create_company", "op", "own1", "Again"))).toBe("WF154");
    for (const bad of ["A", "1abc", "has space", "x".repeat(42), null]) expect(await code(api.owner("ws_owner_create_company", "op", bad, "n")), String(bad)).toBe("WF153");
    expect(await code(api.owner("ws_owner_create_company", "", "own2", "n"))).toBe("WF153");
    expect(await code(api.owner("ws_owner_invite_admin", "op", "missing", "a@b.co", "A", newHash()))).toBe("WF151");
  });

  it("keeps one pending first-admin invite, and none once an admin is in", async () => {
    await api.owner("ws_owner_create_company", "op", "own3", "Own Three");
    const spare = newHash(), real = newHash();
    await api.owner("ws_owner_invite_admin", "op", "own3", "spare@own3.test", "Spare", spare);
    await api.owner("ws_owner_invite_admin", "op", "own3", "real@own3.test", "Real", real);
    expect(await code(api.member("ws_invite_accept", spare, fakePassword()))).toBe("WF156");
    const again = newHash();
    await api.owner("ws_owner_invite_admin", "op", "own3", "real@own3.test", "Real", again);
    expect(await code(api.member("ws_invite_accept", real, fakePassword()))).toBe("WF156");
    await api.member("ws_invite_accept", again, fakePassword());
    expect(await code(api.owner("ws_owner_invite_admin", "op", "own3", "me@operator.test", "Me", newHash()))).toBe("WF158");
    expect(await code(api.owner("ws_owner_cancel_invite", "op", "own3", "real@own3.test"))).toBe("WF151");
  });

  it("cancels an invite it made, and only its own", async () => {
    await api.owner("ws_owner_create_company", "op", "own4", "Own Four");
    const h = newHash();
    await api.owner("ws_owner_invite_admin", "op", "own4", "typo@own4.test", "Typo", h);
    await api.owner("ws_owner_cancel_invite", "op", "own4", "TYPO@own4.test");
    expect(await code(api.member("ws_invite_accept", h, fakePassword()))).toBe("WF156");
    await api.member("ws_invite_user", a.token, "pending@acme.test", "P", [], false, newHash());
    expect(await code(api.owner("ws_owner_cancel_invite", "op", "acme", "pending@acme.test"))).toBe("WF151");
  });

  it("gets counts and its own invites, never the company's people, departments or history", async () => {
    const list = await api.owner("ws_owner_companies");
    const acme = list.find((c: { id: string }) => c.id === "acme");
    expect(acme).toMatchObject({ name: "Company acme", departments: 14, admins: 1, disabled: false });
    expect(acme.active).toBeGreaterThan(2);
    expect(acme.invitedAdmins).toEqual([{ email: "boss@acme.test", name: "Boss", status: "active" }]);
    const text = JSON.stringify(list);
    for (const hidden of ["sam@acme.test", "sid@beta.test", "secret_lab", "scrypt$"]) expect(text).not.toContain(hidden);
  });

  it("disabling stops every session and link at once; enabling revives neither", async () => {
    const x = await api.company("off1");
    const h = newHash();
    await api.member("ws_invite_user", x.token, "p@off1.test", "P", [], false, h);
    await api.owner("ws_owner_disable_company", "op", "off1");
    expect(await code(api.member("ws_me", x.token))).toBe("WF150");
    expect(await api.lookup("off1", x.email)).toEqual([{ user_id: null, password_hash: null }]);
    expect(await code(api.member("ws_invite_accept", h, fakePassword()))).toBe("WF156");
    expect(await code(api.owner("ws_owner_invite_admin", "op", "off1", "q@off1.test", "Q", newHash()))).toBe("WF158");
    expect(await code(api.owner("ws_owner_disable_company", "op", "off1"))).toBe("WF158");
    await api.owner("ws_owner_enable_company", "op", "off1");
    expect(await code(api.member("ws_me", x.token))).toBe("WF150");
    expect(await code(api.member("ws_invite_accept", h, fakePassword()))).toBe("WF156");
    await api.signIn("off1", x.email);
    const log = await api.member("ws_list_changes", await api.signIn("off1", x.email), null);
    expect(log.map((c: { action: string }) => c.action)).toEqual(expect.arrayContaining(["company_disabled", "company_enabled", "company_created", "first_admin_invited"]));
  });
});

describe("what is written down", () => {
  it("audit rows for sign-ins, invites and admin changes, with ids only", async () => {
    await api.member("ws_login_failed", "acme", "wrong");
    await api.member("ws_login_failed", "typed-nonsense@secret", "rate_limited");
    expect(await code(api.member("ws_login_failed", "acme", "free text"))).toBe("WF153");
    const log = await rows(`SELECT action, subject, detail FROM wf.audit_log WHERE action LIKE 'workspace%'`);
    expect(log.map((r) => r.action)).toEqual(expect.arrayContaining(["workspace_login", "workspace_login_failed", "workspace_invite", "workspace_admin_change", "workspace_invite_accepted"]));
    const text = JSON.stringify(log);
    for (const never of ["@", "scrypt$", "typed-nonsense", "Company acme"]) expect(text).not.toContain(never);
    expect(text).not.toMatch(/[0-9a-f]{64}/);
    const history = JSON.stringify(await rows(`SELECT before, after, operator FROM wf.ws_changes`));
    expect(history).not.toContain("scrypt$");
    expect(history).not.toMatch(/[0-9a-f]{64}/);
  });

  it("errors never repeat a secret", async () => {
    const secret = "correct horse battery staple";
    for (const call of [() => api.member("ws_session_create", a.id, secret, secret, secret), () => api.member("ws_invite_accept", newHash(), secret), () => api.member("ws_me", secret)]) {
      const err = await call().then(() => null, (e: Record<string, unknown>) => e);
      expect(err).not.toBeNull();
      expect(JSON.stringify([err!.message, err!.detail, err!.where])).not.toContain(secret);
    }
  });
});

describe("search_path", () => {
  // A temporary schema that is not listed is searched first, so a caller could shadow a table or type.
  const unsafe = async (pool: pg.Pool) =>
    (await pool.query(`SELECT p.oid::regprocedure::text AS fn, p.proconfig FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace ORDER BY 1`)).rows
      .filter((r: { proconfig: string[] | null }) => (r.proconfig ?? []).find((c) => c.startsWith("search_path="))?.split("=")[1]!.split(",").at(-1)!.trim() !== "pg_temp")
      .map((r: { fn: string }) => r.fn);

  it("every wf function added from the workspace migration on lists pg_temp last", async () => {
    // Older functions that set no path at all run as their caller; test/db/search-path.test.ts covers every older one that does.
    const first = (await loadMigrations(MIGRATIONS)).find((m) => m.name === "workspace_foundation")!.version;
    const before = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(before.pool, MIGRATIONS, first - 1);
      const older = new Set(await unsafe(before.pool));
      expect((await unsafe(db.pool)).filter((fn) => !older.has(fn))).toEqual([]);
      expect([...older].filter((fn) => /ws_/.test(fn))).toEqual([]);
    } finally {
      await before.drop();
    }
  });
});

describe("rollback", () => {
  it("removes everything with data in place and applies again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS, 36); // 0037 has its own rollback test
      const x = calls(d.pool);
      const boss = await x.company("roll");
      await x.member("ws_rename_user", boss.token, boss.id, "R");
      await migrateDown(d.pool, MIGRATIONS, 1);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ 'ws_'`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'wf'::regnamespace AND relname LIKE 'ws\\_%'`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT has_schema_privilege('wf_member', 'wf', 'USAGE') AS u`)).rows[0].u).toBe(false);
      await migrateUp(d.pool, MIGRATIONS);
      await calls(d.pool).company("roll");
    } finally {
      await d.drop();
    }
  });
});
