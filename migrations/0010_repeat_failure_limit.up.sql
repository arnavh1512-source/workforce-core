-- 0010: configurable repeated-failure threshold (per objective).
-- The repeated-failure rule of 0009 escalated when the same criteria failed
-- in two rounds running. The number of rounds is now the objective's
-- repeat_failure_limit (default 2, the 0009 behaviour; at least 2).
-- Rollback: 0010_repeat_failure_limit.down.sql.

ALTER TABLE wf.objectives ADD COLUMN repeat_failure_limit integer NOT NULL DEFAULT 2
  CHECK (repeat_failure_limit BETWEEN 2 AND 10);
COMMENT ON COLUMN wf.objectives.repeat_failure_limit IS 'escalate when the same criteria fail this many rounds running';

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
     OR NEW.max_agent_spawns <> OLD.max_agent_spawns OR NEW.agents_spawned < OLD.agents_spawned
     OR NEW.max_messages <> OLD.max_messages OR NEW.repeat_failure_limit <> OLD.repeat_failure_limit THEN
    RAISE EXCEPTION 'objective % statement, hard constraints, scope and budgets are immutable', OLD.id USING ERRCODE = 'WF002';
  END IF;
  IF OLD.cancel_requested_at IS NOT NULL AND NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at THEN
    RAISE EXCEPTION 'objective % cancellation request cannot be withdrawn or changed', OLD.id USING ERRCODE = 'WF002';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION wf.review_task(p_task uuid, p_output_version integer, p_gate text, p_decision text,
                               p_method wf.verification_method, p_reasons jsonb, p_failed_criteria text[])
RETURNS wf.task_status LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; g wf.gates%ROWTYPE; o wf.task_outputs%ROWTYPE; latest integer; moved text[];
        lim integer; streak integer; failed text[] := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_failed_criteria, '{}')) x ORDER BY x);
        result wf.task_status; kind text; dec text := p_decision; reasons jsonb := COALESCE(p_reasons, '[]');
BEGIN
  PERFORM wf._set_actor('review_task', NULL);
  IF p_decision NOT IN ('pass','fail','escalate') THEN
    RAISE EXCEPTION 'decision must be pass, fail or escalate' USING ERRCODE = 'WF075';
  END IF;
  PERFORM wf._lock_objective_of(p_task);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF t.status IS DISTINCT FROM 'REVIEW' THEN
    RAISE EXCEPTION 'task % is %, not REVIEW', p_task, t.status USING ERRCODE = 'WF076';
  END IF;
  IF p_method <> t.verification_method THEN
    RAISE EXCEPTION 'task % is verified by %, not %', p_task, t.verification_method, p_method USING ERRCODE = 'WF077';
  END IF;
  SELECT * INTO g FROM wf.gates WHERE id = p_gate;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown gate %', p_gate USING ERRCODE = 'WF095';
  END IF;
  IF g.method <> t.verification_method THEN
    RAISE EXCEPTION 'gate % verifies by %, task % by %', p_gate, g.method, p_task, t.verification_method USING ERRCODE = 'WF077';
  END IF;
  IF g.mode <> 'enforce' AND p_decision <> 'escalate' THEN
    RAISE EXCEPTION 'gate % is in observe mode: record an observation, or escalate', p_gate USING ERRCODE = 'WF095';
  END IF;
  SELECT max(version) INTO latest FROM wf.task_outputs WHERE task_id = p_task;
  IF p_output_version IS DISTINCT FROM latest THEN
    RAISE EXCEPTION 'verdict is for output version % but the current version is %', p_output_version, latest USING ERRCODE = 'WF094';
  END IF;
  SELECT * INTO o FROM wf.task_outputs WHERE task_id = p_task AND version = latest;

  -- Artifact binding: lock the bound artifacts (id order) and check none moved.
  PERFORM 1 FROM wf.artifacts WHERE id::text IN (SELECT jsonb_object_keys(o.artifact_versions)) ORDER BY id FOR SHARE;
  SELECT array_agg(a.name || ' v' || (o.artifact_versions ->> a.id::text) || ' -> v' || a.head_version ORDER BY a.name)
    INTO moved FROM wf.artifacts a
   WHERE a.id::text IN (SELECT jsonb_object_keys(o.artifact_versions))
     AND a.head_version <> (o.artifact_versions ->> a.id::text)::integer;
  IF moved IS NOT NULL THEN
    dec := 'void';
    reasons := to_jsonb(ARRAY['deliverable is void: artifacts changed after submission: ' || array_to_string(moved, ', ')]);
    failed := '{}';
  END IF;

  INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decided_by, gate, enforced, decision, failed_criteria, artifact_versions)
  VALUES (p_task, latest, p_method, dec = 'pass', reasons, wf._actor(), p_gate, true, dec, failed, o.artifact_versions);

  IF dec = 'pass' THEN
    UPDATE wf.tasks SET status = 'COMPLETED',
           completion_kind = CASE WHEN t.verification_method = 'none' THEN 'policy_pass' ELSE 'verified' END::wf.completion_kind
     WHERE id = p_task;
    PERFORM wf._promote_dependents(p_task);
    result := 'COMPLETED';
  ELSIF dec = 'escalate' THEN
    PERFORM wf._escalate(t, CASE WHEN g.mode <> 'enforce' THEN 'gate_in_observe_mode' ELSE 'infeasible' END, reasons);
    result := 'BLOCKED';
  ELSE
    kind := NULL;
    IF dec = 'fail' THEN
      -- Oscillation: this deliverable is identical to an earlier one that failed.
      IF EXISTS (SELECT 1 FROM wf.task_outputs e JOIN wf.verdicts v ON v.task_id = e.task_id AND v.output_version = e.version
                  WHERE e.task_id = p_task AND e.version < latest AND e.deliverable_checksum = o.deliverable_checksum
                    AND v.enforced AND v.decision = 'fail') THEN
        kind := 'oscillation';
        reasons := reasons || to_jsonb(ARRAY['oscillation: output version ' || latest || ' repeats an earlier failed deliverable']);
      ELSE
        -- Repeated failure: the same criteria failed in each of the previous
        -- (repeat_failure_limit - 1) rounds too. The limit is per objective.
        SELECT repeat_failure_limit INTO lim FROM wf.objectives WHERE id = t.objective_id;
        SELECT count(*) INTO streak FROM (
          SELECT v.decision, v.failed_criteria FROM wf.verdicts v
           WHERE v.task_id = p_task AND v.enforced AND v.output_version < latest AND v.decision IN ('fail','void')
           ORDER BY v.id DESC LIMIT lim - 1) r
         WHERE r.decision = 'fail' AND r.failed_criteria = failed;
        IF cardinality(failed) > 0 AND streak = lim - 1 THEN
          kind := 'repeated_failure';
          reasons := reasons || to_jsonb(ARRAY['repeated failure: the same criteria failed in ' || lim || ' rounds running: ' || array_to_string(failed, ', ')]);
        END IF;
      END IF;
    END IF;
    IF kind IS NULL AND t.correction_round < t.max_correction_rounds THEN
      UPDATE wf.tasks SET status = 'READY', correction_round = correction_round + 1 WHERE id = p_task;
      PERFORM wf._post_message(t.objective_id, t.id, 'orchestrator', 'task:' || t.id, 'correction_request',
                               jsonb_build_object('outputVersion', latest, 'round', t.correction_round + 1,
                                                  'reasons', reasons, 'failedCriteria', to_jsonb(failed)),
                               'correction:' || t.id, NULL);
      result := 'READY';
    ELSE
      PERFORM wf._escalate(t, COALESCE(kind, 'correction_limit'), reasons);
      result := 'BLOCKED';
    END IF;
  END IF;
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN result;
END $$;
