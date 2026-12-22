-- 0031: deleting Sales leads (retention, and one lead on request). ADR-0040.
--   * Periods are per client and chosen by a person. No row, or an empty
--     period, means nothing of that kind is ever deleted. There is no default.
--   * Two periods: leads with no reply, and leads with a reply, a win or a
--     loss recorded. Age counts from the last thing recorded about the lead.
--   * Look first (a preview that deletes nothing), then run: a run names the
--     preview's fingerprint and is refused if anything changed since (WF141).
--   * Only wf_human may call these functions. No worker, tool (tools reach
--     only wf.d_* functions), orchestrator or scheduler can.
--   * The guards stay on. They let a DELETE through only inside
--     wf._sales_erase, for its own transaction and its own client; there is
--     no setting to switch on. UPDATE is never let through.
--   * The do-not-contact list is never deleted from. When a lead that said no
--     is deleted, its phone hash, email hash and a hash of its identity
--     (kind 'business') are added first, so an import cannot bring it back
--     as a business that may be contacted.
--   * A send leaves a record with no lead in it, so the daily cap still counts it.
-- Rollback: 0031_sales_retention.down.sql.

CREATE TABLE wf.sales_retention_settings (
  project_id    text PRIMARY KEY CHECK (length(project_id) BETWEEN 1 AND 200),
  no_reply_days integer CHECK (no_reply_days BETWEEN 1 AND 3650),
  replied_days  integer CHECK (replied_days BETWEEN 1 AND 3650),
  changed_by    text NOT NULL,
  changed_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  change_note   text NOT NULL CHECK (length(change_note) BETWEEN 1 AND 500)
);

-- One row per deletion: who, why, when, how many. Never what was deleted.
CREATE TABLE wf.sales_deletions (
  id            bigserial PRIMARY KEY,
  project_id    text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('retention', 'request')),
  operator      text NOT NULL,
  reason        text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  as_of         timestamptz NOT NULL,
  no_reply_days integer,
  replied_days  integer,
  counts        jsonb NOT NULL,
  at            timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER sales_deletions_append_only BEFORE UPDATE OR DELETE ON wf.sales_deletions FOR EACH ROW EXECUTE FUNCTION wf.sales_append_only();

-- What is left of a send when its lead is deleted: that one happened, when, how and by whom. Not to whom.
CREATE TABLE wf.sales_sent_records (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL,
  channel     text NOT NULL,
  sent_by     text,
  sent_at     timestamptz NOT NULL
);
CREATE INDEX sales_sent_records_day ON wf.sales_sent_records (project_id, sent_at);
CREATE TRIGGER sales_sent_records_append_only BEFORE UPDATE OR DELETE ON wf.sales_sent_records FOR EACH ROW EXECUTE FUNCTION wf.sales_append_only();

-- A deletion in progress. The row lives only inside wf._sales_erase, so no other session ever sees one. Granted to no role.
CREATE TABLE wf.sales_erase_pass (
  xid         xid8 NOT NULL,
  project_id  text NOT NULL,
  PRIMARY KEY (xid, project_id)
);

-- Both must hold: the pass of this transaction and client, and the delete running inside wf._sales_erase.
-- So a session that writes a pass by hand (only the owner could) still gets no exception.
CREATE FUNCTION wf._sales_erasing(p_project text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE stack text;
BEGIN
  GET DIAGNOSTICS stack = PG_CONTEXT;
  RETURN position('_sales_erase(text,uuid[],timestamp with time zone,text,boolean)' IN stack) > 0
     AND EXISTS (SELECT 1 FROM wf.sales_erase_pass p WHERE p.xid = pg_current_xact_id() AND p.project_id = p_project);
END $$;

CREATE OR REPLACE FUNCTION wf.sales_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  -- Facts and events of a lead a person is deleting (ADR-0040). Every other table that uses this guard has no exception.
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME IN ('sales_lead_facts', 'sales_pipeline_events') THEN
    IF wf._sales_erasing(OLD.project_id) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'WF115';
END $$;

CREATE OR REPLACE FUNCTION wf.sales_drafts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF wf._sales_erasing(OLD.project_id) THEN RETURN OLD; END IF; -- ADR-0040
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

-- The owner's uploaded lead lists (kind 'sales_import') hold full numbers. Every other document stays immutable.
CREATE FUNCTION wf.project_documents_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.kind = 'sales_import' AND wf._sales_erasing(OLD.project_id) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION '% is append-only; % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'WF010';
END $$;
DROP TRIGGER project_documents_immutable ON wf.project_documents;
CREATE TRIGGER project_documents_immutable BEFORE UPDATE OR DELETE ON wf.project_documents FOR EACH ROW EXECUTE FUNCTION wf.project_documents_guard();

-- The lead row itself is what stops a second import of the same business. This hash takes over when the row goes.
ALTER TABLE wf.sales_do_not_contact DROP CONSTRAINT sales_do_not_contact_kind_check;
ALTER TABLE wf.sales_do_not_contact ADD CONSTRAINT sales_do_not_contact_kind_check CHECK (kind IN ('phone', 'email', 'domain', 'business'));
CREATE FUNCTION wf._sales_business_key(p_dedupe_key text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf AS $$
  SELECT encode(sha256(convert_to('business:' || p_dedupe_key, 'UTF8')), 'hex')
$$;
CREATE OR REPLACE FUNCTION wf._sales_blocked(l wf.sales_leads) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT EXISTS (
    SELECT 1 FROM wf.sales_do_not_contact d WHERE d.project_id = l.project_id AND (
         (d.kind = 'phone' AND d.value_norm = l.phone_hash)
      OR (d.kind = 'email' AND d.value_norm = l.email_hash)
      OR (d.kind = 'business' AND d.value_norm = wf._sales_business_key(l.dedupe_key))
      OR (d.kind = 'domain' AND (d.value_norm = l.domain OR d.value_norm = l.email_domain
                                 OR l.domain LIKE '%.' || d.value_norm OR l.email_domain LIKE '%.' || d.value_norm))))
$$;

-- 0029's function, with one change: deleted leads' sends still count toward the daily cap.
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
  -- Sends whose lead was deleted since still count (ADR-0040).
  today_n := today_n + (SELECT count(*) FROM wf.sales_sent_records r
   WHERE r.project_id = p_project AND (r.sent_at AT TIME ZONE s.time_zone)::date = (now_at AT TIME ZONE s.time_zone)::date);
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

-- ---- what would be deleted ----

-- Is a pipeline working on this lead right now?
CREATE FUNCTION wf._sales_in_use(p_project text, p_lead uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ownerships o WHERE o.scope = 'sales_lead' AND o.project_id = p_project AND o.key = p_lead::text AND o.expires_at > clock_timestamp())
$$;

-- Leads older than their period. Days are 24 hours, so the answer does not depend on a time zone.
-- Exactly at the limit is not yet older. An unset period gives NULL, which selects nothing.
CREATE FUNCTION wf._sales_due(p_project text, p_as_of timestamptz) RETURNS TABLE (id uuid, replied boolean, in_use boolean)
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT l.id, a.replied, wf._sales_in_use(l.project_id, l.id)
    FROM wf.sales_leads l
    JOIN wf.sales_retention_settings s ON s.project_id = l.project_id
   CROSS JOIN LATERAL (
     SELECT GREATEST(l.created_at, max(e.at)) AS last_at, COALESCE(bool_or(e.kind IN ('replied', 'won', 'lost')), false) AS replied
       FROM wf.sales_pipeline_events e WHERE e.lead_id = l.id) a
   WHERE l.project_id = p_project
     AND a.last_at < p_as_of - make_interval(hours => 24 * CASE WHEN a.replied THEN s.replied_days ELSE s.no_reply_days END)
$$;

-- Uploaded lists hold many leads and cannot be edited, so whole lists go, by the shorter period. The list a deleted
-- lead first came from is older than that lead, so it goes in the same run. A newer list naming it again stays until its own time.
CREATE FUNCTION wf._sales_lists_before(p_project text, p_as_of timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT p_as_of - make_interval(hours => 24 * LEAST(s.no_reply_days, s.replied_days)) FROM wf.sales_retention_settings s WHERE s.project_id = p_project
$$;

CREATE FUNCTION wf._sales_erase_counts(p_project text, p_leads uuid[], p_lists_before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT jsonb_build_object(
    'leads', (SELECT count(*) FROM wf.sales_leads x WHERE x.project_id = p_project AND x.id = ANY (p_leads)),
    'facts', (SELECT count(*) FROM wf.sales_lead_facts x WHERE x.project_id = p_project AND x.lead_id = ANY (p_leads)),
    'drafts', (SELECT count(*) FROM wf.sales_drafts x WHERE x.project_id = p_project AND x.lead_id = ANY (p_leads)),
    'events', (SELECT count(*) FROM wf.sales_pipeline_events x WHERE x.project_id = p_project AND x.lead_id = ANY (p_leads)),
    'uploaded_lists', (SELECT count(*) FROM wf.project_documents x WHERE x.project_id = p_project AND x.kind = 'sales_import' AND x.created_at < p_lists_before),
    'send_records_kept', (SELECT count(*) FROM wf.sales_drafts x WHERE x.project_id = p_project AND x.lead_id = ANY (p_leads) AND x.status = 'sent_manually'))
$$;

-- Ties a run to what the person saw: which leads, which lists, how much of each.
CREATE FUNCTION wf._sales_erase_fingerprint(p_project text, p_leads uuid[], p_lists_before timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT encode(sha256(convert_to(p_project
    || '|' || COALESCE((SELECT string_agg(x::text, ',' ORDER BY x) FROM unnest(p_leads) x), '')
    || '|' || COALESCE((SELECT string_agg(d.key || '@' || d.version, ',' ORDER BY d.key, d.version) FROM wf.project_documents d
                         WHERE d.project_id = p_project AND d.kind = 'sales_import' AND d.created_at < p_lists_before), '')
    || '|' || wf._sales_erase_counts(p_project, p_leads, p_lists_before)::text, 'UTF8')), 'hex')
$$;

-- ---- the one place that deletes ----
-- p_said_no: treat every lead here as a no (a request to delete). Otherwise only leads already on the list are.
CREATE FUNCTION wf._sales_erase(p_project text, p_leads uuid[], p_lists_before timestamptz, p_by text, p_said_no boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE l wf.sales_leads%ROWTYPE; n bigint; nos bigint; done jsonb; why text;
BEGIN
  INSERT INTO wf.sales_erase_pass (xid, project_id) VALUES (pg_current_xact_id(), p_project);
  why := CASE WHEN p_said_no THEN 'their data was deleted on request' ELSE 'kept when the lead was deleted' END;
  INSERT INTO wf.sales_do_not_contact (project_id, kind, value_norm, reason, added_by)
  SELECT p_project, k.kind, k.value, why, p_by
    FROM wf.sales_leads x
   CROSS JOIN LATERAL (VALUES ('phone', x.phone_hash), ('email', x.email_hash), ('business', wf._sales_business_key(x.dedupe_key))) k(kind, value)
   WHERE x.project_id = p_project AND x.id = ANY (p_leads) AND k.value IS NOT NULL
     AND (p_said_no OR x.status = 'do_not_contact' OR wf._sales_blocked(x))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS nos = ROW_COUNT;

  INSERT INTO wf.sales_sent_records (project_id, channel, sent_by, sent_at)
  SELECT d.project_id, d.channel, d.sent_by, d.sent_at FROM wf.sales_drafts d
   WHERE d.project_id = p_project AND d.lead_id = ANY (p_leads) AND d.status = 'sent_manually' ORDER BY d.sent_at;
  GET DIAGNOSTICS n = ROW_COUNT; done := jsonb_build_object('send_records_kept', n);
  DELETE FROM wf.sales_lead_facts WHERE project_id = p_project AND lead_id = ANY (p_leads);
  GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('facts', n);
  DELETE FROM wf.sales_drafts WHERE project_id = p_project AND lead_id = ANY (p_leads);
  GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('drafts', n);
  DELETE FROM wf.sales_pipeline_events WHERE project_id = p_project AND lead_id = ANY (p_leads);
  GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('events', n);
  DELETE FROM wf.project_documents WHERE project_id = p_project AND kind = 'sales_import' AND created_at < p_lists_before;
  GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('uploaded_lists', n);
  DELETE FROM wf.sales_leads WHERE project_id = p_project AND id = ANY (p_leads);
  GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('leads', n);
  DELETE FROM wf.sales_erase_pass WHERE xid = pg_current_xact_id() AND project_id = p_project;

  -- A kept number or email may belong to another lead of this client: that lead is a no too (as wf.sales_dnc_add does).
  IF nos > 0 THEN
    FOR l IN SELECT * FROM wf.sales_leads WHERE project_id = p_project AND status <> 'do_not_contact' ORDER BY id FOR UPDATE LOOP
      IF wf._sales_blocked(l) THEN
        UPDATE wf.sales_leads SET status = 'do_not_contact' WHERE id = l.id;
        PERFORM wf._sales_event(p_project, l.id, 'do_not_contact', jsonb_build_object('reason', why, 'by', p_by));
      END IF;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('deleted', done, 'do_not_contact_added', nos);
END $$;

-- Locks in the order the draft functions use (send lock, drafts, leads), then what is left to delete cannot change under us.
CREATE FUNCTION wf._sales_erase_lock(p_project text, p_leads uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM 1 FROM wf.sales_drafts WHERE project_id = p_project AND lead_id = ANY (p_leads) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM wf.sales_leads WHERE project_id = p_project AND id = ANY (p_leads) ORDER BY id FOR UPDATE;
END $$;

-- The checks every deletion shares, and the log. Returns what was deleted.
CREATE FUNCTION wf._sales_erase_checked(p_project text, p_kind text, p_leads uuid[], p_as_of timestamptz, p_lists_before timestamptz, p_fingerprint text,
                                        p_operator text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE expected jsonb; done jsonb; s wf.sales_retention_settings%ROWTYPE;
BEGIN
  expected := wf._sales_erase_counts(p_project, p_leads, p_lists_before);
  IF wf._sales_erase_fingerprint(p_project, p_leads, p_lists_before) IS DISTINCT FROM p_fingerprint THEN
    RAISE EXCEPTION 'what would be deleted changed since you looked' USING ERRCODE = 'WF141';
  END IF;
  done := wf._sales_erase(p_project, p_leads, p_lists_before, p_operator, p_kind = 'request');
  IF done->'deleted' IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'the deletion did not match its preview' USING ERRCODE = 'WF141';
  END IF;
  IF p_kind = 'retention' THEN SELECT * INTO s FROM wf.sales_retention_settings WHERE project_id = p_project; END IF;
  INSERT INTO wf.sales_deletions (project_id, kind, operator, reason, as_of, no_reply_days, replied_days, counts)
  VALUES (p_project, p_kind, p_operator, p_reason, p_as_of, s.no_reply_days, s.replied_days, expected || jsonb_build_object('do_not_contact_added', done->'do_not_contact_added'));
  RETURN expected || jsonb_build_object('do_not_contact_added', done->'do_not_contact_added');
END $$;

CREATE FUNCTION wf._sales_who_and_why(p_operator text, p_reason text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  IF COALESCE(length(trim(p_operator)), 0) = 0 OR COALESCE(length(trim(p_reason)), 0) = 0 THEN
    RAISE EXCEPTION 'who and why are required' USING ERRCODE = 'WF118';
  END IF;
END $$;

-- ---- a person's acts (wf_human) ----

CREATE FUNCTION wf.sales_retention_set(p_project text, p_no_reply_days integer, p_replied_days integer, p_by text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM wf._set_actor('sales_retention_set', p_by);
  PERFORM wf._sales_who_and_why(p_by, p_note);
  INSERT INTO wf.sales_retention_settings (project_id, no_reply_days, replied_days, changed_by, change_note)
  VALUES (p_project, p_no_reply_days, p_replied_days, p_by, p_note)
  ON CONFLICT (project_id) DO UPDATE SET no_reply_days = EXCLUDED.no_reply_days, replied_days = EXCLUDED.replied_days,
    changed_by = EXCLUDED.changed_by, changed_at = clock_timestamp(), change_note = EXCLUDED.change_note;
  INSERT INTO wf.audit_log (actor, action, subject, detail)
  VALUES (wf._actor(), 'sales_retention_settings', p_project, jsonb_build_object('no_reply_days', p_no_reply_days, 'replied_days', p_replied_days, 'by', p_by, 'note', p_note));
END $$;

-- What a run would delete now. Deletes nothing.
CREATE FUNCTION wf.sales_retention_preview(p_project text, p_as_of timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE s wf.sales_retention_settings%ROWTYPE; as_of timestamptz := COALESCE(p_as_of, clock_timestamp()); ids uuid[]; no_reply bigint; replied_n bigint; busy bigint; before timestamptz;
BEGIN
  SELECT * INTO s FROM wf.sales_retention_settings WHERE project_id = p_project;
  IF s.no_reply_days IS NULL AND s.replied_days IS NULL THEN
    RETURN jsonb_build_object('configured', false);
  END IF;
  SELECT COALESCE(array_agg(d.id) FILTER (WHERE NOT d.in_use), '{}'), count(*) FILTER (WHERE NOT d.in_use AND NOT d.replied),
         count(*) FILTER (WHERE NOT d.in_use AND d.replied), count(*) FILTER (WHERE d.in_use)
    INTO ids, no_reply, replied_n, busy FROM wf._sales_due(p_project, as_of) d;
  before := wf._sales_lists_before(p_project, as_of);
  RETURN jsonb_build_object('configured', true, 'as_of', as_of, 'no_reply_leads', no_reply, 'replied_leads', replied_n, 'in_use_skipped', busy,
    'counts', wf._sales_erase_counts(p_project, ids, before), 'fingerprint', wf._sales_erase_fingerprint(p_project, ids, before));
END $$;

-- Delete what the preview showed.
CREATE FUNCTION wf.sales_retention_run(p_project text, p_as_of timestamptz, p_fingerprint text, p_operator text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE s wf.sales_retention_settings%ROWTYPE; ids uuid[]; again uuid[]; before timestamptz;
BEGIN
  PERFORM wf._set_actor('sales_retention_run', p_operator);
  PERFORM wf._sales_who_and_why(p_operator, p_reason);
  -- A later moment would delete leads that are not old enough yet.
  IF p_as_of IS NULL OR p_as_of > clock_timestamp() THEN
    RAISE EXCEPTION 'the preview time is missing or in the future' USING ERRCODE = 'WF118';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.sales_send'), hashtext(p_project));
  SELECT * INTO s FROM wf.sales_retention_settings WHERE project_id = p_project FOR UPDATE;
  IF s.no_reply_days IS NULL AND s.replied_days IS NULL THEN
    RAISE EXCEPTION 'no retention period is chosen for this client, so nothing is deleted' USING ERRCODE = 'WF140';
  END IF;
  SELECT COALESCE(array_agg(d.id), '{}') INTO ids FROM wf._sales_due(p_project, p_as_of) d;
  PERFORM wf._sales_erase_lock(p_project, ids);
  -- Read again under the locks: a lead that got a reply, or that the pipeline took, while we waited is not deleted.
  SELECT COALESCE(array_agg(d.id), '{}') INTO again FROM wf._sales_due(p_project, p_as_of) d WHERE NOT d.in_use AND d.id = ANY (ids);
  before := wf._sales_lists_before(p_project, p_as_of);
  RETURN wf._sales_erase_checked(p_project, 'retention', again, p_as_of, before, p_fingerprint, p_operator, p_reason);
END $$;

-- What deleting one lead would remove. Uploaded lists cannot be searched for one person (they hold raw text), so all of the client's go.
CREATE FUNCTION wf.sales_lead_erase_preview(p_project text, p_lead uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE l wf.sales_leads%ROWTYPE;
BEGIN
  SELECT * INTO l FROM wf.sales_leads WHERE id = p_lead AND project_id = p_project;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such lead' USING ERRCODE = 'WF120'; END IF;
  RETURN jsonb_build_object('counts', wf._sales_erase_counts(p_project, ARRAY[l.id], 'infinity'),
    'fingerprint', wf._sales_erase_fingerprint(p_project, ARRAY[l.id], 'infinity'),
    'in_use', wf._sales_in_use(p_project, l.id),
    'other_leads', COALESCE((SELECT jsonb_agg(o.id ORDER BY o.id) FROM wf.sales_leads o WHERE o.project_id = p_project AND o.id <> l.id
                              AND (o.phone_hash = l.phone_hash OR o.email_hash = l.email_hash)), '[]'));
END $$;

-- Delete one lead because the person asked. They also go on the do-not-contact list.
CREATE FUNCTION wf.sales_lead_erase(p_project text, p_lead uuid, p_fingerprint text, p_operator text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE name text;
BEGIN
  PERFORM wf._set_actor('sales_lead_erase', p_operator);
  PERFORM wf._sales_who_and_why(p_operator, p_reason);
  PERFORM pg_advisory_xact_lock(hashtext('wf.sales_send'), hashtext(p_project));
  PERFORM wf._sales_erase_lock(p_project, ARRAY[p_lead]);
  SELECT business_name INTO name FROM wf.sales_leads WHERE id = p_lead AND project_id = p_project;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such lead' USING ERRCODE = 'WF120'; END IF;
  -- The reason is kept forever, so it may not say who was deleted.
  IF position(lower(trim(name)) IN lower(p_reason)) > 0 THEN
    RAISE EXCEPTION 'the reason is kept, so it must not name the lead' USING ERRCODE = 'WF143';
  END IF;
  IF wf._sales_in_use(p_project, p_lead) THEN
    RAISE EXCEPTION 'the pipeline is working on this lead right now' USING ERRCODE = 'WF142';
  END IF;
  RETURN wf._sales_erase_checked(p_project, 'request', ARRAY[p_lead], clock_timestamp(), 'infinity', p_fingerprint, p_operator, p_reason);
END $$;

REVOKE ALL ON wf.sales_retention_settings, wf.sales_deletions, wf.sales_sent_records, wf.sales_erase_pass FROM PUBLIC;
REVOKE ALL ON FUNCTION
  wf._sales_erasing(text), wf.project_documents_guard(), wf._sales_business_key(text), wf._sales_in_use(text, uuid),
  wf._sales_due(text, timestamptz), wf._sales_lists_before(text, timestamptz),
  wf._sales_erase_counts(text, uuid[], timestamptz), wf._sales_erase_fingerprint(text, uuid[], timestamptz),
  wf._sales_erase(text, uuid[], timestamptz, text, boolean), wf._sales_erase_lock(text, uuid[]),
  wf._sales_erase_checked(text, text, uuid[], timestamptz, timestamptz, text, text, text), wf._sales_who_and_why(text, text),
  wf.sales_retention_set(text, integer, integer, text, text), wf.sales_retention_preview(text, timestamptz),
  wf.sales_retention_run(text, timestamptz, text, text, text), wf.sales_lead_erase_preview(text, uuid),
  wf.sales_lead_erase(text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  wf.sales_retention_set(text, integer, integer, text, text), wf.sales_retention_preview(text, timestamptz),
  wf.sales_retention_run(text, timestamptz, text, text, text), wf.sales_lead_erase_preview(text, uuid),
  wf.sales_lead_erase(text, uuid, text, text, text) TO wf_human;
GRANT SELECT ON wf.sales_retention_settings, wf.sales_deletions, wf.sales_sent_records TO wf_human;
