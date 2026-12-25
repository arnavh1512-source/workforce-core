-- Rollback of 0061: the functions as they were. Goals and their history of parts are dropped. Work of a goal
-- that is still waiting is cancelled first: without its mark an admin's request would read every file.
UPDATE wf.ws_jobs j SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp()
  FROM wf.ws_asks a WHERE a.id = j.ask_id AND a.goal_part IS NOT NULL AND j.state IN ('waiting', 'working');
UPDATE wf.ws_asks SET state = 'cancelled', lease_until = NULL WHERE goal_part IS NOT NULL AND state IN ('asked', 'working');
UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE kind IN ('goal_task', 'goal_stuck', 'goal_done') AND dismissed_at IS NULL;
DROP TRIGGER workspace_goal_job ON wf.ws_jobs;
DROP TRIGGER workspace_goal_returned ON wf.ws_errands;
DROP FUNCTION wf.ws_goal_create(text, text, date, boolean), wf.ws_goal_split(text, uuid), wf.ws_goal_list(text), wf.ws_goal(text, uuid), wf.ws_goal_give(text, uuid, jsonb),
  wf.ws_goal_add(text, uuid, text, text), wf.ws_goal_take_back(text, uuid), wf.ws_goal_send_again(text, uuid), wf.ws_goal_close(text, uuid), wf.ws_goal_reopen(text, uuid),
  wf.ws_goal_department(text, text), wf.ws_goal_done(text, uuid, text), wf.ws_goal_stuck(text, uuid, text), wf.ws_goal_undo(text, uuid), wf.wr_goal(uuid, bigint), wf.wr_goal_split(uuid, bigint, jsonb);
DROP FUNCTION wf.workspace_goal_job(), wf.workspace_goal_returned(), wf._gl_mark(wf.ws_users, uuid, text, text), wf._gl_admin_part(wf.ws_users, uuid), wf._gl_agent_stuck(uuid), wf._gl_cancel(uuid),
  wf._gl_send(wf.ws_users, wf.ws_goals, wf.ws_goal_parts), wf._gl_fits(uuid), wf._gl_new_part(wf.ws_users, uuid, text, text), wf._gl_split(wf.ws_users, wf.ws_goals), wf._gl_split_cancel(uuid),
  wf._gl_task_words(text, text), wf._gl_tell_admins(text, text, text, uuid), wf._gl_state(wf.ws_users, wf.ws_goal_parts), wf._gl_log(wf.ws_users, text, text, uuid, uuid),
  wf._gl_part(wf.ws_users, uuid), wf._gl_goal(wf.ws_users, uuid);
-- What the split cost stays in the money lines, no longer matched to a job.
UPDATE wf.ws_ai_spend SET job_id = NULL WHERE job_id IN (SELECT j.id FROM wf.ws_jobs j WHERE j.kind = 'goal_split');
DELETE FROM wf.ws_ai_open WHERE job_id IN (SELECT j.id FROM wf.ws_jobs j WHERE j.kind = 'goal_split');
DELETE FROM wf.ws_jobs WHERE kind = 'goal_split';
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_goal;
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_check1;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_check1 CHECK ((kind = 'key_test') = (ask_id IS NULL));
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_kind_check;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_kind_check CHECK (kind IN ('finance', 'sales', 'reports', 'front_desk', 'key_test', 'role'));
ALTER TABLE wf.ws_jobs DROP COLUMN goal_id;
ALTER TABLE wf.ws_asks DROP COLUMN goal_part;
DROP TABLE wf.ws_goal_parts, wf.ws_goals;

CREATE OR REPLACE FUNCTION wf._wr_scope(p_ask uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN u.is_admin AND u.status = 'active' AND a.schedule_id IS NULL THEN '*' ELSE a.department END FROM wf.ws_asks a JOIN wf.ws_users u ON u.id = a.asked_by AND u.company = a.company WHERE a.id = p_ask
$$;

CREATE OR REPLACE FUNCTION wf.wr_claim(p_worker text, p_lease_seconds numeric, p_real boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs; a wf.ws_asks; s wf.ws_runner_setups; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 120), 0.05), 900); v_old uuid;
BEGIN
  PERFORM wf._stop_lock();
  PERFORM pg_advisory_xact_lock(hashtext('wf.runner_claim'), 0);
  -- A job that lost its runner three times is not tried a fourth time.
  UPDATE wf.ws_asks x SET state = 'cancelled', lease_until = NULL FROM wf.ws_jobs g
   WHERE g.ask_id = x.id AND g.state = 'working' AND g.lease_until <= clock_timestamp() AND g.attempts >= 3 AND x.state IN ('asked', 'working');
  UPDATE wf.ws_jobs SET state = 'failed', reason = 'crashed', lease_until = NULL, finished_at = clock_timestamp()
   WHERE state = 'working' AND lease_until <= clock_timestamp() AND attempts >= 3;
  -- Whoever asked has lost their access since: their work is not taken up again. Regular work is the department's and goes on.
  WITH gone AS (
    UPDATE wf.ws_asks x SET state = 'cancelled', lease_until = NULL FROM wf.ws_jobs g, wf.ws_users u
     WHERE g.ask_id = x.id AND x.state IN ('asked', 'working') AND x.schedule_id IS NULL AND u.id = x.asked_by AND u.company = x.company AND u.status <> 'active'
       AND (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp())) RETURNING x.id)
  UPDATE wf.ws_jobs j2 SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp() FROM gone WHERE j2.ask_id = gone.id;
  SELECT g.* INTO j FROM wf.ws_jobs g
   WHERE (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp()))
     AND NOT wf._stopped(g.company) AND NOT wf._wr_paused(g.company, g.kind)
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = g.company AND c.disabled_at IS NULL)
     AND (g.ask_id IS NULL OR EXISTS (SELECT 1 FROM wf.ws_asks x WHERE x.id = g.ask_id AND x.state IN ('asked', 'working')))
     -- Its department's tools are being read for it: a moment's patience, never more than three minutes.
     AND (g.state = 'working' OR NOT wf._lk_fetching(g.ask_id))
     AND (g.state = 'working' OR ((wf._tr_practice_ask(g.ask_id) OR wf._wr_missing(g.company, g.kind) IS NULL)
          AND NOT EXISTS (SELECT 1 FROM wf.ws_jobs o WHERE o.company = g.company AND o.state = 'working')))
   -- Fair: the company served longest ago first, then the oldest job.
   ORDER BY (SELECT max(o.started_at) FROM wf.ws_jobs o WHERE o.company = g.company) NULLS FIRST, g.created_at, g.id
   LIMIT 1 FOR UPDATE;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  v_old := j.objective;
  UPDATE wf.ws_jobs SET state = 'working', fence = nextval('wf.ws_job_fence_seq'), worker = left(p_worker, 200), attempts = attempts + 1,
         -- Work already made keeps the mark it was made with.
         stand_in = CASE WHEN EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id) THEN stand_in ELSE p_real IS NOT TRUE OR wf._tr_practice_ask(j.ask_id) END,
         started_at = clock_timestamp(), lease_until = clock_timestamp() + make_interval(secs => v_secs), objective = NULL, file_left = false
   WHERE id = j.id RETURNING * INTO j;
  IF j.ask_id IS NOT NULL THEN
    UPDATE wf.ws_asks SET state = 'working', lease_until = j.lease_until WHERE id = j.ask_id RETURNING * INTO a;
    -- Decided once, when the work begins: what it may read, and who may read what comes of it.
    IF j.kind = 'role' AND j.scope IS NULL THEN UPDATE wf.ws_jobs SET scope = wf._wr_scope(j.ask_id) WHERE id = j.id RETURNING * INTO j; END IF;
    s := wf._wr_setup(j.company, j.kind);
  END IF;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'department', a.department, 'advisor', COALESCE(a.advisor, false), 'about', wf._wr_about(a), 'scope', j.scope, 'standIn', j.stand_in,
    'question', a.question, 'practice', COALESCE(a.practice, false), 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;

CREATE OR REPLACE FUNCTION wf._wr_missing(p_company text, p_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_runner_setups;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = p_company) THEN RETURN 'no_key'; END IF;
  IF p_kind = 'key_test' THEN RETURN NULL; END IF;
  IF p_kind = 'role' THEN RETURN CASE WHEN wf._am_waits(p_company) THEN 'spend_cap' END; END IF;
  s := wf._wr_setup(p_company, p_kind);
  IF p_kind <> 'front_desk' AND COALESCE(cardinality(s.file_ids), 0) = 0 THEN RETURN 'no_files'; END IF;
  IF p_kind = 'finance' AND COALESCE(s.sector, '') = '' THEN RETURN 'no_info'; END IF;
  IF p_kind IN ('sales', 'front_desk') AND COALESCE(s.info, '') = '' THEN RETURN 'no_info'; END IF;
  IF wf._am_waits(p_company) THEN RETURN 'spend_cap'; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION wf._ws_rights_lost() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_gone boolean := NEW.status <> 'active';
BEGIN
  -- Regular work is the department's, not one person's: it goes on.
  -- Who only stops being an admin keeps their request: it reads their department's files, and what an admin asked stays for admins.
  UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = NEW.company AND asked_by = NEW.id AND state = 'asked' AND schedule_id IS NULL AND v_gone;
  UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
   WHERE company = NEW.company AND decided_by = NEW.id AND state = 'approved' AND (lease_until IS NULL OR lease_until <= clock_timestamp());
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE company = NEW.company AND user_id = NEW.id AND kind = 'worth_ask' AND dismissed_at IS NULL;
  RETURN NULL;
END $$;
