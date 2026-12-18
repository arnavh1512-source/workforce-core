-- 0023: rule hygiene for the self-improvement loop, and an evidence-only board
-- (add-on batch C; ADR-0030). A "rule" is an active improvement artifact:
-- prompt wording, report-template wording or a client note.
--   * A new rule needs evidence from at least 2 occurrences (failures that
--     were not withdrawn) and a person's approval: the system can no longer
--     apply a rule itself (WF108); it recommends, a person applies (WF109
--     for too little evidence).
--   * Caps on active rules (a rule is one line of wording): 5 per agent's
--     prompt wording, 12 per client, 10 global (WF110). Client memory notes
--     are facts the client told us, not rules, and are not counted.
--   * Every rule has a sunset date (30 days); after it, the rule is no longer
--     used until a person re-justifies it.
--   * Withdrawing the notice (failure) a rule rests on flags every dependent rule.
--   * wf.rule_churn: rules added and removed in a window (the weekly prune report).
--   * wf.board_posts: agents post raw evidence only: an artifact version and a
--     verbatim quote the database finds in it. There is no field for a summary
--     or a verdict.
-- Rollback: 0023_rule_hygiene.down.sql.

ALTER TABLE wf.improvement_failures
  ADD COLUMN withdrawn_at timestamptz,
  ADD COLUMN withdrawn_by text,
  ADD COLUMN withdrawn_reason text CHECK (withdrawn_reason IS NULL OR length(withdrawn_reason) <= 2000);
GRANT SELECT (withdrawn_at, withdrawn_by, withdrawn_reason) ON wf.improvement_failures TO wf_orchestrator, wf_human;

ALTER TABLE wf.improvement_artifacts
  ADD COLUMN sunset_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '30 days'),
  ADD COLUMN rejustifications jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE wf.improvement_changes
  ADD COLUMN flagged_at timestamptz,
  ADD COLUMN flag_reason text CHECK (flag_reason IS NULL OR length(flag_reason) <= 2000);

-- A rule is one non-empty line of wording.
CREATE FUNCTION wf._rule_lines(p_text text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf AS $$
  SELECT count(*)::int FROM regexp_split_to_table(COALESCE(p_text, ''), E'\n') l WHERE trim(l) <> ''
$$;

-- Active = not rolled back and before its sunset.
CREATE FUNCTION wf._rule_active(a wf.improvement_artifacts) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT NOT a.rolled_back AND a.sunset_at > clock_timestamp()
$$;
REVOKE EXECUTE ON FUNCTION wf._rule_lines(text), wf._rule_active(wf.improvement_artifacts) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf._rule_lines(text), wf._rule_active(wf.improvement_artifacts) TO wf_orchestrator, wf_human;

CREATE OR REPLACE FUNCTION wf.improvement_change_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE ev integer; n integer;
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
      -- 0023: every new rule needs a person's approval.
      RAISE EXCEPTION 'a new rule needs a person''s approval; the system can only recommend it' USING ERRCODE = 'WF108';
    END IF;
    -- 0023: evidence from at least 2 occurrences that were not withdrawn.
    SELECT count(DISTINCT f.id) INTO ev FROM wf.improvement_failures f WHERE f.id = ANY (NEW.motivating_failures) AND f.withdrawn_at IS NULL;
    IF ev < 2 THEN
      RAISE EXCEPTION 'a new rule needs evidence from at least 2 occurrences (has %)', ev USING ERRCODE = 'WF109';
    END IF;
    -- 0023: caps on active rules. A rule is one line of wording; client memory notes are facts, not rules.
    IF NEW.class IN ('prompt_wording', 'report_template') THEN
      n := wf._rule_lines(NEW.proposed_text);
      IF NEW.class = 'prompt_wording' AND n > 5 THEN
        RAISE EXCEPTION 'agent % would have % rules here (cap 5)', NEW.key, n USING ERRCODE = 'WF110';
      END IF;
      SELECT n + COALESCE(sum(wf._rule_lines(x.content)), 0) INTO n FROM (
        SELECT DISTINCT ON (a.class, a.key) a.content FROM wf.improvement_artifacts a
         WHERE a.class IN ('prompt_wording', 'report_template') AND a.project_id IS NOT DISTINCT FROM NEW.project_id
           AND NOT (a.class = NEW.class AND a.key = NEW.key) AND wf._rule_active(a)
         ORDER BY a.class, a.key, a.version DESC) x;
      IF NEW.project_id IS NOT NULL AND n > 12 THEN
        RAISE EXCEPTION 'client % would have % active rules (cap 12)', NEW.project_id, n USING ERRCODE = 'WF110';
      ELSIF NEW.project_id IS NULL AND n > 10 THEN
        RAISE EXCEPTION 'there would be % active global rules (cap 10)', n USING ERRCODE = 'WF110';
      END IF;
    END IF;
    NEW.applied_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;

-- Rules past their sunset are not used.
CREATE OR REPLACE FUNCTION wf.active_improvements(p_project text) RETURNS TABLE (class text, key text, version integer, content text, source_label text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT DISTINCT ON (a.class, a.key) a.class, a.key, a.version, a.content, a.source_label
    FROM wf.improvement_artifacts a
   WHERE wf._rule_active(a) AND (a.project_id = p_project OR (a.project_id IS NULL AND a.class <> 'client_note'))
   ORDER BY a.class, a.key, (a.project_id IS NULL), a.version DESC
$$;

-- A person re-justifies a rule: a new sunset (1 to 90 days) and the reason, kept.
CREATE FUNCTION wf.improvement_rejustify(p_change bigint, p_operator text, p_note text, p_days integer) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE ch wf.improvement_changes%ROWTYPE; s timestamptz;
BEGIN
  PERFORM wf._set_actor('improvement_rejustify', p_operator);
  IF COALESCE(length(trim(p_note)), 0) = 0 THEN RAISE EXCEPTION 're-justifying a rule needs a reason' USING ERRCODE = 'WF102'; END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'a rule is re-justified for 1 to 90 days' USING ERRCODE = 'WF102'; END IF;
  SELECT * INTO ch FROM wf.improvement_changes WHERE id = p_change FOR UPDATE;
  IF NOT FOUND OR ch.status <> 'applied' THEN RAISE EXCEPTION 'change % is not an applied rule', p_change USING ERRCODE = 'WF102'; END IF;
  s := clock_timestamp() + make_interval(days => p_days);
  UPDATE wf.improvement_artifacts SET sunset_at = s,
         rejustifications = rejustifications || jsonb_build_array(jsonb_build_object('by', p_operator, 'at', clock_timestamp(), 'note', left(p_note, 1000), 'until', s))
   WHERE id = ch.artifact_id;
  UPDATE wf.improvement_changes SET flagged_at = NULL, flag_reason = NULL WHERE id = p_change;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'rule_rejustified', p_change::text, jsonb_build_object('note', p_note, 'until', s, 'operator', p_operator));
  RETURN s;
END $$;

-- A person withdraws a notice (a failure record); every rule resting on it is flagged.
CREATE FUNCTION wf.withdraw_failure(p_failure bigint, p_operator text, p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE n integer;
BEGIN
  PERFORM wf._set_actor('withdraw_failure', p_operator);
  IF COALESCE(length(trim(p_reason)), 0) = 0 THEN RAISE EXCEPTION 'withdrawing a notice needs a reason' USING ERRCODE = 'WF102'; END IF;
  UPDATE wf.improvement_failures SET withdrawn_at = clock_timestamp(), withdrawn_by = p_operator, withdrawn_reason = left(p_reason, 2000)
   WHERE id = p_failure AND withdrawn_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'no notice % to withdraw', p_failure USING ERRCODE = 'WF102'; END IF;
  UPDATE wf.improvement_changes SET flagged_at = clock_timestamp(), flag_reason = left('notice ' || p_failure || ' it rests on was withdrawn: ' || p_reason, 2000)
   WHERE p_failure = ANY (motivating_failures) AND status IN ('applied', 'queued');
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'notice_withdrawn', p_failure::text, jsonb_build_object('reason', p_reason, 'flagged_rules', n, 'operator', p_operator));
  RETURN n;
END $$;

-- Rules added and removed in a window (removed: undone, rolled back, or reaching their sunset).
CREATE FUNCTION wf.rule_churn(p_from timestamptz, p_to timestamptz) RETURNS TABLE (added integer, removed integer, sunset integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT (SELECT count(*)::int FROM wf.improvement_changes WHERE status IN ('applied', 'undone', 'rolled_back') AND applied_at >= p_from AND applied_at < p_to),
         (SELECT count(*)::int FROM wf.improvement_changes WHERE status IN ('undone', 'rolled_back') AND ended_at >= p_from AND ended_at < p_to),
         (SELECT count(*)::int FROM wf.improvement_changes c JOIN wf.improvement_artifacts a ON a.id = c.artifact_id
           WHERE c.status = 'applied' AND a.sunset_at >= p_from AND a.sunset_at < p_to AND a.sunset_at <= clock_timestamp())
$$;

REVOKE EXECUTE ON FUNCTION wf.improvement_rejustify(bigint, text, text, integer), wf.withdraw_failure(bigint, text, text), wf.rule_churn(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.improvement_rejustify(bigint, text, text, integer), wf.withdraw_failure(bigint, text, text) TO wf_human;
GRANT EXECUTE ON FUNCTION wf.rule_churn(timestamptz, timestamptz) TO wf_orchestrator, wf_human;

-- The shared board: raw evidence only.
CREATE TABLE wf.board_posts (
  id               bigserial PRIMARY KEY,
  objective_id     uuid NOT NULL REFERENCES wf.objectives(id),
  task_id          uuid NOT NULL REFERENCES wf.tasks(id),
  artifact_id      uuid NOT NULL REFERENCES wf.artifacts(id),
  artifact_version integer NOT NULL,
  quote            text NOT NULL CHECK (length(quote) BETWEEN 8 AND 1000),
  trust            text NOT NULL CHECK (trust IN ('trusted', 'untrusted')),
  posted_by        text NOT NULL,
  posted_at        timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX board_posts_objective ON wf.board_posts (objective_id, id);
CREATE TRIGGER board_posts_immutable BEFORE UPDATE OR DELETE ON wf.board_posts FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

CREATE FUNCTION wf.post_evidence(p_task uuid, p_worker text, p_fence bigint, p_artifact text, p_version integer, p_quote text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; a wf.artifacts%ROWTYPE; v wf.artifact_versions%ROWTYPE; body text; id_ bigint;
BEGIN
  PERFORM wf._set_actor('post_evidence', p_worker);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO a FROM wf.artifacts WHERE objective_id = t.objective_id AND name = p_artifact;
  IF NOT FOUND THEN RAISE EXCEPTION 'artifact "%" does not exist', p_artifact USING ERRCODE = 'WF093'; END IF;
  IF NOT wf._can_read_artifact(p_task, a.id, p_version) THEN
    RAISE EXCEPTION 'task % may not read artifact "%" version %', p_task, p_artifact, p_version USING ERRCODE = 'WF092';
  END IF;
  SELECT * INTO v FROM wf.artifact_versions WHERE artifact_id = a.id AND version = p_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'artifact "%" has no version %', p_artifact, p_version USING ERRCODE = 'WF093'; END IF;
  body := CASE jsonb_typeof(v.content) WHEN 'string' THEN v.content #>> '{}' ELSE v.content::text END;
  IF p_quote IS NULL OR length(p_quote) < 8 OR position(p_quote IN body) = 0 THEN
    RAISE EXCEPTION 'evidence must be a verbatim quote (8 or more characters) from artifact "%" version %; summaries and verdicts are not posted', p_artifact, p_version USING ERRCODE = 'WF111';
  END IF;
  INSERT INTO wf.board_posts (objective_id, task_id, artifact_id, artifact_version, quote, trust, posted_by)
  VALUES (t.objective_id, p_task, a.id, p_version, p_quote, v.trust, wf._actor()) RETURNING id INTO id_;
  RETURN id_;
END $$;

CREATE FUNCTION wf.board(p_task uuid, p_worker text, p_fence bigint) RETURNS TABLE (id bigint, artifact text, version integer, quote text, trust text, from_task uuid, posted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  RETURN QUERY SELECT b.id, a.name, b.artifact_version, b.quote, b.trust, b.task_id, b.posted_at
                 FROM wf.board_posts b JOIN wf.artifacts a ON a.id = b.artifact_id
                WHERE b.objective_id = t.objective_id ORDER BY b.id DESC LIMIT 100;
END $$;
REVOKE EXECUTE ON FUNCTION wf.post_evidence(uuid, text, bigint, text, integer, text), wf.board(uuid, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.post_evidence(uuid, text, bigint, text, integer, text), wf.board(uuid, text, bigint) TO wf_worker;
GRANT SELECT ON wf.board_posts TO wf_orchestrator, wf_human;
