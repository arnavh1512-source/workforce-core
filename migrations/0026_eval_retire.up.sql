-- 0026: retire saturated evaluation cases (add-on batch F; ADR-0028).
-- A case every configuration passes in every run no longer tells them apart.
-- A person retires it, with the reason; the improvement loop stops using it.
-- Nothing is deleted, and nothing but a person can retire a case.
-- Rollback: 0026_eval_retire.down.sql.
ALTER TABLE wf.eval_cases
  ADD COLUMN retired_at timestamptz,
  ADD COLUMN retired_by text,
  ADD COLUMN retire_reason text CHECK (retire_reason IS NULL OR length(retire_reason) <= 1000);

CREATE FUNCTION wf.retire_eval_case(p_id bigint, p_operator text, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('retire_eval_case', p_operator);
  IF COALESCE(length(trim(p_reason)), 0) = 0 THEN RAISE EXCEPTION 'retiring a case needs a reason' USING ERRCODE = 'WF114'; END IF;
  UPDATE wf.eval_cases SET retired_at = clock_timestamp(), retired_by = p_operator, retire_reason = left(p_reason, 1000)
   WHERE id = p_id AND retired_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'no active case %', p_id USING ERRCODE = 'WF114'; END IF;
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (wf._actor(), 'eval_case_retired', p_id::text, jsonb_build_object('reason', p_reason, 'operator', p_operator));
END $$;
REVOKE EXECUTE ON FUNCTION wf.retire_eval_case(bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.retire_eval_case(bigint, text, text) TO wf_human;
