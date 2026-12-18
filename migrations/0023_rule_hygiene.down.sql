-- Rollback of 0023.
DROP FUNCTION wf.board(uuid, text, bigint);
DROP FUNCTION wf.post_evidence(uuid, text, bigint, text, integer, text);
DROP TABLE wf.board_posts;
DROP FUNCTION wf.rule_churn(timestamptz, timestamptz);
DROP FUNCTION wf.withdraw_failure(bigint, text, text);
DROP FUNCTION wf.improvement_rejustify(bigint, text, text, integer);
CREATE OR REPLACE FUNCTION wf.active_improvements(p_project text) RETURNS TABLE (class text, key text, version integer, content text, source_label text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT DISTINCT ON (a.class, a.key) a.class, a.key, a.version, a.content, a.source_label
    FROM wf.improvement_artifacts a
   WHERE NOT a.rolled_back AND (a.project_id = p_project OR (a.project_id IS NULL AND a.class <> 'client_note'))
   ORDER BY a.class, a.key, (a.project_id IS NULL), a.version DESC
$$;
CREATE OR REPLACE FUNCTION wf.improvement_change_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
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
DROP FUNCTION wf._rule_active(wf.improvement_artifacts);
DROP FUNCTION wf._rule_lines(text);
ALTER TABLE wf.improvement_changes DROP COLUMN flag_reason, DROP COLUMN flagged_at;
ALTER TABLE wf.improvement_artifacts DROP COLUMN rejustifications, DROP COLUMN sunset_at;
REVOKE SELECT (withdrawn_at, withdrawn_by, withdrawn_reason) ON wf.improvement_failures FROM wf_orchestrator, wf_human;
ALTER TABLE wf.improvement_failures DROP COLUMN withdrawn_reason, DROP COLUMN withdrawn_by, DROP COLUMN withdrawn_at;
