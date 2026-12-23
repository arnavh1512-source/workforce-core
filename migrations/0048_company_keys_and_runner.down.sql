-- Rollback of 0048: keys, setups and jobs are dropped. Results stay. The role wf_runner is not dropped.
DROP TRIGGER workspace_job_made ON wf.diag_reports;
DROP TRIGGER workspace_job_made ON wf.sales_drafts;
DROP TRIGGER workspace_job_made ON wf.project_documents;
DROP TRIGGER workspace_job_asked ON wf.ws_asks;
CREATE OR REPLACE FUNCTION wf._rs_row(r wf.ws_results) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (r).id, 'department', (r).department, 'departmentName', wf._ws_department_name((r).company, (r).department),
    'kind', (r).kind, 'title', (r).title, 'answer', COALESCE((r).edited->>'answer', (r).answer), 'agent', (r).agent, 'level', (r).level,
    'madeAt', (r).made_at, 'arrivedAt', (r).arrived_at, 'status', (r).status, 'adminsOnly', (r).admins_only, 'changed', (r).edited IS NOT NULL)
$$;
CREATE OR REPLACE FUNCTION wf._rs_line(a wf.ws_asks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (a).id, 'department', (a).department, 'departmentName', wf._ws_department_name((a).company, (a).department),
    'question', (a).question, 'by', wf._rs_person((a).company, (a).asked_by), 'at', (a).created_at, 'regular', (a).schedule_id IS NOT NULL,
    'state', CASE WHEN (a).state <> 'done' THEN (a).state
                  WHEN e.state = 'delivered' THEN 'arrived' WHEN e.state = 'returned' THEN 'sent_back' WHEN e.state = 'withdrawn' THEN 'cancelled' ELSE 'being_carried' END,
    'result', (SELECT r.id FROM wf.ws_results r WHERE r.errand_id = e.id AND r.removed_at IS NULL))
    FROM (SELECT 1) one LEFT JOIN wf.ws_errands e ON e.company = (a).company AND e.maker = 'ask' AND e.ref = (a).id::text || '/' || (a).returns
$$;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_wr_|wr_|workspace_job_|ws_ai_key|ws_runner_|ws_sales_|ws_spend_cap_enforced$|ws_owner_ai_keys$)' LOOP
    EXECUTE format('DROP FUNCTION %s', f.sig);
  END LOOP;
END $$;
-- Asks an agent had taken go back to waiting.
UPDATE wf.ws_asks SET state = 'asked', lease_until = NULL WHERE state = 'working';
DROP TABLE wf.ws_job_made, wf.ws_jobs, wf.ws_runner_setups, wf.ws_ai_keys;
DROP SEQUENCE wf.ws_job_fence_seq;
REVOKE USAGE ON SCHEMA wf FROM wf_runner;
