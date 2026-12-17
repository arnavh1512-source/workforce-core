-- Rollback of 0009: restore the 0008 bodies of the replaced functions
-- (taken verbatim from a database at 0008 with pg_get_functiondef), then drop
-- everything 0009 created.

CREATE OR REPLACE FUNCTION wf.objective_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'wf'
AS $function$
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
END $function$
;

CREATE OR REPLACE FUNCTION wf.submit_output(p_task uuid, p_worker text, p_fence bigint, p_content jsonb, p_trust text, p_provider_attempts integer DEFAULT 0)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'wf'
AS $function$
DECLARE v integer; t wf.tasks%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('submit_output', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT COALESCE(max(version), 0) + 1 INTO v FROM wf.task_outputs WHERE task_id = p_task;
  INSERT INTO wf.task_outputs (task_id, version, content, checksum, trust, fence_token, worker)
  VALUES (p_task, v, p_content, md5(p_content::text), p_trust, p_fence, p_worker);
  UPDATE wf.tasks SET status = 'REVIEW', lease_owner = NULL, lease_expires_at = NULL, last_clean_end_fence = p_fence,
         provider_attempt = LEAST(GREATEST(provider_attempt, p_provider_attempts), max_provider_attempts)
   WHERE id = p_task;
  RETURN v;
END $function$
;

CREATE OR REPLACE FUNCTION wf.review_task(p_task uuid, p_decision text, p_method wf.verification_method, p_reasons jsonb)
 RETURNS wf.task_status
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'wf'
AS $function$
DECLARE t wf.tasks%ROWTYPE; v integer; result wf.task_status;
BEGIN
  PERFORM wf._set_actor('review_task', NULL);
  IF p_decision NOT IN ('pass','fail','escalate') THEN
    RAISE EXCEPTION 'decision must be pass, fail or escalate' USING ERRCODE = 'WF075';
  END IF;
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status <> 'REVIEW' THEN
    RAISE EXCEPTION 'task % is %, not REVIEW', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_method <> t.verification_method THEN
    RAISE EXCEPTION 'task % is verified by %, not %', p_task, t.verification_method, p_method USING ERRCODE = 'WF077';
  END IF;
  SELECT max(version) INTO v FROM wf.task_outputs WHERE task_id = p_task;
  INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decided_by)
  VALUES (p_task, v, p_method, p_decision = 'pass', COALESCE(p_reasons, '[]'), wf._actor());
  IF p_decision = 'pass' THEN
    UPDATE wf.tasks SET status = 'COMPLETED',
           completion_kind = CASE WHEN t.verification_method = 'none' THEN 'policy_pass' ELSE 'verified' END::wf.completion_kind
     WHERE id = p_task;
    PERFORM wf._promote_dependents(p_task);
    result := 'COMPLETED';
  ELSIF p_decision = 'fail' AND t.correction_round < t.max_correction_rounds THEN
    UPDATE wf.tasks SET status = 'READY', correction_round = correction_round + 1 WHERE id = p_task;
    result := 'READY';
  ELSE
    UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated',
           blocked_detail = left(CASE WHEN p_decision = 'escalate' THEN 'escalated: ' ELSE 'correction limit reached: ' END
                                 || COALESCE(p_reasons::text, ''), 2000)
     WHERE id = p_task;
    result := 'BLOCKED';
  END IF;
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN result;
END $function$
;

CREATE OR REPLACE FUNCTION wf.task_context(p_task uuid, p_worker text, p_fence bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'wf'
AS $function$
DECLARE t wf.tasks%ROWTYPE; ctx jsonb;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  SELECT jsonb_build_object(
    'taskId', t.id, 'objectiveId', t.objective_id, 'projectId', t.project_id,
    'agent', t.agent_definition_id, 'idempotencyKey', t.idempotency_key,
    'objective', o.statement, 'hardConstraints', o.hard_constraints,
    'description', t.description, 'instructions', t.instructions,
    'taskAttempt', t.task_attempt, 'correctionRound', t.correction_round,
    'acceptanceCriteria', COALESCE((SELECT criteria FROM wf.acceptance_criteria WHERE task_id = t.id), '[]'),
    'inputs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('fromTask', u.id, 'description', u.description,
                                          'trust', op.trust, 'content', op.content) ORDER BY u.created_at, u.id)
        FROM wf.task_dependencies d JOIN wf.tasks u ON u.id = d.depends_on
        JOIN LATERAL (SELECT * FROM wf.task_outputs x WHERE x.task_id = u.id ORDER BY version DESC LIMIT 1) op ON true
       WHERE d.task_id = t.id), '[]'),
    'lastVerdict', (SELECT jsonb_build_object('outputVersion', v.output_version, 'passed', v.passed, 'reasons', v.reasons)
                      FROM wf.verdicts v WHERE v.task_id = t.id ORDER BY v.id DESC LIMIT 1),
    -- Only a crashed execution is resumed: a checkpoint newer than the last
    -- execution that ended cleanly (submitted, failed or blocked).
    'checkpoint', (SELECT jsonb_build_object('seq', c.seq, 'state', c.state, 'taint', c.taint, 'fromFence', c.fence_token)
                     FROM wf.task_checkpoints c
                    WHERE c.task_id = t.id AND c.fence_token > COALESCE(t.last_clean_end_fence, 0)
                    ORDER BY c.seq DESC LIMIT 1))
    INTO ctx FROM wf.objectives o WHERE o.id = t.objective_id;
  RETURN ctx;
END $function$
;

CREATE OR REPLACE FUNCTION wf.resolve_blocked(p_task uuid, p_decision text, p_note text)
 RETURNS wf.task_status
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'wf'
AS $function$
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
END $function$
;


DROP VIEW wf.verdict_validity;
DROP FUNCTION wf.resolve_blocked(uuid, text, text, integer);
DROP FUNCTION wf.review_task(uuid, integer, text, text, wf.verification_method, jsonb, text[]);
DROP FUNCTION wf.record_observation(uuid, integer, text, text, jsonb, text[]);
DROP FUNCTION wf.set_gate_mode(text, text, text);
DROP FUNCTION wf.register_gate(text, wf.verification_method);
DROP FUNCTION wf.human_answer(bigint, text);
DROP FUNCTION wf.orchestrator_message(uuid, uuid, text, wf.message_type, jsonb, text, bigint);
DROP FUNCTION wf.inbox(uuid, text, bigint, bigint);
DROP FUNCTION wf.send_message(uuid, text, bigint, text, wf.message_type, jsonb, text, bigint);
DROP FUNCTION wf._post_message(uuid, uuid, text, text, wf.message_type, jsonb, text, bigint);
DROP FUNCTION wf._escalate(wf.tasks, text, jsonb);
DROP FUNCTION wf._best_attempt(uuid);
DROP FUNCTION wf.artifact_grant(uuid, text, text);
DROP FUNCTION wf.artifact_read(uuid, text, bigint, text, integer);
DROP FUNCTION wf.artifact_write(uuid, text, bigint, text, integer, jsonb, text);
DROP FUNCTION wf.artifact_create(uuid, text, bigint, text, jsonb, text);
DROP FUNCTION wf._can_read_artifact(uuid, uuid, integer);
DROP FUNCTION wf._delivered_version(uuid);
DROP FUNCTION wf._artifact_access(uuid, uuid, text);

ALTER TABLE wf.verdicts DROP COLUMN gate, DROP COLUMN enforced, DROP COLUMN decision,
                        DROP COLUMN failed_criteria, DROP COLUMN artifact_versions;
ALTER TABLE wf.task_outputs DROP COLUMN artifact_versions, DROP COLUMN deliverable_checksum;

DROP TABLE wf.messages;
DROP FUNCTION wf._message_payload_ok(wf.message_type, jsonb);
DROP TYPE wf.message_type;
DROP TABLE wf.gates;
DROP FUNCTION wf.gate_guard();
DROP TABLE wf.artifact_grants;
DROP TABLE wf.artifact_versions;
DROP TABLE wf.artifacts;
DROP FUNCTION wf.artifact_guard();

ALTER TABLE wf.objectives DROP COLUMN max_messages;
