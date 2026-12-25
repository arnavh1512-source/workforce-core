-- 0066: what the third round of the security review found (docs/security/review-2026-12-24.md).
--   * The agent working on a goal asks no other department for a file in the admin's name.
--   * A goal's split and a draft of a note go with the admin who wanted them.
--   * One person can mark tasks a hundred times a day.

CREATE OR REPLACE FUNCTION wf.wr_wanted_can(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); a wf.ws_asks; u wf.ws_users;
BEGIN
  IF j.kind <> 'role' OR COALESCE(j.scope, wf._wr_scope(j.ask_id)) = '*' THEN RETURN '[]'; END IF;
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = j.ask_id AND x.company = j.company;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = a.asked_by AND x.company = j.company;
  -- The work of a goal is the department's: the admin who gave it out asked nobody for a file.
  IF a.schedule_id IS NOT NULL OR a.goal_part IS NOT NULL OR COALESCE(a.practice, false) OR u.status IS DISTINCT FROM 'active' OR NOT wf._ws_in_department(u, a.department) THEN RETURN '[]'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name) ORDER BY d.position), '[]')
            FROM wf.ws_departments d WHERE d.company = j.company AND d.slug NOT IN (a.department, 'outcome'));
END $$;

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
  -- A goal's split and a draft of a note have no request: they go with the admin who wanted them.
  UPDATE wf.ws_jobs g SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp()
   WHERE g.kind IN ('goal_split', 'howto_draft') AND (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp()))
     AND NOT EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = g.company AND u.status = 'active' AND u.is_admin
                      AND u.id = COALESCE(g.howto_by, (SELECT o.created_by FROM wf.ws_goals o WHERE o.id = g.goal_id)));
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

CREATE OR REPLACE FUNCTION wf._gl_mark(me wf.ws_users, p_part uuid, p_mark text, p_note text) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_goal_parts; v_note text;
BEGIN
  p := wf._gl_part(me, p_part);
  IF (SELECT g.state FROM wf.ws_goals g WHERE g.id = p.goal_id) <> 'open' OR p.taken_back_at IS NOT NULL OR p.mark IS NOT DISTINCT FROM p_mark THEN
    RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158';
  END IF;
  -- Done, undone and stuck in turn would fill Changes without end.
  IF (SELECT count(*) FROM wf.ws_changes c WHERE c.company = me.company AND c.who = me.id AND c.action IN ('goal_done', 'goal_stuck', 'goal_undone') AND c.at > clock_timestamp() - interval '24 hours') >= 100 THEN
    RAISE EXCEPTION 'a hundred marks in a day' USING ERRCODE = 'WF304';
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
