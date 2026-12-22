-- Rollback of 0036. Refused while calls without an objective are recorded:
-- dropping their client would destroy the record of money spent.
-- The blocked_reason value 'spend_cap' stays (PostgreSQL cannot drop it);
-- tasks still blocked with it are moved to provider_unavailable.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM wf.usage_records WHERE objective_id IS NULL) THEN
    RAISE EXCEPTION 'usage without an objective is recorded; export and remove it before rolling back 0036';
  END IF;
END $$;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM wf.tasks WHERE status = 'BLOCKED' AND blocked_reason::text = 'spend_cap' LOOP
    UPDATE wf.tasks SET status = 'READY' WHERE id = r.id;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION wf.spend_totals(p_task uuid) RETURNS TABLE (task_usd numeric, project_month_usd numeric, caps_mode text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT sum(u.cost_usd) FROM wf.usage_records u WHERE u.task_id = p_task), 0),
         COALESCE((SELECT sum(u.cost_usd) FROM wf.usage_records u JOIN wf.objectives o ON o.id = u.objective_id
                    WHERE o.project_id = (SELECT o2.project_id FROM wf.tasks t JOIN wf.objectives o2 ON o2.id = t.objective_id WHERE t.id = p_task)
                      AND u.created_at >= date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'), 0),
         (SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps')
$$;

DROP VIEW wf.spend_month_events;
DROP FUNCTION wf.spend_held_reviews(uuid);
DROP FUNCTION wf.spend_review_held(uuid);
DROP FUNCTION wf.spend_review_hold(uuid, text);
DROP FUNCTION wf.spend_month_overview(text[]);
DROP FUNCTION wf.set_project_spend_cap(text, numeric, text, text);
DROP FUNCTION wf.block_task_spend_cap(uuid, text, bigint, text, integer);
DROP FUNCTION wf.spend_settle(uuid, text, uuid, uuid, bigint, text, text, integer, integer, integer, integer, numeric, text);
DROP FUNCTION wf.spend_release(uuid);
DROP FUNCTION wf.spend_reserve(text, text, text, numeric, integer);
DROP FUNCTION wf._month_spent(text);
DROP FUNCTION wf._spend_cap(text);
DROP FUNCTION wf._month_start();
DROP FUNCTION wf.default_spend_cap_usd();
DROP TABLE wf.spend_review_holds;
DROP TABLE wf.spend_warnings;
DROP TABLE wf.spend_reservations;
DROP TABLE wf.project_spend_caps;
DROP TRIGGER usage_records_project ON wf.usage_records;
DROP FUNCTION wf.usage_project_fill();
DROP INDEX wf.usage_records_month_idx;
ALTER TABLE wf.usage_records DROP CONSTRAINT usage_records_owner;
ALTER TABLE wf.usage_records DROP COLUMN project_id;
ALTER TABLE wf.usage_records ALTER COLUMN objective_id SET NOT NULL;
