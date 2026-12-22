-- 0032: usage of a model without a verified price is recorded against the task
-- lease that spent it. Like record_usage (0004), it is recorded even when the
-- lease has been lost since: the money was spent. The fence token must be one
-- issued to this worker for this task, and attribution comes from the
-- database, never from the caller. Returns whether the lease is still held, so
-- a stale worker can stop.
-- Rollback: 0032_unpriced_usage_audit.down.sql.
CREATE FUNCTION wf.audit_unpriced_usage(p_task uuid, p_worker text, p_fence bigint, p_detail jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; held boolean;
BEGIN
  IF jsonb_typeof(p_detail) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'expected an unpriced usage object' USING ERRCODE = 'WF074';
  END IF;
  -- No lock: recording never waits for, or fails because of, a newer holder.
  SELECT * INTO t FROM wf.tasks WHERE id = p_task;
  IF NOT EXISTS (SELECT 1 FROM wf.task_events e
                  WHERE e.task_id = p_task AND e.to_status = 'CLAIMED'
                    AND e.detail->>'fence_token' = p_fence::text AND e.detail->>'lease_owner' = p_worker) THEN
    RAISE EXCEPTION 'usage for task % does not match a lease issued to %', p_task, p_worker USING ERRCODE = 'WF074';
  END IF;
  held := COALESCE(t.fence_token = p_fence AND t.lease_owner = p_worker AND t.status = 'IN_PROGRESS'
                   AND t.lease_expires_at > clock_timestamp(), false);
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (session_user || '/audit_unpriced_usage', 'unpriced_provider_usage', t.id::text,
          (p_detail - 'costUsd') || jsonb_build_object('objectiveId', t.objective_id, 'worker', p_worker,
              'fenceToken', p_fence::text, 'leaseHeld', held));
  RETURN held;
END $$;
REVOKE EXECUTE ON FUNCTION wf.audit_unpriced_usage(uuid, text, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.audit_unpriced_usage(uuid, text, bigint, jsonb) TO wf_worker;

-- The planner and verifier record unpriced usage on the objective. The general
-- audit function must not be a way around the lease check above.
CREATE OR REPLACE FUNCTION wf.audit_event(p_action text, p_subject text, p_detail jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF p_action = 'unpriced_provider_usage' AND NOT EXISTS (SELECT 1 FROM wf.objectives WHERE id::text = p_subject) THEN
    RAISE EXCEPTION 'task usage must be recorded with audit_unpriced_usage' USING ERRCODE = 'WF074';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (session_user || '/audit_event', p_action, p_subject, COALESCE(p_detail, '{}'));
END $$;
