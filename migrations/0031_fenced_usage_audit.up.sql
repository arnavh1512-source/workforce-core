-- Task-scoped unpriced usage must be written under the same lock that
-- validates the lease. Derive attribution from the locked row.
CREATE FUNCTION wf.audit_unpriced_usage(p_task uuid, p_worker text, p_fence bigint, p_detail jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  IF jsonb_typeof(p_detail) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'expected an unpriced usage object' USING ERRCODE = 'WF074';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (session_user || '/audit_unpriced_usage', 'unpriced_provider_usage', t.id::text,
          (p_detail - 'costUsd') || jsonb_build_object('objectiveId', t.objective_id,
              'worker', t.lease_owner, 'fenceToken', t.fence_token::text));
END $$;
REVOKE EXECUTE ON FUNCTION wf.audit_unpriced_usage(uuid, text, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.audit_unpriced_usage(uuid, text, bigint, jsonb) TO wf_worker;

-- The planner and verifier use objective subjects, never task subjects.
-- Do not let the general audit function bypass the worker fence.
CREATE OR REPLACE FUNCTION wf.audit_event(p_action text, p_subject text, p_detail jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF p_action = 'unpriced_provider_usage' THEN
    IF NOT EXISTS (SELECT 1 FROM wf.objectives WHERE id = p_subject::uuid) THEN
      RAISE EXCEPTION 'task usage requires a fenced worker audit' USING ERRCODE = 'WF074';
    END IF;
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (session_user || '/audit_event', p_action, p_subject, COALESCE(p_detail, '{}'));
END $$;
