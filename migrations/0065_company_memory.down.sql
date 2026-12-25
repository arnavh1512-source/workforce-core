-- Rollback of 0065: the two functions as they were; the notes and kept answers are dropped.
DROP TRIGGER workspace_answer_kept ON wf.ws_asks;
DROP FUNCTION wf.workspace_answer_kept(), wf.ws_howto(text, text), wf.ws_howto_save(text, text, text), wf.ws_howto_use(text, text, text), wf.ws_howto_draft(text, text),
  wf.ws_howto_discard(text, text), wf.ws_howto_stop(text, text), wf.ws_howto_back(text, text), wf.ws_answer_edit(text, uuid, text), wf.ws_answer_delete(text, uuid),
  wf.ws_answers_of_result(text, uuid), wf.wr_memory(uuid, bigint), wf.wr_memory_used(uuid, bigint, uuid[]), wf.wr_howto(uuid, bigint), wf.wr_howto_files(uuid, bigint),
  wf.wr_howto_drafted(uuid, bigint, text);
DROP FUNCTION wf._cm_job(uuid, bigint), wf._cm_line(wf.ws_users, wf.ws_company_answers), wf._cm_answer(wf.ws_users, uuid), wf._cm_may(wf.ws_users, wf.ws_company_answers),
  wf._cm_cancel(text, text), wf._cm_text(text, integer), wf._cm_log(wf.ws_users, text, text), wf._cm_department(wf.ws_users, text);
-- What a draft cost stays in the money lines, no longer matched to a job.
UPDATE wf.ws_ai_spend SET job_id = NULL WHERE job_id IN (SELECT j.id FROM wf.ws_jobs j WHERE j.kind = 'howto_draft');
DELETE FROM wf.ws_ai_open WHERE job_id IN (SELECT j.id FROM wf.ws_jobs j WHERE j.kind = 'howto_draft');
DELETE FROM wf.ws_jobs WHERE kind = 'howto_draft';
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_howto;
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_check1;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_check1 CHECK ((kind IN ('key_test', 'goal_split')) = (ask_id IS NULL));
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_kind_check;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_kind_check CHECK (kind IN ('finance', 'sales', 'reports', 'front_desk', 'key_test', 'role', 'goal_split'));
ALTER TABLE wf.ws_jobs DROP COLUMN howto_department, DROP COLUMN howto_by;
DROP TABLE wf.ws_company_answers, wf.ws_howto_drafts, wf.ws_howto, wf.ws_howto_versions;

CREATE OR REPLACE FUNCTION wf._wr_missing(p_company text, p_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_runner_setups;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = p_company) THEN RETURN 'no_key'; END IF;
  IF p_kind = 'key_test' THEN RETURN NULL; END IF;
  IF p_kind IN ('role', 'goal_split') THEN RETURN CASE WHEN wf._am_waits(p_company) THEN 'spend_cap' END; END IF;
  s := wf._wr_setup(p_company, p_kind);
  IF p_kind <> 'front_desk' AND COALESCE(cardinality(s.file_ids), 0) = 0 THEN RETURN 'no_files'; END IF;
  IF p_kind = 'finance' AND COALESCE(s.sector, '') = '' THEN RETURN 'no_info'; END IF;
  IF p_kind IN ('sales', 'front_desk') AND COALESCE(s.info, '') = '' THEN RETURN 'no_info'; END IF;
  IF wf._am_waits(p_company) THEN RETURN 'spend_cap'; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION wf._wr_file_left() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  -- Work under way read that file: what it learned from it is not kept (wr_briefing_set). Before the DELETE, so that one written meanwhile is seen.
  UPDATE wf.ws_jobs SET file_left = true WHERE company = OLD.company AND state = 'working' AND kind = 'role' AND COALESCE(scope, '*') IN ('*', OLD.department);
  DELETE FROM wf.ws_briefings WHERE company = OLD.company AND scope IN ('*', OLD.department);
  RETURN NULL;
END $$;
