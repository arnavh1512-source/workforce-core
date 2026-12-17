-- 0013: scheduled objectives, once per period (ADR-0024).
-- A scheduler creates "one objective per project per schedule per period".
-- The run row and the objective are written in one transaction, and the
-- primary key makes a second creation for the same period impossible, across
-- restarts and concurrent schedulers. Append-only.
-- Rollback: 0013_schedule_runs.down.sql.

CREATE TABLE wf.schedule_runs (
  project_id   text NOT NULL,
  schedule_id  text NOT NULL CHECK (schedule_id ~ '^[a-z][a-z0-9_]{0,40}$'),
  period_key   text NOT NULL CHECK (period_key ~ '^[0-9A-Za-z-]{4,20}$'),
  objective_id uuid NOT NULL REFERENCES wf.objectives(id),
  created_by   text NOT NULL DEFAULT current_user,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, schedule_id, period_key)
);
CREATE TRIGGER schedule_runs_append_only BEFORE UPDATE OR DELETE ON wf.schedule_runs FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

GRANT SELECT, INSERT ON wf.schedule_runs TO wf_orchestrator;
GRANT SELECT ON wf.schedule_runs TO wf_human;
