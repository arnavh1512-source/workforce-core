-- 0065: an easy start (ADR-0094).
--   * ws_file_checks also keeps a table's column names (masked, as in its findings) and their types,
--     so that code can offer questions the file can answer. Never a cell.
--   * ws_file_questions gives them for the departments a person may open, without a file's name or id.
--   * ws_departments_used says which departments are in use, for an admin's list of places.
-- Rollback: the matching down file. Checks lose their columns; nothing else changes.
ALTER TABLE wf.ws_file_checks ADD COLUMN columns jsonb CHECK (jsonb_typeof(columns) = 'array' AND octet_length(columns::text) <= 32768);

CREATE OR REPLACE FUNCTION wf._fc_json(me wf.ws_users, p_blob uuid, p_department text, p_file uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH c AS (SELECT * FROM wf.ws_file_checks x WHERE x.blob_id = p_blob AND x.company = (me).company),
  near AS (SELECT f.id, f.name, f.added_at, o.sketch, o.blob_id FROM c JOIN wf.ws_file_checks o ON o.company = c.company AND o.head = c.head AND o.version = c.version
             JOIN wf.ws_files f ON f.blob_id = o.blob_id AND f.company = c.company
            WHERE f.department = p_department AND f.state = 'active' AND f.id IS DISTINCT FROM p_file ORDER BY f.added_at DESC, f.id LIMIT 100),
  alike AS (SELECT n.id, n.name, n.added_at, wf._fc_share(c.sketch, n.sketch) AS share FROM near n, c)
  SELECT jsonb_build_object(
    'check', (SELECT jsonb_build_object('version', c.version, 'readable', c.readable, 'rows', c.rows, 'findings', c.findings, 'period', c.period, 'columns', c.columns) FROM c),
    'alike', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'share', a.share) ORDER BY a.share DESC, a.added_at DESC, a.id), '[]')
                FROM (SELECT * FROM alike WHERE share > 0 ORDER BY share DESC, added_at DESC, id LIMIT 5) a),
    -- An admin from outside the department opens no file just by looking at its page.
    'mayCheck', p_file IS NULL OR NOT wf._ws_outsider(me, p_department))
$$;

DROP FUNCTION wf.ws_file_check_set(text, uuid, integer, boolean, integer, jsonb, jsonb, text, text[]);
CREATE FUNCTION wf.ws_file_check_set(p_token_hash text, p_id uuid, p_version integer, p_readable boolean, p_rows integer, p_findings jsonb, p_period jsonb, p_head text, p_sketch text[], p_columns jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); t record;
BEGIN
  SELECT * INTO t FROM wf._fc_of(me, p_id);
  BEGIN
    INSERT INTO wf.ws_file_checks AS c (blob_id, company, version, readable, rows, findings, period, head, sketch, columns)
    VALUES (t.blob, me.company, p_version, p_readable, p_rows, p_findings, p_period, p_head, p_sketch, p_columns)
    ON CONFLICT (blob_id) DO UPDATE SET version = excluded.version, readable = excluded.readable, rows = excluded.rows, findings = excluded.findings,
      period = excluded.period, head = excluded.head, sketch = excluded.sketch, columns = excluded.columns, at = clock_timestamp() WHERE c.version < excluded.version;
  EXCEPTION WHEN check_violation OR not_null_violation THEN
    RAISE EXCEPTION 'the check is not well formed' USING ERRCODE = 'WF153';
  END;
  RETURN wf._fc_json(me, t.blob, t.department, t.file);
END $$;

-- The newest tables of one department, or of all I may open: what they hold, not which file it is.
-- So an admin who looks at Home has opened no file of a department they are not in.
CREATE FUNCTION wf.ws_file_questions(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  IF p_department IS NOT NULL THEN PERFORM wf._ws_require_department(me, p_department); END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', x.department, 'columns', x.columns, 'period', x.period) ORDER BY x.added_at DESC, x.id), '[]')
            FROM (SELECT f.id, f.department, f.added_at, c.columns, c.period FROM wf.ws_files f JOIN wf.ws_file_checks c ON c.blob_id = f.blob_id AND c.company = f.company
                   WHERE f.company = me.company AND f.state = 'active' AND c.columns IS NOT NULL AND c.rows > 0
                     AND (p_department IS NULL OR f.department = p_department) AND wf._ws_in_department(me, f.department)
                   ORDER BY f.added_at DESC, f.id LIMIT 20) x);
END $$;

-- Which departments are in use: they stand in an admin's list of places, the rest one press away.
CREATE FUNCTION wf.ws_departments_used(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(DISTINCT x.d), '[]') FROM (
    SELECT f.department AS d FROM wf.ws_files f WHERE f.company = me.company AND f.state = 'active'
    UNION SELECT a.department FROM wf.ws_asks a WHERE a.company = me.company
    UNION SELECT m.department FROM wf.ws_memberships m WHERE m.company = me.company
    UNION SELECT l.department FROM wf.ws_links l WHERE l.company = me.company AND l.removed_at IS NULL
    UNION SELECT p.department FROM wf.ws_goal_parts p WHERE p.company = me.company) x);
END $$;

REVOKE ALL ON FUNCTION wf.ws_file_questions(text, text), wf.ws_departments_used(text), wf.ws_file_check_set(text, uuid, integer, boolean, integer, jsonb, jsonb, text, text[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_file_questions(text, text), wf.ws_departments_used(text), wf.ws_file_check_set(text, uuid, integer, boolean, integer, jsonb, jsonb, text, text[], jsonb) TO wf_member;
