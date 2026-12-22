-- 0033: consent, retention and deletion for the Diagnosis domain (ADR-0041).
--   * wf.diag_consents: what the business agreed to, one row per event
--     (granted or withdrawn), append-only (WF131). The latest row is in force.
--     The two retention periods have no default: a person chooses them.
--   * Gate diagnosis_consent_recorded (OBSERVE): importing without consent, or
--     letting a live model read records the consent does not cover, is allowed
--     and audited. Once a person promotes the gate, both are refused (WF136).
--   * Deletion is a person's act (wf_human): a retention run, which deletes
--     exactly what its preview showed, or erasing one whole client. Bad input
--     is WF137; a client with work in progress is WF138.
--   * The append-only triggers now let one thing through: a DELETE of the one
--     client named in wf.diag_delete_permits, in the very transaction that wrote
--     the permit. Only the deletion functions write it, and they remove it
--     before they return. No role is granted anything on that table. UPDATE is
--     never let through.
--   * wf.diag_deletions: who deleted what kind of data, when and why, with
--     counts per table and the numeric ids of the deleted records, so an
--     evidence page can say "deleted" and not "missing". No client content.
-- Rollback: the matching down file. It drops the consent and deletion history.
CREATE TABLE wf.diag_consents (
  id                       bigserial PRIMARY KEY,
  project_id               text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  action                   text NOT NULL CHECK (action IN ('granted', 'withdrawn')),
  agreed_by                text NOT NULL CHECK (length(trim(agreed_by)) BETWEEN 1 AND 200),
  evidence                 text NOT NULL CHECK (length(trim(evidence)) BETWEEN 1 AND 300),
  covers_storing           boolean,
  covers_ai                boolean,
  provider_retention_days  integer CHECK (provider_retention_days BETWEEN 0 AND 3650),
  keep_records_months      integer CHECK (keep_records_months BETWEEN 1 AND 240),
  keep_reports_months      integer CHECK (keep_reports_months BETWEEN 1 AND 240),
  recorded_by              text NOT NULL CHECK (length(trim(recorded_by)) BETWEEN 1 AND 200),
  recorded_at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- A grant says all of it; a withdrawal says none of it.
  CHECK (num_nulls(covers_storing, covers_ai, provider_retention_days, keep_records_months, keep_reports_months) = CASE action WHEN 'granted' THEN 0 ELSE 5 END)
);
CREATE INDEX diag_consents_project ON wf.diag_consents (project_id, id);

CREATE TABLE wf.diag_deletions (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('retention', 'erase')),
  counts      jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object'),
  record_ids  int8multirange,
  reason      text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  deleted_by  text NOT NULL CHECK (length(trim(deleted_by)) BETWEEN 1 AND 200),
  deleted_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX diag_deletions_project ON wf.diag_deletions (project_id, id);

-- One row while a deletion function runs, for one client in one transaction. Never granted to any role.
CREATE TABLE wf.diag_delete_permits (
  project_id  text PRIMARY KEY,
  xid         xid8 NOT NULL
);

-- How long each model's provider keeps what it is sent. A model not listed is not covered by any consent.
CREATE TABLE wf.diag_model_retention (
  model   text PRIMARY KEY,
  days    integer NOT NULL CHECK (days >= 0),
  source  text NOT NULL
);
INSERT INTO wf.diag_model_retention (model, days, source) VALUES
  ('claude-opus-5-6', 30, 'docs/milestones/claude-models-plan.md, 2026-12-22'),
  ('claude-sonnet-5-6', 0, 'docs/milestones/claude-models-plan.md, 2026-12-22'),
  ('claude-haiku-5-5', 0, 'docs/milestones/claude-models-plan.md, 2026-12-22');

INSERT INTO wf.gates (id, method, mode, created_by) VALUES ('diagnosis_consent_recorded', 'none', 'observe', 'migration 0033');

-- Deleting a parent row looks for its children; without these each lookup reads the whole table.
CREATE INDEX diag_records_source ON wf.diag_records (source_id);
CREATE INDEX diag_challenges_finding ON wf.diag_challenges (finding_id);

CREATE OR REPLACE FUNCTION wf.diag_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME <> 'diag_deletions'
     AND EXISTS (SELECT 1 FROM wf.diag_delete_permits p WHERE p.project_id = OLD.project_id AND p.xid = pg_current_xact_id()) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'WF131';
END $$;
CREATE TRIGGER diag_consents_append_only BEFORE UPDATE OR DELETE ON wf.diag_consents FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();
CREATE TRIGGER diag_deletions_append_only BEFORE UPDATE OR DELETE ON wf.diag_deletions FOR EACH ROW EXECUTE FUNCTION wf.diag_append_only();

-- ---- consent ----
-- Why this step is not covered by the consent in force; empty when it is.
CREATE FUNCTION wf._diag_consent_problems(p_project text, p_step text, p_models jsonb) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf AS $$
DECLARE k wf.diag_consents%ROWTYPE; out text[] := '{}'; m text; d integer;
BEGIN
  SELECT * INTO k FROM wf.diag_consents WHERE project_id = p_project ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN ARRAY['no consent is recorded for this client']; END IF;
  IF k.action = 'withdrawn' THEN RETURN ARRAY[format('consent was withdrawn on %s', to_char(k.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'))]; END IF;
  IF NOT k.covers_storing THEN out := out || 'the consent in force does not cover storing records'::text; END IF;
  IF p_step = 'ai_reading' THEN
    IF NOT k.covers_ai THEN out := out || 'the consent in force does not cover an AI model reading the records'::text; END IF;
    IF COALESCE(jsonb_typeof(p_models), '') <> 'array' OR jsonb_array_length(p_models) = 0 THEN RETURN out || 'no model was named'::text; END IF;
    FOR m IN SELECT DISTINCT x FROM jsonb_array_elements_text(p_models) x ORDER BY x LOOP
      SELECT r.days INTO d FROM wf.diag_model_retention r WHERE r.model = m;
      IF NOT FOUND THEN out := out || format('%s: how long its provider keeps what it is sent is not recorded here', left(m, 100));
      ELSIF d > k.provider_retention_days THEN out := out || format('%s: its provider keeps what it is sent for %s days, and the consent allows %s', m, d, k.provider_retention_days);
      END IF;
    END LOOP;
  END IF;
  RETURN out;
END $$;

-- Observe: audited and returned. Enforce (or no gate row): refused.
CREATE FUNCTION wf._diag_consent_gate(p_project text, p_step text, p_models jsonb, p_by text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE problems text[] := wf._diag_consent_problems(p_project, p_step, p_models);
BEGIN
  IF cardinality(problems) = 0 THEN RETURN '[]'; END IF;
  IF COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'diagnosis_consent_recorded'), 'enforce') = 'enforce' THEN
    RAISE EXCEPTION 'consent: %', array_to_string(problems, '; ') USING ERRCODE = 'WF136';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'diagnosis_consent_observed', p_project, jsonb_build_object('step', p_step, 'problems', to_jsonb(problems), 'by', p_by));
  RETURN to_jsonb(problems);
END $$;

-- One lock per client: an import holds it shared; recording consent and deleting hold it alone.
CREATE FUNCTION wf._diag_lock(p_project text, p_alone boolean) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF p_alone THEN PERFORM pg_advisory_xact_lock(hashtext('wf.diag_client'), hashtext(p_project));
  ELSE PERFORM pg_advisory_xact_lock_shared(hashtext('wf.diag_client'), hashtext(p_project));
  END IF;
END $$;

-- As in 0030, with the consent gate first. Both import paths (a worker's and a person's) come through here.
CREATE OR REPLACE FUNCTION wf._diag_import(p_project text, p_source jsonb, p_records jsonb, p_by text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE v_id bigint; n integer; v_consent jsonb;
BEGIN
  PERFORM wf._diag_lock(p_project, false);
  v_consent := wf._diag_consent_gate(p_project, 'import', NULL, p_by);
  INSERT INTO wf.diag_sources (project_id, tool, file_name, sha256, bytes, rows_read, errors, truncated, imported_by)
  VALUES (p_project, p_source->>'tool', p_source->>'fileName', p_source->>'sha256', (p_source->>'bytes')::bigint, (p_source->>'rowsRead')::integer,
          COALESCE(p_source->'errors', '[]'), COALESCE((p_source->>'truncated')::boolean, false), p_by)
  ON CONFLICT (project_id, sha256) DO NOTHING RETURNING diag_sources.id INTO v_id;
  IF v_id IS NULL THEN
    SELECT s.id INTO v_id FROM wf.diag_sources s WHERE s.project_id = p_project AND s.sha256 = p_source->>'sha256';
    RETURN jsonb_build_object('sourceId', v_id, 'duplicate', true, 'records', 0, 'consentProblems', v_consent);
  END IF;
  INSERT INTO wf.diag_records (project_id, source_id, row_no, type, data)
  SELECT p_project, v_id, (r.x->>'row')::integer, r.x->>'type', r.x->'data' FROM jsonb_array_elements(p_records) WITH ORDINALITY AS r(x, n) ORDER BY r.n;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('sourceId', v_id, 'duplicate', false, 'records', n, 'consentProblems', v_consent);
END $$;

-- Before a live model reads this client's records: may these models? Returns the problems (observe) or refuses (enforce).
CREATE FUNCTION wf.d_diag_ai_check(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_models jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  RETURN wf._diag_consent_gate(t.project_id, 'ai_reading', p_models, wf._actor());
END $$;

CREATE FUNCTION wf._diag_who_and_why(p_project text, p_operator text, p_why text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF COALESCE(length(trim(p_project)), 0) = 0 OR COALESCE(length(trim(p_operator)), 0) = 0 OR COALESCE(length(trim(p_why)), 0) = 0 THEN
    RAISE EXCEPTION 'the client, who does this and why are all required' USING ERRCODE = 'WF137';
  END IF;
END $$;

CREATE FUNCTION wf.diag_consent_record(p_project text, p_operator text, p_agreed_by text, p_evidence text, p_storing boolean, p_ai boolean, p_provider_days integer, p_records_months integer, p_reports_months integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE v_id bigint;
BEGIN
  PERFORM wf._diag_who_and_why(p_project, p_operator, p_evidence);
  IF COALESCE(length(trim(p_agreed_by)), 0) = 0 THEN RAISE EXCEPTION 'who in the business agreed is required' USING ERRCODE = 'WF137'; END IF;
  IF num_nulls(p_storing, p_ai, p_provider_days, p_records_months, p_reports_months) > 0 THEN
    RAISE EXCEPTION 'say what is covered, the provider''s retention in days, and both retention periods: none has a default' USING ERRCODE = 'WF137';
  END IF;
  IF p_provider_days NOT BETWEEN 0 AND 3650 OR p_records_months NOT BETWEEN 1 AND 240 OR p_reports_months NOT BETWEEN 1 AND 240 THEN
    RAISE EXCEPTION 'provider retention is 0 to 3650 days; each period is 1 to 240 months' USING ERRCODE = 'WF137';
  END IF;
  PERFORM wf._diag_lock(p_project, true);
  INSERT INTO wf.diag_consents (project_id, action, agreed_by, evidence, covers_storing, covers_ai, provider_retention_days, keep_records_months, keep_reports_months, recorded_by)
  VALUES (p_project, 'granted', p_agreed_by, p_evidence, p_storing, p_ai, p_provider_days, p_records_months, p_reports_months, p_operator) RETURNING diag_consents.id INTO v_id;
  -- The audit log cannot be erased, so the name and the evidence stay out of it.
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'diagnosis_consent_granted', p_project, jsonb_build_object('consent', v_id, 'operator', p_operator, 'storing', p_storing, 'ai', p_ai, 'provider_days', p_provider_days, 'records_months', p_records_months, 'reports_months', p_reports_months));
  RETURN v_id;
END $$;

-- Withdrawing deletes nothing. The periods last agreed still decide when what is stored falls due.
CREATE FUNCTION wf.diag_consent_withdraw(p_project text, p_operator text, p_withdrawn_by text, p_evidence text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE v_id bigint;
BEGIN
  PERFORM wf._diag_who_and_why(p_project, p_operator, p_evidence);
  IF COALESCE(length(trim(p_withdrawn_by)), 0) = 0 THEN RAISE EXCEPTION 'who in the business withdrew is required' USING ERRCODE = 'WF137'; END IF;
  PERFORM wf._diag_lock(p_project, true);
  IF (SELECT k.action FROM wf.diag_consents k WHERE k.project_id = p_project ORDER BY k.id DESC LIMIT 1) IS DISTINCT FROM 'granted' THEN
    RAISE EXCEPTION 'no consent is in force, so there is nothing to withdraw' USING ERRCODE = 'WF137';
  END IF;
  INSERT INTO wf.diag_consents (project_id, action, agreed_by, evidence, recorded_by)
  VALUES (p_project, 'withdrawn', p_withdrawn_by, p_evidence, p_operator) RETURNING diag_consents.id INTO v_id;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'diagnosis_consent_withdrawn', p_project, jsonb_build_object('consent', v_id, 'operator', p_operator));
  RETURN v_id;
END $$;

-- What the console shows: the gate's mode and why importing is not covered now.
CREATE FUNCTION wf.diag_consent_status(p_project text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT jsonb_build_object('mode', COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'diagnosis_consent_recorded'), 'enforce'),
    'problems', to_jsonb(wf._diag_consent_problems(p_project, 'import', NULL)))
$$;

-- ---- deletion ----
-- A file is due when its import is older than the client's period for records (calendar months, UTC; exactly on the day and time counts as due).
CREATE FUNCTION wf._diag_older(p_at timestamptz, p_months integer, p_as_of timestamptz) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf AS $$
  SELECT (p_at AT TIME ZONE 'UTC') + make_interval(months => p_months) <= (p_as_of AT TIME ZONE 'UTC')
$$;
CREATE FUNCTION wf._diag_periods(p_project text) RETURNS wf.diag_consents
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT * FROM wf.diag_consents WHERE project_id = p_project AND action = 'granted' ORDER BY id DESC LIMIT 1
$$;
CREATE FUNCTION wf._diag_due_sources(p_project text, p_as_of timestamptz) RETURNS bigint[]
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT COALESCE(array_agg(s.id ORDER BY s.id), '{}') FROM wf.diag_sources s
   WHERE s.project_id = p_project AND wf._diag_older(s.imported_at, (wf._diag_periods(p_project)).keep_records_months, p_as_of)
$$;
-- A run falls due as a whole, when the newest thing in it is due: a kept report never loses the findings and results it cites.
CREATE FUNCTION wf._diag_due_runs(p_project text, p_as_of timestamptz) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT COALESCE(array_agg(q.run_id ORDER BY q.run_id), '{}') FROM (
    SELECT x.run_id FROM (
      SELECT run_id, created_at FROM wf.diag_reports WHERE project_id = p_project
      UNION ALL SELECT run_id, created_at FROM wf.diag_findings WHERE project_id = p_project
      UNION ALL SELECT run_id, created_at FROM wf.diag_results WHERE project_id = p_project) x
     GROUP BY x.run_id HAVING wf._diag_older(max(x.created_at), (wf._diag_periods(p_project)).keep_reports_months, p_as_of)) q
$$;

-- Counts per table. NULL lists mean the whole client, its consent history included.
CREATE FUNCTION wf._diag_counts(p_project text, p_sources bigint[], p_runs uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT jsonb_build_object(
    'sources', (SELECT count(*) FROM wf.diag_sources WHERE project_id = p_project AND (p_sources IS NULL OR id = ANY (p_sources))),
    'records', (SELECT count(*) FROM wf.diag_records WHERE project_id = p_project AND (p_sources IS NULL OR source_id = ANY (p_sources))),
    'results', (SELECT count(*) FROM wf.diag_results WHERE project_id = p_project AND (p_runs IS NULL OR run_id = ANY (p_runs))),
    'findings', (SELECT count(*) FROM wf.diag_findings WHERE project_id = p_project AND (p_runs IS NULL OR run_id = ANY (p_runs))),
    'challenges', (SELECT count(*) FROM wf.diag_challenges c JOIN wf.diag_findings f ON f.id = c.finding_id WHERE c.project_id = p_project AND (p_runs IS NULL OR f.run_id = ANY (p_runs))),
    'verdicts', (SELECT count(*) FROM wf.diag_verdicts v JOIN wf.diag_findings f ON f.id = v.finding_id WHERE v.project_id = p_project AND (p_runs IS NULL OR f.run_id = ANY (p_runs))),
    'reports', (SELECT count(*) FROM wf.diag_reports WHERE project_id = p_project AND (p_runs IS NULL OR run_id = ANY (p_runs))),
    'consents', (SELECT count(*) FROM wf.diag_consents WHERE project_id = p_project AND p_sources IS NULL AND p_runs IS NULL))
$$;

-- Exactly which files and runs, under which consent row. Anything that changes the answer changes this.
CREATE FUNCTION wf._diag_due_mark(p_project text, p_sources bigint[], p_runs uuid[]) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT md5(jsonb_build_array(p_project, (wf._diag_periods(p_project)).id, to_jsonb(p_sources), to_jsonb(p_runs), wf._diag_counts(p_project, p_sources, p_runs))::text)
$$;

-- What a retention run would delete now, and everything an erasure would. Deletes nothing.
CREATE FUNCTION wf.diag_deletion_preview(p_project text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE k wf.diag_consents%ROWTYPE := wf._diag_periods(p_project); v_as_of timestamptz := clock_timestamp(); s bigint[]; r uuid[];
BEGIN
  s := wf._diag_due_sources(p_project, v_as_of);
  r := wf._diag_due_runs(p_project, v_as_of);
  RETURN jsonb_build_object('asOf', v_as_of, 'recordsMonths', k.keep_records_months, 'reportsMonths', k.keep_reports_months,
    'due', wf._diag_counts(p_project, s, r), 'mark', wf._diag_due_mark(p_project, s, r), 'all', wf._diag_counts(p_project, NULL, NULL));
END $$;

-- Refuses while a diagnosis run is owned or any task of this client is being worked on.
-- The row locks make a run that starts now wait until the deletion is over.
CREATE FUNCTION wf._diag_idle(p_project text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE o wf.ownerships%ROWTYPE;
BEGIN
  INSERT INTO wf.ownerships (scope, project_id, key) VALUES ('diag_run', p_project, 'run') ON CONFLICT DO NOTHING;
  SELECT * INTO o FROM wf.ownerships WHERE scope = 'diag_run' AND project_id = p_project AND key = 'run' FOR UPDATE;
  -- A write that is under way holds its task's row: wait for it, then look at the lease.
  PERFORM 1 FROM wf.tasks WHERE project_id = p_project AND status IN ('CLAIMED', 'IN_PROGRESS') FOR SHARE;
  IF (o.owner IS NOT NULL AND o.expires_at > clock_timestamp())
     OR EXISTS (SELECT 1 FROM wf.tasks t WHERE t.project_id = p_project AND t.status IN ('CLAIMED', 'IN_PROGRESS') AND t.lease_expires_at > clock_timestamp()) THEN
    RAISE EXCEPTION 'work for this client is in progress; try again when it has finished' USING ERRCODE = 'WF138';
  END IF;
END $$;

-- The only code that deletes Diagnosis rows. NULL lists mean the whole client. Returns what it deleted, per table.
CREATE FUNCTION wf._diag_purge(p_project text, p_sources bigint[], p_runs uuid[]) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE n bigint; out jsonb := '{}';
BEGIN
  INSERT INTO wf.diag_delete_permits (project_id, xid) VALUES (p_project, pg_current_xact_id());
  DELETE FROM wf.diag_challenges c USING wf.diag_findings f WHERE f.id = c.finding_id AND c.project_id = p_project AND (p_runs IS NULL OR f.run_id = ANY (p_runs));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('challenges', n);
  DELETE FROM wf.diag_verdicts v USING wf.diag_findings f WHERE f.id = v.finding_id AND v.project_id = p_project AND (p_runs IS NULL OR f.run_id = ANY (p_runs));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('verdicts', n);
  DELETE FROM wf.diag_reports WHERE project_id = p_project AND (p_runs IS NULL OR run_id = ANY (p_runs));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('reports', n);
  DELETE FROM wf.diag_findings WHERE project_id = p_project AND (p_runs IS NULL OR run_id = ANY (p_runs));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('findings', n);
  DELETE FROM wf.diag_results WHERE project_id = p_project AND (p_runs IS NULL OR run_id = ANY (p_runs));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('results', n);
  DELETE FROM wf.diag_records WHERE project_id = p_project AND (p_sources IS NULL OR source_id = ANY (p_sources));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('records', n);
  DELETE FROM wf.diag_sources WHERE project_id = p_project AND (p_sources IS NULL OR id = ANY (p_sources));
  GET DIAGNOSTICS n = ROW_COUNT; out := out || jsonb_build_object('sources', n);
  n := 0;
  IF p_sources IS NULL AND p_runs IS NULL THEN
    DELETE FROM wf.diag_consents WHERE project_id = p_project;
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  out := out || jsonb_build_object('consents', n);
  DELETE FROM wf.diag_delete_permits WHERE project_id = p_project;
  RETURN out;
END $$;

CREATE FUNCTION wf._diag_deleted(p_project text, p_kind text, p_counts jsonb, p_records int8multirange, p_operator text, p_reason text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO wf.diag_deletions (project_id, kind, counts, record_ids, reason, deleted_by) VALUES (p_project, p_kind, p_counts, p_records, p_reason, p_operator) RETURNING diag_deletions.id INTO v_id;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'diagnosis_deleted_' || p_kind, p_project, jsonb_build_object('deletion', v_id, 'counts', p_counts, 'operator', p_operator, 'reason', p_reason));
END $$;

-- Deletes what the preview with this time and mark showed. If that is no longer the same, nothing is deleted.
CREATE FUNCTION wf.diag_retention_run(p_project text, p_operator text, p_reason text, p_as_of timestamptz, p_mark text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE s bigint[]; r uuid[]; v_due jsonb; v_done jsonb; v_records int8multirange;
BEGIN
  PERFORM wf._diag_who_and_why(p_project, p_operator, p_reason);
  IF length(p_reason) > 500 THEN RAISE EXCEPTION 'the reason is at most 500 characters' USING ERRCODE = 'WF137'; END IF;
  IF p_as_of IS NULL OR p_mark IS NULL OR p_as_of > clock_timestamp() THEN RAISE EXCEPTION 'look at the preview first' USING ERRCODE = 'WF137'; END IF;
  PERFORM wf._diag_idle(p_project); -- first: a worker's import holds its task's row, then takes the client lock
  PERFORM wf._diag_lock(p_project, true);
  s := wf._diag_due_sources(p_project, p_as_of);
  r := wf._diag_due_runs(p_project, p_as_of);
  IF wf._diag_due_mark(p_project, s, r) <> p_mark THEN RAISE EXCEPTION 'what is due has changed since the preview; look at it again' USING ERRCODE = 'WF137'; END IF;
  IF cardinality(s) = 0 AND cardinality(r) = 0 THEN RAISE EXCEPTION 'nothing is due' USING ERRCODE = 'WF137'; END IF;
  v_due := wf._diag_counts(p_project, s, r);
  SELECT range_agg(int8range(d.id, d.id, '[]')) INTO v_records FROM wf.diag_records d WHERE d.project_id = p_project AND d.source_id = ANY (s);
  v_done := wf._diag_purge(p_project, s, r);
  IF v_done <> v_due THEN RAISE EXCEPTION 'the deletion did not match its preview, so nothing was deleted' USING ERRCODE = 'WF137'; END IF;
  PERFORM wf._diag_deleted(p_project, 'retention', v_done, v_records, p_operator, p_reason);
  RETURN v_done;
END $$;

-- Every Diagnosis row of one client, its consent history included. p_typed: the client's id, typed again.
CREATE FUNCTION wf.diag_erase_client(p_project text, p_operator text, p_reason text, p_typed text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE v_all jsonb; v_done jsonb;
BEGIN
  PERFORM wf._diag_who_and_why(p_project, p_operator, p_reason);
  IF length(p_reason) > 500 THEN RAISE EXCEPTION 'the reason is at most 500 characters' USING ERRCODE = 'WF137'; END IF;
  IF p_typed IS DISTINCT FROM p_project THEN RAISE EXCEPTION 'the client id typed is not this client''s' USING ERRCODE = 'WF137'; END IF;
  PERFORM wf._diag_idle(p_project); -- first: a worker's import holds its task's row, then takes the client lock
  PERFORM wf._diag_lock(p_project, true);
  v_all := wf._diag_counts(p_project, NULL, NULL);
  IF NOT EXISTS (SELECT 1 FROM jsonb_each_text(v_all) e WHERE e.value <> '0') THEN RAISE EXCEPTION 'nothing is stored for this client' USING ERRCODE = 'WF137'; END IF;
  v_done := wf._diag_purge(p_project, NULL, NULL);
  IF v_done <> v_all THEN RAISE EXCEPTION 'the erasure did not match its count, so nothing was deleted' USING ERRCODE = 'WF137'; END IF;
  PERFORM wf._diag_deleted(p_project, 'erase', v_done, NULL, p_operator, p_reason);
  RETURN v_done;
END $$;

REVOKE ALL ON FUNCTION wf._diag_consent_problems(text, text, jsonb), wf._diag_consent_gate(text, text, jsonb, text), wf._diag_lock(text, boolean), wf.d_diag_ai_check(uuid, text, bigint, text, jsonb),
  wf._diag_who_and_why(text, text, text), wf.diag_consent_record(text, text, text, text, boolean, boolean, integer, integer, integer), wf.diag_consent_withdraw(text, text, text, text), wf.diag_consent_status(text),
  wf._diag_older(timestamptz, integer, timestamptz), wf._diag_periods(text), wf._diag_due_sources(text, timestamptz), wf._diag_due_runs(text, timestamptz), wf._diag_counts(text, bigint[], uuid[]),
  wf._diag_due_mark(text, bigint[], uuid[]), wf.diag_deletion_preview(text), wf._diag_idle(text), wf._diag_purge(text, bigint[], uuid[]), wf._diag_deleted(text, text, jsonb, int8multirange, text, text),
  wf.diag_retention_run(text, text, text, timestamptz, text), wf.diag_erase_client(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.d_diag_ai_check(uuid, text, bigint, text, jsonb) TO wf_worker;
GRANT EXECUTE ON FUNCTION wf.diag_consent_record(text, text, text, text, boolean, boolean, integer, integer, integer), wf.diag_consent_withdraw(text, text, text, text), wf.diag_consent_status(text),
  wf.diag_deletion_preview(text), wf.diag_retention_run(text, text, text, timestamptz, text), wf.diag_erase_client(text, text, text, text) TO wf_human;
GRANT SELECT ON wf.diag_consents, wf.diag_deletions, wf.diag_model_retention TO wf_human;
