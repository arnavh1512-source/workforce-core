-- Back to 0064. Checks lose their columns.
DROP FUNCTION wf.ws_file_questions(text, text), wf.ws_departments_used(text), wf.ws_file_check_set(text, uuid, integer, boolean, integer, jsonb, jsonb, text, text[], jsonb);
CREATE OR REPLACE FUNCTION wf._fc_json(me wf.ws_users, p_blob uuid, p_department text, p_file uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH c AS (SELECT * FROM wf.ws_file_checks x WHERE x.blob_id = p_blob AND x.company = (me).company),
  near AS (SELECT f.id, f.name, f.added_at, o.sketch, o.blob_id FROM c JOIN wf.ws_file_checks o ON o.company = c.company AND o.head = c.head AND o.version = c.version
             JOIN wf.ws_files f ON f.blob_id = o.blob_id AND f.company = c.company
            WHERE f.department = p_department AND f.state = 'active' AND f.id IS DISTINCT FROM p_file ORDER BY f.added_at DESC, f.id LIMIT 100),
  alike AS (SELECT n.id, n.name, n.added_at, wf._fc_share(c.sketch, n.sketch) AS share FROM near n, c)
  SELECT jsonb_build_object(
    'check', (SELECT jsonb_build_object('version', c.version, 'readable', c.readable, 'rows', c.rows, 'findings', c.findings, 'period', c.period) FROM c),
    'alike', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'share', a.share) ORDER BY a.share DESC, a.added_at DESC, a.id), '[]')
                FROM (SELECT * FROM alike WHERE share > 0 ORDER BY share DESC, added_at DESC, id LIMIT 5) a),
    -- An admin from outside the department opens no file just by looking at its page.
    'mayCheck', p_file IS NULL OR NOT wf._ws_outsider(me, p_department))
$$;

CREATE FUNCTION wf.ws_file_check_set(p_token_hash text, p_id uuid, p_version integer, p_readable boolean, p_rows integer, p_findings jsonb, p_period jsonb, p_head text, p_sketch text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); t record;
BEGIN
  SELECT * INTO t FROM wf._fc_of(me, p_id);
  BEGIN
    INSERT INTO wf.ws_file_checks AS c (blob_id, company, version, readable, rows, findings, period, head, sketch)
    VALUES (t.blob, me.company, p_version, p_readable, p_rows, p_findings, p_period, p_head, p_sketch)
    ON CONFLICT (blob_id) DO UPDATE SET version = excluded.version, readable = excluded.readable, rows = excluded.rows, findings = excluded.findings,
      period = excluded.period, head = excluded.head, sketch = excluded.sketch, at = clock_timestamp() WHERE c.version < excluded.version;
  EXCEPTION WHEN check_violation OR not_null_violation THEN
    RAISE EXCEPTION 'the check is not well formed' USING ERRCODE = 'WF153';
  END;
  RETURN wf._fc_json(me, t.blob, t.department, t.file);
END $$;
REVOKE ALL ON FUNCTION wf.ws_file_check_set(text, uuid, integer, boolean, integer, jsonb, jsonb, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_file_check_set(text, uuid, integer, boolean, integer, jsonb, jsonb, text, text[]) TO wf_member;
ALTER TABLE wf.ws_file_checks DROP COLUMN columns;
