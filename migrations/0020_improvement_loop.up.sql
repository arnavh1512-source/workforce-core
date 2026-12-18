-- 0020: the bounded self-improvement loop (improvement pass, batch 6; ADR-0026).
-- What the loop may change automatically: prompt wording, report template
-- wording and client notes, one change in 24 hours, reversible and logged.
-- Everything else (permissions, approval and send rules, verifier checks and
-- thresholds, spend caps, isolation and the client registry, tool
-- definitions, its own rules, the evaluation sets, few-shot examples) may be
-- drafted as a proposal for a person and is never applied by the loop: the
-- database refuses it as well as the code.
-- The held-out set is readable only by the judge (wf_verifier), never by the
-- loop (wf_orchestrator) that proposes changes.
-- Rollback: 0020_improvement_loop.down.sql.

-- Failure records: ground truth from outcomes (verifier rejections,
-- escalations, approval rejections, operator edits, client replies, reverts).
CREATE TABLE wf.improvement_failures (
  id             bigserial PRIMARY KEY,
  project_id     text NOT NULL,
  period         text,
  agent_id       text,
  versions_used  jsonb NOT NULL DEFAULT '{}'::jsonb,
  task_id        uuid REFERENCES wf.tasks(id),
  output_version integer,
  source         text NOT NULL CHECK (source IN ('verifier', 'escalation', 'approval_rejection', 'operator_edit', 'client_reply', 'revert')),
  category       text NOT NULL CHECK (category IN ('wrong_number', 'uncited_number', 'unsupported_cause', 'tone', 'missing_data', 'other')),
  failed_check   text,
  reason         text NOT NULL CHECK (length(reason) <= 2000),
  trust          text NOT NULL DEFAULT 'untrusted' CHECK (trust = 'untrusted'),
  model          text,
  cost_usd       numeric(14,8),
  operator_note  text CHECK (operator_note IS NULL OR length(operator_note) <= 2000),
  source_key     text NOT NULL UNIQUE,
  recorded_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX improvement_failures_project_idx ON wf.improvement_failures (project_id, category, recorded_at);

-- Evaluation cases. golden (promoted failures, with the data snapshot, the bad
-- draft and the expected outcome) and must_pass (clean cases) are visible to
-- the loop; heldout is a separate table the loop cannot read.
CREATE TABLE wf.eval_cases (
  id             bigserial PRIMARY KEY,
  project_id     text NOT NULL,
  set_name       text NOT NULL CHECK (set_name IN ('golden', 'must_pass')),
  category       text,
  case_data      jsonb NOT NULL,
  source_failure bigint REFERENCES wf.improvement_failures(id),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE wf.eval_heldout (
  id             bigserial PRIMARY KEY,
  project_id     text NOT NULL,
  category       text,
  case_data      jsonb NOT NULL,
  source_failure bigint REFERENCES wf.improvement_failures(id),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Versioned artifacts the loop may change. Rows are immutable; the active
-- version is the latest one not rolled back.
CREATE TABLE wf.improvement_artifacts (
  id                  bigserial PRIMARY KEY,
  class               text NOT NULL CHECK (class IN ('prompt_wording', 'report_template', 'client_note')),
  key                 text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9._:-]{0,127}$'),
  project_id          text,
  version             integer NOT NULL CHECK (version >= 1),
  content             text NOT NULL CHECK (length(content) <= 4000),
  author              text NOT NULL CHECK (author IN ('system', 'operator')),
  reason              text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  source_label        text,
  motivating_failures bigint[] NOT NULL DEFAULT '{}',
  rolled_back         boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE NULLS NOT DISTINCT (class, key, project_id, version)
);

-- Proposed and applied changes.
CREATE TABLE wf.improvement_changes (
  id             bigserial PRIMARY KEY,
  class          text NOT NULL,
  key            text NOT NULL,
  project_id     text,
  scope          text NOT NULL CHECK (scope IN ('client', 'global')),
  proposed_text  text NOT NULL CHECK (length(proposed_text) <= 4000),
  reason         text NOT NULL,
  motivating_failures bigint[] NOT NULL DEFAULT '{}',
  status         text NOT NULL CHECK (status IN ('queued', 'applied', 'rejected', 'rolled_back', 'undone')),
  applied_by     text CHECK (applied_by IS NULL OR applied_by IN ('system', 'operator')),
  artifact_id    bigint REFERENCES wf.improvement_artifacts(id),
  previous_artifact_id bigint REFERENCES wf.improvement_artifacts(id),
  eval           jsonb NOT NULL DEFAULT '{}'::jsonb,
  baseline_live  jsonb,
  decided_by     text,
  rollback_reason text,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  applied_at     timestamptz,
  ended_at       timestamptz
);

-- The rules the loop may never break, in the database as well as in code.
CREATE FUNCTION wf.improvement_change_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'improvement changes cannot be deleted' USING ERRCODE = 'WF102'; END IF;
  IF NEW.status = 'applied' AND (TG_OP = 'INSERT' OR OLD.status <> 'applied') THEN
    IF NEW.class NOT IN ('prompt_wording', 'report_template', 'client_note') THEN
      RAISE EXCEPTION 'class % can never be applied by the improvement loop; a person changes it through its own path', NEW.class USING ERRCODE = 'WF102';
    END IF;
    IF NEW.applied_by = 'system' THEN
      IF NEW.scope <> 'client' THEN
        RAISE EXCEPTION 'a global rule is promoted only by a person' USING ERRCODE = 'WF102';
      END IF;
      IF EXISTS (SELECT 1 FROM wf.improvement_changes c WHERE c.applied_by = 'system' AND c.applied_at > clock_timestamp() - interval '24 hours' AND c.id <> NEW.id) THEN
        RAISE EXCEPTION 'at most one automatic change in 24 hours' USING ERRCODE = 'WF102';
      END IF;
    END IF;
    NEW.applied_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER improvement_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.improvement_changes FOR EACH ROW EXECUTE FUNCTION wf.improvement_change_guard();

CREATE FUNCTION wf.improvement_artifact_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'artifact versions cannot be deleted' USING ERRCODE = 'WF102'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.content <> OLD.content OR NEW.class <> OLD.class OR NEW.key <> OLD.key OR NEW.version <> OLD.version
                           OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.author <> OLD.author) THEN
    RAISE EXCEPTION 'artifact versions are immutable; write a new version' USING ERRCODE = 'WF102';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER improvement_artifacts_guard BEFORE UPDATE OR DELETE ON wf.improvement_artifacts FOR EACH ROW EXECUTE FUNCTION wf.improvement_artifact_guard();

-- Which artifact versions each task ran with ("every report stores the versions used").
CREATE TABLE wf.task_run_versions (
  task_id    uuid PRIMARY KEY REFERENCES wf.tasks(id),
  versions   jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Grants. The loop runs as wf_orchestrator; the judge as wf_verifier; the console as wf_human.
GRANT SELECT, INSERT ON wf.improvement_failures, wf.eval_cases, wf.improvement_artifacts, wf.improvement_changes, wf.task_run_versions TO wf_orchestrator;
GRANT UPDATE (status, decided_by, rollback_reason, ended_at, applied_by, artifact_id, previous_artifact_id, eval, baseline_live) ON wf.improvement_changes TO wf_orchestrator;
GRANT UPDATE (rolled_back) ON wf.improvement_artifacts TO wf_orchestrator;
GRANT USAGE ON SEQUENCE wf.improvement_failures_id_seq, wf.eval_cases_id_seq, wf.improvement_artifacts_id_seq, wf.improvement_changes_id_seq TO wf_orchestrator;
GRANT SELECT ON wf.improvement_failures, wf.eval_cases, wf.improvement_artifacts, wf.improvement_changes, wf.task_run_versions TO wf_human;
GRANT SELECT, INSERT, DELETE ON wf.eval_heldout TO wf_verifier;
GRANT USAGE ON SEQUENCE wf.eval_heldout_id_seq TO wf_verifier;
-- The judge may count held-out cases per project for the console, without reading them.
CREATE FUNCTION wf.heldout_counts() RETURNS TABLE (project_id text, n bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT project_id, count(*) FROM wf.eval_heldout GROUP BY project_id
$$;
REVOKE EXECUTE ON FUNCTION wf.heldout_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.heldout_counts() TO wf_orchestrator, wf_human;
-- A person's undo and decisions on queued proposals (console, as wf_human).
CREATE FUNCTION wf.improvement_decide(p_change bigint, p_decision text, p_operator text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE ch wf.improvement_changes%ROWTYPE;
BEGIN
  PERFORM wf._set_actor('improvement_decide', p_operator);
  IF COALESCE(length(trim(p_note)), 0) = 0 THEN RAISE EXCEPTION 'a decision needs a note' USING ERRCODE = 'WF102'; END IF;
  SELECT * INTO ch FROM wf.improvement_changes WHERE id = p_change FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no change %', p_change USING ERRCODE = 'WF102'; END IF;
  IF p_decision = 'undo' THEN
    IF ch.status <> 'applied' THEN RAISE EXCEPTION 'change % is not applied', p_change USING ERRCODE = 'WF102'; END IF;
    UPDATE wf.improvement_artifacts SET rolled_back = true WHERE id = ch.artifact_id;
    UPDATE wf.improvement_changes SET status = 'undone', decided_by = p_operator, rollback_reason = left(p_note, 2000), ended_at = clock_timestamp() WHERE id = p_change;
  ELSIF p_decision = 'reject' THEN
    IF ch.status <> 'queued' THEN RAISE EXCEPTION 'change % is not queued', p_change USING ERRCODE = 'WF102'; END IF;
    UPDATE wf.improvement_changes SET status = 'rejected', decided_by = p_operator, rollback_reason = left(p_note, 2000), ended_at = clock_timestamp() WHERE id = p_change;
  ELSE
    RAISE EXCEPTION 'decision must be undo or reject (approving a queued change is apply_by_operator)' USING ERRCODE = 'WF102';
  END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'improvement_' || p_decision, p_change::text, jsonb_build_object('note', p_note, 'operator', p_operator));
END $$;
REVOKE EXECUTE ON FUNCTION wf.improvement_decide(bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.improvement_decide(bigint, text, text, text) TO wf_human;

-- A person applies a queued change in an allowed class (a global rule, or one the loop could not apply).
CREATE FUNCTION wf.improvement_apply_by_operator(p_change bigint, p_operator text, p_note text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE ch wf.improvement_changes%ROWTYPE; prev wf.improvement_artifacts%ROWTYPE; v integer; art bigint;
BEGIN
  PERFORM wf._set_actor('improvement_apply_by_operator', p_operator);
  IF COALESCE(length(trim(p_note)), 0) = 0 THEN RAISE EXCEPTION 'applying a change needs a note' USING ERRCODE = 'WF102'; END IF;
  SELECT * INTO ch FROM wf.improvement_changes WHERE id = p_change FOR UPDATE;
  IF NOT FOUND OR ch.status <> 'queued' THEN RAISE EXCEPTION 'change % is not queued', p_change USING ERRCODE = 'WF102'; END IF;
  IF ch.class NOT IN ('prompt_wording', 'report_template', 'client_note') THEN
    RAISE EXCEPTION 'class % is not changed through the improvement loop', ch.class USING ERRCODE = 'WF102';
  END IF;
  SELECT * INTO prev FROM wf.improvement_artifacts a WHERE a.class = ch.class AND a.key = ch.key AND a.project_id IS NOT DISTINCT FROM ch.project_id AND NOT a.rolled_back ORDER BY a.version DESC LIMIT 1;
  SELECT COALESCE(max(version), 0) + 1 INTO v FROM wf.improvement_artifacts a WHERE a.class = ch.class AND a.key = ch.key AND a.project_id IS NOT DISTINCT FROM ch.project_id;
  INSERT INTO wf.improvement_artifacts (class, key, project_id, version, content, author, reason, motivating_failures)
  VALUES (ch.class, ch.key, ch.project_id, v, ch.proposed_text, 'operator', left(ch.reason || ' (applied by ' || p_operator || ': ' || p_note || ')', 2000), ch.motivating_failures) RETURNING id INTO art;
  UPDATE wf.improvement_changes SET status = 'applied', applied_by = 'operator', decided_by = p_operator, artifact_id = art, previous_artifact_id = prev.id WHERE id = p_change;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'improvement_applied_by_operator', p_change::text, jsonb_build_object('note', p_note, 'operator', p_operator));
  RETURN art;
END $$;
REVOKE EXECUTE ON FUNCTION wf.improvement_apply_by_operator(bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.improvement_apply_by_operator(bigint, text, text) TO wf_human;

-- The engine records which artifact versions a task ran with (fenced to the lease holder).
CREATE FUNCTION wf.record_run_versions(p_task uuid, p_worker text, p_fence bigint, p_versions jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('record_run_versions', p_worker);
  PERFORM wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  INSERT INTO wf.task_run_versions (task_id, versions) VALUES (p_task, p_versions)
  ON CONFLICT (task_id) DO UPDATE SET versions = EXCLUDED.versions, recorded_at = clock_timestamp();
END $$;
REVOKE EXECUTE ON FUNCTION wf.record_run_versions(uuid, text, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.record_run_versions(uuid, text, bigint, jsonb) TO wf_worker;
-- Active artifacts a worker may read for its task's project (client notes of that project only).
CREATE FUNCTION wf.active_improvements(p_project text) RETURNS TABLE (class text, key text, version integer, content text, source_label text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT DISTINCT ON (a.class, a.key) a.class, a.key, a.version, a.content, a.source_label
    FROM wf.improvement_artifacts a
   WHERE NOT a.rolled_back AND (a.project_id = p_project OR (a.project_id IS NULL AND a.class <> 'client_note'))
   ORDER BY a.class, a.key, (a.project_id IS NULL), a.version DESC
$$;
REVOKE EXECUTE ON FUNCTION wf.active_improvements(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.active_improvements(text) TO wf_worker, wf_orchestrator, wf_human;
-- The versions each task of the caller's objective ran with (for "every report stores the versions used").
CREATE FUNCTION wf.objective_run_versions(p_task uuid, p_worker text, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  RETURN COALESCE((SELECT jsonb_object_agg(regexp_replace(x.idempotency_key, '^plan:', ''), v.versions)
                     FROM wf.task_run_versions v JOIN wf.tasks x ON x.id = v.task_id WHERE x.objective_id = t.objective_id), '{}'::jsonb);
END $$;
REVOKE EXECUTE ON FUNCTION wf.objective_run_versions(uuid, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.objective_run_versions(uuid, text, bigint) TO wf_worker;
-- Re-sample the held-out split of a project (about 30%, by a new seed), so it
-- cannot be overfitted. Run by the judge (wf_verifier); the loop never sees which cases moved.
CREATE FUNCTION wf.resample_heldout(p_project text, p_seed integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE moved integer := 0; n integer;
BEGIN
  WITH all_cases AS (
    DELETE FROM wf.eval_heldout WHERE project_id = p_project RETURNING project_id, category, case_data, source_failure, 'heldout'::text AS was
  ), golden AS (
    DELETE FROM wf.eval_cases WHERE project_id = p_project AND set_name = 'golden' RETURNING project_id, category, case_data, source_failure, 'golden'::text AS was
  ), pool AS (SELECT * FROM all_cases UNION ALL SELECT * FROM golden),
  placed AS (
    SELECT *, (('x' || substr(md5(COALESCE(source_failure::text, case_data::text) || ':' || p_seed), 1, 8))::bit(32)::bigint % 1000) < 300 AS to_heldout FROM pool
  ), ins_h AS (
    INSERT INTO wf.eval_heldout (project_id, category, case_data, source_failure) SELECT project_id, category, case_data, source_failure FROM placed WHERE to_heldout RETURNING 1
  ), ins_g AS (
    INSERT INTO wf.eval_cases (project_id, set_name, category, case_data, source_failure) SELECT project_id, 'golden', category, case_data, source_failure FROM placed WHERE NOT to_heldout RETURNING 1
  )
  SELECT count(*) FILTER (WHERE (was = 'heldout') <> to_heldout) INTO moved FROM placed;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (current_user, 'heldout_resampled', p_project, jsonb_build_object('seed', p_seed, 'moved', moved));
  RETURN moved;
END $$;
REVOKE EXECUTE ON FUNCTION wf.resample_heldout(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.resample_heldout(text, integer) TO wf_verifier;
