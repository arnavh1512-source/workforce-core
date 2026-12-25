-- Rollback of 0060: the functions as they were. The second round's findings are open again.
CREATE OR REPLACE FUNCTION wf._wr_file_left() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  DELETE FROM wf.ws_briefings WHERE company = OLD.company AND scope IN ('*', OLD.department);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION wf.wr_briefing_set(p_job uuid, p_fence bigint, p_body jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'role' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  INSERT INTO wf.ws_briefings (company, scope, body) VALUES (j.company, COALESCE(j.scope, wf._wr_scope(j.ask_id)), p_body)
  ON CONFLICT (company, scope) DO UPDATE SET body = EXCLUDED.body, made_at = clock_timestamp();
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
         started_at = clock_timestamp(), lease_until = clock_timestamp() + make_interval(secs => v_secs), objective = NULL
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

CREATE OR REPLACE FUNCTION wf.wr_prepare(p_job uuid, p_fence bigint, p_changes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); v jsonb; n integer := 0; l wf.ws_links; v_allowed jsonb := wf.wr_can_change(p_job, p_fence);
BEGIN
  PERFORM wf._stop_guard(j.company);
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) > 20 THEN RAISE EXCEPTION 'at most twenty changes' USING ERRCODE = 'WF153'; END IF;
  -- A job that is done again prepares again.
  DELETE FROM wf.ws_tool_changes WHERE job_id = j.id AND state = 'prepared';
  FOR v IN SELECT x FROM jsonb_array_elements(p_changes) x LOOP
    IF NOT v_allowed @> jsonb_build_array(jsonb_build_object('link', v->>'link')) THEN RAISE EXCEPTION 'changes are not allowed for that tool' USING ERRCODE = 'WF302'; END IF;
    SELECT * INTO l FROM wf.ws_links x WHERE x.id = (v->>'link')::uuid AND x.company = j.company;
    IF NOT wf._tc_ok(l.tool, v->>'action', v->>'to') THEN RAISE EXCEPTION 'that change does not exist' USING ERRCODE = 'WF302'; END IF;
    n := n + 1;
    INSERT INTO wf.ws_tool_changes (company, link_id, department, job_id, position, tool, action, target, from_value, to_value, why, admins_only)
    VALUES (j.company, l.id, l.department, j.id, n, l.tool, v->>'action', v->'target', v->>'from', v->>'to', left(COALESCE(v->>'why', ''), 300), (SELECT a.admins_only FROM wf.ws_asks a WHERE a.id = j.ask_id));
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION wf.wr_change_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_tool_changes; l wf.ws_links; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  PERFORM pg_advisory_xact_lock(hashtext('wf.change_claim'), 0);
  UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'crashed', fence = NULL, lease_until = NULL WHERE state = 'approved' AND attempts >= 3 AND lease_until <= clock_timestamp();
  -- Forbidden or disconnected after the yes: then it is not made.
  UPDATE wf.ws_tool_changes x SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
   WHERE x.state = 'approved' AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp())
     AND NOT EXISTS (SELECT 1 FROM wf.ws_links k WHERE k.id = x.link_id AND k.removed_at IS NULL AND k.may_change);
  SELECT x.* INTO c FROM wf.ws_tool_changes x
   WHERE x.state = 'approved' AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp()) AND NOT wf._stopped(x.company)
     AND EXISTS (SELECT 1 FROM wf.ws_companies k WHERE k.project_id = x.company AND k.disabled_at IS NULL)
     -- One at a time for each tool, in the order they were approved.
     AND NOT EXISTS (SELECT 1 FROM wf.ws_tool_changes o WHERE o.link_id = x.link_id AND o.id <> x.id AND o.state = 'approved' AND (o.lease_until > clock_timestamp() OR (o.decided_at, o.position, o.id) < (x.decided_at, x.position, x.id)))
   ORDER BY x.decided_at, x.position, x.id LIMIT 1 FOR UPDATE;
  IF c.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_tool_changes SET fence = nextval('wf.ws_tool_change_fence_seq'), worker = left(p_worker, 200), attempts = attempts + 1, lease_until = clock_timestamp() + make_interval(secs => v_secs)
   WHERE id = c.id RETURNING * INTO c;
  SELECT * INTO l FROM wf.ws_links x WHERE x.id = c.link_id;
  RETURN jsonb_build_object('change', c.id, 'fence', c.fence, 'company', c.company, 'tool', c.tool, 'settings', l.settings, 'action', c.action, 'target', c.target, 'from', c.from_value, 'to', c.to_value);
END $$;

CREATE OR REPLACE FUNCTION wf.ws_new_link(p_token_hash text, p_user uuid, p_invite_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users; v_purpose text;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  IF u.status = 'disabled' THEN RAISE EXCEPTION 'this person is disabled; enable them first' USING ERRCODE = 'WF158'; END IF;
  v_purpose := CASE u.status WHEN 'invited' THEN 'invite' ELSE 'reset' END;
  -- A link opens the account of somebody who has one, and takes their passkeys away: an unattended session must not be enough.
  IF v_purpose = 'reset' THEN PERFORM wf._ws_fresh_strict(p_token_hash, 'reset_link', u.id::text); END IF;
  PERFORM wf._ws_link(u.id, v_purpose, p_invite_hash, me.id);
  PERFORM wf._ws_event(me.company, me.id, NULL, v_purpose || '_link_made', u.id);
  PERFORM wf._ws_audit('workspace_link_made', me.company, jsonb_build_object('by', me.id, 'user', u.id, 'purpose', v_purpose));
  RETURN v_purpose;
END $$;

ALTER TABLE wf.ws_jobs DROP COLUMN file_left;

CREATE OR REPLACE FUNCTION wf._ws_name(p_name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE n text := btrim(COALESCE(p_name, ''));
BEGIN
  IF length(n) NOT BETWEEN 1 AND 100 OR n ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'a name is 1 to 100 characters' USING ERRCODE = 'WF153';
  END IF;
  RETURN n;
END $$;
