-- Rollback of 0029.
CREATE OR REPLACE FUNCTION wf.sales_mark_sent_manually(p_project text, p_draft uuid, p_operator text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE d wf.sales_drafts%ROWTYPE; l wf.sales_leads%ROWTYPE;
BEGIN
  IF COALESCE(length(trim(p_operator)), 0) = 0 THEN RAISE EXCEPTION 'who sent it is required' USING ERRCODE = 'WF118'; END IF;
  SELECT * INTO d FROM wf.sales_drafts WHERE id = p_draft AND project_id = p_project FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such draft' USING ERRCODE = 'WF120'; END IF;
  l := wf._sales_lead(p_project, d.lead_id);
  IF l.status = 'do_not_contact' OR wf._sales_blocked(l) THEN
    RAISE EXCEPTION 'this lead is on the do-not-contact list' USING ERRCODE = 'WF117';
  END IF;
  UPDATE wf.sales_drafts SET status = 'sent_manually', sent_by = p_operator, sent_at = clock_timestamp() WHERE id = d.id; -- the guard allows this only from approved
  UPDATE wf.sales_leads SET status = 'sent_manually' WHERE id = l.id AND status NOT IN ('replied', 'won', 'lost', 'do_not_contact');
  PERFORM wf._sales_event(p_project, l.id, 'sent_manually', jsonb_build_object('draft', d.id, 'version', d.version, 'channel', d.channel, 'operator', p_operator));
END $$;

DROP FUNCTION wf.sales_send_settings_set(text, boolean, integer, time, time, text, text, text);
DROP FUNCTION wf._sales_quiet(timestamptz, wf.sales_send_settings);
DROP TABLE wf.sales_send_settings;
ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gates WHERE id = 'sales_send_limits';
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
