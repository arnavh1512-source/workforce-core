-- Rollback of 0015: restore the 0014 resolve_blocked (pg_get_functiondef at 0014), drop the void function, restore the view limit.
CREATE OR REPLACE FUNCTION wf.resolve_blocked(p_task uuid, p_decision text, p_note text, p_version integer)
 RETURNS wf.task_status
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'wf'
AS $function$
DECLARE t wf.tasks%ROWTYPE; caller text := session_user; ver integer; o wf.task_outputs%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('resolve_blocked', NULL);
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status IS DISTINCT FROM 'BLOCKED' THEN
    RAISE EXCEPTION 'task % is %, not BLOCKED', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_version IS NOT NULL AND p_decision <> 'accept_with_caveats' THEN
    RAISE EXCEPTION 'a version is named only when accepting with caveats' USING ERRCODE = 'WF075';
  END IF;
  IF p_decision = 'retry' THEN
    IF t.blocked_reason = 'awaiting_approval' AND COALESCE((
         SELECT a.status FROM wf.approvals a WHERE a.task_id = p_task ORDER BY a.requested_at DESC, a.id DESC LIMIT 1), 'PENDING') <> 'APPROVED' THEN
      RAISE EXCEPTION 'task % is waiting for an approval that has not been granted', p_task USING ERRCODE = 'WF079';
    END IF;
    UPDATE wf.tasks SET status = 'READY' WHERE id = p_task;
  ELSIF p_decision = 'cancel' THEN
    UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = left('decision: ' || COALESCE(p_note, ''), 2000) WHERE id = p_task;
    PERFORM wf._propagate_cancel(p_task, 'decision on ' || p_task);
  ELSIF p_decision = 'fail' THEN
    UPDATE wf.tasks SET status = 'FAILED', failure = jsonb_build_object('reason', 'decision', 'note', p_note) WHERE id = p_task;
    PERFORM wf._propagate_failure(p_task);
  ELSIF p_decision = 'accept_with_caveats' THEN
    ver := COALESCE(p_version, (SELECT max(version) FROM wf.task_outputs WHERE task_id = p_task));
    SELECT * INTO o FROM wf.task_outputs WHERE task_id = p_task AND version = ver;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'task % has no deliverable% to accept', p_task, CASE WHEN p_version IS NULL THEN '' ELSE ' version ' || p_version END
        USING ERRCODE = 'WF078';
    END IF;
    UPDATE wf.tasks SET status = 'COMPLETED', completion_kind = 'accepted_with_caveats' WHERE id = p_task; -- needs an APPROVED approval (WF040)
    INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decided_by, gate, enforced, decision, failed_criteria, artifact_versions)
    VALUES (p_task, ver, 'human', false, jsonb_build_array('accepted with caveats: ' || COALESCE(p_note, '')), wf._actor(),
            'human', true, 'accepted_with_caveats', '{}', o.artifact_versions);
    PERFORM wf._promote_dependents(p_task);
  ELSE
    RAISE EXCEPTION 'decision must be retry, cancel, fail or accept_with_caveats' USING ERRCODE = 'WF075';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'blocked_task_resolved', p_task::text,
          jsonb_build_object('decision', p_decision, 'note', p_note, 'session_user', caller, 'version', ver));
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN (SELECT status FROM wf.tasks WHERE id = p_task);
END $function$
;


DROP FUNCTION wf.operator_void_approval(uuid, text, text);
ALTER TABLE wf.approvals DROP CONSTRAINT approvals_action_view_check,
  ADD CONSTRAINT approvals_action_view_check CHECK (pg_column_size(action_view) <= 65536);
