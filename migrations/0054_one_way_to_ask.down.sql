-- Rollback of 0054.
DROP TRIGGER workspace_role_job_due ON wf.ws_asks;
CREATE OR REPLACE FUNCTION wf.workspace_role_job_due() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (NEW.company, 'role', NEW.id) ON CONFLICT (ask_id) DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_role_job_due AFTER INSERT ON wf.ws_asks FOR EACH ROW
  WHEN (NEW.schedule_id IS NOT NULL AND NEW.about_result IS NULL AND NEW.department NOT IN ('finance', 'sales', 'reports', 'front_desk'))
  EXECUTE FUNCTION wf.workspace_role_job_due();
CREATE OR REPLACE FUNCTION wf.ws_tour(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); t wf.ws_tour;
BEGIN
  SELECT * INTO t FROM wf.ws_tour x WHERE x.user_id = me.id;
  RETURN jsonb_build_object('state', COALESCE(t.state, 'active'), 'step', COALESCE(t.step, 'home'), 'dismissed', COALESCE(t.checklist_dismissed, false),
    -- Only a company admin has a list: it is about the whole company.
    'checklist', CASE WHEN me.is_admin THEN jsonb_build_object(
      'people', EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = me.company AND u.id <> me.id AND u.status <> 'disabled'),
      'key', EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = me.company),
      'files', EXISTS (SELECT 1 FROM wf.ws_runner_setups s WHERE s.company = me.company AND (cardinality(s.file_ids) > 0 OR s.info <> '')),
      'task', EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.company = me.company),
      'decision', EXISTS (SELECT 1 FROM wf.ws_result_changes c WHERE c.company = me.company AND c.action IN ('accepted', 'changed', 'not_right'))) END,
    -- Only departments I may open.
    'practice', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', a.department, 'mine', a.asked_by = me.id OR me.is_admin) ORDER BY a.department), '[]')
                   FROM wf.ws_asks a WHERE a.company = me.company AND a.practice AND wf._ws_in_department(me, a.department)));
END $$;
