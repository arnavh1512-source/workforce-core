-- Rollback of 0031. The functions and guards of 0027 and 0029 come back as they were.
-- Deleted leads do not come back. The deletion log, the periods and the send
-- records go with their tables: export them first if they are needed.
-- Do-not-contact entries are never removed, including those of kind
-- 'business'; 0027's functions ignore that kind until 0031 is applied again.
DROP FUNCTION wf.sales_lead_erase(text, uuid, text, boolean, text, text);
DROP FUNCTION wf.sales_lead_erase_preview(text, uuid);
DROP FUNCTION wf.sales_retention_run(text, timestamptz, text, text, text);
DROP FUNCTION wf.sales_retention_preview(text, timestamptz);
DROP FUNCTION wf.sales_retention_set(text, integer, integer, text, text);
DROP FUNCTION wf._sales_who_and_why(text, text);
DROP FUNCTION wf._sales_erase_checked(text, text, uuid[], timestamptz, timestamptz, text, text, text, boolean);
DROP FUNCTION wf._sales_erase_lock(text, uuid[]);
DROP FUNCTION wf._sales_erase(text, uuid[], timestamptz, text, boolean, boolean);
DROP FUNCTION wf._sales_erase_fingerprint(text, uuid[], timestamptz);
DROP FUNCTION wf._sales_erase_counts(text, uuid[], timestamptz);
DROP FUNCTION wf._sales_lists_before(text, timestamptz);
DROP FUNCTION wf._sales_due(text, timestamptz);
DROP FUNCTION wf._sales_in_use(text, uuid);

CREATE OR REPLACE FUNCTION wf.sales_mark_sent_manually(p_project text, p_draft uuid, p_operator text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE d wf.sales_drafts%ROWTYPE; l wf.sales_leads%ROWTYPE; s wf.sales_send_settings%ROWTYPE; today_n integer; problems text[] := '{}'; now_at timestamptz := clock_timestamp();
BEGIN
  IF COALESCE(length(trim(p_operator)), 0) = 0 THEN RAISE EXCEPTION 'who sent it is required' USING ERRCODE = 'WF118'; END IF;
  -- One mark at a time per client: the count below cannot race.
  PERFORM pg_advisory_xact_lock(hashtext('wf.sales_send'), hashtext(p_project));
  SELECT * INTO s FROM wf.sales_send_settings WHERE project_id = p_project;
  IF NOT FOUND OR NOT s.enabled THEN
    RAISE EXCEPTION 'sending is switched off for this client; a person must turn it on first' USING ERRCODE = 'WF121';
  END IF;
  SELECT * INTO d FROM wf.sales_drafts WHERE id = p_draft AND project_id = p_project FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such draft' USING ERRCODE = 'WF120'; END IF;
  l := wf._sales_lead(p_project, d.lead_id);
  IF l.status = 'do_not_contact' OR wf._sales_blocked(l) THEN
    RAISE EXCEPTION 'this lead is on the do-not-contact list' USING ERRCODE = 'WF117';
  END IF;
  IF d.status <> 'approved' THEN
    RAISE EXCEPTION 'only an approved draft can be marked sent (it is %)', d.status USING ERRCODE = 'WF116';
  END IF;
  SELECT count(*) INTO today_n FROM wf.sales_drafts x
   WHERE x.project_id = p_project AND x.status = 'sent_manually'
     AND (x.sent_at AT TIME ZONE s.time_zone)::date = (now_at AT TIME ZONE s.time_zone)::date;
  IF today_n >= s.daily_cap THEN problems := problems || format('daily cap of %s reached', s.daily_cap); END IF;
  IF wf._sales_quiet(now_at, s) THEN problems := problems || format('inside quiet hours (%s to %s, %s)', s.quiet_start, s.quiet_end, s.time_zone); END IF;
  IF cardinality(problems) > 0 THEN
    IF COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'sales_send_limits'), 'enforce') = 'enforce' THEN
      RAISE EXCEPTION 'send limits: %', array_to_string(problems, '; ') USING ERRCODE = 'WF122';
    END IF;
    PERFORM wf._sales_event(p_project, l.id, 'send_limits_observed', jsonb_build_object('draft', d.id, 'problems', to_jsonb(problems), 'operator', p_operator));
  END IF;
  UPDATE wf.sales_drafts SET status = 'sent_manually', sent_by = p_operator, sent_at = now_at WHERE id = d.id;
  UPDATE wf.sales_leads SET status = 'sent_manually' WHERE id = l.id AND status NOT IN ('replied', 'won', 'lost', 'do_not_contact');
  PERFORM wf._sales_event(p_project, l.id, 'sent_manually', jsonb_build_object('draft', d.id, 'version', d.version, 'channel', d.channel, 'operator', p_operator));
END $$;

CREATE OR REPLACE FUNCTION wf._sales_blocked(l wf.sales_leads) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT EXISTS (
    SELECT 1 FROM wf.sales_do_not_contact d WHERE d.project_id = l.project_id AND (
         (d.kind = 'phone' AND d.value_norm = l.phone_hash)
      OR (d.kind = 'email' AND d.value_norm = l.email_hash)
      OR (d.kind = 'domain' AND (d.value_norm = l.domain OR d.value_norm = l.email_domain
                                 OR l.domain LIKE '%.' || d.value_norm OR l.email_domain LIKE '%.' || d.value_norm))))
$$;
DROP FUNCTION wf._sales_business_key(text);
ALTER TABLE wf.sales_do_not_contact DROP CONSTRAINT sales_do_not_contact_kind_check;
-- NOT VALID: existing 'business' entries stay; new ones are refused.
ALTER TABLE wf.sales_do_not_contact ADD CONSTRAINT sales_do_not_contact_kind_check CHECK (kind IN ('phone', 'email', 'domain')) NOT VALID;

DROP TRIGGER project_documents_immutable ON wf.project_documents;
CREATE TRIGGER project_documents_immutable BEFORE UPDATE OR DELETE ON wf.project_documents FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
DROP FUNCTION wf.project_documents_guard();

CREATE OR REPLACE FUNCTION wf.sales_drafts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'drafts are never deleted' USING ERRCODE = 'WF115';
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.content_hash IS DISTINCT FROM OLD.content_hash OR NEW.claims IS DISTINCT FROM OLD.claims
     OR NEW.lead_id IS DISTINCT FROM OLD.lead_id OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.channel IS DISTINCT FROM OLD.channel OR NEW.trust IS DISTINCT FROM OLD.trust OR NEW.checks IS DISTINCT FROM OLD.checks THEN
    RAISE EXCEPTION 'a draft''s content never changes; write a new version' USING ERRCODE = 'WF116';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('approved', 'rejected'))
    OR (OLD.status = 'approved' AND NEW.status = 'sent_manually')) THEN
    RAISE EXCEPTION 'draft status cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'WF116';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION wf.sales_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'WF115';
END $$;
DROP TABLE wf.sales_sent_records;
DROP TABLE wf.sales_deletions;
DROP TABLE wf.sales_retention_settings;
DROP FUNCTION wf._sales_erasing(text);
DROP TABLE wf.sales_erase_pass;
