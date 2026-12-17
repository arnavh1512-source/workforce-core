-- Rollback of 0002: revoke every privilege and setting granted in 0002.
-- The roles themselves are kept (cluster-wide; see the up migration).
REVOKE ALL ON ALL TABLES IN SCHEMA wf FROM wf_worker, wf_orchestrator, wf_verifier, wf_human;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA wf FROM wf_worker, wf_orchestrator, wf_verifier, wf_human;
REVOKE ALL ON SCHEMA wf FROM wf_worker, wf_orchestrator, wf_verifier, wf_human;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
DO $$
BEGIN
  EXECUTE format('ALTER ROLE wf_worker IN DATABASE %I RESET ALL', current_database());
  EXECUTE format('ALTER ROLE wf_verifier IN DATABASE %I RESET ALL', current_database());
  EXECUTE format('ALTER ROLE wf_orchestrator IN DATABASE %I RESET ALL', current_database());
  EXECUTE format('ALTER ROLE wf_human IN DATABASE %I RESET ALL', current_database());
END $$;
