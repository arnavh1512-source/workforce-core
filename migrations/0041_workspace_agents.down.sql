-- Rollback of 0041. The Inbox (with the files still waiting in it, though their stored content
-- stays), agent jobs, suggestions, questions and permissions are dropped. Files already filed,
-- their history, parcels, notices and admin records stay. The role wf_agent is not dropped.
DROP TRIGGER workspace_inbox_undone_guard ON wf.ws_files;
DROP FUNCTION wf.wa_job_fail(uuid, bigint);
DROP FUNCTION wf.wa_job_ask(uuid, bigint, text, text[], integer, jsonb, text, text, numeric);
DROP FUNCTION wf.wa_job_suggest(uuid, bigint, text, text, text, text, text[], text, text, numeric);
DROP FUNCTION wf.wa_job_text(uuid, bigint);
DROP FUNCTION wf.wa_job_claim(text, numeric);
DROP FUNCTION wf._wa_job(uuid, bigint);
DROP FUNCTION wf.ws_guide_search(text, text[]);
DROP FUNCTION wf.ws_agent_counts(text);
DROP FUNCTION wf.ws_question_limit_set(text, text, integer);
DROP FUNCTION wf.ws_agent_permission_set(text, text, text, text, boolean);
DROP FUNCTION wf.ws_agent_panel(text, text);
DROP FUNCTION wf.ws_question_not_needed(text, uuid);
DROP FUNCTION wf.ws_question_later(text, uuid);
DROP FUNCTION wf.ws_question_answer(text, uuid, text);
DROP FUNCTION wf.ws_questions(text);
DROP FUNCTION wf.ws_suggestion_undo(text, uuid);
DROP FUNCTION wf.ws_suggestion_decline(text, uuid);
DROP FUNCTION wf.ws_suggestion_accept(text, uuid);
DROP FUNCTION wf.ws_suggestions(text, text);
DROP FUNCTION wf._ws_suggestion_json(wf.ws_suggestions);
DROP FUNCTION wf.ws_inbox_restore(text, uuid);
DROP FUNCTION wf.ws_inbox_remove(text, uuid);
DROP FUNCTION wf.ws_inbox_place(text, uuid, text, text);
DROP FUNCTION wf.ws_inbox_content(text, uuid);
DROP FUNCTION wf.ws_inbox_item(text, uuid);
DROP FUNCTION wf.ws_inbox(text, text);
DROP FUNCTION wf._ws_item_json(wf.ws_inbox_items);
DROP FUNCTION wf.ws_inbox_add(text, text, text, text, uuid, integer, bytea, bytea, text, text, text);
DROP FUNCTION wf._ws_question(wf.ws_users, uuid);
DROP FUNCTION wf._ws_suggestion(wf.ws_users, uuid);
DROP FUNCTION wf._ws_suggestion_apply(wf.ws_users, wf.ws_suggestions, text, boolean);
DROP FUNCTION wf._ws_questions_release(text, text);
DROP FUNCTION wf._ws_item_settle(uuid, uuid);
DROP FUNCTION wf._ws_item(wf.ws_users, uuid);
DROP FUNCTION wf._ws_member_of(uuid, text);
DROP FUNCTION wf._ws_question_ok(text);
DROP FUNCTION wf._ws_agent_text(text, integer);
DROP FUNCTION wf._ws_agent_name(text);
DROP TABLE wf.ws_question_jobs, wf.ws_questions, wf.ws_question_limits, wf.ws_agent_permissions, wf.ws_inbox_undone,
  wf.ws_suggestions, wf.ws_agent_jobs, wf.ws_inbox_items;
DROP SEQUENCE wf.ws_agent_fence_seq;
DROP FUNCTION wf.workspace_inbox_undone_guard();
REVOKE USAGE ON SCHEMA wf FROM wf_agent;
CREATE OR REPLACE FUNCTION wf._ws_file_arrived(c wf.ws_file_changes) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((c).after ? 'department' AND ((c).action IN ('added', 'duplicated', 'received') OR (c).after->>'department' IS DISTINCT FROM (c).before->>'department'), false)
$$;
