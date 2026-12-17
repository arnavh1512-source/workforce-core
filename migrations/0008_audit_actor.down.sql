-- Rollback of 0008: restore the 0004 body of audit_event.
CREATE OR REPLACE FUNCTION wf.audit_event(p_action text, p_subject text, p_detail jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (session_user || '/' || current_setting('wf.actor', true), p_action, p_subject, COALESCE(p_detail, '{}'));
$$;
