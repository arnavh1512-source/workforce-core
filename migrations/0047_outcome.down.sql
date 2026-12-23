-- Rollback of 0047 (ADR-0055). Drops every result, its history, the requests and the schedules.
-- Files saved from a result stay. The role wf_carrier is cluster-wide and is not dropped.
DROP TRIGGER outcome_from_diagnosis ON wf.diag_reports;
DROP TRIGGER outcome_from_sales ON wf.sales_drafts;
DROP TRIGGER outcome_from_shop ON wf.project_documents;
DROP TRIGGER outcome_diagnosis_deleted ON wf.diag_reports;
DROP TRIGGER outcome_sales_deleted ON wf.sales_drafts;
DROP TRIGGER outcome_no_files ON wf.ws_files;
DROP TRIGGER outcome_no_parcels ON wf.ws_parcels;
DROP TRIGGER outcome_no_inbox ON wf.ws_inbox_items;
DROP TRIGGER outcome_no_suggestions ON wf.ws_suggestions;
DROP TRIGGER workspace_outcome_company ON wf.ws_companies;
DROP TRIGGER workspace_own_test_guard ON wf.ws_companies;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_rs_|wc_|wa_ask_|outcome_|workspace_outcome|workspace_own_test|workspace_result|frontdesk_hand$|owner_closed_companies$|ws_outcome$|ws_result|ws_ask|ws_schedule|ws_owner_create_test_company$|ws_owner_work$|ws_owner_test_companies$)' LOOP
    EXECUTE format('DROP FUNCTION %s CASCADE', f.sig);
  END LOOP;
END $$;
DROP TABLE wf.ws_frontdesk_reports, wf.ws_asks, wf.ws_schedules, wf.ws_result_lessons, wf.ws_result_changes, wf.ws_receipts, wf.ws_results, wf.ws_errands;
DROP SEQUENCE wf.ws_errand_fence_seq;
REVOKE USAGE ON SCHEMA wf FROM wf_carrier;
ALTER TABLE wf.ws_companies DROP COLUMN own_test;

DELETE FROM wf.ws_notices WHERE kind LIKE 'result\_%';
ALTER TABLE wf.ws_notices DROP CONSTRAINT ws_notices_files,
  ADD CONSTRAINT ws_notices_files CHECK ((kind = 'files_new') = (department IS NOT NULL AND from_change IS NOT NULL));
DELETE FROM wf.ws_memberships WHERE department = 'outcome';
DELETE FROM wf.ws_departments WHERE slug = 'outcome';

CREATE OR REPLACE FUNCTION wf.ws_my_notices(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'at', n.created_at, 'kind', n.kind, 'department', n.department,
            'text', CASE WHEN n.kind = 'files_new' THEN
              CASE n.files WHEN 1 THEN '1 new file' ELSE n.files || ' new files' END || ' in ' || (SELECT d.name FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = n.department) || '.'
            ELSE n.body || CASE
              WHEN n.link IS NULL THEN ''
              WHEN i.used_at IS NOT NULL THEN ' The link was used on ' || wf._ws_time(i.used_at) || ' to set a new password.'
              WHEN i.revoked_at IS NOT NULL THEN ' The link was cancelled before anyone used it.'
              WHEN i.expires_at <= clock_timestamp() THEN ' The link expired without being used.'
              ELSE ' The link has not been used. It works until ' || wf._ws_time(i.expires_at) || '.' END END) ORDER BY n.id), '[]')
            FROM (SELECT x.*, CASE WHEN x.kind = 'files_new' THEN wf._ws_new_files(x) END AS files FROM wf.ws_notices x
                   WHERE x.user_id = me.id AND x.dismissed_at IS NULL AND (x.department IS NULL OR wf._ws_in_department(me, x.department))
                   ORDER BY x.id LIMIT 100) n
            LEFT JOIN wf.ws_invites i ON i.token_hash = n.link
           WHERE n.files IS NULL OR n.files > 0);
END $$;

CREATE OR REPLACE FUNCTION wf.ws_parcel_targets(p_token_hash text, p_from text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_from);
  RETURN jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name),
    'targets', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', x.slug, 'name', x.name) ORDER BY x.position), '[]')
                  FROM wf.ws_departments x WHERE x.company = me.company AND x.slug <> d.slug));
END $$;

CREATE OR REPLACE FUNCTION wf.ws_owner_create_company(p_operator text, p_company text, p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF COALESCE(p_company ~ '^[a-z][a-z0-9-]{1,40}$', false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a company id is 2 to 41 characters: a lower-case letter, then letters, digits or hyphens' USING ERRCODE = 'WF153';
  END IF;
  INSERT INTO wf.ws_companies (project_id, name, created_by) VALUES (p_company, wf._ws_name(p_name), p_operator) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'that company already exists' USING ERRCODE = 'WF154'; END IF;
  INSERT INTO wf.ws_departments (company, slug, name, position)
  SELECT p_company, d.slug, d.name, d.position FROM (VALUES
    ('hr', 'HR', 1), ('finance', 'Finance', 2), ('sales', 'Sales', 3), ('customer_support', 'Customer support', 4), ('legal', 'Legal/Compliance', 5),
    ('it', 'IT', 6), ('procurement', 'Procurement', 7), ('marketing', 'Marketing', 8), ('invoices', 'Invoices', 9), ('reports', 'Reports', 10),
    ('front_desk', 'Front desk', 11), ('inventory', 'Inventory', 12), ('operations', 'Operations', 13)) AS d(slug, name, position);
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'company_created', NULL);
  PERFORM wf._ws_audit('workspace_company_created', p_company, jsonb_build_object('operator', p_operator));
END $$;
