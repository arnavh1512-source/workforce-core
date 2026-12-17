-- 0003: fixes from the M0 review (docs/reviews/m0-review.md).
--   R1 dependency insert locks the dependent task (race with promotion)
--   R3 task history records the role that made the change, not the definer
--   R4 objectives' statement, constraints, scope and budgets are immutable;
--      task description, instructions and inputs are fixed once out of PENDING
--   R6 no dependency on a FAILED or CANCELLED task
--   R7 no new work for a CANCELLED, FAILED or COMPLETED objective
--   +  an approval's task must belong to its objective
-- Rollback: 0003_review_fixes.down.sql restores the 0001 function bodies,
-- drops the objective guard and the last_actor column.

ALTER TABLE wf.tasks ADD COLUMN last_actor text NOT NULL DEFAULT current_user;

CREATE OR REPLACE FUNCTION wf.task_before_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE obj wf.objectives%ROWTYPE;
BEGIN
  SELECT * INTO obj FROM wf.objectives WHERE id = NEW.objective_id;
  IF obj.project_id IS DISTINCT FROM NEW.project_id THEN
    RAISE EXCEPTION 'task project_id % does not match its objective''s project %', NEW.project_id, obj.project_id USING ERRCODE = 'WF020';
  END IF;
  IF obj.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'objective % is %, so no tasks can be added', obj.id, obj.status USING ERRCODE = 'WF021';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.task_attempt <> 0 OR NEW.provider_attempt <> 0 OR NEW.correction_round <> 0
     OR NEW.unstarted_expiries <> 0 OR NEW.lease_owner IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
     OR NEW.fence_token IS NOT NULL OR NEW.completion_kind IS NOT NULL OR NEW.failure IS NOT NULL THEN
    RAISE EXCEPTION 'tasks must be inserted as PENDING with clean counters, no lease and no outcome' USING ERRCODE = 'WF022';
  END IF;
  NEW.last_actor := current_user;
  NEW.created_at := clock_timestamp();
  NEW.updated_at := NEW.created_at;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION wf.task_before_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE
  now_ts timestamptz := clock_timestamp();
  pending_deps integer;
  obj_status wf.objective_status;
BEGIN
  IF OLD.status IN ('COMPLETED','FAILED','CANCELLED') THEN
    RAISE EXCEPTION 'task % is % (terminal) and cannot change', OLD.id, OLD.status USING ERRCODE = 'WF001';
  END IF;

  IF NEW.status <> OLD.status AND NOT EXISTS (
       SELECT 1 FROM wf.task_transition_rules r WHERE r.from_status = OLD.status AND r.to_status = NEW.status) THEN
    RAISE EXCEPTION 'illegal task transition % -> % for task %', OLD.status, NEW.status, OLD.id USING ERRCODE = 'WF000';
  END IF;

  -- Identity, scope and limits are fixed at creation.
  IF NEW.id <> OLD.id OR NEW.objective_id <> OLD.objective_id OR NEW.project_id <> OLD.project_id
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.agent_definition_id <> OLD.agent_definition_id
     OR NEW.verification_method <> OLD.verification_method OR NEW.created_at <> OLD.created_at
     OR NEW.max_task_attempts <> OLD.max_task_attempts OR NEW.max_provider_attempts <> OLD.max_provider_attempts
     OR NEW.max_correction_rounds <> OLD.max_correction_rounds OR NEW.max_unstarted_expiries <> OLD.max_unstarted_expiries THEN
    RAISE EXCEPTION 'task % identity, scope, verification method and limits are immutable', OLD.id USING ERRCODE = 'WF002';
  END IF;

  -- What the task asks for is fixed once work can start (R4: no goal drift).
  IF OLD.status <> 'PENDING' AND (NEW.description <> OLD.description OR NEW.instructions <> OLD.instructions
     OR NEW.input_refs <> OLD.input_refs) THEN
    RAISE EXCEPTION 'task % description, instructions and inputs are fixed once it leaves PENDING', OLD.id USING ERRCODE = 'WF002';
  END IF;

  -- Counters only move forward. provider_attempt restarts with each new claim.
  IF NEW.task_attempt < OLD.task_attempt OR NEW.correction_round < OLD.correction_round
     OR NEW.unstarted_expiries < OLD.unstarted_expiries
     OR (NEW.provider_attempt < OLD.provider_attempt AND NOT (OLD.status = 'READY' AND NEW.status = 'CLAIMED')) THEN
    RAISE EXCEPTION 'task % retry counters cannot decrease', OLD.id USING ERRCODE = 'WF003';
  END IF;

  -- Fence tokens never go back and change only on claim.
  IF OLD.fence_token IS NOT NULL AND (NEW.fence_token IS NULL OR NEW.fence_token < OLD.fence_token) THEN
    RAISE EXCEPTION 'task % fence token cannot decrease or be cleared', OLD.id USING ERRCODE = 'WF004';
  END IF;
  IF NEW.fence_token IS DISTINCT FROM OLD.fence_token AND NOT (OLD.status = 'READY' AND NEW.status = 'CLAIMED') THEN
    RAISE EXCEPTION 'task % fence token can only change when it is claimed', OLD.id USING ERRCODE = 'WF004';
  END IF;

  IF NEW.completion_kind IS DISTINCT FROM OLD.completion_kind AND NEW.status <> 'COMPLETED' THEN
    RAISE EXCEPTION 'completion_kind is set only on completion' USING ERRCODE = 'WF005';
  END IF;

  IF NEW.status = OLD.status THEN
    -- Same-status updates: heartbeat, counters, refs, priority. The holder
    -- and token cannot change, and an expired lease cannot be revived.
    IF NEW.lease_owner IS DISTINCT FROM OLD.lease_owner THEN
      RAISE EXCEPTION 'task % lease owner can only change through a claim', OLD.id USING ERRCODE = 'WF006';
    END IF;
    IF NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at AND OLD.lease_expires_at <= now_ts THEN
      RAISE EXCEPTION 'task % lease has expired and cannot be extended', OLD.id USING ERRCODE = 'WF006';
    END IF;
    IF NEW.blocked_reason IS DISTINCT FROM OLD.blocked_reason OR NEW.failure IS DISTINCT FROM OLD.failure
       OR NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason THEN
      RAISE EXCEPTION 'task % outcome fields change only with a status change', OLD.id USING ERRCODE = 'WF005';
    END IF;
    NEW.last_actor := current_user;
    NEW.updated_at := now_ts;
    RETURN NEW;
  END IF;

  -- R7: no new work for an objective that has ended. PARTIAL objectives still run.
  IF NEW.status IN ('READY','CLAIMED','IN_PROGRESS') THEN
    SELECT status INTO obj_status FROM wf.objectives WHERE id = OLD.objective_id;
    IF obj_status IN ('CANCELLED','FAILED','COMPLETED') THEN
      RAISE EXCEPTION 'objective % is %, so task % cannot move to %', OLD.objective_id, obj_status, OLD.id, NEW.status USING ERRCODE = 'WF041';
    END IF;
  END IF;

  -- Guards per transition.
  IF NEW.status = 'READY' AND OLD.status IN ('PENDING','BLOCKED') THEN
    SELECT count(*) INTO pending_deps
      FROM wf.task_dependencies d JOIN wf.tasks u ON u.id = d.depends_on
     WHERE d.task_id = OLD.id AND u.status <> 'COMPLETED';
    IF pending_deps > 0 THEN
      RAISE EXCEPTION 'task % has % dependencies not COMPLETED', OLD.id, pending_deps USING ERRCODE = 'WF030';
    END IF;
    IF OLD.status = 'BLOCKED' AND OLD.blocked_reason = 'upstream_failed' THEN
      RAISE EXCEPTION 'task % is blocked by a failed upstream task; it can only be cancelled or failed', OLD.id USING ERRCODE = 'WF031';
    END IF;
  END IF;

  IF OLD.status = 'READY' AND NEW.status = 'CLAIMED' THEN
    IF NEW.fence_token IS NULL OR NEW.fence_token <= COALESCE(OLD.fence_token, 0) THEN
      RAISE EXCEPTION 'claim of task % needs a fence token greater than %', OLD.id, OLD.fence_token USING ERRCODE = 'WF032';
    END IF;
    IF NEW.lease_expires_at <= now_ts THEN
      RAISE EXCEPTION 'claim of task % has a lease that is already expired', OLD.id USING ERRCODE = 'WF032';
    END IF;
  END IF;

  IF OLD.status = 'CLAIMED' AND NEW.status = 'IN_PROGRESS' THEN
    IF NEW.lease_owner <> OLD.lease_owner OR OLD.lease_expires_at <= now_ts THEN
      RAISE EXCEPTION 'task % can only start under the live lease of its claimant', OLD.id USING ERRCODE = 'WF033';
    END IF;
    NEW.started_at := now_ts;
  END IF;

  IF OLD.status = 'CLAIMED' AND NEW.status = 'READY' THEN
    IF OLD.lease_expires_at > now_ts THEN
      RAISE EXCEPTION 'task % lease has not expired; it cannot be reclaimed', OLD.id USING ERRCODE = 'WF034';
    END IF;
    IF NEW.unstarted_expiries <> OLD.unstarted_expiries + 1 OR NEW.task_attempt <> OLD.task_attempt THEN
      RAISE EXCEPTION 'unstarted reclaim of task % must add one unstarted expiry and no task attempt', OLD.id USING ERRCODE = 'WF034';
    END IF;
    IF NEW.unstarted_expiries >= NEW.max_unstarted_expiries THEN
      RAISE EXCEPTION 'task % reached max unstarted expiries (%); it must be FAILED', OLD.id, NEW.max_unstarted_expiries USING ERRCODE = 'WF035';
    END IF;
  END IF;

  IF OLD.status = 'IN_PROGRESS' AND NEW.status = 'READY' THEN
    IF NEW.task_attempt <> OLD.task_attempt + 1 THEN
      RAISE EXCEPTION 'requeue of task % must consume exactly one task attempt', OLD.id USING ERRCODE = 'WF036';
    END IF;
    IF NEW.task_attempt >= NEW.max_task_attempts THEN
      RAISE EXCEPTION 'task % reached max task attempts (%); it must be FAILED', OLD.id, NEW.max_task_attempts USING ERRCODE = 'WF035';
    END IF;
  END IF;

  IF OLD.status = 'IN_PROGRESS' AND NEW.status = 'REVIEW' AND OLD.lease_expires_at <= now_ts THEN
    RAISE EXCEPTION 'task % lease expired; the deliverable is rejected as a stale write', OLD.id USING ERRCODE = 'WF037';
  END IF;

  IF OLD.status = 'REVIEW' AND NEW.status = 'READY' THEN
    IF NEW.correction_round <> OLD.correction_round + 1 THEN
      RAISE EXCEPTION 'correction of task % must add exactly one correction round', OLD.id USING ERRCODE = 'WF038';
    END IF;
  END IF;

  IF NEW.status = 'COMPLETED' THEN
    IF NEW.completion_kind = 'verified' AND NEW.verification_method = 'none' THEN
      RAISE EXCEPTION 'task % has verification method none; completion must be policy_pass, not verified', OLD.id USING ERRCODE = 'WF039';
    END IF;
    IF NEW.completion_kind = 'policy_pass' AND NEW.verification_method <> 'none' THEN
      RAISE EXCEPTION 'task % has verification method %; policy_pass applies only to method none', OLD.id, NEW.verification_method USING ERRCODE = 'WF039';
    END IF;
    IF NEW.completion_kind = 'accepted_with_caveats' AND NOT EXISTS (
         SELECT 1 FROM wf.approvals a
          WHERE a.task_id = OLD.id AND a.kind = 'accept_with_caveats' AND a.status = 'APPROVED') THEN
      RAISE EXCEPTION 'task % can be accepted with caveats only after a recorded human approval', OLD.id USING ERRCODE = 'WF040';
    END IF;
    IF OLD.status = 'BLOCKED' AND (OLD.blocked_reason <> 'escalated' OR NEW.completion_kind <> 'accepted_with_caveats') THEN
      RAISE EXCEPTION 'a blocked task completes only when escalated and accepted with caveats' USING ERRCODE = 'WF040';
    END IF;
  END IF;

  IF NEW.status IN ('COMPLETED','FAILED','CANCELLED') THEN
    NEW.finished_at := now_ts;
  END IF;
  IF NEW.status <> 'BLOCKED' THEN
    NEW.blocked_reason := NULL;
    NEW.blocked_detail := NULL;
  END IF;
  NEW.last_actor := current_user;
  NEW.updated_at := now_ts;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION wf.task_after_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO wf.task_events (task_id, objective_id, event, to_status, actor, detail)
    VALUES (NEW.id, NEW.objective_id, 'created', NEW.status, NEW.last_actor, jsonb_build_object('agent', NEW.agent_definition_id));
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO wf.task_events (task_id, objective_id, event, from_status, to_status, actor, detail)
    VALUES (NEW.id, NEW.objective_id, 'transition', OLD.status, NEW.status, NEW.last_actor, jsonb_build_object(
      'fence_token', NEW.fence_token, 'lease_owner', COALESCE(NEW.lease_owner, OLD.lease_owner),
      'task_attempt', NEW.task_attempt, 'provider_attempt', NEW.provider_attempt,
      'correction_round', NEW.correction_round, 'unstarted_expiries', NEW.unstarted_expiries,
      'blocked_reason', NEW.blocked_reason, 'completion_kind', NEW.completion_kind));
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION wf.dependency_before_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; u wf.tasks%ROWTYPE;
BEGIN
  -- R1: FOR UPDATE conflicts with the status UPDATE that promotes the task, so
  -- a promotion either waits for this insert (and then sees the dependency) or
  -- commits first (and this insert sees READY and refuses).
  SELECT * INTO t FROM wf.tasks WHERE id = NEW.task_id FOR UPDATE;
  SELECT * INTO u FROM wf.tasks WHERE id = NEW.depends_on;
  IF t.objective_id IS DISTINCT FROM u.objective_id THEN
    RAISE EXCEPTION 'dependencies must stay within one objective' USING ERRCODE = 'WF050';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.deps:' || t.objective_id::text, 0));
  IF t.status <> 'PENDING' THEN
    RAISE EXCEPTION 'dependencies can only be added to a PENDING task (task % is %)', t.id, t.status USING ERRCODE = 'WF051';
  END IF;
  IF u.status IN ('FAILED','CANCELLED') THEN
    RAISE EXCEPTION 'task % cannot depend on % because it is %; it could never run', t.id, u.id, u.status USING ERRCODE = 'WF053';
  END IF;
  IF EXISTS (
    WITH RECURSIVE reach(id) AS (
      SELECT d.depends_on FROM wf.task_dependencies d WHERE d.task_id = NEW.depends_on
      UNION
      SELECT d.depends_on FROM wf.task_dependencies d JOIN reach r ON d.task_id = r.id
    )
    SELECT 1 FROM reach WHERE id = NEW.task_id
  ) THEN
    RAISE EXCEPTION 'dependency % -> % would create a cycle', NEW.task_id, NEW.depends_on USING ERRCODE = 'WF052';
  END IF;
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

-- R4: objectives are what every task carries verbatim. Only lifecycle fields change,
-- terminal objectives never change, and a cancellation request cannot be withdrawn.
CREATE FUNCTION wf.objective_guard() RETURNS trigger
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
CREATE TRIGGER objectives_guard BEFORE UPDATE OR DELETE ON wf.objectives
  FOR EACH ROW EXECUTE FUNCTION wf.objective_guard();
REVOKE EXECUTE ON FUNCTION wf.objective_guard() FROM PUBLIC;
