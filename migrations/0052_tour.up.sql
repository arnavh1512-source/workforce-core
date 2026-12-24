-- 0052: the Guide's tour, "Getting started" and practice tasks (ADR-0061).
--   * ws_tour keeps where each person is in the tour. People who were already here are not shown it.
--   * A practice task is an ordinary request of a department, marked practice. The runner takes
--     it without a key or chosen files, always with the stand-in, and the result is marked too.
--     It teaches nobody, tells nobody, and one call removes it.
--   * New error codes:
--       WF290  that department has no practice task
--       WF291  the practice task is already there
--       WF292  there is no practice to remove
--       WF293  that is not a place in the tour
--       WF294  practice is not saved, sent or asked about
-- Rollback: the matching down file. It removes the tour places and every practice task.

CREATE TABLE wf.ws_tour (
  user_id              uuid PRIMARY KEY,
  company              text NOT NULL,
  state                text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'skipped', 'done')),
  step                 text NOT NULL DEFAULT 'home' CHECK (step IN ('home', 'departments', 'ask', 'outcome', 'people', 'money', 'stop')),
  checklist_dismissed  boolean NOT NULL DEFAULT false,
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company) ON DELETE CASCADE
);
INSERT INTO wf.ws_tour (user_id, company, state) SELECT u.id, u.company, 'done' FROM wf.ws_users u WHERE u.status <> 'invited';

ALTER TABLE wf.ws_asks ADD COLUMN practice boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX ws_asks_one_practice ON wf.ws_asks (company, department) WHERE practice;

CREATE FUNCTION wf._tr_practice_ask(p_ask uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.id = p_ask AND a.practice)
$$;
-- Whether a finished piece of work came from a practice task. A removed one keeps no ask: its result is gone too.
CREATE FUNCTION wf._tr_practice(p_errand uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_errands e JOIN wf.ws_asks a ON a.company = e.company AND e.ref = a.id::text || '/' || a.returns
                  WHERE e.id = p_errand AND e.maker = 'ask' AND a.practice)
$$;

-- ---- the tour and the list of first things ----
CREATE FUNCTION wf.ws_tour(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); t wf.ws_tour;
BEGIN
  SELECT * INTO t FROM wf.ws_tour x WHERE x.user_id = me.id;
  RETURN jsonb_build_object('state', COALESCE(t.state, 'active'), 'step', COALESCE(t.step, 'home'), 'dismissed', COALESCE(t.checklist_dismissed, false),
    -- Only a company admin has a list: it is about the whole company.
    'checklist', CASE WHEN me.is_admin THEN jsonb_build_object(
      'people', EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = me.company AND u.id <> me.id AND u.status <> 'disabled'),
      'key', EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = me.company),
      'files', EXISTS (SELECT 1 FROM wf.ws_runner_setups s WHERE s.company = me.company AND (cardinality(s.file_ids) > 0 OR s.info <> '')),
      'task', EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.company = me.company),
      'decision', EXISTS (SELECT 1 FROM wf.ws_result_changes c WHERE c.company = me.company AND c.action IN ('accepted', 'changed', 'not_right'))) END,
    -- Only departments I may open.
    'practice', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', a.department, 'mine', a.asked_by = me.id OR me.is_admin) ORDER BY a.department), '[]')
                   FROM wf.ws_asks a WHERE a.company = me.company AND a.practice AND wf._ws_in_department(me, a.department)));
END $$;

CREATE FUNCTION wf.ws_tour_set(p_token_hash text, p_state text, p_step text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  IF COALESCE(p_state IN ('active', 'skipped', 'done'), false) IS NOT TRUE
     OR COALESCE(p_step IN ('home', 'departments', 'ask', 'outcome', 'people', 'money', 'stop'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'that is not a place in the tour' USING ERRCODE = 'WF293';
  END IF;
  INSERT INTO wf.ws_tour (user_id, company, state, step) VALUES (me.id, me.company, p_state, p_step)
  ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state, step = EXCLUDED.step;
END $$;

CREATE FUNCTION wf.ws_checklist_dismiss(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  INSERT INTO wf.ws_tour (user_id, company, checklist_dismissed) VALUES (me.id, me.company, true)
  ON CONFLICT (user_id) DO UPDATE SET checklist_dismissed = true;
END $$;

-- ---- practice ----
CREATE FUNCTION wf.ws_practice_start(p_token_hash text, p_department text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_id uuid;
BEGIN
  d := wf._ws_require_department(me, p_department);
  IF d.slug NOT IN ('finance', 'sales', 'reports', 'front_desk') THEN RAISE EXCEPTION 'that department has no practice task' USING ERRCODE = 'WF290'; END IF;
  IF EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.company = me.company AND a.department = d.slug AND a.practice) THEN
    RAISE EXCEPTION 'the practice task is already there' USING ERRCODE = 'WF291';
  END IF;
  v_id := wf._rs_ask(me, d.slug, 'Practice task on a made-up file', NULL);
  UPDATE wf.ws_asks SET practice = true WHERE id = v_id;
  RETURN v_id;
END $$;

-- The practice of one department: the request, its job, and whatever arrived. Real work is never touched.
CREATE FUNCTION wf._tr_remove(p_ask uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; n integer;
BEGIN
  -- The job first, as wr_finish takes them: a job under way finds its row gone and stores nothing.
  PERFORM 1 FROM wf.ws_jobs j WHERE j.ask_id = p_ask FOR UPDATE;
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = p_ask AND x.practice FOR UPDATE;
  IF a.id IS NULL THEN RETURN; END IF;
  FOR n IN 0..a.returns LOOP
    PERFORM wf._rs_wipe(a.company, 'ask', a.id::text || '/' || n);
  END LOOP;
  DELETE FROM wf.ws_job_made m USING wf.ws_jobs j WHERE j.ask_id = a.id AND m.job_id = j.id;
  DELETE FROM wf.ws_jobs WHERE ask_id = a.id;
  DELETE FROM wf.ws_asks WHERE id = a.id;
END $$;
CREATE FUNCTION wf.ws_practice_remove(p_token_hash text, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; a wf.ws_asks;
BEGIN
  d := wf._ws_require_department(me, p_department);
  SELECT * INTO a FROM wf.ws_asks x WHERE x.company = me.company AND x.department = d.slug AND x.practice;
  IF a.id IS NULL THEN RAISE EXCEPTION 'there is no practice to remove' USING ERRCODE = 'WF292'; END IF;
  IF a.asked_by <> me.id AND NOT me.is_admin THEN RAISE EXCEPTION 'only who started it, or an admin, can remove it' USING ERRCODE = 'WF152'; END IF;
  PERFORM wf._tr_remove(a.id);
  PERFORM wf._ws_audit('workspace_practice_removed', me.company, jsonb_build_object('by', me.id, 'department', d.slug));
END $$;

-- A practice result is for trying the buttons: no copy of it goes into files, to another department or back as a question.
CREATE FUNCTION wf.workspace_practice_kept() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = NEW.result_id AND wf._tr_practice(r.errand_id)) THEN
    RAISE EXCEPTION 'practice is not saved, sent or asked about' USING ERRCODE = 'WF294';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_practice_kept BEFORE INSERT ON wf.ws_result_changes FOR EACH ROW
  WHEN (NEW.action IN ('asked', 'saved', 'sent')) EXECUTE FUNCTION wf.workspace_practice_kept();

-- ---- what already ran, now knowing practice ----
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
  SELECT g.* INTO j FROM wf.ws_jobs g
   WHERE (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp()))
     AND NOT wf._stopped(g.company) AND NOT wf._wr_paused(g.company, g.kind)
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = g.company AND c.disabled_at IS NULL)
     AND (g.ask_id IS NULL OR EXISTS (SELECT 1 FROM wf.ws_asks x WHERE x.id = g.ask_id AND x.state IN ('asked', 'working')))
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
         started_at = clock_timestamp(), lease_until = clock_timestamp() + make_interval(secs => v_secs), objective = NULL
   WHERE id = j.id RETURNING * INTO j;
  IF j.ask_id IS NOT NULL THEN
    UPDATE wf.ws_asks SET state = 'working', lease_until = j.lease_until WHERE id = j.ask_id RETURNING * INTO a;
    s := wf._wr_setup(j.company, j.kind);
  END IF;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'standIn', j.stand_in,
    'question', a.question, 'practice', COALESCE(a.practice, false), 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;

CREATE OR REPLACE FUNCTION wf._rs_row(r wf.ws_results) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (r).id, 'department', (r).department, 'departmentName', wf._ws_department_name((r).company, (r).department),
    'kind', (r).kind, 'title', (r).title, 'answer', COALESCE((r).edited->>'answer', (r).answer), 'agent', (r).agent, 'level', (r).level,
    'madeAt', (r).made_at, 'arrivedAt', (r).arrived_at, 'status', (r).status, 'adminsOnly', (r).admins_only, 'changed', (r).edited IS NOT NULL,
    'standIn', wf._wr_stand_in((r).errand_id), 'practice', wf._tr_practice((r).errand_id))
$$;

CREATE OR REPLACE FUNCTION wf._rs_line(a wf.ws_asks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (a).id, 'department', (a).department, 'departmentName', wf._ws_department_name((a).company, (a).department),
    'question', (a).question, 'by', wf._rs_person((a).company, (a).asked_by), 'at', (a).created_at, 'regular', (a).schedule_id IS NOT NULL, 'practice', (a).practice,
    'state', CASE WHEN j.state = 'failed' THEN 'failed' WHEN j.reason = 'nothing_new' THEN 'nothing_new'
                  WHEN (a).state <> 'done' THEN (a).state
                  WHEN e.state = 'delivered' THEN 'arrived' WHEN e.state = 'returned' THEN 'sent_back' WHEN e.state = 'withdrawn' THEN 'cancelled' ELSE 'being_carried' END,
    'why', CASE WHEN j.state = 'failed' THEN j.reason
                WHEN j.id IS NULL AND (a).about_result IS NOT NULL AND (a).state = 'asked' THEN 'no_answerer'
                WHEN j.state = 'waiting' AND (a).state = 'asked' THEN CASE WHEN wf._stopped((a).company) THEN 'stopped' WHEN (a).practice THEN 'queued' ELSE COALESCE(wf._wr_missing((a).company, j.kind), 'queued') END END,
    'result', (SELECT r.id FROM wf.ws_results r WHERE r.errand_id = e.id AND r.removed_at IS NULL))
    FROM (SELECT 1) one
    LEFT JOIN wf.ws_jobs j ON j.ask_id = (a).id
    LEFT JOIN LATERAL (
      SELECT x.* FROM wf.ws_errands x WHERE x.company = (a).company AND (
             (x.maker = 'ask' AND x.ref = (a).id::text || '/' || (a).returns)
          OR (x.maker <> 'ask' AND EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id AND m.company = x.company AND m.maker = x.maker AND m.ref = x.ref)))
       ORDER BY (x.state = 'delivered') DESC, x.created_at DESC LIMIT 1) e ON true
$$;

CREATE OR REPLACE FUNCTION wf.wc_deliver(p_errand uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands; p jsonb; v_missing text[]; v_result uuid; v_receipt bigint; v_restricted boolean; v_asker uuid;
BEGIN
  e := wf._rs_claimed(p_errand, p_fence);
  IF e.state = 'delivered' THEN
    RETURN (SELECT jsonb_build_object('state', 'delivered', 'result', r.result_id, 'receipt', r.id) FROM wf.ws_receipts r WHERE r.errand_id = e.id);
  END IF;
  IF e.state <> 'carrying' THEN RETURN jsonb_build_object('state', e.state); END IF;
  PERFORM wf._stop_guard(e.company);
  p := wf._rs_payload(e);
  IF p IS NULL THEN
    UPDATE wf.ws_errands SET state = 'withdrawn', lease_until = NULL, finished_at = clock_timestamp() WHERE id = e.id;
    RETURN jsonb_build_object('state', 'withdrawn');
  END IF;
  v_missing := wf._rs_missing(p);
  IF cardinality(v_missing) > 0 THEN RAISE EXCEPTION 'the work is not complete' USING ERRCODE = 'WF251'; END IF;
  v_restricted := COALESCE((p->>'restricted')::boolean, true);
  INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, tbl, agent, level, made_at)
  VALUES (e.company, e.department, e.id, v_restricted, p->>'kind', p->>'title', p->>'answer', p->>'saving', p->>'nextStep', p->'sources', p->'sections',
          NULLIF(p->'table', 'null'::jsonb), p->>'agent', p->>'level', (p->>'madeAt')::timestamptz)
  RETURNING id INTO v_result;
  INSERT INTO wf.ws_receipts (company, errand_id, result_id, carrier) VALUES (e.company, e.id, v_result, COALESCE(e.worker, 'dash')) RETURNING id INTO v_receipt;
  UPDATE wf.ws_errands SET state = 'delivered', lease_until = NULL, finished_at = clock_timestamp() WHERE id = e.id;
  IF e.maker = 'ask' THEN SELECT a.asked_by INTO v_asker FROM wf.ws_asks a WHERE a.id::text || '/' || a.returns = e.ref; END IF;
  -- Practice is nobody else's news (ADR-0061).
  IF NOT wf._tr_practice(e.id) THEN
    PERFORM wf._rs_tell(e.company, e.department, v_restricted, 'result_new',
      'A new result from ' || wf._ws_department_name(e.company, e.department) || ' is in Outcome.', v_asker);
  END IF;
  PERFORM wf._ws_audit('workspace_result_delivered', e.company, jsonb_build_object('errand', e.id, 'result', v_result, 'receipt', v_receipt));
  RETURN jsonb_build_object('state', 'delivered', 'result', v_result, 'receipt', v_receipt);
END $$;

CREATE OR REPLACE FUNCTION wf._rs_lesson(r wf.ws_results, p_change bigint, p_kind text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  -- What someone presses on a practice result teaches nobody anything.
  IF wf._tr_practice(r.errand_id) THEN RETURN; END IF;
  INSERT INTO wf.ws_result_lessons (change_id, company, department, maker, kind)
  SELECT p_change, r.company, r.department, e.maker, p_kind FROM wf.ws_errands e WHERE e.id = r.errand_id;
  PERFORM wf._rs_tell(r.company, r.department, r.admins_only, 'result_lesson',
    'A result of ' || wf._ws_department_name(r.company, r.department) || CASE p_kind WHEN 'changed' THEN ' was changed by a person.' ELSE ' was marked not right.' END
    || ' It went back to the maker and the Trainer.', NULL);
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_tr_|workspace_practice_|ws_tour|ws_checklist_|ws_practice_)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
