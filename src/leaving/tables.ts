/**
 * Every table, and what erasing a company does with it (ADR-0099). A test compares this with the
 * database: a table that is added later and not named here fails it, so nothing can be forgotten.
 * `$1` is the company's id. `first`: found through rows that are erased too, without a foreign key
 * that would order it, so it goes before everything else.
 */
export type Rule = { where: string; first?: true } | { keep: string };

const company: Rule = { where: "company = $1" };
const project: Rule = { where: "project_id = $1" };
const users = "(SELECT id FROM wf.ws_users WHERE company = $1)";
const objectives = "(SELECT id FROM wf.objectives WHERE project_id = $1)";
const tasks = `(SELECT id FROM wf.tasks WHERE objective_id IN ${objectives})`;
const approvals = `(SELECT id FROM wf.approvals WHERE objective_id IN ${objectives})`;
const sessions = `(SELECT token_hash FROM wf.ws_sessions WHERE user_id IN ${users})`;
const byTask: Rule = { where: `task_id IN ${tasks}` };
const byObjective: Rule = { where: `objective_id IN ${objectives}` };
const byApproval: Rule = { where: `approval_id IN ${approvals}` };
const byUser: Rule = { where: `user_id IN ${users}` };
const all = (rule: Rule, names: string): Record<string, Rule> => Object.fromEntries(names.trim().split(/\s+/).map((n) => [n, rule]));

export const TABLES: Readonly<Record<string, Rule>> = {
  // The company site.
  ...all(company, `
    ws_agent_jobs ws_agent_permissions ws_agent_requests ws_ai_hold ws_ai_keys ws_ai_open ws_ai_settings ws_ai_spend ws_ai_warned ws_asks ws_blobs ws_briefings
    ws_business_kinds ws_changes ws_company_answers ws_departments ws_errands ws_feedback ws_file_changes ws_file_checks ws_file_keys ws_file_quota ws_files
    ws_find_cases ws_find_log ws_find_skipped ws_find_weeks ws_frontdesk_reports ws_goal_parts ws_goals ws_help_alerts ws_help_errors ws_help_events ws_help_files
    ws_help_messages ws_help_threads ws_howto ws_howto_drafts ws_howto_versions ws_inbox_items ws_job_made ws_jobs ws_leaving ws_link_files ws_links ws_look ws_look_company
    ws_made_agents ws_maker_events ws_memberships ws_news_prefs ws_notices ws_parcel_changes ws_parcels ws_passkeys ws_plan_changes ws_plans ws_question_limits
    ws_questions ws_quotes ws_receipts ws_repeat_companies ws_repeat_people ws_repeats ws_result_changes ws_result_lessons ws_results ws_runner_setups ws_schedules
    ws_signin_rules ws_suggestions ws_tool_changes ws_tour ws_users ws_wanted ws_wanted_log ws_wanted_open ws_wanted_targets ws_worth ws_worth_asked ws_worth_sharing`),
  ...all(byUser, "ws_backup_codes ws_invites ws_passkey_handles ws_sessions"),
  ws_companies: project,
  ws_agent_versions: { where: "agent_id IN (SELECT id FROM wf.ws_made_agents WHERE company = $1)" },
  ws_quote_waivers: { where: "quote_id IN (SELECT id FROM wf.ws_quotes WHERE company = $1)" },
  ws_handover_items: { where: "change_id IN (SELECT id FROM wf.ws_changes WHERE company = $1)" },
  ws_inbox_undone: { where: "file_id IN (SELECT id FROM wf.ws_files WHERE company = $1)" },
  ws_question_jobs: { where: "question_id IN (SELECT id FROM wf.ws_questions WHERE company = $1)" },
  ws_help_alert_subjects: { where: "alert_id IN (SELECT id FROM wf.ws_help_alerts WHERE company = $1)" },
  ws_improvement_items: { where: "feedback_id IN (SELECT id FROM wf.ws_feedback WHERE company = $1)" },
  ws_fresh: { where: `binding IN ${sessions}`, first: true },
  ws_challenges: { where: `binding IN ${sessions}`, first: true },
  // Who asked for access before there was a company: found again by the email of its people, or its name.
  ws_access_requests: { where: `lower(email) IN (SELECT lower(email) FROM wf.ws_users WHERE company = $1) OR lower(company_name) IN (SELECT lower(name) FROM wf.ws_companies WHERE project_id = $1)`, first: true },
  // The engine under it, and the older Sales and Finance records.
  ...all(project, `
    diag_challenges diag_consents diag_delete_permits diag_deletions diag_findings diag_records diag_reports diag_results diag_sources diag_verdicts eval_cases eval_heldout
    honeytokens improvement_artifacts improvement_changes objectives ownership_completions ownerships project_documents project_limits project_spend_caps
    removals sales_deletions sales_do_not_contact sales_drafts sales_erase_pass sales_lead_facts sales_leads sales_pipeline_events sales_retention_settings sales_send_settings
    sales_sent_records schedule_runs security_alerts spend_reservations spend_warnings stops`),
  ...all(byTask, "acceptance_criteria task_checkpoints task_outputs task_run_versions task_dependencies tool_operations verdicts"),
  ...all(byObjective, "approvals artifact_grants artifacts board_posts messages plans stop_held_deadlines task_events tasks tool_costs usage_records"),
  ...all(byApproval, "approval_signoffs approval_uses approval_voids"),
  artifact_versions: { where: `artifact_id IN (SELECT id FROM wf.artifacts WHERE objective_id IN ${objectives})` },
  improvement_failures: { where: `project_id = $1 OR task_id IN ${tasks}` },
  problem_reports: { where: `project_id = $1 OR objective_id IN ${objectives}` },
  spend_review_holds: { where: `project_id = $1 OR task_id IN ${tasks}` },
  // The site's own lines hold ids only, and those ids then lead to nobody. The engine's older lines can hold words.
  audit_log: { where: `action NOT LIKE 'workspace\\_%' AND (subject = $1 OR subject IN (SELECT x::text FROM ${objectives} o(x) UNION SELECT x::text FROM ${tasks} t(x) UNION SELECT x::text FROM ${approvals} a(x)))`, first: true },

  ws_erasures: { keep: "says that a company was erased: its id, its name, the days and counts of rows" },
  ws_payments: { keep: "the owner's own accounts, which the law orders kept: amounts and payment numbers, no company's files or people" },
  ws_price_lists: { keep: "the owner's prices" },
  ws_owner_codes: { keep: "the owner's own sign-in" },
  ws_owner_handles: { keep: "the owner's own sign-in" },
  ws_owner_passkeys: { keep: "the owner's own sign-in" },
  ws_improvements: { keep: "ideas for the product, written by code from many messages, with no company named" },
  ws_reviews: { keep: "when feedback was reviewed" },
  ws_decisions: { keep: "the owner's decisions about the product" },
  ws_help_problems: { keep: "known faults of the product, written by the owner" },
  ws_help_outages: { keep: "outages of the product, written by the owner" },
  ws_sorter_seen: { keep: "when the File Sorter last ran" },
  gates: { keep: "settings of the product" },
  gate_promotion_requests: { keep: "settings of the product" },
  rule_locks: { keep: "settings of the product" },
  task_transition_rules: { keep: "settings of the product" },
  diag_model_retention: { keep: "settings of the product" },
};
export const erased = (): Array<[table: string, where: string, first: boolean]> =>
  Object.entries(TABLES).flatMap(([t, r]) => ("where" in r ? [[t, r.where, r.first === true] as [string, string, boolean]] : []));
