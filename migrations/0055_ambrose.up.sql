-- 0055: Ambrose, and going deeper into an answer (ADR-0068).
--   * ws_ask_advisor: one question box for the whole company, for its admins.
--   * A question about a result is answered by the agent that made it, with that answer in hand.
--   * A company admin's request may use every file, so its words are for admins too, like its answer.
--   * Regular work is the department's: its files, and its people see the result.
ALTER TABLE wf.ws_asks ADD COLUMN advisor boolean NOT NULL DEFAULT false;
ALTER TABLE wf.ws_asks ADD COLUMN admins_only boolean NOT NULL DEFAULT false;
UPDATE wf.ws_asks a SET admins_only = true FROM wf.ws_jobs j, wf.ws_users u WHERE j.ask_id = a.id AND j.kind = 'role' AND a.schedule_id IS NULL AND u.id = a.asked_by AND u.is_admin;

CREATE FUNCTION wf.ws_ask_advisor(p_token_hash text, p_question text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_id uuid;
BEGIN
  -- Only an admin may read every file, so only an admin has an adviser on all of them.
  PERFORM wf._ws_admin(me);
  -- A request belongs to a department; what is about the whole company is kept with Reports.
  v_id := wf._rs_ask(me, 'reports', p_question, NULL);
  UPDATE wf.ws_asks SET advisor = true, admins_only = true WHERE id = v_id;
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (me.company, 'role', v_id) ON CONFLICT (ask_id) DO UPDATE SET kind = 'role';
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION wf.ws_ask_advisor(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_ask_advisor(text, text) TO wf_member;

-- 0053's functions.
CREATE OR REPLACE FUNCTION wf.ws_ask_role(p_token_hash text, p_department text, p_question text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_id uuid;
BEGIN
  v_id := wf._rs_ask(me, p_department, p_question, NULL);
  -- Same transaction: no runner can have seen the job another trigger made for the older kinds.
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (me.company, 'role', v_id) ON CONFLICT (ask_id) DO UPDATE SET kind = 'role';
  UPDATE wf.ws_asks SET admins_only = me.is_admin WHERE id = v_id;
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION wf._wr_scope(p_ask uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN u.is_admin AND u.status = 'active' AND a.schedule_id IS NULL THEN '*' ELSE a.department END FROM wf.ws_asks a JOIN wf.ws_users u ON u.id = a.asked_by AND u.company = a.company WHERE a.id = p_ask
$$;

-- What a question is about: the answer it was asked under, as people last saw it, and what had been asked.
CREATE FUNCTION wf._wr_about(a wf.ws_asks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('title', r.title, 'asked', o.question, 'text', left(COALESCE(r.edited->>'answer', r.answer) || COALESCE((
           SELECT string_agg(E'\n\n## ' || (s->>'heading') || E'\n' || (s->>'text'), '' ORDER BY n) FROM jsonb_array_elements(r.sections) WITH ORDINALITY AS x(s, n)), ''), 20000))
    FROM wf.ws_results r JOIN wf.ws_errands e ON e.id = r.errand_id
    LEFT JOIN wf.ws_asks o ON e.maker = 'ask' AND o.company = e.company AND e.ref = o.id::text || '/' || o.returns
   WHERE r.id = (a).about_result AND r.company = (a).company AND r.removed_at IS NULL
$$;
REVOKE ALL ON FUNCTION wf._wr_about(wf.ws_asks) FROM PUBLIC;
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
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'department', a.department, 'advisor', COALESCE(a.advisor, false), 'about', wf._wr_about(a), 'scope', CASE WHEN j.kind = 'role' THEN wf._wr_scope(j.ask_id) END, 'standIn', j.stand_in,
    'question', a.question, 'practice', COALESCE(a.practice, false), 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;

-- 0047's functions.
CREATE OR REPLACE FUNCTION wf.ws_result_ask(p_token_hash text, p_result uuid, p_question text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results; v_id uuid;
BEGIN
  r := wf._rs_mine(me, p_result);
  v_id := wf._rs_ask(me, r.department, p_question, r.id);
  PERFORM wf._rs_log(me, r, 'asked', wf._ws_parcel_text(p_question, 2000), NULL, NULL, NULL);
  -- The agent that made it answers. Asked by an admin, it may use every file, and is for admins.
  UPDATE wf.ws_asks SET admins_only = me.is_admin, advisor = me.is_admin AND COALESCE((SELECT o.advisor FROM wf.ws_errands e JOIN wf.ws_asks o ON e.maker = 'ask' AND o.company = e.company AND e.ref = o.id::text || '/' || o.returns WHERE e.id = r.errand_id), false) WHERE id = v_id;
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (me.company, 'role', v_id) ON CONFLICT (ask_id) DO UPDATE SET kind = 'role';
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION wf.ws_outcome(p_token_hash text, p_department text, p_kind text, p_query text, p_from date, p_to date, p_before uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_q text := lower(btrim(COALESCE(p_query, '')));
BEGIN
  IF p_department IS NOT NULL THEN
    PERFORM wf._ws_require_department(me, p_department);
    PERFORM wf._ws_note_admin_view(me, p_department);
  END IF;
  IF length(v_q) > 200 THEN RAISE EXCEPTION 'a search is 200 characters at most' USING ERRCODE = 'WF153'; END IF;
  RETURN (
    WITH mine AS (
      SELECT r AS r, r.arrived_at, r.id FROM wf.ws_results r
       WHERE r.company = me.company AND r.removed_at IS NULL AND wf._rs_may(me, r.department, r.admins_only)),
    page AS (
      SELECT m.* FROM mine m
       WHERE (p_department IS NULL OR (m.r).department = p_department) AND (p_kind IS NULL OR (m.r).kind = p_kind)
         -- A long number is masked before it is searched, so a search cannot confirm a masked one.
         AND (v_q = '' OR position(v_q IN lower(regexp_replace((m.r).title || ' ' || COALESCE((m.r).edited->>'answer', (m.r).answer), '\d( ?\d){5,}', 'X', 'g'))) > 0)
         AND (p_from IS NULL OR m.arrived_at >= p_from) AND (p_to IS NULL OR m.arrived_at < p_to + 1)
         AND (p_before IS NULL OR (m.arrived_at, m.id) < (SELECT b.arrived_at, b.id FROM mine b WHERE b.id = p_before))
       ORDER BY m.arrived_at DESC, m.id DESC LIMIT 51)
    SELECT jsonb_build_object(
      'results', (SELECT COALESCE(jsonb_agg(wf._rs_row(x.r) ORDER BY x.arrived_at DESC, x.id DESC), '[]') FROM (SELECT * FROM page ORDER BY arrived_at DESC, id DESC LIMIT 50) x),
      'more', (SELECT count(*) > 50 FROM page),
      -- Shelves: only departments I may open, counted over what I may see.
      'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name,
                          'count', (SELECT count(*) FROM mine m WHERE (m.r).department = d.slug),
                          'new', (SELECT count(*) FROM mine m WHERE (m.r).department = d.slug AND (m.r).status = 'new')) ORDER BY d.position), '[]')
                        FROM wf.ws_departments d WHERE d.company = me.company AND d.slug <> 'outcome' AND wf._ws_in_department(me, d.slug)),
      'asks', (SELECT COALESCE(jsonb_agg(wf._rs_line(x) ORDER BY x.created_at DESC), '[]') FROM (
                 SELECT a.* FROM wf.ws_asks a WHERE a.company = me.company AND wf._ws_in_department(me, a.department)
                    AND (NOT a.admins_only OR me.is_admin OR a.asked_by = me.id)
                    AND (p_department IS NULL OR a.department = p_department)
                    AND (a.about_result IS NULL OR EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = a.about_result AND wf._rs_may(me, r.department, r.admins_only)))
                  ORDER BY a.created_at DESC LIMIT 20) x),
      'testCompany', (SELECT c.own_test FROM wf.ws_companies c WHERE c.project_id = me.company)));
END $$;

-- 0051's function: a job's words are hidden with the request they belong to.
CREATE OR REPLACE FUNCTION wf._am_job(me wf.ws_users, p_company text, p_job uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs; v_hidden boolean; v_results jsonb;
BEGIN
  SELECT * INTO j FROM wf.ws_jobs x WHERE x.id = p_job AND x.company = p_company;
  SELECT COALESCE(bool_or(r.admins_only) AND NOT (me).is_admin, false),
         COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'agent', r.agent, 'level', r.level) ORDER BY r.arrived_at, r.id)
                    FILTER (WHERE wf._rs_may(me, r.department, r.admins_only)), '[]')
    INTO v_hidden, v_results
    FROM wf.ws_job_made m JOIN wf.ws_errands e ON e.company = m.company AND e.maker = m.maker AND e.ref = m.ref
    JOIN wf.ws_results r ON r.errand_id = e.id AND r.removed_at IS NULL
   WHERE m.job_id = j.id;
  v_hidden := v_hidden OR (NOT (me).is_admin AND EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.id = j.ask_id AND a.admins_only AND a.asked_by <> (me).id));
  RETURN jsonb_build_object('state', j.state, 'hidden', v_hidden, 'results', CASE WHEN v_hidden THEN '[]'::jsonb ELSE v_results END,
    'question', CASE WHEN NOT v_hidden THEN (SELECT a.question FROM wf.ws_asks a WHERE a.id = j.ask_id AND a.company = p_company) END,
    'regular', EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.id = j.ask_id AND a.schedule_id IS NOT NULL));
END $$;
