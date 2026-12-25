-- 0064: Ambrose's regular report (ADR-0076). Nothing runs by itself: an admin switches it on.
-- A schedule marked "advisor" is asked as ws_ask_advisor asks: all of the company's files, for admins only.
-- It belongs to the admin who set it, and ends when that person stops being an admin or loses access.
-- No new error code. Rollback: the matching down file.

ALTER TABLE wf.ws_schedules ADD COLUMN advisor boolean NOT NULL DEFAULT false;
-- Kept with Reports, as Ambrose's other answers are: it counts among that department's ten.
ALTER TABLE wf.ws_schedules ADD CONSTRAINT ws_schedules_advisor CHECK (NOT advisor OR department = 'reports');

-- The job of a regular report of Ambrose's: nobody but an admin is to see that there is one.
CREATE FUNCTION wf._ar_job(p_job uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_jobs j JOIN wf.ws_asks a ON a.id = j.ask_id WHERE j.id = p_job AND a.advisor AND a.schedule_id IS NOT NULL)
$$;

CREATE FUNCTION wf.ws_schedule_set_advisor(p_token_hash text, p_question text, p_every text, p_day integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_q text; v_id uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  v_q := wf._ws_parcel_text(p_question, 2000);
  IF v_q IS NULL OR COALESCE(p_every IN ('day', 'week', 'month'), false) IS NOT TRUE
     OR COALESCE(p_day BETWEEN 1 AND CASE p_every WHEN 'day' THEN 1 WHEN 'week' THEN 7 ELSE 28 END, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'say what, how often and on which day' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_schedules s WHERE s.company = me.company AND s.department = 'reports' AND s.ended_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'ten regular requests are set for that department already' USING ERRCODE = 'WF254';
  END IF;
  INSERT INTO wf.ws_schedules (company, department, question, every, day, made_by, advisor) VALUES (me.company, 'reports', v_q, p_every, p_day, me.id, true) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_schedule_set', me.company, jsonb_build_object('by', me.id, 'schedule', v_id));
  RETURN v_id;
END $$;

-- The day the next one is asked (Indian time), by the same rules as wc_schedules.
CREATE FUNCTION wf._ar_next(s wf.ws_schedules) RETURNS date
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE today date := (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date; v_due date; v_period text;
BEGIN
  IF s.every = 'day' THEN v_due := today; v_period := to_char(today, 'YYYY-MM-DD');
  ELSIF s.every = 'week' THEN v_due := date_trunc('week', today)::date + (s.day - 1); v_period := to_char(today, 'IYYY-"W"IW');
  ELSE v_due := date_trunc('month', today)::date + (s.day - 1); v_period := to_char(today, 'YYYY-MM');
  END IF;
  IF v_due >= (s.created_at AT TIME ZONE 'Asia/Kolkata')::date AND NOT EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.schedule_id = s.id AND a.period = v_period) THEN
    RETURN greatest(v_due, today);
  END IF;
  RETURN (v_due + CASE s.every WHEN 'day' THEN interval '1 day' WHEN 'week' THEN interval '7 days' ELSE interval '1 month' END)::date;
END $$;

-- The company's regular reports from Ambrose, and what one has cost (as ws_money_estimate counts it).
CREATE FUNCTION wf.ws_advisor_schedules(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN jsonb_build_object(
    'schedules', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'question', s.question, 'every', s.every, 'day', s.day,
          'by', wf._rs_person(s.company, s.made_by), 'next', to_char(wf._ar_next(s), 'YYYY-MM-DD'),
          'last', (SELECT wf._rs_line(a) FROM wf.ws_asks a WHERE a.schedule_id = s.id ORDER BY a.created_at DESC LIMIT 1)) ORDER BY s.created_at), '[]')
        FROM wf.ws_schedules s WHERE s.company = me.company AND s.advisor AND s.ended_at IS NULL)) || (
    SELECT jsonb_build_object('jobs', count(*), 'averageMicro', CASE WHEN count(*) >= 5 THEN round(avg(g.micro))::bigint END)
      FROM (SELECT sum(x.cost_micro) AS micro FROM wf.ws_ai_spend x JOIN wf.ws_jobs j ON j.id = x.job_id JOIN wf.ws_asks a ON a.id = j.ask_id
             WHERE x.company = me.company AND a.advisor AND a.about_result IS NULL AND j.state = 'done'
             GROUP BY j.id, j.finished_at HAVING NOT bool_or(x.test) AND sum(x.cost_micro) > 0
             ORDER BY j.finished_at DESC LIMIT 20) g);
END $$;

REVOKE ALL ON FUNCTION wf._ar_job(uuid), wf._ar_next(wf.ws_schedules), wf.ws_schedule_set_advisor(text, text, text, integer), wf.ws_advisor_schedules(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_schedule_set_advisor(text, text, text, integer), wf.ws_advisor_schedules(text) TO wf_member;

-- 0047's function.
CREATE OR REPLACE FUNCTION wf.ws_schedules(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'department', s.department, 'departmentName', wf._ws_department_name(s.company, s.department),
            'question', s.question, 'every', s.every, 'day', s.day) ORDER BY s.created_at), '[]')
            FROM wf.ws_schedules s WHERE s.company = me.company AND s.ended_at IS NULL AND NOT s.advisor AND wf._ws_in_department(me, s.department));
END $$;

-- 0056's function.
CREATE OR REPLACE FUNCTION wf.wc_schedules(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_schedules; today date := (COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata')::date; v_period text; v_due date; n integer := 0; c integer;
BEGIN
  PERFORM wf._stop_lock();
  FOR s IN SELECT x.* FROM wf.ws_schedules x JOIN wf.ws_companies co ON co.project_id = x.company
           WHERE x.ended_at IS NULL AND co.disabled_at IS NULL AND NOT wf._stopped(x.company) ORDER BY x.id FOR UPDATE OF x SKIP LOCKED LOOP
    IF s.every = 'day' THEN
      -- In the morning, not at midnight.
      CONTINUE WHEN extract(hour FROM COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata') < 6;
      v_due := today; v_period := to_char(today, 'YYYY-MM-DD');
    ELSIF s.every = 'week' THEN
      v_due := date_trunc('week', today)::date + (s.day - 1); v_period := to_char(today, 'IYYY-"W"IW');
    ELSE
      v_due := date_trunc('month', today)::date + (s.day - 1); v_period := to_char(today, 'YYYY-MM');
    END IF;
    -- Not before its day, and not for a day that had passed when the schedule was made.
    CONTINUE WHEN today < v_due OR v_due < (s.created_at AT TIME ZONE 'Asia/Kolkata')::date;
    -- Ambrose's report is its admin's own: without that admin there is none.
    CONTINUE WHEN s.advisor AND NOT EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = s.made_by AND u.company = s.company AND u.status = 'active' AND u.is_admin);
    INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period, advisor, admins_only)
    VALUES (s.company, s.department, s.made_by, s.question, s.id, v_period, s.advisor, s.advisor) ON CONFLICT (schedule_id, period) DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT;
    n := n + c;
  END LOOP;
  RETURN n;
END $$;

-- 0061's function.
CREATE OR REPLACE FUNCTION wf._wr_scope(p_ask uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN u.is_admin AND u.status = 'active' AND (a.schedule_id IS NULL OR a.advisor) AND a.goal_part IS NULL THEN '*' ELSE a.department END FROM wf.ws_asks a JOIN wf.ws_users u ON u.id = a.asked_by AND u.company = a.company WHERE a.id = p_ask
$$;

-- 0061's function.
CREATE OR REPLACE FUNCTION wf._ws_rights_lost() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_gone boolean := NEW.status <> 'active';
BEGIN
  -- Regular work and the work of a goal are the department's, not one person's: they go on.
  -- Who only stops being an admin keeps their request: it reads their department's files, and what an admin asked stays for admins.
  UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = NEW.company AND asked_by = NEW.id AND state = 'asked' AND schedule_id IS NULL AND goal_part IS NULL AND v_gone;
  -- Ambrose's report belongs to the admin who set it: it ends, what waits is cancelled, and the other admins are told once.
  UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE company = NEW.company AND made_by = NEW.id AND advisor AND ended_at IS NULL;
  IF FOUND THEN
    PERFORM wf._ws_parcel_notice(u.id, 'report_ended', 'A regular report from Ambrose has stopped: the admin who set it cannot have it any more. Set it again if you want it.')
       FROM wf.ws_users u WHERE u.company = NEW.company AND u.is_admin AND u.status = 'active' AND u.id <> NEW.id;
    PERFORM wf._ws_audit('workspace_report_ended', NEW.company, jsonb_build_object('of', NEW.id));
  END IF;
  -- After the schedules: a request made meanwhile is seen by now.
  UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = NEW.company AND asked_by = NEW.id AND state = 'asked' AND advisor AND schedule_id IS NOT NULL;
  UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
   WHERE company = NEW.company AND decided_by = NEW.id AND state = 'approved' AND (lease_until IS NULL OR lease_until <= clock_timestamp());
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE company = NEW.company AND user_id = NEW.id AND kind = 'worth_ask' AND dismissed_at IS NULL;
  RETURN NULL;
END $$;

-- 0061's function.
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
     WHERE g.ask_id = x.id AND x.state IN ('asked', 'working') AND u.id = x.asked_by AND u.company = x.company
       AND ((x.schedule_id IS NULL AND x.goal_part IS NULL AND u.status <> 'active')
         -- Ambrose's report goes with its admin.
         OR (x.advisor AND x.schedule_id IS NOT NULL AND (u.status <> 'active' OR NOT u.is_admin)))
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

-- 0063's function.
CREATE OR REPLACE FUNCTION wf._nw_ready(p_ask uuid, p_how text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; u wf.ws_users; v_body text;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = p_ask;
  IF a.id IS NULL OR a.practice THEN RETURN; END IF;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = a.asked_by AND x.company = a.company;
  IF u.id IS NULL OR u.status <> 'active' OR NOT wf._ws_in_department(u, a.department) THEN RETURN; END IF;
  -- A regular report of Ambrose's reaches admins only, also the one who set it.
  IF a.advisor AND a.schedule_id IS NOT NULL AND NOT u.is_admin THEN RETURN; END IF;
  v_body := CASE WHEN a.advisor AND a.schedule_id IS NOT NULL THEN 'Your regular report from Ambrose' WHEN a.advisor THEN 'Your answer from Ambrose' ELSE 'Your work from the ' || wf._ws_department_name(a.company, a.department) || ' agent' END
    || CASE p_how WHEN 'failed' THEN ' could not be done. Open Outcome.' WHEN 'nothing' THEN ' is done: there was nothing new to make. Open Outcome.' ELSE ' is ready. Open Outcome.' END;
  INSERT INTO wf.ws_notices (company, user_id, kind, body, department) VALUES (a.company, u.id, 'work_ready', v_body, a.department)
  ON CONFLICT (user_id, department) WHERE kind = 'work_ready' AND dismissed_at IS NULL
  DO UPDATE SET body = EXCLUDED.body, created_at = clock_timestamp();
END $$;

-- 0055's function.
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
                    AND (me.is_admin OR NOT (a.advisor AND a.schedule_id IS NOT NULL))
                    AND (p_department IS NULL OR a.department = p_department)
                    AND (a.about_result IS NULL OR EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = a.about_result AND wf._rs_may(me, r.department, r.admins_only)))
                  ORDER BY a.created_at DESC LIMIT 20) x),
      'testCompany', (SELECT c.own_test FROM wf.ws_companies c WHERE c.project_id = me.company)));
END $$;

-- 0051's function.
CREATE OR REPLACE FUNCTION wf.ws_money(p_token_hash text, p_month date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_from timestamptz; v_to timestamptz; v_month date; v_depts text[]; e wf.ws_ai_settings; rate wf.ws_ai_settings;
  v_cap numeric; v_own wf.ws_ai_settings; v_used bigint;
BEGIN
  PERFORM wf._am_lost();
  v_month := date_trunc('month', COALESCE(p_month, (wf._month_start() AT TIME ZONE 'UTC')::date))::date;
  v_from := v_month::timestamp AT TIME ZONE 'UTC';
  v_to := (v_month + interval '1 month') AT TIME ZONE 'UTC';
  v_depts := ARRAY(SELECT d.slug FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug));
  rate := wf._am_entry(me.company, 'rate');
  e := wf._am_entry(me.company, 'credit_loaded', 'credit_left');
  v_own := wf._am_entry(me.company, 'limit');
  v_cap := wf._spend_cap(me.company);
  v_used := ceil(wf._month_spent(me.company) * 1000000);
  RETURN jsonb_build_object(
    'month', to_char(v_month, 'YYYY-MM'),
    'months', (SELECT COALESCE(jsonb_agg(m ORDER BY m DESC), '[]') FROM (
                 SELECT DISTINCT to_char(x.at AT TIME ZONE 'UTC', 'YYYY-MM') AS m FROM wf.ws_ai_spend x
                  WHERE x.company = me.company AND (me.is_admin OR x.department = ANY (v_depts)) AND (me.is_admin OR NOT wf._ar_job(x.job_id))
                 UNION SELECT to_char(wf._month_start() AT TIME ZONE 'UTC', 'YYYY-MM')) a),
    'rate', CASE WHEN rate.id IS NOT NULL THEN jsonb_build_object('paise', rate.amount, 'day', rate.day) END,
    'total', CASE WHEN me.is_admin THEN (
       SELECT jsonb_build_object(
         'monthMicro', COALESCE(sum(x.cost_micro) FILTER (WHERE x.at >= v_from AND x.at < v_to), 0),
         'allMicro', COALESCE(sum(x.cost_micro), 0),
         'since', (SELECT min(c.at) FROM wf.ws_changes c WHERE c.company = me.company AND c.action = 'ai_key_added'),
         'testJobs', count(DISTINCT x.job_id) FILTER (WHERE x.test AND x.at >= v_from AND x.at < v_to),
         'unmatchedMicro', COALESCE(sum(x.cost_micro) FILTER (WHERE x.job_id IS NULL AND x.at >= v_from AND x.at < v_to), 0))
         FROM wf.ws_ai_spend x WHERE x.company = me.company) END,
    'limit', CASE WHEN me.is_admin THEN jsonb_build_object('capMicro', (v_cap * 1000000)::bigint, 'ceilingMicro', (wf._am_ceiling(me.company) * 1000000)::bigint,
         'ownMicro', v_own.amount, 'usedMicro', v_used, 'waiting', wf._am_waits(me.company),
         'enforced', COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps'), 'enforce') = 'enforce') END,
    'credit', CASE WHEN me.is_admin AND e.id IS NOT NULL THEN jsonb_build_object('how', e.what, 'amountMicro', e.amount, 'day', e.day, 'at', e.set_at,
         'usedMicro', wf._am_credit_used(e), 'leftMicro', e.amount - wf._am_credit_used(e)) END,
    'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', g.department, 'name', wf._ws_department_name(me.company, g.department),
                             'micro', g.micro, 'jobs', g.jobs) ORDER BY g.micro DESC, g.department), '[]')
                      FROM (SELECT x.department, sum(x.cost_micro) AS micro, count(DISTINCT x.job_id) AS jobs FROM wf.ws_ai_spend x
                             WHERE x.company = me.company AND x.job_id IS NOT NULL AND x.department = ANY (v_depts) AND x.at >= v_from AND x.at < v_to AND (me.is_admin OR NOT wf._ar_job(x.job_id))
                             GROUP BY x.department) g),
    'jobs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('job', g.job_id, 'at', g.at, 'department', g.department, 'departmentName', wf._ws_department_name(me.company, g.department),
                       'micro', g.micro, 'test', g.test, 'unknown', g.unknown, 'models', g.models) || wf._am_job(me, me.company, g.job_id) ORDER BY g.at DESC, g.job_id), '[]')
               FROM (SELECT x.job_id, x.department, max(x.at) AS at, sum(x.cost_micro) AS micro, bool_and(x.test) AS test, bool_or(x.unknown) AS unknown,
                            jsonb_agg(DISTINCT x.model) AS models
                       FROM wf.ws_ai_spend x WHERE x.company = me.company AND x.job_id IS NOT NULL AND x.department = ANY (v_depts) AND x.at >= v_from AND x.at < v_to AND (me.is_admin OR NOT wf._ar_job(x.job_id))
                      GROUP BY x.job_id, x.department ORDER BY max(x.at) DESC LIMIT 2000) g));
END $$;

-- 0051's function.
CREATE OR REPLACE FUNCTION wf.ws_money_estimate(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  RETURN (SELECT jsonb_build_object('jobs', count(*), 'averageMicro', CASE WHEN count(*) >= 5 THEN round(avg(g.micro))::bigint END)
            FROM (SELECT sum(x.cost_micro) AS micro FROM wf.ws_ai_spend x JOIN wf.ws_jobs j ON j.id = x.job_id
                   WHERE x.company = me.company AND x.department = d.slug AND j.state = 'done' AND (me.is_admin OR NOT wf._ar_job(j.id))
                   GROUP BY j.id, j.finished_at HAVING NOT bool_or(x.test) AND sum(x.cost_micro) > 0
                   ORDER BY j.finished_at DESC LIMIT 20) g);
END $$;
