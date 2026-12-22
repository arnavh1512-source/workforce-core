-- Rollback of 0031. The consent and deletion history are dropped with their tables.
DROP FUNCTION wf.diag_erase_client(text, text, text, text);
DROP FUNCTION wf.diag_retention_run(text, text, text, timestamptz, text);
DROP FUNCTION wf._diag_deleted(text, text, jsonb, int8multirange, text, text);
DROP FUNCTION wf._diag_purge(text, bigint[], uuid[]);
DROP FUNCTION wf._diag_idle(text);
DROP FUNCTION wf.diag_deletion_preview(text);
DROP FUNCTION wf._diag_due_mark(text, bigint[], uuid[]);
DROP FUNCTION wf._diag_counts(text, bigint[], uuid[]);
DROP FUNCTION wf._diag_due_runs(text, timestamptz);
DROP FUNCTION wf._diag_due_sources(text, timestamptz);
DROP FUNCTION wf._diag_periods(text);
DROP FUNCTION wf._diag_older(timestamptz, integer, timestamptz);
DROP FUNCTION wf.diag_consent_status(text);
DROP FUNCTION wf.diag_consent_withdraw(text, text, text, text);
DROP FUNCTION wf.diag_consent_record(text, text, text, text, boolean, boolean, integer, integer, integer);
DROP FUNCTION wf._diag_who_and_why(text, text, text);
DROP FUNCTION wf.d_diag_ai_check(uuid, text, bigint, text, jsonb);
CREATE OR REPLACE FUNCTION wf._diag_import(p_project text, p_source jsonb, p_records jsonb, p_by text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE v_id bigint; n integer;
BEGIN
  INSERT INTO wf.diag_sources (project_id, tool, file_name, sha256, bytes, rows_read, errors, truncated, imported_by)
  VALUES (p_project, p_source->>'tool', p_source->>'fileName', p_source->>'sha256', (p_source->>'bytes')::bigint, (p_source->>'rowsRead')::integer,
          COALESCE(p_source->'errors', '[]'), COALESCE((p_source->>'truncated')::boolean, false), p_by)
  ON CONFLICT (project_id, sha256) DO NOTHING RETURNING diag_sources.id INTO v_id;
  IF v_id IS NULL THEN
    SELECT s.id INTO v_id FROM wf.diag_sources s WHERE s.project_id = p_project AND s.sha256 = p_source->>'sha256';
    RETURN jsonb_build_object('sourceId', v_id, 'duplicate', true, 'records', 0);
  END IF;
  INSERT INTO wf.diag_records (project_id, source_id, row_no, type, data)
  SELECT p_project, v_id, (r.x->>'row')::integer, r.x->>'type', r.x->'data' FROM jsonb_array_elements(p_records) WITH ORDINALITY AS r(x, n) ORDER BY r.n;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('sourceId', v_id, 'duplicate', false, 'records', n);
END $$;
DROP FUNCTION wf._diag_lock(text, boolean);
DROP FUNCTION wf._diag_consent_gate(text, text, jsonb, text);
DROP FUNCTION wf._diag_consent_problems(text, text, jsonb);
DROP TABLE wf.diag_deletions, wf.diag_consents, wf.diag_model_retention;
CREATE OR REPLACE FUNCTION wf.diag_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'WF131';
END $$;
DROP TABLE wf.diag_delete_permits;
DROP INDEX wf.diag_challenges_finding;
DROP INDEX wf.diag_records_source;
ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gates WHERE id = 'diagnosis_consent_recorded';
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
