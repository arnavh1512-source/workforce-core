-- 0021: review separation and the sandbox gate (improvement pass, add-on C and D; ADR-0026, ADR-0027).
--   * gate "sandbox_required" (observe until a person promotes it): a runner
--     with real client data configured needs an attested sandbox.
--   * gate "locked_rules" (observe until promoted): the verifier's rules (its
--     definition and the registered checks' code) must match the copy a
--     person locked. Only wf_human can lock a copy; locks are append-only.
-- Rollback: 0021_separation_and_sandbox.down.sql.
INSERT INTO wf.gates (id, method, mode, created_by) VALUES
  ('sandbox_required', 'none', 'observe', 'migration 0021'),
  ('locked_rules', 'verifier_agent', 'observe', 'migration 0021');

CREATE TABLE wf.rule_locks (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,39}$'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  locked_by   text NOT NULL,
  locked_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX rule_locks_name ON wf.rule_locks (name, id DESC);

CREATE FUNCTION wf.rule_locks_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  RAISE EXCEPTION 'rule locks are append-only; lock a new copy instead' USING ERRCODE = 'WF103';
END $$;
CREATE TRIGGER rule_locks_append_only BEFORE UPDATE OR DELETE ON wf.rule_locks FOR EACH ROW EXECUTE FUNCTION wf.rule_locks_guard();

CREATE FUNCTION wf.lock_rules(p_name text, p_fingerprint text, p_note text DEFAULT '') RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE id_ bigint;
BEGIN
  INSERT INTO wf.rule_locks (name, fingerprint, note, locked_by) VALUES (p_name, p_fingerprint, left(p_note, 500), wf._actor()) RETURNING id INTO id_;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'rules_locked', p_name, jsonb_build_object('fingerprint', p_fingerprint, 'note', p_note));
  RETURN id_;
END $$;
REVOKE EXECUTE ON FUNCTION wf.lock_rules(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.lock_rules(text, text, text) TO wf_human;

CREATE FUNCTION wf.rule_lock(p_name text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT fingerprint FROM wf.rule_locks WHERE name = p_name ORDER BY id DESC LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION wf.rule_lock(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.rule_lock(text) TO wf_orchestrator, wf_human;
GRANT SELECT ON wf.rule_locks TO wf_human;
