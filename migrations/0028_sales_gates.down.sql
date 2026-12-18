-- Rollback of 0028.
CREATE OR REPLACE FUNCTION wf.sales_draft_decide(p_project text, p_draft uuid, p_operator text, p_content_hash text, p_decision text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE d wf.sales_drafts%ROWTYPE; l wf.sales_leads%ROWTYPE;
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

ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gates WHERE id IN ('sales_claims_supported', 'sales_no_fake_personalisation', 'sales_no_fake_urgency', 'sales_has_opt_out_line');
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
