-- Rollback of 0044 (stop everything; files left unsorted).
DROP TRIGGER made_agents_stop_new ON wf.ws_made_agents;
DROP TRIGGER made_agents_stop_on ON wf.ws_made_agents;
DROP TRIGGER agent_versions_stop_new ON wf.ws_agent_versions;
DROP TRIGGER agent_versions_stop_check ON wf.ws_agent_versions;
DROP FUNCTION wf.stop_refuses_making();
DROP TRIGGER tasks_stop ON wf.tasks;
DROP TRIGGER spend_reservations_stop ON wf.spend_reservations;
DROP TRIGGER ownerships_stop ON wf.ownerships;
DROP TRIGGER tool_operations_stop ON wf.tool_operations;
CREATE OR REPLACE FUNCTION wf.claim_task(p_worker text, p_lease_seconds numeric, p_agents text[] DEFAULT NULL::text[], p_project text DEFAULT NULL::text)
 RETURNS TABLE(task_id uuid, fence_token bigint, objective_id uuid, agent_definition_id text, lease_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = pg_catalog, wf, pg_temp
AS $function$
DECLARE
  cand record;
  o wf.objectives%ROWTYPE;
  running integer;
  t wf.tasks%ROWTYPE;
  skip uuid[] := '{}';
BEGIN
  IF p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease must be between 0 and 3600 seconds' USING ERRCODE = 'WF072';
  END IF;
  PERFORM wf._set_actor('claim_task', p_worker);
  -- Candidates are read without locks; each is then taken in lock order
  -- (objective, then task), and its objective's caps are checked (0006).
  FOR cand IN
    SELECT x.id, x.objective_id FROM wf.tasks x JOIN wf.objectives ob ON ob.id = x.objective_id
     WHERE x.status = 'READY' AND ob.status IN ('ACTIVE','PARTIAL') AND ob.cancel_requested_at IS NULL
       AND (p_agents IS NULL OR x.agent_definition_id = ANY (p_agents))
       AND (p_project IS NULL OR x.project_id = p_project)
     ORDER BY x.priority DESC, x.created_at, x.id
     LIMIT 200
  LOOP
    CONTINUE WHEN cand.objective_id = ANY (skip);
    SELECT * INTO o FROM wf.objectives WHERE id = cand.objective_id FOR NO KEY UPDATE;
    IF o.status NOT IN ('ACTIVE','PARTIAL') OR o.cancel_requested_at IS NOT NULL THEN
      skip := skip || o.id; CONTINUE;
    END IF;
    -- Concurrency cap: agents running at once for this objective.
    SELECT count(*) INTO running FROM wf.tasks WHERE wf.tasks.objective_id = o.id AND status IN ('CLAIMED','IN_PROGRESS');
    IF running >= o.max_agents THEN
      skip := skip || o.id; CONTINUE;
    END IF;
    -- 0024: per-client concurrency across all its objectives: the client's setting (1 to 10, set by a
    -- person or the client registry), or the hard cap of 10. Serialised per client so two claims cannot both pass.
    PERFORM pg_advisory_xact_lock(hashtext('wf.project_concurrency'), hashtext(o.project_id));
    SELECT count(*) INTO running FROM wf.tasks WHERE wf.tasks.project_id = o.project_id AND status IN ('CLAIMED','IN_PROGRESS');
    IF running >= COALESCE((SELECT l.max_concurrent FROM wf.project_limits l WHERE l.project_id = o.project_id), 10) THEN
      skip := skip || o.id; CONTINUE;
    END IF;
    -- Spawn cap: agent executions over the objective's life. At the cap, stop
    -- and escalate: remaining READY work waits for a person.
    IF o.agents_spawned >= o.max_agent_spawns THEN
      UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated',
             blocked_detail = 'agent spawn cap (' || o.max_agent_spawns || ') reached'
       WHERE wf.tasks.objective_id = o.id AND status = 'READY';
      PERFORM wf._refresh_objective(o.id);
      INSERT INTO wf.audit_log (actor, action, subject, detail)
      VALUES (wf._actor(), 'agent_spawn_cap_reached', o.id::text, jsonb_build_object('cap', o.max_agent_spawns));
      skip := skip || o.id; CONTINUE;
    END IF;
    SELECT * INTO t FROM wf.tasks WHERE id = cand.id AND status = 'READY' FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    UPDATE wf.tasks x
       SET status = 'CLAIMED', lease_owner = p_worker,
           lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
           fence_token = nextval('wf.fence_token_seq'), provider_attempt = 0
     WHERE x.id = t.id
    RETURNING x.id, x.fence_token, x.objective_id, x.agent_definition_id, x.lease_expires_at
      INTO task_id, fence_token, objective_id, agent_definition_id, lease_expires_at;
    UPDATE wf.objectives SET agents_spawned = agents_spawned + 1 WHERE id = o.id;
    RETURN NEXT;
    RETURN;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION wf.start_task(p_task uuid, p_worker text, p_fence bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._set_actor('start_task', p_worker);
  PERFORM wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED']::wf.task_status[]);
  UPDATE wf.tasks SET status = 'IN_PROGRESS' WHERE id = p_task;
END $$;

CREATE OR REPLACE FUNCTION wf.enforce_objective_limits() RETURNS TABLE (objective_id uuid, reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE o record;
BEGIN
  PERFORM wf._set_actor('enforce_objective_limits', NULL);
  FOR o IN SELECT x.id, x.deadline, x.max_cost_usd,
                  (SELECT COALESCE(sum(cost_usd), 0) FROM wf.usage_records u WHERE u.objective_id = x.id) AS spent
             FROM wf.objectives x WHERE x.status IN ('ACTIVE','PARTIAL') ORDER BY x.id LOOP
    IF o.deadline IS NOT NULL AND o.deadline <= clock_timestamp() THEN
      PERFORM wf._cancel_objective(o.id, 'deadline_reached');
      objective_id := o.id; reason := 'deadline_reached'; RETURN NEXT;
    ELSIF o.spent >= o.max_cost_usd THEN
      PERFORM wf._cancel_objective(o.id, 'budget_exhausted');
      objective_id := o.id; reason := 'budget_exhausted'; RETURN NEXT;
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION wf.spend_settle(p_reservation uuid, p_project text, p_objective uuid, p_task uuid, p_fence bigint, p_agent text, p_model text,
                                p_input integer, p_output integer, p_cache_read integer, p_cache_write integer,
                                p_cost numeric, p_correlation text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p_objective IS NULL THEN
    IF p_task IS NOT NULL OR p_project IS NULL THEN
      RAISE EXCEPTION 'usage without an objective names a client and no task' USING ERRCODE = 'WF180';
    END IF;
    INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, correlation_id)
    VALUES (p_project, p_agent, p_model, p_input, p_output, p_cache_read, p_cache_write, p_cost, p_correlation);
  ELSE
    PERFORM wf.record_usage(p_objective, p_task, p_fence, p_agent, p_model, p_input, p_output, p_cache_read, p_cache_write, p_cost, p_correlation);
  END IF;
  DELETE FROM wf.spend_reservations WHERE id = p_reservation;
END $$;

CREATE OR REPLACE FUNCTION wf._wa_job(p_job uuid, p_fence bigint) RETURNS wf.ws_agent_jobs
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs;
BEGIN
  -- The company first, as every writer does, then the job.
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_agent_jobs x WHERE x.id = p_job) FOR NO KEY UPDATE;
  SELECT * INTO j FROM wf.ws_agent_jobs x WHERE x.id = p_job FOR UPDATE;
  IF j.id IS NULL OR j.state <> 'running' OR j.fence IS DISTINCT FROM p_fence OR j.lease_until <= clock_timestamp() THEN
    RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF182';
  END IF;
  RETURN j;
END $$;

CREATE OR REPLACE FUNCTION wf.wa_job_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs; i wf.ws_inbox_items; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  UPDATE wf.ws_agent_jobs SET state = 'failed', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x WHERE x.state = 'running' AND x.lease_until <= clock_timestamp() AND x.attempts >= 3 FOR UPDATE SKIP LOCKED);
  -- A disabled person or company: their files wait, unread.
  UPDATE wf.ws_agent_jobs SET state = 'cancelled', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x JOIN wf.ws_inbox_items t ON t.id = x.item_id
                  JOIN wf.ws_users u ON u.id = t.owner JOIN wf.ws_companies c ON c.project_id = x.company
                 WHERE x.state = 'queued' AND (u.status = 'disabled' OR c.disabled_at IS NOT NULL) FOR UPDATE OF x SKIP LOCKED);
  SELECT * INTO j FROM wf.ws_agent_jobs x
   WHERE x.state = 'queued' OR (x.state = 'running' AND x.lease_until <= clock_timestamp())
   ORDER BY x.created_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_agent_jobs SET state = 'running', fence = nextval('wf.ws_agent_fence_seq'), worker = left(p_worker, 200),
         lease_until = clock_timestamp() + make_interval(secs => v_secs), attempts = attempts + 1
   WHERE id = j.id RETURNING * INTO j;
  SELECT * INTO i FROM wf.ws_inbox_items t WHERE t.id = j.item_id;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'agent', j.agent, 'company', j.company, 'name', j.safe_name, 'kind', i.kind,
    'unreadable', j.unreadable, 'holding', i.department, 'chosen', i.chosen, 'answer', j.answer, 'result', j.result,
    'departments', (SELECT jsonb_agg(d.slug ORDER BY d.position) FROM wf.ws_departments d WHERE d.company = j.company),
    'own', (SELECT COALESCE(jsonb_agg(d.slug ORDER BY d.position), '[]') FROM wf.ws_departments d, wf.ws_users u
             WHERE d.company = j.company AND u.id = i.owner
               AND CASE WHEN i.chosen THEN d.slug = i.department ELSE wf._ws_in_department(u, d.slug) END));
END $$;

DROP FUNCTION wf.ws_start(text, text), wf.ws_stop(text, text), wf.ws_stop_status(text), wf.stops_list(), wf.stop_activity(text, timestamptz), wf.stop_lift(text, text, text, text),
  wf.stop_set(text, text, text), wf._stop_operator(text), wf._stop_tell(text, text, text, uuid, boolean), wf._stop_end(text, text, text, text, uuid),
  wf._stop_set(text, text, text, text, uuid), wf._stop_text(text), wf.pause_task(uuid, text, bigint), wf.stop_refuses_operation(), wf.stop_refuses_claim(),
  wf.is_stopped(text), wf._stop_guard(text), wf._stopped(text), wf._stop_lock();
DROP TABLE wf.stop_held_deadlines, wf.stops;

-- Files handed over stay with the person they were handed to.
CREATE OR REPLACE FUNCTION wf.ws_undo(p_token_hash text, p_change bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_changes; v_id bigint;
BEGIN
  PERFORM wf._ws_admin(me);
  SELECT * INTO c FROM wf.ws_changes x WHERE x.id = p_change AND x.company = me.company;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF NOT c.undoable THEN RAISE EXCEPTION 'this is a record of something that happened; it has no undo' USING ERRCODE = 'WF157'; END IF;
  IF c.undone_by IS NOT NULL THEN RAISE EXCEPTION 'this change was already undone' USING ERRCODE = 'WF157'; END IF;
  IF wf._ws_state(c.target, ARRAY(SELECT jsonb_object_keys(c.after))) <> c.after THEN
    RAISE EXCEPTION 'this person has changed since' USING ERRCODE = 'WF157';
  END IF;
  v_id := wf._ws_change(me, 'undo', c.target, c.before, c.id);
  UPDATE wf.ws_changes SET undone_by = v_id WHERE id = c.id;
  RETURN v_id;
END $$;
DROP FUNCTION wf._ws_left_undo(wf.ws_users, wf.ws_changes), wf.ws_left_handover(text, uuid, uuid), wf.ws_left_content(text, uuid),
  wf.ws_left_show(text, uuid), wf.ws_left_person(text, uuid), wf.ws_left(text), wf._ws_left_shown(wf.ws_users, uuid);
DROP TABLE wf.ws_handover_items;
DROP FUNCTION wf.stops_guard();
