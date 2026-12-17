-- 0005: resume only crashed executions.
-- Found by the M2 correction-loop integration test: after a correction round
-- the engine resumed the previous, finished attempt's checkpoint, so the agent
-- never saw the reviewer's feedback. A checkpoint is now offered for resume
-- only if its fence token is newer than the last execution that ended cleanly.
-- Rollback: 0005_resume_only_crashes.down.sql restores the 0004 bodies and drops the column.

ALTER TABLE wf.tasks ADD COLUMN last_clean_end_fence bigint;

CREATE OR REPLACE FUNCTION wf.submit_output(p_task uuid, p_worker text, p_fence bigint, p_content jsonb, p_trust text,
                                 p_provider_attempts integer DEFAULT 0) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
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
END $$;

CREATE OR REPLACE FUNCTION wf.fail_attempt(p_task uuid, p_worker text, p_fence bigint, p_failure jsonb, p_retryable boolean,
                                p_provider_attempts integer DEFAULT 0) RETURNS wf.task_status
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; pa integer;
BEGIN
  PERFORM wf._set_actor('fail_attempt', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  pa := LEAST(GREATEST(t.provider_attempt, p_provider_attempts), t.max_provider_attempts);
  IF t.status = 'CLAIMED' THEN
    -- Never started; move it through IN_PROGRESS so the attempt is counted.
    UPDATE wf.tasks SET status = 'IN_PROGRESS' WHERE id = p_task;
  END IF;
  IF p_retryable AND t.task_attempt + 1 < t.max_task_attempts THEN
    UPDATE wf.tasks SET status = 'READY', task_attempt = task_attempt + 1, provider_attempt = pa, last_clean_end_fence = p_fence,
                        lease_owner = NULL, lease_expires_at = NULL WHERE id = p_task;
    RETURN 'READY';
  END IF;
  UPDATE wf.tasks SET status = 'FAILED', task_attempt = LEAST(task_attempt + 1, max_task_attempts), provider_attempt = pa, last_clean_end_fence = p_fence,
                      lease_owner = NULL, lease_expires_at = NULL,
                      failure = p_failure || jsonb_build_object('retryable', p_retryable, 'attempts_exhausted', p_retryable)
   WHERE id = p_task;
  PERFORM wf._propagate_failure(p_task);
  PERFORM wf._refresh_objective(t.objective_id);
  RETURN 'FAILED';
END $$;

CREATE OR REPLACE FUNCTION wf.block_task(p_task uuid, p_worker text, p_fence bigint, p_reason wf.blocked_reason, p_detail text,
                              p_provider_attempts integer DEFAULT 0) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  IF p_reason IN ('upstream_failed','escalated') THEN
    RAISE EXCEPTION 'a worker cannot block a task with reason %', p_reason USING ERRCODE = 'WF073';
  END IF;
  PERFORM wf._set_actor('block_task', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = p_reason, blocked_detail = left(p_detail, 2000), last_clean_end_fence = p_fence,
                      lease_owner = NULL, lease_expires_at = NULL,
                      provider_attempt = LEAST(GREATEST(provider_attempt, p_provider_attempts), max_provider_attempts)
   WHERE id = p_task;
  PERFORM wf._refresh_objective(t.objective_id);
END $$;

CREATE OR REPLACE FUNCTION wf.task_context(p_task uuid, p_worker text, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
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
END $$;
