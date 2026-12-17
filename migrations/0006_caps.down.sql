-- Rollback of 0006: restore the previous bodies of claim_task, resolve_blocked
-- (0004) and objective_guard, approval_guard (0003); drop the new functions,
-- trigger, transition rule and columns. Tasks that are BLOCKED keep that status.

DROP FUNCTION wf.request_approval(uuid, text, bigint, wf.approval_kind, text);
DROP TRIGGER approvals_a_cap ON wf.approvals;
DROP FUNCTION wf.approval_cap_guard();
DROP FUNCTION wf.register_spawn(uuid, text);

CREATE OR REPLACE FUNCTION wf.claim_task(p_worker text, p_lease_seconds numeric,
                              p_agents text[] DEFAULT NULL, p_project text DEFAULT NULL)
RETURNS TABLE (task_id uuid, fence_token bigint, objective_id uuid, agent_definition_id text, lease_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease must be between 0 and 3600 seconds' USING ERRCODE = 'WF072';
  END IF;
  PERFORM wf._set_actor('claim_task', p_worker);
  RETURN QUERY
  WITH c AS (
    SELECT t.id FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id
     WHERE t.status = 'READY' AND o.status IN ('ACTIVE','PARTIAL') AND o.cancel_requested_at IS NULL
       AND (p_agents IS NULL OR t.agent_definition_id = ANY (p_agents))
       AND (p_project IS NULL OR t.project_id = p_project)
     ORDER BY t.priority DESC, t.created_at, t.id
     FOR UPDATE OF t SKIP LOCKED
     LIMIT 1)
  UPDATE wf.tasks t
     SET status = 'CLAIMED', lease_owner = p_worker,
         lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
         fence_token = nextval('wf.fence_token_seq'), provider_attempt = 0
    FROM c WHERE t.id = c.id
  RETURNING t.id, t.fence_token, t.objective_id, t.agent_definition_id, t.lease_expires_at;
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
    UPDATE wf.tasks SET status = 'READY' WHERE id = p_task;  -- trigger refuses upstream_failed (WF031/WF030)
  ELSIF p_decision = 'cancel' THEN
    UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = left('decision: ' || COALESCE(p_note, ''), 2000) WHERE id = p_task;
    PERFORM wf._propagate_cancel(p_task, 'decision on ' || p_task);
  ELSIF p_decision = 'fail' THEN
    UPDATE wf.tasks SET status = 'FAILED', failure = jsonb_build_object('reason', 'decision', 'note', p_note) WHERE id = p_task;
    PERFORM wf._propagate_failure(p_task);
  ELSIF p_decision = 'accept_with_caveats' THEN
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
     OR NEW.max_approval_requests <> OLD.max_approval_requests OR NEW.created_at <> OLD.created_at THEN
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
    NEW.requested_by := current_user;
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

ALTER TABLE wf.task_transition_rules DISABLE TRIGGER transition_rules_static;
DELETE FROM wf.task_transition_rules WHERE from_status = 'READY' AND to_status = 'BLOCKED';
ALTER TABLE wf.task_transition_rules ENABLE TRIGGER transition_rules_static;

COMMENT ON COLUMN wf.objectives.max_agents IS NULL;
ALTER TABLE wf.objectives DROP COLUMN agents_spawned, DROP COLUMN max_agent_spawns;
