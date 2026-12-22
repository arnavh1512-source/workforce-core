-- Rollback of 0032: remove the worker audit function and restore the 0008 body of audit_event.
DROP FUNCTION wf.audit_unpriced_usage(uuid, text, bigint, jsonb);

CREATE OR REPLACE FUNCTION wf.audit_event(p_action text, p_subject text, p_detail jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (session_user || '/audit_event', p_action, p_subject, COALESCE(p_detail, '{}'));
$$;
