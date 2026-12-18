-- 0027: the Sales domain's store (Sales batch 1; ADR-0034).
--   * One client = one project (ADR-0024). Workers reach these tables only
--     through wf.d_sales_* functions, which take the task, worker and fence
--     (ADR-0013) and derive the project from the task: a tool can never name
--     another client's lead.
--   * Lead facts need a source URL and a fetch time (a constraint), and keep
--     the trust of what wrote them (ADR-0007).
--   * Pipeline events, facts and do-not-contact entries are append-only.
--   * Drafts are immutable text; only their status moves: draft -> approved
--     -> sent_manually, or draft -> rejected. Approving and marking sent are a
--     person's acts (wf_human). Nothing here sends anything.
--   * Phone numbers and emails are stored only as hashes plus the last 4
--     digits or the domain, for display and do-not-contact matching.
-- Rollback: 0027_sales.down.sql.

CREATE TABLE wf.sales_leads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  dedupe_key    text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 300),
  business_name text NOT NULL CHECK (length(business_name) BETWEEN 1 AND 200),
  category      text NOT NULL CHECK (category IN ('dental_clinic', 'clinic', 'cafe', 'restaurant', 'hotel', 'other')),
  city          text NOT NULL CHECK (length(city) BETWEEN 1 AND 100),
  domain        text CHECK (domain IS NULL OR domain ~ '^[a-z0-9.-]{3,253}$'),
  phone_hash    text CHECK (phone_hash IS NULL OR phone_hash ~ '^[0-9a-f]{64}$'),
  phone_last4   text CHECK (phone_last4 IS NULL OR phone_last4 ~ '^[0-9]{4}$'),
  email_hash    text CHECK (email_hash IS NULL OR email_hash ~ '^[0-9a-f]{64}$'),
  email_domain  text CHECK (email_domain IS NULL OR email_domain ~ '^[a-z0-9.-]{3,253}$'),
  source        text NOT NULL CHECK (source IN ('search', 'import', 'manual')),
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'researched', 'audited', 'scored', 'drafted', 'approved', 'sent_manually', 'replied', 'won', 'lost', 'do_not_contact')),
  trust         text NOT NULL CHECK (trust IN ('trusted', 'untrusted')),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, dedupe_key),
  CHECK ((phone_hash IS NULL) = (phone_last4 IS NULL))
);

CREATE TABLE wf.sales_lead_facts (
  id          bigserial PRIMARY KEY,
  lead_id     uuid NOT NULL REFERENCES wf.sales_leads(id),
  project_id  text NOT NULL,
  kind        text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{1,40}$'),
  value       text NOT NULL CHECK (length(value) BETWEEN 1 AND 2000),
  source_url  text NOT NULL CHECK (source_url ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$' AND length(source_url) <= 2000),
  fetched_at  timestamptz NOT NULL,
  trust       text NOT NULL CHECK (trust IN ('trusted', 'untrusted')),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (fetched_at <= created_at + interval '5 minutes')
);
CREATE INDEX sales_lead_facts_lead ON wf.sales_lead_facts (lead_id);

CREATE TABLE wf.sales_drafts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id      uuid NOT NULL REFERENCES wf.sales_leads(id),
  project_id   text NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  channel      text NOT NULL CHECK (channel IN ('email', 'whatsapp', 'call_script')),
  body         text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  content_hash text NOT NULL,
  claims       jsonb NOT NULL DEFAULT '[]',
  checks       jsonb NOT NULL DEFAULT '[]',
  trust        text NOT NULL CHECK (trust IN ('trusted', 'untrusted')),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'sent_manually')),
  decided_by   text,
  decided_at   timestamptz,
  decision_note text,
  sent_by      text,
  sent_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (lead_id, version)
);

CREATE TABLE wf.sales_pipeline_events (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL,
  lead_id     uuid NOT NULL REFERENCES wf.sales_leads(id),
  kind        text NOT NULL CHECK (kind ~ '^[a-z][a-z_]{1,40}$'),
  detail      jsonb NOT NULL DEFAULT '{}',
  actor       text NOT NULL,
  at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX sales_pipeline_events_lead ON wf.sales_pipeline_events (lead_id, id);

CREATE TABLE wf.sales_do_not_contact (
  project_id  text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  kind        text NOT NULL CHECK (kind IN ('phone', 'email', 'domain')),
  value_norm  text NOT NULL,
  reason      text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  added_by    text NOT NULL,
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, kind, value_norm),
  CHECK (CASE kind WHEN 'domain' THEN value_norm ~ '^[a-z0-9.-]{3,253}$' ELSE value_norm ~ '^[0-9a-f]{64}$' END)
);

-- Append-only: facts, events, do-not-contact.
CREATE FUNCTION wf.sales_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'WF115';
END $$;
CREATE TRIGGER sales_lead_facts_append_only BEFORE UPDATE OR DELETE ON wf.sales_lead_facts FOR EACH ROW EXECUTE FUNCTION wf.sales_append_only();
CREATE TRIGGER sales_pipeline_events_append_only BEFORE UPDATE OR DELETE ON wf.sales_pipeline_events FOR EACH ROW EXECUTE FUNCTION wf.sales_append_only();
CREATE TRIGGER sales_do_not_contact_append_only BEFORE UPDATE OR DELETE ON wf.sales_do_not_contact FOR EACH ROW EXECUTE FUNCTION wf.sales_append_only();

-- Drafts: the text never changes; the status moves only forward along the allowed paths.
CREATE FUNCTION wf.sales_drafts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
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
CREATE TRIGGER sales_drafts_guard BEFORE UPDATE OR DELETE ON wf.sales_drafts FOR EACH ROW EXECUTE FUNCTION wf.sales_drafts_guard();

-- Helpers (not granted).
CREATE FUNCTION wf._sales_event(p_project text, p_lead uuid, p_kind text, p_detail jsonb) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf AS $$
  INSERT INTO wf.sales_pipeline_events (project_id, lead_id, kind, detail, actor) VALUES (p_project, p_lead, p_kind, COALESCE(p_detail, '{}'), wf._actor())
$$;

CREATE FUNCTION wf._sales_lead(p_project text, p_lead uuid) RETURNS wf.sales_leads
LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
DECLARE l wf.sales_leads%ROWTYPE;
BEGIN
  SELECT * INTO l FROM wf.sales_leads WHERE id = p_lead AND project_id = p_project FOR UPDATE;
  IF NOT FOUND THEN
    -- The same answer whether the lead does not exist or belongs to another client.
    RAISE EXCEPTION 'no such lead' USING ERRCODE = 'WF120';
  END IF;
  RETURN l;
END $$;

-- Is this lead on the client's do-not-contact list (by phone, email, website domain or email domain)?
CREATE FUNCTION wf._sales_blocked(l wf.sales_leads) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf AS $$
  SELECT EXISTS (
    SELECT 1 FROM wf.sales_do_not_contact d WHERE d.project_id = l.project_id AND (
         (d.kind = 'phone' AND d.value_norm = l.phone_hash)
      OR (d.kind = 'email' AND d.value_norm = l.email_hash)
      OR (d.kind = 'domain' AND (d.value_norm = l.domain OR d.value_norm = l.email_domain
                                 OR l.domain LIKE '%.' || d.value_norm OR l.email_domain LIKE '%.' || d.value_norm))))
$$;

-- Forward moves a worker may make. Approval, sending and outcomes are a person's.
CREATE FUNCTION wf._sales_rank(p_status text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf AS $$
  SELECT array_position(ARRAY['new', 'researched', 'audited', 'scored', 'drafted'], p_status)
$$;

-- ---- worker functions: wf.d_sales_*(task, worker, fence, trust, ...) (ADR-0034) ----

CREATE FUNCTION wf.d_sales_lead_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_lead jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; v_id uuid; created boolean := false;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  SELECT l.id INTO v_id FROM wf.sales_leads l WHERE l.project_id = t.project_id AND l.dedupe_key = p_lead->>'dedupe_key';
  IF v_id IS NULL THEN
    INSERT INTO wf.sales_leads (project_id, dedupe_key, business_name, category, city, domain, phone_hash, phone_last4, email_hash, email_domain, source, trust)
    VALUES (t.project_id, p_lead->>'dedupe_key', p_lead->>'business_name', p_lead->>'category', p_lead->>'city', p_lead->>'domain',
            p_lead->>'phone_hash', p_lead->>'phone_last4', p_lead->>'email_hash', p_lead->>'email_domain', p_lead->>'source', p_trust)
    RETURNING sales_leads.id INTO v_id;
    created := true;
  END IF;
  IF created THEN
    PERFORM wf._sales_event(t.project_id, v_id, 'lead_added', jsonb_build_object('source', p_lead->>'source', 'task', p_task));
  END IF;
  RETURN v_id;
END $$;

CREATE FUNCTION wf.d_sales_fact_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_lead uuid, p_kind text, p_value text, p_source_url text, p_fetched_at timestamptz) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; l wf.sales_leads%ROWTYPE; v_id bigint;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  l := wf._sales_lead(t.project_id, p_lead);
  INSERT INTO wf.sales_lead_facts (lead_id, project_id, kind, value, source_url, fetched_at, trust)
  VALUES (l.id, t.project_id, p_kind, p_value, p_source_url, p_fetched_at, p_trust) RETURNING sales_lead_facts.id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION wf.d_sales_lead_get(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_lead uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; l wf.sales_leads%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  l := wf._sales_lead(t.project_id, p_lead);
  RETURN jsonb_build_object(
    'lead', to_jsonb(l) - 'phone_hash' - 'email_hash',
    'blocked', l.status = 'do_not_contact' OR wf._sales_blocked(l),
    'facts', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'value', f.value, 'sourceUrl', f.source_url, 'fetchedAt', f.fetched_at, 'trust', f.trust) ORDER BY f.id)
                       FROM wf.sales_lead_facts f WHERE f.lead_id = l.id), '[]'),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', e.kind, 'detail', e.detail, 'at', e.at) ORDER BY e.id)
                        FROM wf.sales_pipeline_events e WHERE e.lead_id = l.id), '[]'));
END $$;

CREATE FUNCTION wf.d_sales_lead_list(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_status text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'businessName', l.business_name, 'category', l.category, 'city', l.city, 'status', l.status) ORDER BY l.created_at, l.id)
                   FROM wf.sales_leads l WHERE l.project_id = t.project_id AND (p_status IS NULL OR l.status = p_status)), '[]');
END $$;

-- A worker records progress: researched, audited, scored (with the result in detail), or a note.
CREATE FUNCTION wf.d_sales_event(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_lead uuid, p_kind text, p_detail jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; l wf.sales_leads%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  l := wf._sales_lead(t.project_id, p_lead);
  IF p_kind NOT IN ('researched', 'audited', 'scored', 'note', 'followup_planned') THEN
    RAISE EXCEPTION 'a worker cannot record %', p_kind USING ERRCODE = 'WF116';
  END IF;
  PERFORM wf._sales_event(t.project_id, l.id, p_kind, COALESCE(p_detail, '{}') || jsonb_build_object('task', p_task, 'trust', p_trust));
  IF wf._sales_rank(p_kind) > COALESCE(wf._sales_rank(l.status), 99) THEN
    UPDATE wf.sales_leads SET status = p_kind WHERE id = l.id;
  END IF;
END $$;

CREATE FUNCTION wf.d_sales_draft_add(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_lead uuid, p_channel text, p_body text, p_claims jsonb, p_checks jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; l wf.sales_leads%ROWTYPE; v integer; v_id uuid;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  l := wf._sales_lead(t.project_id, p_lead);
  IF l.status = 'do_not_contact' OR wf._sales_blocked(l) THEN
    RAISE EXCEPTION 'this lead is on the do-not-contact list' USING ERRCODE = 'WF117';
  END IF;
  SELECT COALESCE(max(version), 0) + 1 INTO v FROM wf.sales_drafts WHERE lead_id = l.id;
  INSERT INTO wf.sales_drafts (lead_id, project_id, version, channel, body, content_hash, claims, checks, trust)
  VALUES (l.id, t.project_id, v, p_channel, p_body, encode(sha256(convert_to(p_channel || E'\n' || p_body, 'UTF8')), 'hex'), COALESCE(p_claims, '[]'), COALESCE(p_checks, '[]'), p_trust)
  RETURNING sales_drafts.id INTO v_id;
  PERFORM wf._sales_event(t.project_id, l.id, 'drafted', jsonb_build_object('draft', v_id, 'version', v, 'task', p_task));
  IF COALESCE(wf._sales_rank(l.status), 99) < wf._sales_rank('drafted') THEN
    UPDATE wf.sales_leads SET status = 'drafted' WHERE id = l.id;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'version', v);
END $$;

CREATE FUNCTION wf.d_sales_blocked(p_task uuid, p_worker text, p_fence bigint, p_trust text, p_lead uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; l wf.sales_leads%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED', 'IN_PROGRESS']::wf.task_status[]);
  l := wf._sales_lead(t.project_id, p_lead);
  RETURN l.status = 'do_not_contact' OR wf._sales_blocked(l);
END $$;

-- ---- a person's acts (wf_human) ----

-- Approve or reject a draft, bound to the exact content the person saw.
CREATE FUNCTION wf.sales_draft_decide(p_project text, p_draft uuid, p_operator text, p_content_hash text, p_decision text, p_note text) RETURNS void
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

-- The owner says they sent an approved draft themselves. Nothing is sent by the system.
CREATE FUNCTION wf.sales_mark_sent_manually(p_project text, p_draft uuid, p_operator text) RETURNS void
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

-- Add to the do-not-contact list; matching leads are marked at once.
CREATE FUNCTION wf.sales_dnc_add(p_project text, p_kind text, p_value_norm text, p_reason text, p_by text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE n integer := 0; l wf.sales_leads%ROWTYPE;
BEGIN
  IF COALESCE(length(trim(p_by)), 0) = 0 THEN RAISE EXCEPTION 'who added it is required' USING ERRCODE = 'WF118'; END IF;
  INSERT INTO wf.sales_do_not_contact (project_id, kind, value_norm, reason, added_by) VALUES (p_project, p_kind, p_value_norm, p_reason, p_by) ON CONFLICT DO NOTHING;
  FOR l IN SELECT * FROM wf.sales_leads WHERE project_id = p_project AND status <> 'do_not_contact' FOR UPDATE LOOP
    IF wf._sales_blocked(l) THEN
      UPDATE wf.sales_leads SET status = 'do_not_contact' WHERE id = l.id;
      PERFORM wf._sales_event(p_project, l.id, 'do_not_contact', jsonb_build_object('kind', p_kind, 'reason', p_reason, 'by', p_by));
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- What happened after a manual send.
CREATE FUNCTION wf.sales_lead_outcome(p_project text, p_lead uuid, p_operator text, p_outcome text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE l wf.sales_leads%ROWTYPE;
BEGIN
  IF COALESCE(length(trim(p_operator)), 0) = 0 THEN RAISE EXCEPTION 'who recorded it is required' USING ERRCODE = 'WF118'; END IF;
  IF p_outcome NOT IN ('replied', 'won', 'lost') THEN RAISE EXCEPTION 'outcome must be replied, won or lost' USING ERRCODE = 'WF118'; END IF;
  l := wf._sales_lead(p_project, p_lead);
  IF l.status = 'do_not_contact' THEN RAISE EXCEPTION 'this lead is on the do-not-contact list' USING ERRCODE = 'WF117'; END IF;
  UPDATE wf.sales_leads SET status = p_outcome WHERE id = l.id;
  PERFORM wf._sales_event(p_project, l.id, p_outcome, jsonb_build_object('operator', p_operator, 'note', p_note));
END $$;

REVOKE ALL ON FUNCTION wf._sales_event(text, uuid, text, jsonb), wf._sales_lead(text, uuid), wf._sales_blocked(wf.sales_leads), wf._sales_rank(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION
  wf.d_sales_lead_add(uuid, text, bigint, text, jsonb),
  wf.d_sales_fact_add(uuid, text, bigint, text, uuid, text, text, text, timestamptz),
  wf.d_sales_lead_get(uuid, text, bigint, text, uuid),
  wf.d_sales_lead_list(uuid, text, bigint, text, text),
  wf.d_sales_event(uuid, text, bigint, text, uuid, text, jsonb),
  wf.d_sales_draft_add(uuid, text, bigint, text, uuid, text, text, jsonb, jsonb),
  wf.d_sales_blocked(uuid, text, bigint, text, uuid),
  wf.sales_draft_decide(text, uuid, text, text, text, text),
  wf.sales_mark_sent_manually(text, uuid, text),
  wf.sales_dnc_add(text, text, text, text, text),
  wf.sales_lead_outcome(text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  wf.d_sales_lead_add(uuid, text, bigint, text, jsonb),
  wf.d_sales_fact_add(uuid, text, bigint, text, uuid, text, text, text, timestamptz),
  wf.d_sales_lead_get(uuid, text, bigint, text, uuid),
  wf.d_sales_lead_list(uuid, text, bigint, text, text),
  wf.d_sales_event(uuid, text, bigint, text, uuid, text, jsonb),
  wf.d_sales_draft_add(uuid, text, bigint, text, uuid, text, text, jsonb, jsonb),
  wf.d_sales_blocked(uuid, text, bigint, text, uuid) TO wf_worker;
GRANT EXECUTE ON FUNCTION
  wf.sales_draft_decide(text, uuid, text, text, text, text),
  wf.sales_mark_sent_manually(text, uuid, text),
  wf.sales_lead_outcome(text, uuid, text, text, text) TO wf_human;
GRANT EXECUTE ON FUNCTION wf.sales_dnc_add(text, text, text, text, text) TO wf_human, wf_orchestrator;
GRANT SELECT ON wf.sales_leads, wf.sales_lead_facts, wf.sales_drafts, wf.sales_pipeline_events, wf.sales_do_not_contact TO wf_orchestrator, wf_human;
