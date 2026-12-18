-- Rollback of 0024.
CREATE OR REPLACE FUNCTION wf.claim_task(p_worker text, p_lease_seconds numeric, p_agents text[] DEFAULT NULL::text[], p_project text DEFAULT NULL::text)
 RETURNS TABLE(task_id uuid, fence_token bigint, objective_id uuid, agent_definition_id text, lease_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'wf'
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
DROP FUNCTION wf.set_project_concurrency(text, integer, text);
DROP TABLE wf.project_limits;
