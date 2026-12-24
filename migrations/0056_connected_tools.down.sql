-- Rollback of 0056: tools are disconnected and their keys go. The files they gave stay with their departments. Daily work ends.
DROP TRIGGER workspace_job_tools ON wf.ws_jobs;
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
UPDATE wf.ws_schedules SET every = 'week', ended_at = COALESCE(ended_at, clock_timestamp()) WHERE every = 'day';
ALTER TABLE wf.ws_schedules DROP CONSTRAINT ws_schedules_every_check, DROP CONSTRAINT ws_schedules_check;
ALTER TABLE wf.ws_schedules ADD CONSTRAINT ws_schedules_every_check CHECK (every IN ('week', 'month')),
  ADD CONSTRAINT ws_schedules_check CHECK (CASE every WHEN 'week' THEN day BETWEEN 1 AND 7 ELSE day BETWEEN 1 AND 28 END);
CREATE OR REPLACE FUNCTION wf.ws_schedule_set(p_token_hash text, p_department text, p_question text, p_every text, p_day integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_q text; v_id uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'ask a department' USING ERRCODE = 'WF258'; END IF;
  v_q := wf._ws_parcel_text(p_question, 2000);
  IF v_q IS NULL OR COALESCE(p_every IN ('week', 'month'), false) IS NOT TRUE
     OR COALESCE(p_day BETWEEN 1 AND CASE p_every WHEN 'week' THEN 7 ELSE 28 END, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'say what, how often and on which day' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_schedules s WHERE s.company = me.company AND s.department = d.slug AND s.ended_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'ten regular requests are set for that department already' USING ERRCODE = 'WF254';
  END IF;
  INSERT INTO wf.ws_schedules (company, department, question, every, day, made_by) VALUES (me.company, d.slug, v_q, p_every, p_day, me.id) RETURNING id INTO v_id;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._ws_audit('workspace_schedule_set', me.company, jsonb_build_object('by', me.id, 'schedule', v_id));
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION wf.wc_schedules(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_schedules; today date := (COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata')::date; v_period text; v_due date; n integer := 0; c integer;
BEGIN
  PERFORM wf._stop_lock();
  FOR s IN SELECT x.* FROM wf.ws_schedules x JOIN wf.ws_companies co ON co.project_id = x.company
           WHERE x.ended_at IS NULL AND co.disabled_at IS NULL AND NOT wf._stopped(x.company) ORDER BY x.id FOR UPDATE OF x SKIP LOCKED LOOP
    IF s.every = 'week' THEN
      v_due := date_trunc('week', today)::date + (s.day - 1); v_period := to_char(today, 'IYYY-"W"IW');
    ELSE
      v_due := date_trunc('month', today)::date + (s.day - 1); v_period := to_char(today, 'YYYY-MM');
    END IF;
    -- Not before its day, and not for a day that had passed when the schedule was made.
    CONTINUE WHEN today < v_due OR v_due < (s.created_at AT TIME ZONE 'Asia/Kolkata')::date;
    INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period)
    VALUES (s.company, s.department, s.made_by, s.question, s.id, v_period) ON CONFLICT (schedule_id, period) DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT;
    n := n + c;
  END LOOP;
  RETURN n;
END $$;
DROP FUNCTION wf.ws_links(text, text), wf.ws_link_open(text, text, text), wf.ws_link_set(text, text, text, jsonb, integer, bytea, bytea), wf.ws_link_remove(text, uuid), wf.ws_link_read(text, uuid),
  wf.wr_link_claim(text, numeric), wf.wr_link_key(uuid, bigint), wf.wr_link_file(uuid, bigint, text, text, uuid, bytea, bytea, text), wf.wr_link_done(uuid, bigint, text, text[]),
  wf._lk_wanted(), wf._lk_fetching(uuid), wf._lk_end(uuid), wf._lk_held(uuid, bigint), wf._lk_mine(wf.ws_users, uuid);
DROP TABLE wf.ws_link_files, wf.ws_links;
DROP SEQUENCE wf.ws_link_fence_seq;
DROP FUNCTION wf._lk_home(text, text);
