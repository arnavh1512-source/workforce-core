-- 0030: the Diagnosis domain's store (Diagnosis batch 2; ADR-0036).
--   * One client = one project (ADR-0024). Workers reach these tables only
--     through wf.d_diag_* functions, which derive the client from the fenced
--     task (ADR-0013, ADR-0034). Another client's row is "not found" (WF130).
--   * Everything is append-only (WF131): sources, records, results, findings,
--     challenges, verdicts and reports. A correction is a new row.
--   * The same file twice is a no-op, not a double count.
--   * Findings: the money in a finding must cite a stored result (WF132). Only
--     the verifier gives a verdict, never on a finding it wrote (WF133).
--     Merging and restoring are derived, never stored twice: a finding is
--     merged while a finding that lists it in merged_from is not rejected.
--   * A report may rest only on findings that have a verdict and are not
--     merged into another (WF134).
--   * Five gates for the diagnosis.* checks, all OBSERVE: a failed check is
--     stored with the report and shown. Once a person promotes a gate, a report
--     that failed it is refused (WF135). A failed check with no gate counts as
--     enforced (fail closed).
-- Rollback: 0030_diagnosis.down.sql.
CREATE TABLE wf.diag_sources (
  id           bigserial PRIMARY KEY,
  project_id   text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  tool         text NOT NULL CHECK (tool ~ '^read_[a-z_]{2,40}$'),
  file_name    text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes        bigint NOT NULL CHECK (bytes >= 0),
  rows_read    integer NOT NULL CHECK (rows_read >= 0),
  errors       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(errors) = 'array'),
  truncated    boolean NOT NULL DEFAULT false,
  imported_by  text NOT NULL,
  imported_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, sha256)
);
CREATE TABLE wf.diag_records (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL,
  source_id   bigint NOT NULL REFERENCES wf.diag_sources(id),
  row_no      integer NOT NULL CHECK (row_no >= 1),
  type        text NOT NULL CHECK (type IN ('transaction', 'invoice', 'item', 'customer', 'appointment', 'review')),
  data        jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object')
);
CREATE INDEX diag_records_project ON wf.diag_records (project_id, type, id);

CREATE TABLE wf.diag_results (
  id          uuid PRIMARY KEY,
  project_id  text NOT NULL,
  run_id      uuid NOT NULL,
  tool        text NOT NULL CHECK (tool ~ '^[a-z][a-z_]{2,60}$'),
  content     jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX diag_results_run ON wf.diag_results (project_id, run_id);

CREATE TABLE wf.diag_findings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   text NOT NULL,
  run_id       uuid NOT NULL,
  author_role  text NOT NULL CHECK (author_role ~ '^[a-z][a-z_-]{2,40}$'),
  content      jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  merged_from  uuid[] NOT NULL DEFAULT '{}',
  trust        text NOT NULL CHECK (trust IN ('trusted', 'untrusted')),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX diag_findings_run ON wf.diag_findings (project_id, run_id);

CREATE TABLE wf.diag_challenges (
  id          bigserial PRIMARY KEY,
  finding_id  uuid NOT NULL REFERENCES wf.diag_findings(id),
  project_id  text NOT NULL,
  by_role     text NOT NULL,
  outcome     text NOT NULL CHECK (outcome IN ('stands', 'weakened', 'refuted')),
  content     jsonb NOT NULL,
  at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE wf.diag_verdicts (
  id          bigserial PRIMARY KEY,
  finding_id  uuid NOT NULL REFERENCES wf.diag_findings(id),
  project_id  text NOT NULL,
  by_role     text NOT NULL CHECK (by_role = 'verifier'),
  verdict     text NOT NULL CHECK (verdict IN ('confirmed', 'conditional', 'needs_data', 'rejected')),
  level       text NOT NULL CHECK (level IN ('standard', 'double')),
  reason      text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX diag_verdicts_finding ON wf.diag_verdicts (finding_id, id);

CREATE TABLE wf.diag_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  text NOT NULL,
  run_id      uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('one_off', 'weekly')),
  version     integer NOT NULL CHECK (version >= 1),
  content     jsonb NOT NULL,
  checks      jsonb NOT NULL DEFAULT '[]',
  trust       text NOT NULL CHECK (trust IN ('trusted', 'untrusted')),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, version)
);

INSERT INTO wf.gates (id, method, mode, created_by) VALUES
  ('diagnosis_numbers_recompute', 'acceptance_checks', 'observe', 'migration 0030'),
  ('diagnosis_claims_cite_source', 'acceptance_checks', 'observe', 'migration 0030'),
  ('diagnosis_no_invented_benchmark', 'acceptance_checks', 'observe', 'migration 0030'),
  ('diagnosis_states_confidence', 'acceptance_checks', 'observe', 'migration 0030'),
  ('diagnosis_unknown_is_not_zero', 'acceptance_checks', 'observe', 'migration 0030');

CREATE FUNCTION wf.diag_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'WF131';
END $$;
CREATE TRIGGER diag_sources_append_only BEFORE UPDATE OR DELETE ON wf.diag_sources FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();
CREATE TRIGGER diag_records_append_only BEFORE UPDATE OR DELETE ON wf.diag_records FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();
CREATE TRIGGER diag_results_append_only BEFORE UPDATE OR DELETE ON wf.diag_results FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();
CREATE TRIGGER diag_findings_append_only BEFORE UPDATE OR DELETE ON wf.diag_findings FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();
CREATE TRIGGER diag_challenges_append_only BEFORE UPDATE OR DELETE ON wf.diag_challenges FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();
CREATE TRIGGER diag_verdicts_append_only BEFORE UPDATE OR DELETE ON wf.diag_verdicts FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();
CREATE TRIGGER diag_reports_append_only BEFORE UPDATE OR DELETE ON wf.diag_reports FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();

-- Helpers (not granted).
CREATE FUNCTION wf._diag_verdict(p_finding uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT verdict FROM wf.diag_verdicts WHERE finding_id = p_finding ORDER BY id DESC LIMIT 1
$$;
CREATE FUNCTION wf._diag_merged_into(p_finding uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT m.id FROM wf.diag_findings m WHERE p_finding = ANY (m.merged_from) AND wf._diag_verdict(m.id) IS DISTINCT FROM 'rejected' ORDER BY m.created_at, m.id LIMIT 1
$$;
CREATE FUNCTION wf._diag_finding(p_project text, p_finding uuid) RETURNS wf.diag_findings
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE f wf.diag_findings%ROWTYPE;
BEGIN
  SELECT * INTO f FROM wf.diag_findings WHERE id = p_finding AND project_id = p_project;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such finding' USING ERRCODE = 'WF130'; END IF;
  RETURN f;
END $$;

-- ---- worker functions: (task, worker, fence, trust, ...) ----
-- Import one file. Returns {sourceId, duplicate, records}. The same content again changes nothing.
CREATE FUNCTION wf._diag_import(p_project text, p_source jsonb, p_records jsonb, p_by text) RETURNS jsonb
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
CREATE FUNCTION wf.d_diag_import(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_source jsonb, p_records jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  RETURN wf._diag_import(t.project_id, p_source, p_records, wf._actor());
END $$;
-- A person importing a file they uploaded and checked in the console (wf_human).
CREATE FUNCTION wf.diag_import_by_person(p_project text, p_operator text, p_source jsonb, p_records jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF COALESCE(length(trim(p_operator)), 0) = 0 THEN RAISE EXCEPTION 'who imports is required' USING ERRCODE = 'WF132'; END IF;
  RETURN wf._diag_import(p_project, p_source, p_records, 'operator:' || p_operator);
END $$;

CREATE FUNCTION wf.d_diag_sources(p_task uuid, p_worker text, p_fence bigint, p_trust text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'tool', s.tool, 'fileName', s.file_name, 'sha256', s.sha256, 'rowsRead', s.rows_read,
    'errors', s.errors, 'truncated', s.truncated, 'importedAt', s.imported_at) ORDER BY s.id) FROM wf.diag_sources s WHERE s.project_id = t.project_id), '[]');
END $$;

-- This client's records, in pages by id.
CREATE FUNCTION wf.d_diag_records(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_after bigint, p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', q.id, 'type', q.type, 'data', q.data, 'source', jsonb_build_object('file', q.file_name, 'row', q.row_no)) ORDER BY q.id)
    FROM (SELECT r.id, r.type, r.data, r.row_no, s.file_name FROM wf.diag_records r JOIN wf.diag_sources s ON s.id = r.source_id
           WHERE r.project_id = t.project_id AND r.id > COALESCE(p_after, 0) ORDER BY r.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 5000), 1), 5000)) q), '[]');
END $$;

CREATE FUNCTION wf.d_diag_result_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_id uuid, p_run uuid, p_tool text, p_content jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  INSERT INTO wf.diag_results (id, project_id, run_id, tool, content) VALUES (p_id, t.project_id, p_run, p_tool, p_content);
  RETURN p_id;
END $$;

-- A finding: domains, claim, confidence and its reason are required; every figure and every amount of money cites a stored result of this run.
CREATE FUNCTION wf.d_diag_finding_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_run uuid, p_role text, p_content jsonb, p_merged_from jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; v_id uuid; v_from uuid[]; k text; cited text; f jsonb; m uuid;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  IF p_role IN ('verifier', 'challenger', 'synthesiser', 'ingestion') THEN
    RAISE EXCEPTION 'the % does not write findings', p_role USING ERRCODE = 'WF133';
  END IF;
  FOREACH k IN ARRAY ARRAY['claim', 'confidence', 'confidenceReason'] LOOP
    IF COALESCE(length(trim(p_content->>k)), 0) = 0 THEN RAISE EXCEPTION 'a finding needs %', k USING ERRCODE = 'WF132'; END IF;
  END LOOP;
  IF COALESCE(jsonb_typeof(p_content->'domains'), '') <> 'array' OR jsonb_array_length(p_content->'domains') = 0 OR COALESCE(jsonb_typeof(p_content->'figures'), '') <> 'array' THEN
    RAISE EXCEPTION 'a finding needs domains and figures' USING ERRCODE = 'WF132';
  END IF;
  FOR f IN SELECT * FROM jsonb_array_elements(p_content->'figures') UNION ALL
           SELECT p_content->x FROM unnest(ARRAY['impact', 'twelveMonthValue', 'breakEven']) x WHERE jsonb_typeof(p_content->x) = 'object' LOOP
    cited := f->>'resultId';
    IF cited IS NULL OR cited !~ '^[0-9a-f-]{36}$' OR NOT EXISTS (SELECT 1 FROM wf.diag_results r WHERE r.id = cited::uuid AND r.project_id = t.project_id AND r.run_id = p_run) THEN
      RAISE EXCEPTION 'a figure cites no stored result of this run' USING ERRCODE = 'WF132';
    END IF;
  END LOOP;
  SELECT COALESCE(array_agg(x::uuid ORDER BY x), '{}') INTO v_from FROM jsonb_array_elements_text(COALESCE(p_merged_from, '[]')) x;
  IF cardinality(v_from) > 0 THEN
    IF p_role <> 'consolidator' OR cardinality(v_from) < 2 THEN RAISE EXCEPTION 'only the consolidator merges, and it merges at least two findings' USING ERRCODE = 'WF133'; END IF;
    -- One merge at a time per run, so a finding cannot be merged into two.
    PERFORM pg_advisory_xact_lock(hashtext('wf.diag_merge'), hashtext(p_run::text));
    FOREACH m IN ARRAY v_from LOOP
      IF (wf._diag_finding(t.project_id, m)).run_id <> p_run OR wf._diag_merged_into(m) IS NOT NULL THEN
        RAISE EXCEPTION 'a finding to merge is from another run or already merged' USING ERRCODE = 'WF133';
      END IF;
    END LOOP;
  ELSIF p_role = 'consolidator' THEN
    RAISE EXCEPTION 'the consolidator only creates merged findings' USING ERRCODE = 'WF133';
  END IF;
  INSERT INTO wf.diag_findings (project_id, run_id, author_role, content, merged_from, trust) VALUES (t.project_id, p_run, p_role, p_content, v_from, p_trust) RETURNING diag_findings.id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION wf.d_diag_challenge_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_finding uuid, p_role text, p_outcome text, p_content jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; f wf.diag_findings%ROWTYPE; v_id bigint;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  f := wf._diag_finding(t.project_id, p_finding);
  IF p_role <> 'challenger' THEN RAISE EXCEPTION 'only the challenger records a challenge' USING ERRCODE = 'WF133'; END IF;
  INSERT INTO wf.diag_challenges (finding_id, project_id, by_role, outcome, content) VALUES (f.id, t.project_id, p_role, p_outcome, p_content) RETURNING diag_challenges.id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION wf.d_diag_verdict_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_finding uuid, p_role text, p_verdict text, p_level text, p_reason text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; f wf.diag_findings%ROWTYPE; v_id bigint;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  f := wf._diag_finding(t.project_id, p_finding);
  IF p_role <> 'verifier' OR f.author_role = p_role THEN RAISE EXCEPTION 'only the verifier gives a verdict, never on its own finding' USING ERRCODE = 'WF133'; END IF;
  IF wf._diag_merged_into(f.id) IS NOT NULL THEN RAISE EXCEPTION 'this finding is merged into another; verify that one' USING ERRCODE = 'WF133'; END IF;
  INSERT INTO wf.diag_verdicts (finding_id, project_id, by_role, verdict, level, reason) VALUES (f.id, t.project_id, p_role, p_verdict, p_level, p_reason) RETURNING diag_verdicts.id INTO v_id;
  RETURN v_id;
END $$;

-- This run's findings with their latest verdict, challenges and what they are merged into.
-- p_role = 'synthesiser': a needs_data finding comes without any money or figures.
CREATE FUNCTION wf.d_diag_findings(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_run uuid, p_role text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'authorRole', f.author_role, 'mergedFrom', to_jsonb(f.merged_from), 'mergedInto', wf._diag_merged_into(f.id),
      'content', CASE WHEN p_role = 'synthesiser' AND v.verdict = 'needs_data' THEN f.content - 'figures' - 'impact' - 'twelveMonthValue' - 'whatIfs' - 'breakEven' ELSE f.content END,
      'verdict', v.verdict, 'level', v.level, 'reason', v.reason,
      'challenges', COALESCE((SELECT jsonb_agg(jsonb_build_object('outcome', c.outcome, 'content', c.content) ORDER BY c.id) FROM wf.diag_challenges c WHERE c.finding_id = f.id), '[]')) ORDER BY f.created_at, f.id)
    FROM wf.diag_findings f LEFT JOIN LATERAL (SELECT * FROM wf.diag_verdicts x WHERE x.finding_id = f.id ORDER BY x.id DESC LIMIT 1) v ON true
    WHERE f.project_id = t.project_id AND f.run_id = p_run), '[]');
END $$;

CREATE FUNCTION wf.d_diag_report_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_run uuid, p_kind text, p_content jsonb, p_checks jsonb, p_finding_ids jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; x text; f wf.diag_findings%ROWTYPE; v integer; v_id uuid; blocked text;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  FOR x IN SELECT jsonb_array_elements_text(p_finding_ids) LOOP
    f := wf._diag_finding(t.project_id, x::uuid);
    IF f.run_id <> p_run OR wf._diag_verdict(f.id) IS NULL OR wf._diag_merged_into(f.id) IS NOT NULL THEN
      RAISE EXCEPTION 'a report may use only this run''s findings that have a verdict and are not merged' USING ERRCODE = 'WF134';
    END IF;
  END LOOP;
  SELECT string_agg(c->>'check', ', ') INTO blocked FROM jsonb_array_elements(COALESCE(p_checks, '[]')) c
   WHERE (c->>'ok')::boolean IS NOT TRUE
     AND COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = replace(c->>'check', '.', '_')), 'enforce') = 'enforce';
  IF blocked IS NOT NULL THEN RAISE EXCEPTION 'the report failed enforced checks: %', blocked USING ERRCODE = 'WF135'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.diag_report'), hashtext(t.project_id));
  SELECT COALESCE(max(version), 0) + 1 INTO v FROM wf.diag_reports WHERE project_id = t.project_id;
  INSERT INTO wf.diag_reports (project_id, run_id, kind, version, content, checks, trust) VALUES (t.project_id, p_run, p_kind, v, p_content, COALESCE(p_checks, '[]'), p_trust) RETURNING diag_reports.id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'version', v);
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'wf' AND (p.proname LIKE '\_diag\_%' OR p.proname LIKE 'd\_diag\_%' OR p.proname IN ('diag_append_only', 'diag_import_by_person')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF f::text LIKE '%d_diag_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_worker', f); END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION wf.diag_import_by_person(text, text, jsonb, jsonb) TO wf_human;
GRANT SELECT ON wf.diag_sources, wf.diag_records, wf.diag_results, wf.diag_findings, wf.diag_challenges, wf.diag_verdicts, wf.diag_reports TO wf_orchestrator, wf_human;
