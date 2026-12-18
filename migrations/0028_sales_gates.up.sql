-- 0028: gates for the Sales draft checks (Sales batch 4; ADR-0034).
--   * One gate per check, all in observe mode: a failed check is stored with
--     the draft, shown to the owner, and recorded as 'checks_observed' when
--     the draft is approved anyway. Nothing is refused for it.
--   * Promotion is a person's step: SELECT wf.set_gate_mode('sales_no_fake_urgency', 'enforce', '<why>');
--     then approval refuses a draft that failed that check (WF119).
--   * A check with no gate row (an unknown check) counts as enforced: fail closed.
-- Rollback: 0028_sales_gates.down.sql restores 0027's sales_draft_decide.
INSERT INTO wf.gates (id, method, mode, created_by) VALUES
  ('sales_claims_supported', 'acceptance_checks', 'observe', 'migration 0028'),
  ('sales_no_fake_personalisation', 'acceptance_checks', 'observe', 'migration 0028'),
  ('sales_no_fake_urgency', 'acceptance_checks', 'observe', 'migration 0028'),
  ('sales_has_opt_out_line', 'acceptance_checks', 'observe', 'migration 0028');

CREATE OR REPLACE FUNCTION wf.sales_draft_decide(p_project text, p_draft uuid, p_operator text, p_content_hash text, p_decision text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE d wf.sales_drafts%ROWTYPE; l wf.sales_leads%ROWTYPE; failed text[]; enforced text[];
BEGIN
  IF COALESCE(length(trim(p_operator)), 0) = 0 THEN RAISE EXCEPTION 'who decides is required' USING ERRCODE = 'WF118'; END IF;
  SELECT * INTO d FROM wf.sales_drafts WHERE id = p_draft AND project_id = p_project FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such draft' USING ERRCODE = 'WF120'; END IF;
  IF d.content_hash IS DISTINCT FROM p_content_hash THEN
    RAISE EXCEPTION 'the draft is not the one you saw' USING ERRCODE = 'WF118';
  END IF;
  l := wf._sales_lead(p_project, d.lead_id);
  IF p_decision = 'approve' THEN
    IF l.status = 'do_not_contact' OR wf._sales_blocked(l) THEN
      RAISE EXCEPTION 'this lead is on the do-not-contact list' USING ERRCODE = 'WF117';
    END IF;
    -- The draft's checks: a failed check blocks approval only if its gate is enforced; in observe it is recorded.
    SELECT array_agg(c->>'check' ORDER BY c->>'check') INTO failed FROM jsonb_array_elements(d.checks) c WHERE (c->>'ok')::boolean IS NOT TRUE;
    SELECT array_agg(f ORDER BY f) INTO enforced FROM unnest(failed) f
     WHERE COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = replace(f, '.', '_')), 'enforce') = 'enforce';
    IF enforced IS NOT NULL THEN
      RAISE EXCEPTION 'the draft failed enforced checks: %', array_to_string(enforced, ', ') USING ERRCODE = 'WF119';
    END IF;
    IF failed IS NOT NULL THEN
      PERFORM wf._sales_event(p_project, l.id, 'checks_observed', jsonb_build_object('draft', d.id, 'failed', to_jsonb(failed), 'operator', p_operator));
    END IF;
    UPDATE wf.sales_drafts SET status = 'approved', decided_by = p_operator, decided_at = clock_timestamp(), decision_note = p_note WHERE id = d.id;
    UPDATE wf.sales_leads SET status = 'approved' WHERE id = l.id AND status IN ('new', 'researched', 'audited', 'scored', 'drafted');
  ELSIF p_decision = 'reject' THEN
    UPDATE wf.sales_drafts SET status = 'rejected', decided_by = p_operator, decided_at = clock_timestamp(), decision_note = p_note WHERE id = d.id;
  ELSE
    RAISE EXCEPTION 'decision must be approve or reject' USING ERRCODE = 'WF118';
  END IF;
  PERFORM wf._sales_event(p_project, l.id, 'draft_' || p_decision || CASE WHEN p_decision = 'approve' THEN 'd' ELSE 'ed' END,
                          jsonb_build_object('draft', d.id, 'version', d.version, 'operator', p_operator, 'note', p_note));
END $$;

