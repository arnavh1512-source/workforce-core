-- 0061: goals (ADR-0073). A company admin writes one goal; an agent proposes a part for each department;
-- the admin gives out the work. Each part is a request to that department's agent, like regular work:
-- that department's files only, its people see the request and the result, and it goes on when the admin who
-- gave it loses their rights or leaves. New error code:
--   WF310  too many: goals, parts of a goal, or parts of one department
-- Rollback: the matching down file.

CREATE TABLE wf.ws_goals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  words       text NOT NULL CHECK (length(words) BETWEEN 1 AND 2000),
  due         date,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  state       text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'open', 'closed')),
  proposal    jsonb, -- what the agent proposed; nothing of it is given out by itself
  stand_in    boolean, -- the proposal was made without real AI
  FOREIGN KEY (created_by, company) REFERENCES wf.ws_users (id, company),
  UNIQUE (id, company)
);
CREATE INDEX ws_goals_company ON wf.ws_goals (company, created_at DESC);

CREATE TABLE wf.ws_goal_parts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company        text NOT NULL,
  goal_id        uuid NOT NULL,
  department     text NOT NULL CHECK (department <> 'outcome'),
  task           text NOT NULL CHECK (length(task) BETWEEN 1 AND 500),
  added_by       uuid NOT NULL,
  added_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  ask_id         uuid, -- the request that stands for it now
  mark           text CHECK (mark IN ('done', 'stuck')),
  mark_by        uuid,
  mark_at        timestamptz,
  mark_note      text CHECK (length(mark_note) <= 500),
  taken_back_at  timestamptz,
  taken_back_by  uuid,
  FOREIGN KEY (goal_id, company) REFERENCES wf.ws_goals (id, company),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (added_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_goal_parts_goal ON wf.ws_goal_parts (goal_id, added_at);
CREATE INDEX ws_goal_parts_department ON wf.ws_goal_parts (company, department);
CREATE UNIQUE INDEX ws_goal_parts_ask ON wf.ws_goal_parts (ask_id);
REVOKE ALL ON wf.ws_goals, wf.ws_goal_parts FROM PUBLIC;

ALTER TABLE wf.ws_asks ADD COLUMN goal_part uuid REFERENCES wf.ws_goal_parts (id);

-- The split is a job of its own: no request, no file, only the goal's words.
ALTER TABLE wf.ws_jobs ADD COLUMN goal_id uuid REFERENCES wf.ws_goals (id);
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_kind_check;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_kind_check CHECK (kind IN ('finance', 'sales', 'reports', 'front_desk', 'key_test', 'role', 'goal_split'));
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_check1;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_check1 CHECK ((kind IN ('key_test', 'goal_split')) = (ask_id IS NULL));
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_goal CHECK ((kind = 'goal_split') = (goal_id IS NOT NULL));
CREATE INDEX ws_jobs_goal ON wf.ws_jobs (goal_id) WHERE goal_id IS NOT NULL;

-- ---- work of a goal is the department's, as regular work is ----
-- 0055's function.
CREATE OR REPLACE FUNCTION wf._wr_scope(p_ask uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN u.is_admin AND u.status = 'active' AND a.schedule_id IS NULL AND a.goal_part IS NULL THEN '*' ELSE a.department END FROM wf.ws_asks a JOIN wf.ws_users u ON u.id = a.asked_by AND u.company = a.company WHERE a.id = p_ask
$$;

-- 0059's function.
CREATE OR REPLACE FUNCTION wf._ws_rights_lost() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_gone boolean := NEW.status <> 'active';
BEGIN
  -- Regular work and the work of a goal are the department's, not one person's: they go on.
  -- Who only stops being an admin keeps their request: it reads their department's files, and what an admin asked stays for admins.
  UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = NEW.company AND asked_by = NEW.id AND state = 'asked' AND schedule_id IS NULL AND goal_part IS NULL AND v_gone;
  UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
   WHERE company = NEW.company AND decided_by = NEW.id AND state = 'approved' AND (lease_until IS NULL OR lease_until <= clock_timestamp());
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE company = NEW.company AND user_id = NEW.id AND kind = 'worth_ask' AND dismissed_at IS NULL;
  RETURN NULL;
END $$;

-- 0060's function: one line more, for the work of a goal.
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
  -- Whoever asked has lost their access since: their work is not taken up again. Regular work and the work of a goal are the department's and go on.
  WITH gone AS (
    UPDATE wf.ws_asks x SET state = 'cancelled', lease_until = NULL FROM wf.ws_jobs g, wf.ws_users u
     WHERE g.ask_id = x.id AND x.state IN ('asked', 'working') AND x.schedule_id IS NULL AND x.goal_part IS NULL AND u.id = x.asked_by AND u.company = x.company AND u.status <> 'active'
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

-- 0053's function: the split needs what a role job needs, the key and room under the limit.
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

-- ---- helpers ----
-- A goal of my company; anything else is "not found".
CREATE FUNCTION wf._gl_goal(me wf.ws_users, p_goal uuid) RETURNS wf.ws_goals
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE g wf.ws_goals;
BEGIN
  SELECT * INTO g FROM wf.ws_goals x WHERE x.id = p_goal AND x.company = me.company;
  IF g.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN g;
END $$;
CREATE FUNCTION wf._gl_part(me wf.ws_users, p_part uuid) RETURNS wf.ws_goal_parts
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_goal_parts;
BEGIN
  SELECT * INTO p FROM wf.ws_goal_parts x WHERE x.id = p_part AND x.company = me.company;
  IF p.id IS NULL OR NOT wf._ws_in_department(me, p.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN p;
END $$;
CREATE FUNCTION wf._gl_log(me wf.ws_users, p_action text, p_department text, p_goal uuid, p_part uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, p_action, CASE WHEN p_department IS NOT NULL THEN jsonb_build_object('department', p_department) END);
  PERFORM wf._ws_audit('workspace_' || p_action, me.company, jsonb_strip_nulls(jsonb_build_object('by', me.id, 'goal', p_goal, 'part', p_part)));
END $$;
-- Where a part stands, said one way for the goal's page and the department's.
CREATE FUNCTION wf._gl_state(me wf.ws_users, p wf.ws_goal_parts) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; l jsonb; v_state text; v_why text; v_result uuid;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = p.ask_id AND x.company = p.company;
  l := wf._rs_line(a);
  SELECT r.id INTO v_result FROM wf.ws_results r WHERE r.id = (l->>'result')::uuid AND wf._rs_may(me, r.department, r.admins_only);
  v_state := CASE WHEN p.taken_back_at IS NOT NULL THEN 'taken_back' WHEN p.mark IS NOT NULL THEN p.mark
    WHEN l->>'state' = 'asked' THEN 'waiting' WHEN l->>'state' IN ('working', 'being_carried') THEN 'working' WHEN l->>'state' = 'arrived' THEN 'ready' ELSE 'stuck' END;
  -- Why it waits, or why the agent failed. A person's mark says its own reason.
  v_why := CASE WHEN p.taken_back_at IS NULL AND p.mark IS NULL AND v_state IN ('waiting', 'stuck') THEN COALESCE(l->>'why', CASE WHEN v_state = 'stuck' THEN l->>'state' END) END;
  RETURN jsonb_build_object('id', p.id, 'department', p.department, 'departmentName', wf._ws_department_name(p.company, p.department), 'task', p.task,
    'state', v_state, 'why', v_why, 'result', v_result, 'by', wf._rs_person(p.company, COALESCE(p.taken_back_by, p.mark_by)), 'at', COALESCE(p.taken_back_at, p.mark_at), 'note', p.mark_note);
END $$;
-- One waiting notice per person and department (as parcels do); it names departments only.
CREATE FUNCTION wf._gl_tell_admins(p_company text, p_kind text, p_body text, p_except uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_parcel_notice(u.id, p_kind, p_body) FROM wf.ws_users u WHERE u.company = p_company AND u.is_admin AND u.status = 'active' AND u.id IS DISTINCT FROM p_except;
END $$;
CREATE FUNCTION wf._gl_task_words(p_company text, p_department text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT 'Your admin gave ' || wf._ws_department_name(p_company, p_department) || ' a task. Open ' || wf._ws_department_name(p_company, p_department) || '.'
$$;
CREATE FUNCTION wf._gl_split_cancel(p_goal uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  UPDATE wf.ws_jobs SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp() WHERE goal_id = p_goal AND state IN ('waiting', 'working')
$$;
CREATE FUNCTION wf._gl_split(me wf.ws_users, g wf.ws_goals) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF g.state <> 'draft' OR EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.goal_id = g.id AND j.state IN ('waiting', 'working')) THEN
    RAISE EXCEPTION 'the agent has it already' USING ERRCODE = 'WF158';
  END IF;
  -- Each may cost money.
  IF (SELECT count(*) FROM wf.ws_jobs j WHERE j.company = me.company AND j.kind = 'goal_split' AND j.created_at > clock_timestamp() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'twenty splits in a day' USING ERRCODE = 'WF304';
  END IF;
  UPDATE wf.ws_goals SET proposal = NULL, stand_in = NULL WHERE id = g.id;
  INSERT INTO wf.ws_jobs (company, kind, goal_id) VALUES (me.company, 'goal_split', g.id);
END $$;
-- A part, after the checks every part passes. Outcome takes none.
CREATE FUNCTION wf._gl_new_part(me wf.ws_users, p_goal uuid, p_department text, p_task text) RETURNS wf.ws_goal_parts
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments; v_task text; p wf.ws_goal_parts;
BEGIN
  d := wf._ws_require_department(me, p_department);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'ask a department' USING ERRCODE = 'WF258'; END IF;
  v_task := wf._ws_parcel_text(p_task, 500);
  IF v_task IS NULL THEN RAISE EXCEPTION 'say what the department is to do' USING ERRCODE = 'WF153'; END IF;
  INSERT INTO wf.ws_goal_parts (company, goal_id, department, task, added_by) VALUES (me.company, p_goal, d.slug, v_task, me.id) RETURNING * INTO p;
  RETURN p;
END $$;
-- At most two parts of one department and thirteen in all, not counting what was taken back.
CREATE FUNCTION wf._gl_fits(p_goal uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF (SELECT count(*) FROM wf.ws_goal_parts p WHERE p.goal_id = p_goal AND p.taken_back_at IS NULL) > 13
     OR EXISTS (SELECT 1 FROM wf.ws_goal_parts p WHERE p.goal_id = p_goal AND p.taken_back_at IS NULL GROUP BY p.department HAVING count(*) > 2)
     OR (SELECT count(*) FROM wf.ws_goal_parts p WHERE p.goal_id = p_goal) > 50 THEN
    RAISE EXCEPTION 'too many parts' USING ERRCODE = 'WF310';
  END IF;
END $$;
-- The request to the department's agent, and the notice to its people. The limits of asking hold (wf._rs_ask).
CREATE FUNCTION wf._gl_send(me wf.ws_users, g wf.ws_goals, p wf.ws_goal_parts) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  v_id := wf._rs_ask(me, p.department, p.task || E'\n\nThis is your department''s part of a company goal: '
    || CASE WHEN length(g.words) > 1200 THEN left(g.words, 1200) || '…' ELSE g.words END
    || COALESCE(E'\nTo be done by ' || to_char(g.due, 'FMDD FMMonth YYYY') || '.', ''), NULL);
  -- Marked before the job is the role agent's: what it may read is asked from then on.
  UPDATE wf.ws_asks SET goal_part = p.id WHERE id = v_id;
  UPDATE wf.ws_goal_parts SET ask_id = v_id, mark = NULL, mark_by = NULL, mark_at = NULL, mark_note = NULL, taken_back_at = NULL, taken_back_by = NULL WHERE id = p.id;
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (me.company, 'role', v_id) ON CONFLICT (ask_id) DO UPDATE SET kind = 'role';
  PERFORM wf._ws_parcel_notice(u.id, 'goal_task', wf._gl_task_words(me.company, p.department))
    FROM wf.ws_memberships m JOIN wf.ws_users u ON u.id = m.user_id AND u.company = m.company
   WHERE m.company = me.company AND m.department = p.department AND u.status = 'active' AND u.id <> me.id;
END $$;
-- The request behind a part, not finished yet, is not finished at all. The job first, as the runner locks.
CREATE FUNCTION wf._gl_cancel(p_ask uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  UPDATE wf.ws_jobs SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp() WHERE ask_id = p_ask AND state IN ('waiting', 'working');
  UPDATE wf.ws_asks SET state = 'cancelled', lease_until = NULL WHERE id = p_ask AND state IN ('asked', 'working');
END $$;

-- ---- the agent could not: the admins are told once ----
CREATE FUNCTION wf._gl_agent_stuck(p_ask uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_goal_parts;
BEGIN
  SELECT x.* INTO p FROM wf.ws_goal_parts x JOIN wf.ws_goals g ON g.id = x.goal_id
   WHERE x.ask_id = p_ask AND x.taken_back_at IS NULL AND x.mark IS NULL AND g.state = 'open';
  IF p.id IS NOT NULL THEN
    PERFORM wf._gl_tell_admins(p.company, 'goal_stuck', wf._ws_department_name(p.company, p.department) || ' is stuck on a goal. Open Goals.', NULL);
  END IF;
END $$;
CREATE FUNCTION wf.workspace_goal_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._gl_agent_stuck(NEW.ask_id);
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_goal_job AFTER UPDATE OF state ON wf.ws_jobs FOR EACH ROW
  WHEN (NEW.ask_id IS NOT NULL AND OLD.state IS DISTINCT FROM NEW.state
        AND ((NEW.state = 'failed' AND NEW.reason IS DISTINCT FROM 'cancelled') OR (NEW.state = 'done' AND NEW.reason = 'nothing_new')))
  EXECUTE FUNCTION wf.workspace_goal_job();
-- Sent back by Dash for the last time (after two tries the agent is not asked again).
CREATE FUNCTION wf.workspace_goal_returned() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._gl_agent_stuck(a.id) FROM wf.ws_asks a WHERE a.company = NEW.company AND a.goal_part IS NOT NULL AND a.returns >= 2 AND a.id::text || '/' || a.returns = NEW.ref;
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_goal_returned AFTER UPDATE OF state ON wf.ws_errands FOR EACH ROW
  WHEN (NEW.maker = 'ask' AND NEW.state = 'returned' AND OLD.state <> 'returned') EXECUTE FUNCTION wf.workspace_goal_returned();

-- ---- the admins ----
CREATE FUNCTION wf.ws_goal_create(p_token_hash text, p_words text, p_due date, p_split boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_words text; g wf.ws_goals;
BEGIN
  PERFORM wf._ws_admin(me);
  v_words := wf._ws_parcel_text(p_words, 2000);
  IF v_words IS NULL OR p_due < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date OR p_due > (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date + 3660 THEN
    RAISE EXCEPTION 'write the goal, and a day that has not passed' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_goals x WHERE x.company = me.company AND x.state <> 'closed') >= 50 THEN RAISE EXCEPTION 'fifty goals are open' USING ERRCODE = 'WF310'; END IF;
  INSERT INTO wf.ws_goals (company, words, due, created_by) VALUES (me.company, v_words, p_due, me.id) RETURNING * INTO g;
  PERFORM wf._gl_log(me, 'goal_made', NULL, g.id, NULL);
  IF p_split THEN PERFORM wf._gl_split(me, g); END IF;
  RETURN g.id;
END $$;

CREATE FUNCTION wf.ws_goal_split(p_token_hash text, p_goal uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); g wf.ws_goals;
BEGIN
  PERFORM wf._ws_admin(me);
  g := wf._gl_goal(me, p_goal);
  PERFORM wf._gl_split(me, g);
  PERFORM wf._ws_audit('workspace_goal_split_asked', me.company, jsonb_build_object('by', me.id, 'goal', g.id));
END $$;

CREATE FUNCTION wf.ws_goal_list(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'words', g.words, 'due', g.due, 'state', g.state, 'at', g.created_at,
      'total', c.total, 'done', c.done, 'stuck', c.stuck,
      'late', COALESCE(g.state <> 'closed' AND g.due < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AND (c.total = 0 OR c.done < c.total), false))
      ORDER BY (g.state = 'closed'), g.created_at DESC), '[]')
    FROM (SELECT * FROM wf.ws_goals x WHERE x.company = me.company ORDER BY (x.state = 'closed'), x.created_at DESC LIMIT 100) g
    CROSS JOIN LATERAL (
      SELECT count(*) AS total, count(*) FILTER (WHERE s->>'state' = 'done') AS done, count(*) FILTER (WHERE s->>'state' = 'stuck') AS stuck
        FROM (SELECT wf._gl_state(me, p) AS s FROM wf.ws_goal_parts p WHERE p.goal_id = g.id AND p.taken_back_at IS NULL) x) c);
END $$;

CREATE FUNCTION wf.ws_goal(p_token_hash text, p_goal uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); g wf.ws_goals; j wf.ws_jobs; v_parts jsonb;
BEGIN
  PERFORM wf._ws_admin(me);
  g := wf._gl_goal(me, p_goal);
  SELECT * INTO j FROM wf.ws_jobs x WHERE x.goal_id = g.id ORDER BY x.created_at DESC, x.id DESC LIMIT 1;
  SELECT COALESCE(jsonb_agg(wf._gl_state(me, p) ORDER BY d.position, p.added_at, p.id), '[]') INTO v_parts
    FROM wf.ws_goal_parts p JOIN wf.ws_departments d ON d.company = p.company AND d.slug = p.department WHERE p.goal_id = g.id;
  RETURN jsonb_build_object('id', g.id, 'words', g.words, 'due', g.due, 'state', g.state, 'at', g.created_at, 'by', wf._rs_person(g.company, g.created_by),
    'late', COALESCE(g.state <> 'closed' AND g.due < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
              AND (g.state = 'draft' OR EXISTS (SELECT 1 FROM wf.ws_goal_parts p WHERE p.goal_id = g.id AND p.taken_back_at IS NULL AND p.mark IS DISTINCT FROM 'done')), false),
    'parts', v_parts, 'proposal', g.proposal, 'standIn', COALESCE(g.stand_in, false), 'stopped', wf._stopped(g.company),
    'split', CASE WHEN j.id IS NULL THEN jsonb_build_object('state', 'none', 'why', NULL) ELSE jsonb_build_object('state', j.state,
      'why', CASE WHEN j.state = 'failed' THEN j.reason WHEN j.state = 'waiting' THEN CASE WHEN wf._stopped(g.company) THEN 'stopped' ELSE COALESCE(wf._wr_missing(g.company, j.kind), 'queued') END END) END,
    'noKey', NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = g.company));
END $$;

-- The yes: every part, or none.
CREATE FUNCTION wf.ws_goal_give(p_token_hash text, p_goal uuid, p_parts jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); g wf.ws_goals; v jsonb; p wf.ws_goal_parts; n integer := 0;
BEGIN
  PERFORM wf._ws_admin(me);
  g := wf._gl_goal(me, p_goal);
  IF g.state <> 'draft' THEN RAISE EXCEPTION 'this work was given out already' USING ERRCODE = 'WF158'; END IF;
  IF COALESCE(jsonb_typeof(p_parts), '') <> 'array' OR jsonb_array_length(p_parts) = 0 THEN RAISE EXCEPTION 'add at least one part' USING ERRCODE = 'WF153'; END IF;
  IF jsonb_array_length(p_parts) > 13 THEN RAISE EXCEPTION 'too many parts' USING ERRCODE = 'WF310'; END IF;
  PERFORM wf._stop_guard(me.company);
  PERFORM wf._gl_split_cancel(g.id);
  FOR v IN SELECT x FROM jsonb_array_elements(p_parts) x LOOP
    p := wf._gl_new_part(me, g.id, v->>'department', v->>'task');
    PERFORM wf._gl_send(me, g, p);
    PERFORM wf._gl_log(me, 'goal_given', p.department, g.id, p.id);
    n := n + 1;
  END LOOP;
  PERFORM wf._gl_fits(g.id);
  UPDATE wf.ws_goals SET state = 'open' WHERE id = g.id;
  RETURN n;
END $$;

CREATE FUNCTION wf.ws_goal_add(p_token_hash text, p_goal uuid, p_department text, p_task text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); g wf.ws_goals; p wf.ws_goal_parts;
BEGIN
  PERFORM wf._ws_admin(me);
  g := wf._gl_goal(me, p_goal);
  IF g.state <> 'open' THEN RAISE EXCEPTION 'the goal is not open' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._stop_guard(me.company);
  p := wf._gl_new_part(me, g.id, p_department, p_task);
  PERFORM wf._gl_fits(g.id);
  PERFORM wf._gl_send(me, g, p);
  PERFORM wf._gl_log(me, 'goal_part_added', p.department, g.id, p.id);
  RETURN p.id;
END $$;

-- A part of an open goal, for an admin.
CREATE FUNCTION wf._gl_admin_part(me wf.ws_users, p_part uuid) RETURNS wf.ws_goal_parts
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_goal_parts;
BEGIN
  PERFORM wf._ws_admin(me);
  p := wf._gl_part(me, p_part);
  IF (SELECT g.state FROM wf.ws_goals g WHERE g.id = p.goal_id) <> 'open' THEN RAISE EXCEPTION 'the goal is not open' USING ERRCODE = 'WF158'; END IF;
  RETURN p;
END $$;

CREATE FUNCTION wf.ws_goal_take_back(p_token_hash text, p_part uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_goal_parts := wf._gl_admin_part(me, p_part);
BEGIN
  IF p.taken_back_at IS NOT NULL OR p.mark IS NOT DISTINCT FROM 'done' THEN RAISE EXCEPTION 'that part is done or taken back already' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_goal_parts SET taken_back_at = clock_timestamp(), taken_back_by = me.id WHERE id = p.id;
  PERFORM wf._gl_cancel(p.ask_id);
  UPDATE wf.ws_notices n SET dismissed_at = clock_timestamp()
   WHERE n.company = me.company AND n.kind = 'goal_task' AND n.dismissed_at IS NULL AND n.body = wf._gl_task_words(me.company, p.department)
     AND NOT EXISTS (SELECT 1 FROM wf.ws_goal_parts x JOIN wf.ws_goals g ON g.id = x.goal_id
                      WHERE x.company = me.company AND x.department = p.department AND x.taken_back_at IS NULL AND g.state = 'open');
  PERFORM wf._gl_log(me, 'goal_taken_back', p.department, p.goal_id, p.id);
  RETURN p.goal_id;
END $$;

-- Again, after it failed, got stuck or was taken back. A request still waiting is dropped for the new one.
CREATE FUNCTION wf.ws_goal_send_again(p_token_hash text, p_part uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_goal_parts := wf._gl_admin_part(me, p_part); g wf.ws_goals; v_old uuid := p.ask_id;
BEGIN
  IF (wf._gl_state(me, p))->>'state' NOT IN ('stuck', 'taken_back') THEN RAISE EXCEPTION 'that part is not stuck' USING ERRCODE = 'WF158'; END IF;
  g := wf._gl_goal(me, p.goal_id);
  PERFORM wf._stop_guard(me.company);
  UPDATE wf.ws_goal_parts SET ask_id = NULL WHERE id = p.id;
  PERFORM wf._gl_cancel(v_old);
  PERFORM wf._gl_send(me, g, p);
  PERFORM wf._gl_fits(g.id);
  PERFORM wf._gl_log(me, 'goal_sent_again', p.department, g.id, p.id);
  RETURN g.id;
END $$;

-- Closed: the departments no longer see it. Work already given to an agent still finishes.
CREATE FUNCTION wf.ws_goal_close(p_token_hash text, p_goal uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); g wf.ws_goals;
BEGIN
  PERFORM wf._ws_admin(me);
  g := wf._gl_goal(me, p_goal);
  IF g.state = 'closed' THEN RAISE EXCEPTION 'it is closed already' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._gl_split_cancel(g.id);
  UPDATE wf.ws_goals SET state = 'closed' WHERE id = g.id;
  PERFORM wf._gl_log(me, 'goal_closed', NULL, g.id, NULL);
END $$;

CREATE FUNCTION wf.ws_goal_reopen(p_token_hash text, p_goal uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); g wf.ws_goals;
BEGIN
  PERFORM wf._ws_admin(me);
  g := wf._gl_goal(me, p_goal);
  IF g.state <> 'closed' THEN RAISE EXCEPTION 'it is not closed' USING ERRCODE = 'WF158'; END IF;
  IF (SELECT count(*) FROM wf.ws_goals x WHERE x.company = me.company AND x.state <> 'closed') >= 50 THEN RAISE EXCEPTION 'fifty goals are open' USING ERRCODE = 'WF310'; END IF;
  UPDATE wf.ws_goals SET state = CASE WHEN EXISTS (SELECT 1 FROM wf.ws_goal_parts p WHERE p.goal_id = g.id) THEN 'open' ELSE 'draft' END WHERE id = g.id;
  PERFORM wf._gl_log(me, 'goal_reopened', NULL, g.id, NULL);
END $$;

-- ---- the department's people: their own department's part, and nothing about the others ----
CREATE FUNCTION wf.ws_goal_department(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments; v jsonb;
BEGIN
  d := wf._ws_require_department(me, p_department);
  SELECT COALESCE(jsonb_agg(wf._gl_state(me, p) || jsonb_build_object('words', g.words, 'due', g.due,
           'late', COALESCE(g.due < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AND p.mark IS DISTINCT FROM 'done', false)) ORDER BY g.created_at DESC, p.added_at, p.id), '[]') INTO v
    FROM wf.ws_goal_parts p JOIN wf.ws_goals g ON g.id = p.goal_id AND g.state = 'open'
   WHERE p.company = me.company AND p.department = d.slug AND p.taken_back_at IS NULL;
  IF v <> '[]' THEN PERFORM wf._ws_note_admin_view(me, d.slug); END IF;
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE user_id = me.id AND kind = 'goal_task' AND dismissed_at IS NULL AND body = wf._gl_task_words(me.company, d.slug);
  RETURN v;
END $$;

-- Done, stuck, or neither again.
CREATE FUNCTION wf._gl_mark(me wf.ws_users, p_part uuid, p_mark text, p_note text) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_goal_parts; v_note text;
BEGIN
  p := wf._gl_part(me, p_part);
  IF (SELECT g.state FROM wf.ws_goals g WHERE g.id = p.goal_id) <> 'open' OR p.taken_back_at IS NOT NULL OR p.mark IS NOT DISTINCT FROM p_mark THEN
    RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158';
  END IF;
  v_note := wf._ws_parcel_text(p_note, 500);
  IF p_mark = 'stuck' AND v_note IS NULL THEN RAISE EXCEPTION 'say why' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_goal_parts SET mark = p_mark, mark_by = CASE WHEN p_mark IS NOT NULL THEN me.id END,
         mark_at = CASE WHEN p_mark IS NOT NULL THEN clock_timestamp() END, mark_note = v_note WHERE id = p.id;
  PERFORM wf._ws_note_admin_view(me, p.department);
  PERFORM wf._gl_log(me, CASE p_mark WHEN 'done' THEN 'goal_done' WHEN 'stuck' THEN 'goal_stuck' ELSE 'goal_undone' END, p.department, p.goal_id, p.id);
  IF p_mark = 'stuck' THEN
    PERFORM wf._gl_tell_admins(me.company, 'goal_stuck', wf._ws_department_name(me.company, p.department) || ' is stuck on a goal. Open Goals.', me.id);
  ELSIF p_mark = 'done' AND NOT EXISTS (SELECT 1 FROM wf.ws_goal_parts x WHERE x.goal_id = p.goal_id AND x.taken_back_at IS NULL AND x.mark IS DISTINCT FROM 'done') THEN
    PERFORM wf._gl_tell_admins(me.company, 'goal_done', 'Every department has finished a goal. Open Goals.', me.id);
  END IF;
  RETURN p.department;
END $$;
CREATE FUNCTION wf.ws_goal_done(p_token_hash text, p_part uuid, p_note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  RETURN wf._gl_mark(me, p_part, 'done', p_note);
END $$;
CREATE FUNCTION wf.ws_goal_stuck(p_token_hash text, p_part uuid, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  RETURN wf._gl_mark(me, p_part, 'stuck', p_reason);
END $$;
CREATE FUNCTION wf.ws_goal_undo(p_token_hash text, p_part uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  RETURN wf._gl_mark(me, p_part, NULL, NULL);
END $$;

-- ---- the runner ----
-- What the splitter reads: the goal, its day, and the names of the company's departments. No file.
CREATE FUNCTION wf.wr_goal(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'goal_split' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  PERFORM wf._stop_guard(j.company);
  RETURN (SELECT jsonb_build_object('words', g.words, 'due', g.due, 'departments',
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name) ORDER BY d.position), '[]') FROM wf.ws_departments d WHERE d.company = g.company AND d.slug <> 'outcome'))
    FROM wf.ws_goals g WHERE g.id = j.goal_id AND g.company = j.company);
END $$;
CREATE FUNCTION wf.wr_goal_split(p_job uuid, p_fence bigint, p_split jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'goal_split' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  PERFORM wf._stop_guard(j.company);
  IF COALESCE(jsonb_typeof(p_split->'parts'), '') <> 'array' OR jsonb_array_length(p_split->'parts') > 13 OR COALESCE(length(p_split->>'left'), 0) > 500
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_split->'parts') x WHERE COALESCE(length(x->>'task'), 0) NOT BETWEEN 1 AND 500
                  OR NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = j.company AND d.slug = x->>'department' AND d.slug <> 'outcome')) THEN
    RAISE EXCEPTION 'the finished work is not well formed' USING ERRCODE = 'WF256';
  END IF;
  UPDATE wf.ws_goals SET proposal = jsonb_build_object('parts', p_split->'parts', 'left', p_split->>'left'), stand_in = j.stand_in WHERE id = j.goal_id AND state = 'draft';
  UPDATE wf.ws_jobs SET state = 'done', lease_until = NULL, finished_at = clock_timestamp() WHERE id = j.id;
  PERFORM wf._ws_audit('workspace_job_done', j.company, jsonb_build_object('job', j.id));
END $$;

REVOKE ALL ON FUNCTION wf._gl_goal(wf.ws_users, uuid), wf._gl_part(wf.ws_users, uuid), wf._gl_log(wf.ws_users, text, text, uuid, uuid), wf._gl_state(wf.ws_users, wf.ws_goal_parts),
  wf._gl_tell_admins(text, text, text, uuid), wf._gl_task_words(text, text), wf._gl_split_cancel(uuid), wf._gl_split(wf.ws_users, wf.ws_goals), wf._gl_new_part(wf.ws_users, uuid, text, text),
  wf._gl_fits(uuid), wf._gl_send(wf.ws_users, wf.ws_goals, wf.ws_goal_parts), wf._gl_cancel(uuid), wf._gl_agent_stuck(uuid), wf.workspace_goal_job(), wf.workspace_goal_returned(),
  wf._gl_admin_part(wf.ws_users, uuid), wf._gl_mark(wf.ws_users, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION wf.ws_goal_create(text, text, date, boolean), wf.ws_goal_split(text, uuid), wf.ws_goal_list(text), wf.ws_goal(text, uuid), wf.ws_goal_give(text, uuid, jsonb),
  wf.ws_goal_add(text, uuid, text, text), wf.ws_goal_take_back(text, uuid), wf.ws_goal_send_again(text, uuid), wf.ws_goal_close(text, uuid), wf.ws_goal_reopen(text, uuid),
  wf.ws_goal_department(text, text), wf.ws_goal_done(text, uuid, text), wf.ws_goal_stuck(text, uuid, text), wf.ws_goal_undo(text, uuid), wf.wr_goal(uuid, bigint), wf.wr_goal_split(uuid, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_goal_create(text, text, date, boolean), wf.ws_goal_split(text, uuid), wf.ws_goal_list(text), wf.ws_goal(text, uuid), wf.ws_goal_give(text, uuid, jsonb),
  wf.ws_goal_add(text, uuid, text, text), wf.ws_goal_take_back(text, uuid), wf.ws_goal_send_again(text, uuid), wf.ws_goal_close(text, uuid), wf.ws_goal_reopen(text, uuid),
  wf.ws_goal_department(text, text), wf.ws_goal_done(text, uuid, text), wf.ws_goal_stuck(text, uuid, text), wf.ws_goal_undo(text, uuid) TO wf_member;
GRANT EXECUTE ON FUNCTION wf.wr_goal(uuid, bigint), wf.wr_goal_split(uuid, bigint, jsonb) TO wf_runner;
