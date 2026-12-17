-- 0002: database roles and privileges (ADR-0013).
-- Roles are cluster-wide objects. They are created if missing and are NOT
-- dropped on rollback, because other databases in the cluster (for example
-- test databases) may use them. Rollback revokes everything granted here.

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['wf_worker','wf_orchestrator','wf_verifier','wf_human'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', r);
    END IF;
  END LOOP;
END $$;

-- Nothing is callable or visible by default.
REVOKE ALL ON SCHEMA wf FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA wf FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA wf FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA wf FROM PUBLIC;
-- Per-schema default privileges can only add grants, so the PUBLIC execute
-- default is revoked role-wide for the migration owner in this database.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

GRANT USAGE ON SCHEMA wf TO wf_worker, wf_orchestrator, wf_verifier, wf_human;

-- Workers (producers): read only. Results are written in M2 through
-- fenced SECURITY DEFINER functions, never by direct table writes.
GRANT SELECT ON wf.tasks, wf.acceptance_criteria TO wf_worker;

-- Verifiers: read tasks and criteria; no writes in M0.
GRANT SELECT ON wf.tasks, wf.acceptance_criteria TO wf_verifier;

-- Orchestrator: persists validated plans (objectives, tasks, dependencies,
-- acceptance criteria) and requests approvals. It cannot UPDATE tasks
-- directly; state transitions arrive in M2 as SECURITY DEFINER functions.
GRANT SELECT, INSERT ON wf.objectives, wf.tasks, wf.task_dependencies, wf.acceptance_criteria TO wf_orchestrator;
GRANT SELECT ON wf.task_events, wf.approvals, wf.task_transition_rules TO wf_orchestrator;
GRANT INSERT (objective_id, task_id, kind, summary) ON wf.approvals TO wf_orchestrator;
GRANT INSERT ON wf.audit_log TO wf_orchestrator;
GRANT USAGE ON SEQUENCE wf.audit_log_id_seq TO wf_orchestrator;

-- Humans: decide approvals (only status and rationale are updatable) and read state.
GRANT SELECT ON wf.objectives, wf.tasks, wf.task_events, wf.approvals, wf.acceptance_criteria TO wf_human;
GRANT UPDATE (status, rationale) ON wf.approvals TO wf_human;

-- Statement timeouts per role in this database. They take effect for
-- sessions that log in as these roles (M2 connects that way).
DO $$
BEGIN
  EXECUTE format('ALTER ROLE wf_worker IN DATABASE %I SET statement_timeout = %L', current_database(), '5s');
  EXECUTE format('ALTER ROLE wf_verifier IN DATABASE %I SET statement_timeout = %L', current_database(), '5s');
  EXECUTE format('ALTER ROLE wf_orchestrator IN DATABASE %I SET statement_timeout = %L', current_database(), '10s');
  EXECUTE format('ALTER ROLE wf_human IN DATABASE %I SET statement_timeout = %L', current_database(), '30s');
  EXECUTE format('ALTER ROLE wf_worker IN DATABASE %I SET idle_in_transaction_session_timeout = %L', current_database(), '15s');
  EXECUTE format('ALTER ROLE wf_orchestrator IN DATABASE %I SET idle_in_transaction_session_timeout = %L', current_database(), '15s');
END $$;
