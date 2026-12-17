-- 0006: per-objective caps (M3).
--   max_agents        (existing column) agents running at once for one objective,
--                     enforced at claim time. This is the concurrency cap N.
--   max_agent_spawns  (new) agent executions over the objective's life: each
--                     claim and each planner run counts. At the cap the
--                     objective stops and escalates (READY tasks -> BLOCKED).
--   max_approval_requests (existing column) enforced by request_approval and
--                     by a trigger backstop on direct inserts.
-- Also: approvals record the stamped actor; accept_with_caveats needs a
-- deliverable; new transition READY -> BLOCKED (escalation before start).
-- Rollback: 0006_caps.down.sql.

ALTER TABLE wf.objectives
  ADD COLUMN max_agent_spawns integer NOT NULL DEFAULT 100 CHECK (max_agent_spawns > 0),
  ADD COLUMN agents_spawned integer NOT NULL DEFAULT 0 CHECK (agents_spawned >= 0);
COMMENT ON COLUMN wf.objectives.max_agents IS 'agents running at once for this objective (concurrency cap N)';
COMMENT ON COLUMN wf.objectives.max_agent_spawns IS 'agent executions over the objective''s life; at the cap the objective escalates';

ALTER TABLE wf.task_transition_rules DISABLE TRIGGER transition_rules_static;
INSERT INTO wf.task_transition_rules VALUES ('READY','BLOCKED','escalated before start, e.g. a cap was reached');
ALTER TABLE wf.task_transition_rules ENABLE TRIGGER transition_rules_static;

CREATE OR REPLACE FUNCTION wf.objective_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'objectives cannot be deleted' USING ERRCODE = 'WF010';
  END IF;
  IF OLD.status IN ('COMPLETED','FAILED','CANCELLED') THEN
    RAISE EXCEPTION 'objective % is % (terminal) and cannot change', OLD.id, OLD.status USING ERRCODE = 'WF001';
  END IF;
  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.statement <> OLD.statement
     OR NEW.hard_constraints <> OLD.hard_constraints OR NEW.max_cost_usd <> OLD.max_cost_usd
     OR NEW.max_tasks <> OLD.max_tasks OR NEW.max_agents <> OLD.max_agents
     OR NEW.max_approval_requests <> OLD.max_approval_requests OR NEW.created_at <> OLD.created_at
     OR NEW.max_agent_spawns <> OLD.max_agent_spawns OR NEW.agents_spawned < OLD.agents_spawned THEN
    RAISE EXCEPTION 'objective % statement, hard constraints, scope and budgets are immutable', OLD.id USING ERRCODE = 'WF002';
  END IF;
  IF OLD.cancel_requested_at IS NOT NULL AND NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at THEN
    RAISE EXCEPTION 'objective % cancellation request cannot be withdrawn or changed', OLD.id USING ERRCODE = 'WF002';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION wf.approval_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approvals cannot be deleted' USING ERRCODE = 'WF060';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'approvals are created PENDING; nothing is approved at creation' USING ERRCODE = 'WF061';
    END IF;
    IF NEW.task_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM wf.tasks WHERE id = NEW.task_id AND objective_id = NEW.objective_id) THEN
      RAISE EXCEPTION 'approval task % does not belong to objective %', NEW.task_id, NEW.objective_id USING ERRCODE = 'WF066';
    END IF;
    NEW.requested_by := wf._actor();
    NEW.requested_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'approval % was already decided' , OLD.id USING ERRCODE = 'WF062';
  END IF;
  IF NEW.id <> OLD.id OR NEW.objective_id <> OLD.objective_id OR NEW.task_id IS DISTINCT FROM OLD.task_id
     OR NEW.kind <> OLD.kind OR NEW.summary <> OLD.summary OR NEW.requested_by <> OLD.requested_by
     OR NEW.requested_at <> OLD.requested_at THEN
    RAISE EXCEPTION 'only the decision of an approval can change' USING ERRCODE = 'WF063';
  END IF;
  IF NEW.status NOT IN ('APPROVED','REJECTED') THEN
    RAISE EXCEPTION 'an approval decision is APPROVED or REJECTED' USING ERRCODE = 'WF063';
  END IF;
  IF NOT pg_has_role(current_user, 'wf_human', 'MEMBER') THEN
    RAISE EXCEPTION 'only a human approver (wf_human) can decide approvals; % cannot', current_user USING ERRCODE = 'WF064';
  END IF;
  IF current_user = OLD.requested_by THEN
    RAISE EXCEPTION 'the requester cannot decide their own approval' USING ERRCODE = 'WF065';
  END IF;
  NEW.decided_by := current_user;
  NEW.decided_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION wf.resolve_blocked(p_task uuid, p_decision text, p_note text) RETURNS wf.task_status
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; caller text := session_user;
BEGIN
  PERFORM wf._set_actor('resolve_blocked', NULL);
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status <> 'BLOCKED' THEN
    RAISE EXCEPTION 'task % is %, not BLOCKED', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_decision = 'retry' THEN
    -- A task waiting for approval continues only once its latest approval is granted.
    IF t.blocked_reason = 'awaiting_approval' AND COALESCE((
         SELECT a.status FROM wf.approvals a WHERE a.task_id = p_task ORDER BY a.requested_at DESC, a.id DESC LIMIT 1), 'PENDING') <> 'APPROVED' THEN
      RAISE EXCEPTION 'task % is waiting for an approval that has not been granted', p_task USING ERRCODE = 'WF079';
    END IF;
    UPDATE wf.tasks SET status = 'READY' WHERE id = p_task;  -- trigger refuses upstream_failed (WF031/WF030)
  ELSIF p_decision = 'cancel' THEN
    UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = left('decision: ' || COALESCE(p_note, ''), 2000) WHERE id = p_task;
    PERFORM wf._propagate_cancel(p_task, 'decision on ' || p_task);
  ELSIF p_decision = 'fail' THEN
    UPDATE wf.tasks SET status = 'FAILED', failure = jsonb_build_object('reason', 'decision', 'note', p_note) WHERE id = p_task;
    PERFORM wf._propagate_failure(p_task);
  ELSIF p_decision = 'accept_with_caveats' THEN
    IF NOT EXISTS (SELECT 1 FROM wf.task_outputs WHERE task_id = p_task) THEN
      RAISE EXCEPTION 'task % has no deliverable to accept', p_task USING ERRCODE = 'WF078';
    END IF;
    UPDATE wf.tasks SET status = 'COMPLETED', completion_kind = 'accepted_with_caveats' WHERE id = p_task; -- needs an APPROVED approval (WF040)
    PERFORM wf._promote_dependents(p_task);
  ELSE
    RAISE EXCEPTION 'decision must be retry, cancel, fail or accept_with_caveats' USING ERRCODE = 'WF075';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'blocked_task_resolved', p_task::text, jsonb_build_object('decision', p_decision, 'note', p_note, 'session_user', caller));
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN (SELECT status FROM wf.tasks WHERE id = p_task);
END $$;

CREATE OR REPLACE FUNCTION wf.claim_task(p_worker text, p_lease_seconds numeric,
                              p_agents text[] DEFAULT NULL, p_project text DEFAULT NULL)
RETURNS TABLE (task_id uuid, fence_token bigint, objective_id uuid, agent_definition_id text, lease_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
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
END $$;

-- Planner (and any other non-task) agent runs count toward the spawn cap.
CREATE FUNCTION wf.register_spawn(p_objective uuid, p_agent text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE o wf.objectives%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('register_spawn', p_agent);
  SELECT * INTO o FROM wf.objectives WHERE id = p_objective FOR NO KEY UPDATE;
  IF o.agents_spawned >= o.max_agent_spawns THEN
    RAISE EXCEPTION 'objective % reached its agent spawn cap (%)', p_objective, o.max_agent_spawns USING ERRCODE = 'WF024';
  END IF;
  UPDATE wf.objectives SET agents_spawned = agents_spawned + 1 WHERE id = p_objective;
  RETURN o.max_agent_spawns - o.agents_spawned - 1;
END $$;

-- Backstop: no path can insert more approval requests than the cap.
CREATE FUNCTION wf.approval_cap_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE n integer; cap integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.approvalcap:' || NEW.objective_id::text, 0));
  SELECT max_approval_requests INTO cap FROM wf.objectives WHERE id = NEW.objective_id;
  SELECT count(*) INTO n FROM wf.approvals WHERE objective_id = NEW.objective_id;
  IF n >= cap THEN
    RAISE EXCEPTION 'objective % already has its maximum of % approval requests', NEW.objective_id, cap USING ERRCODE = 'WF025';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approvals_a_cap BEFORE INSERT ON wf.approvals FOR EACH ROW EXECUTE FUNCTION wf.approval_cap_guard();

-- A worker asks a person to approve something. Under the cap the request is
-- recorded and the task waits (BLOCKED awaiting_approval); at the cap the task
-- is escalated instead and NULL is returned. Never approves anything.
CREATE FUNCTION wf.request_approval(p_task uuid, p_worker text, p_fence bigint, p_kind wf.approval_kind, p_summary text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; o wf.objectives%ROWTYPE; n integer; v_approval uuid;
BEGIN
  PERFORM wf._set_actor('request_approval', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO o FROM wf.objectives WHERE wf.objectives.id = t.objective_id;
  SELECT count(*) INTO n FROM wf.approvals WHERE objective_id = t.objective_id;
  IF n >= o.max_approval_requests THEN
    UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated', lease_owner = NULL, lease_expires_at = NULL,
           blocked_detail = 'approval request cap (' || o.max_approval_requests || ') reached', last_clean_end_fence = p_fence
     WHERE wf.tasks.id = p_task;
    PERFORM wf._refresh_objective(t.objective_id);
    RETURN NULL;
  END IF;
  INSERT INTO wf.approvals (objective_id, task_id, kind, summary) VALUES (t.objective_id, p_task, p_kind, left(p_summary, 4000))
  RETURNING wf.approvals.id INTO v_approval;
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'awaiting_approval', lease_owner = NULL, lease_expires_at = NULL,
         blocked_detail = 'approval ' || v_approval || ' requested', last_clean_end_fence = p_fence
   WHERE wf.tasks.id = p_task;
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN v_approval;
END $$;

REVOKE EXECUTE ON FUNCTION wf.register_spawn(uuid, text), wf.approval_cap_guard(), wf.request_approval(uuid, text, bigint, wf.approval_kind, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.register_spawn(uuid, text) TO wf_orchestrator;
GRANT EXECUTE ON FUNCTION wf.request_approval(uuid, text, bigint, wf.approval_kind, text) TO wf_worker;
