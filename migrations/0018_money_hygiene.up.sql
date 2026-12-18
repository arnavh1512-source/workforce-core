-- 0018: money and model hygiene (improvement pass, batch 4; ADR-0026).
--   * gate "spend_caps" (observe until a person promotes it): per-task and
--     per-client spend caps at a multiple of a normal run. Observe records an
--     alert; enforce stops the run.
--   * wf.spend_totals: what a task (all attempts) and its client (this
--     calendar month, UTC) have spent, and the spend_caps gate's mode.
--     Read-only, like objective_budget.
-- Rollback: 0018_money_hygiene.down.sql.
INSERT INTO wf.gates (id, method, mode, created_by) VALUES ('spend_caps', 'none', 'observe', 'migration 0018');

CREATE FUNCTION wf.spend_totals(p_task uuid) RETURNS TABLE (task_usd numeric, project_month_usd numeric, caps_mode text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT COALESCE((SELECT sum(u.cost_usd) FROM wf.usage_records u WHERE u.task_id = p_task), 0),
         COALESCE((SELECT sum(u.cost_usd) FROM wf.usage_records u JOIN wf.objectives o ON o.id = u.objective_id
                    WHERE o.project_id = (SELECT o2.project_id FROM wf.tasks t JOIN wf.objectives o2 ON o2.id = t.objective_id WHERE t.id = p_task)
                      AND u.created_at >= date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'), 0),
         (SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps')
$$;
REVOKE EXECUTE ON FUNCTION wf.spend_totals(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.spend_totals(uuid) TO wf_worker, wf_orchestrator, wf_human;

-- The console (wf_human) sees spend-cap alerts through this view only, not the whole audit log.
CREATE VIEW wf.spend_cap_alerts AS
  SELECT id, subject AS task_id, detail, at FROM wf.audit_log WHERE action = 'spend_cap_alert';
GRANT SELECT ON wf.spend_cap_alerts TO wf_human, wf_orchestrator;
