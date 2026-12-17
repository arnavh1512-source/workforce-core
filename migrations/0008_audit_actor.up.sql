-- 0008: audit_event never depends on the transaction-local wf.actor setting.
-- Found by the M3 chaos tests: on a fresh connection the setting does not
-- exist, session_user || '/' || NULL is NULL, and the insert violated the
-- NOT NULL actor column. The worker's audit sink swallowed those failures, so
-- some audit events could be silently lost (the sink now reports them).
-- Rollback: 0008_audit_actor.down.sql restores the 0004 body.
CREATE OR REPLACE FUNCTION wf.audit_event(p_action text, p_subject text, p_detail jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (session_user || '/audit_event', p_action, p_subject, COALESCE(p_detail, '{}'));
$$;
