-- 0043: the Agent Maker (ADR-0052). Companies ask for an agent, get a quote, pay,
-- and only then is it made. Two things are enforced here and nowhere else is trusted:
--   * The payment gate (wf._wm_gate): building, checking, approving and switching on
--     need an accepted quote that is fully paid or waived. It is called by triggers,
--     so it holds for every path to those tables. Paid means one captured payment,
--     nothing refunded, INR, the quote's own reference, at least the amount due, and
--     recorded by the payment sync (a login that is a member of wf_paysync). The
--     console's login is not one, so no button or owner function can fake it.
--   * Rights (wf._wm_definition_check): an agent's definition may hold only tools,
--     permissions and kinds of proposal that follow from the checklist the company
--     confirmed, within fixed limits, and no other field at all.
--   * Same rules as 0036: wf_member has no table access and every member function
--     takes the session token's hash first. wf_agent gets nothing here.
--   * New error codes:
--       WF210  not possible as the request stands
--       WF211  the request is not complete
--       WF212  the quote is not open
--       WF213  not paid: nothing can be built, tested or switched on
--       WF214  beyond the rights that were confirmed
--       WF215  outside the fixed limits or shape of a definition
--       WF216  the checks have not passed, or it is not approved
--       WF217  there is no price list yet
--       WF218  not possible for this agent now
--       WF219  too many open requests
--       WF220  a confirmed request, sent quote or built version cannot be changed
-- Rollback: the matching down file. It drops all requests, quotes and made agents.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wf_paysync') THEN
    BEGIN
      CREATE ROLE wf_paysync NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;
END $$;

-- ---- payments: who recorded them ----
ALTER TABLE wf.ws_payments ADD COLUMN from_sync boolean NOT NULL DEFAULT false;
CREATE FUNCTION wf.workspace_payment_source() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_sync boolean := pg_has_role(session_user, 'wf_paysync', 'MEMBER');
BEGIN
  IF TG_OP = 'INSERT' THEN NEW.from_sync := v_sync;
  ELSIF NEW.status = 'captured' AND OLD.status <> 'captured' THEN NEW.from_sync := v_sync;
  ELSE NEW.from_sync := OLD.from_sync;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_payment_source BEFORE INSERT OR UPDATE ON wf.ws_payments FOR EACH ROW EXECUTE FUNCTION wf.workspace_payment_source();

-- A monthly plan's reference can never be a quote's.
ALTER TABLE wf.ws_plans ADD CONSTRAINT ws_plans_not_a_quote CHECK (reference !~* '^AQ-');

-- ---- tables ----
CREATE TABLE wf.ws_agent_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company       text NOT NULL REFERENCES wf.ws_companies (project_id),
  made_by       uuid NOT NULL,
  state         text NOT NULL CHECK (state IN ('proposed', 'draft', 'confirmed', 'cancelled')),
  spec          jsonb NOT NULL CHECK (pg_column_size(spec) <= 40000),
  rights        jsonb NOT NULL,
  departments   text[] NOT NULL,
  outside       text[] NOT NULL CHECK (outside <@ ARRAY['email', 'bank', 'software']),
  ai_usd_month  numeric(12, 2) CHECK (ai_usd_month BETWEEN 0 AND 100000),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_by  uuid,
  confirmed_at  timestamptz,
  UNIQUE (id, company),
  FOREIGN KEY (made_by, company) REFERENCES wf.ws_users (id, company)
);

CREATE TABLE wf.ws_price_lists (
  id         bigserial PRIMARY KEY,
  data       jsonb NOT NULL CHECK (pg_column_size(data) <= 20000),
  auto_send  boolean NOT NULL DEFAULT false,
  who        text NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION wf.workspace_price_list_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'price lists are kept' USING ERRCODE = 'WF159';
END $$;
CREATE TRIGGER workspace_price_list_kept BEFORE UPDATE OR DELETE ON wf.ws_price_lists FOR EACH ROW EXECUTE FUNCTION wf.workspace_price_list_kept();

CREATE TABLE wf.ws_quotes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company       text NOT NULL,
  request_id    uuid NOT NULL,
  version       integer NOT NULL,
  size          text NOT NULL CHECK (size IN ('simple', 'connected', 'complex')),
  setup_paise   bigint NOT NULL CHECK (setup_paise BETWEEN 1 AND 100000000000),
  monthly_paise bigint NOT NULL CHECK (monthly_paise BETWEEN 0 AND 100000000000),
  extras        jsonb NOT NULL DEFAULT '[]',
  extras_paise  bigint NOT NULL DEFAULT 0 CHECK (extras_paise BETWEEN 0 AND 100000000000),
  included      text NOT NULL CHECK (length(included) BETWEEN 1 AND 2000),
  not_included  text NOT NULL CHECK (length(not_included) BETWEEN 1 AND 2000),
  delivery      text NOT NULL CHECK (length(delivery) BETWEEN 1 AND 200),
  valid_days    integer NOT NULL CHECK (valid_days BETWEEN 1 AND 90),
  valid_until   date,
  ai_usd_month  numeric(12, 2),
  -- What a payment must carry. Random, unique for ever, never changed.
  reference     text NOT NULL UNIQUE DEFAULT ('AQ-' || upper(replace(gen_random_uuid()::text, '-', ''))) CHECK (reference ~ '^AQ-[0-9A-F]{32}$'),
  state         text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'sent', 'accepted', 'declined', 'replaced', 'cancelled')),
  made_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at       timestamptz,
  sent_by       text,
  decided_at    timestamptz,
  decided_by    uuid,
  UNIQUE (request_id, version),
  FOREIGN KEY (request_id, company) REFERENCES wf.ws_agent_requests (id, company)
);
CREATE UNIQUE INDEX ws_quotes_one_live ON wf.ws_quotes (request_id) WHERE state IN ('draft', 'sent', 'accepted');

CREATE TABLE wf.ws_quote_waivers (
  id            bigserial PRIMARY KEY,
  quote_id      uuid NOT NULL REFERENCES wf.ws_quotes (id),
  reason        text NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
  who           text NOT NULL,
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at  timestamptz,
  withdrawn_by  text
);
CREATE UNIQUE INDEX ws_quote_waivers_one ON wf.ws_quote_waivers (quote_id) WHERE withdrawn_at IS NULL;

CREATE TABLE wf.ws_made_agents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company          text NOT NULL,
  request_id       uuid NOT NULL UNIQUE,
  name             text NOT NULL,
  state            text NOT NULL DEFAULT 'being_made' CHECK (state IN ('being_made', 'live', 'paused', 'removed')),
  live_version     integer,
  previous_version integer,
  department       text,
  switched_on_at   timestamptz,  -- set once: the monthly fee counts from here
  suggest_until    timestamptz,  -- until then everything it does is a suggestion
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (state = 'being_made' OR state = 'removed' OR (live_version IS NOT NULL AND department IS NOT NULL AND switched_on_at IS NOT NULL)),
  FOREIGN KEY (request_id, company) REFERENCES wf.ws_agent_requests (id, company),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug)
);

CREATE TABLE wf.ws_agent_versions (
  agent_id     uuid NOT NULL REFERENCES wf.ws_made_agents (id),
  version      integer NOT NULL,
  definition   jsonb NOT NULL CHECK (pg_column_size(definition) <= 40000),
  written_by   text NOT NULL CHECK (written_by IN ('template', 'model')),
  built_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  built_by     text NOT NULL,
  checks       jsonb CHECK (pg_column_size(checks) <= 40000),
  passed       boolean,
  approved_at  timestamptz,
  approved_by  text,
  PRIMARY KEY (agent_id, version),
  CHECK (approved_at IS NULL OR passed)
);

-- What the owner's dashboard is told happened.
CREATE TABLE wf.ws_maker_events (
  id          bigserial PRIMARY KEY,
  type        text NOT NULL CHECK (type IN ('agentRequested', 'quoteSent', 'quotePaid', 'agentReady', 'paymentTakenBack')),
  company     text NOT NULL,
  request_id  uuid NOT NULL REFERENCES wf.ws_agent_requests (id),
  quote_id    uuid REFERENCES wf.ws_quotes (id),
  at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX ws_maker_events_paid_once ON wf.ws_maker_events (quote_id) WHERE type = 'quotePaid';

-- ---- the payment gate ----
CREATE FUNCTION wf._wm_paid_by_money(p_quote uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_quotes q JOIN wf.ws_payments p ON p.reference = q.reference
    WHERE q.id = p_quote AND q.state = 'accepted' AND p.currency = 'INR' AND p.status = 'captured' AND p.refunded_paise = 0
      AND p.from_sync AND p.amount_paise >= q.setup_paise + q.extras_paise)
$$;
CREATE FUNCTION wf._wm_paid(p_quote uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT wf._wm_paid_by_money(p_quote) OR EXISTS (SELECT 1 FROM wf.ws_quotes q JOIN wf.ws_quote_waivers w ON w.quote_id = q.id
    WHERE q.id = p_quote AND q.state = 'accepted' AND w.withdrawn_at IS NULL)
$$;

-- Hold the request's payments, before touching its agent. A refund holds the payment and
-- then pauses the agent, so taking them in this order means the two can never block each other.
CREATE FUNCTION wf._wm_hold_money(p_request uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM 1 FROM wf.ws_payments p JOIN wf.ws_quotes q ON q.reference = p.reference WHERE q.request_id = p_request ORDER BY p.provider_id FOR SHARE OF p;
END $$;

CREATE FUNCTION wf._wm_gate(p_request uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_quote uuid;
BEGIN
  SELECT q.id INTO v_quote FROM wf.ws_quotes q JOIN wf.ws_agent_requests r ON r.id = q.request_id JOIN wf.ws_companies c ON c.project_id = r.company
   WHERE q.request_id = p_request AND q.state = 'accepted' AND r.state = 'confirmed' AND c.disabled_at IS NULL FOR SHARE OF q;
  -- A refund or waiver change arriving now waits until this step is done.
  PERFORM 1 FROM wf.ws_payments p JOIN wf.ws_quotes q ON q.reference = p.reference WHERE q.id = v_quote FOR SHARE OF p;
  PERFORM 1 FROM wf.ws_quote_waivers w WHERE w.quote_id = v_quote FOR SHARE;
  IF v_quote IS NULL OR NOT wf._wm_paid(v_quote) THEN
    RAISE EXCEPTION 'not paid: nothing can be built, tested or switched on' USING ERRCODE = 'WF213';
  END IF;
END $$;

-- ---- rights ----
CREATE FUNCTION wf._wm_rights_ok(p_company text, p_rights jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_rights) IS DISTINCT FROM 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(p_rights)) <> 6
     OR jsonb_typeof(p_rights->'readFiles') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['suggestFiling', 'writeDrafts', 'courierSend', 'askQuestions', 'readList']) k
              WHERE jsonb_typeof(p_rights->k) IS DISTINCT FROM 'boolean') THEN RETURN false; END IF;
  RETURN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_rights->'readFiles') x
    WHERE jsonb_typeof(x) <> 'string' OR NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = p_company AND d.slug = x #>> '{}'))
    AND (SELECT count(*) = count(DISTINCT x) FROM jsonb_array_elements(p_rights->'readFiles') x);
END $$;

-- What follows from a confirmed checklist, and nothing more.
CREATE FUNCTION wf._wm_permissions(p_rights jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT ARRAY(SELECT 'files:read:' || d FROM jsonb_array_elements_text(p_rights->'readFiles') d)
    || ARRAY(SELECT v FROM (VALUES ('suggestFiling', 'filing:suggest'), ('writeDrafts', 'drafts:write'), ('courierSend', 'courier:send'),
                              ('askQuestions', 'questions:ask'), ('readList', 'list:read')) t(k, v) WHERE (p_rights->>t.k)::boolean)
$$;
CREATE FUNCTION wf._wm_tools(p_rights jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN jsonb_array_length(p_rights->'readFiles') > 0 THEN ARRAY['read_department_files'] ELSE ARRAY[]::text[] END
    || CASE WHEN (p_rights->>'readList')::boolean THEN ARRAY['read_company_list'] ELSE ARRAY[]::text[] END
$$;
CREATE FUNCTION wf._wm_kinds(p_rights jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT ARRAY['note'] || ARRAY(SELECT v FROM (VALUES ('suggestFiling', 'filing'), ('writeDrafts', 'draft'), ('courierSend', 'send'), ('askQuestions', 'question')) t(k, v)
    WHERE (p_rights->>t.k)::boolean)
$$;

CREATE FUNCTION wf._wm_subset(p_value jsonb, p_allowed text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p_value) = 'array' THEN
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value) x WHERE jsonb_typeof(x) <> 'string' OR NOT (x #>> '{}') = ANY (p_allowed))
  ELSE false END
$$;
CREATE FUNCTION wf._wm_number(p_value jsonb, p_min numeric, p_max numeric) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p_value) = 'number' THEN (p_value #>> '{}')::numeric BETWEEN p_min AND p_max ELSE false END
$$;

-- A definition is data with exactly these fields. There is no field for a key, a cap,
-- a gate, a check, a company or another agent, so none can be asked for.
CREATE FUNCTION wf._wm_definition_check(p_rights jsonb, d jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l jsonb := d->'limits';
BEGIN
  IF jsonb_typeof(d) IS DISTINCT FROM 'object'
     OR ARRAY(SELECT k FROM jsonb_object_keys(d) k ORDER BY k COLLATE "C") <> ARRAY['instructions', 'limits', 'name', 'permissions', 'playbooks', 'proposes', 'tier', 'tools', 'type'] THEN
    RAISE EXCEPTION 'a definition has exactly its own fields' USING ERRCODE = 'WF215';
  END IF;
  IF NOT (wf._wm_subset(d->'permissions', wf._wm_permissions(p_rights)) AND wf._wm_subset(d->'tools', wf._wm_tools(p_rights))
          AND wf._wm_subset(d->'proposes', wf._wm_kinds(p_rights))) THEN
    RAISE EXCEPTION 'beyond the rights that were confirmed' USING ERRCODE = 'WF214';
  END IF;
  IF jsonb_typeof(d->'name') IS DISTINCT FROM 'string' OR length(d->>'name') NOT BETWEEN 1 AND 60
     OR jsonb_typeof(d->'instructions') IS DISTINCT FROM 'string' OR length(d->>'instructions') NOT BETWEEN 1 AND 12000
     OR COALESCE(d->>'type' IN ('sort', 'draft', 'check', 'summarise', 'answer'), false) IS NOT TRUE
     OR COALESCE(d->>'tier' IN ('small', 'medium'), false) IS NOT TRUE
     OR NOT wf._wm_subset(d->'playbooks', ARRAY['general-data-entry', 'general-plain-writing', 'general-research-sources'])
     OR jsonb_typeof(l) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(l)) <> 6
     OR NOT (wf._wm_number(l->'maxTurns', 1, 8) AND wf._wm_number(l->'maxToolCalls', 0, 20) AND wf._wm_number(l->'maxInputTokens', 1, 200000)
             AND wf._wm_number(l->'maxOutputTokens', 1, 32000) AND wf._wm_number(l->'maxOutputTokensPerCall', 1, 8000) AND wf._wm_number(l->'maxCostUsd', 0.0001, 1)) THEN
    RAISE EXCEPTION 'outside the fixed limits of a definition' USING ERRCODE = 'WF215';
  END IF;
END $$;

-- ---- guards: these hold for every path to the tables ----
CREATE FUNCTION wf.workspace_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state IN ('confirmed', 'cancelled')
     AND (to_jsonb(NEW) - 'state' <> to_jsonb(OLD) - 'state' OR (OLD.state = 'cancelled' AND NEW.state <> 'cancelled') OR NEW.state NOT IN ('confirmed', 'cancelled')) THEN
    RAISE EXCEPTION 'a confirmed request cannot be changed' USING ERRCODE = 'WF220';
  END IF;
  IF NOT wf._wm_rights_ok(NEW.company, NEW.rights) THEN RAISE EXCEPTION 'the list of rights is not well formed' USING ERRCODE = 'WF153'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_request_guard BEFORE INSERT OR UPDATE ON wf.ws_agent_requests FOR EACH ROW EXECUTE FUNCTION wf.workspace_request_guard();

CREATE FUNCTION wf.workspace_quote_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'quotes are kept' USING ERRCODE = 'WF220'; END IF;
  IF NEW.reference <> OLD.reference OR NEW.request_id <> OLD.request_id OR NEW.company <> OLD.company OR NEW.version <> OLD.version
     OR (OLD.state <> 'draft' AND to_jsonb(NEW) - 'state' - 'decided_at' - 'decided_by' <> to_jsonb(OLD) - 'state' - 'decided_at' - 'decided_by')
     -- The only ways a quote moves: forward, one step at a time.
     OR NOT (NEW.state = OLD.state AND OLD.state IN ('draft', 'sent', 'accepted')
             OR (OLD.state = 'draft' AND NEW.state IN ('sent', 'replaced', 'cancelled'))
             OR (OLD.state = 'sent' AND NEW.state IN ('accepted', 'declined', 'replaced', 'cancelled'))
             OR (OLD.state = 'accepted' AND NEW.state IN ('replaced', 'cancelled'))) THEN
    RAISE EXCEPTION 'a sent quote cannot be changed' USING ERRCODE = 'WF220';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_quote_guard BEFORE UPDATE OR DELETE ON wf.ws_quotes FOR EACH ROW EXECUTE FUNCTION wf.workspace_quote_guard();

CREATE FUNCTION wf.workspace_version_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'versions are kept' USING ERRCODE = 'WF220'; END IF;
  SELECT x.* INTO r FROM wf.ws_agent_requests x JOIN wf.ws_made_agents a ON a.request_id = x.id WHERE a.id = NEW.agent_id;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.definition <> OLD.definition OR NEW.agent_id <> OLD.agent_id OR NEW.version <> OLD.version OR OLD.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'a built version cannot be changed' USING ERRCODE = 'WF220';
    END IF;
  ELSIF NEW.passed IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'a new version is not checked or approved' USING ERRCODE = 'WF216';
  END IF;
  -- Building, testing and approving all need the money.
  PERFORM wf._wm_gate(r.id);
  PERFORM wf._wm_definition_check(r.rights, NEW.definition);
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_version_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.ws_agent_versions FOR EACH ROW EXECUTE FUNCTION wf.workspace_version_guard();

CREATE FUNCTION wf.workspace_agent_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'made agents are kept' USING ERRCODE = 'WF220'; END IF;
  SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = NEW.request_id;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'being_made' OR NEW.live_version IS NOT NULL OR NEW.switched_on_at IS NOT NULL THEN
      RAISE EXCEPTION 'an agent is made before it is switched on' USING ERRCODE = 'WF218';
    END IF;
    PERFORM wf._wm_gate(NEW.request_id);
    RETURN NEW;
  END IF;
  IF NEW.company <> OLD.company OR NEW.request_id <> OLD.request_id OR OLD.state = 'removed'
     OR (OLD.switched_on_at IS NOT NULL AND NEW.switched_on_at IS DISTINCT FROM OLD.switched_on_at)
     OR (OLD.suggest_until IS NOT NULL AND (NEW.suggest_until IS NULL OR NEW.suggest_until < OLD.suggest_until)) THEN
    RAISE EXCEPTION 'that cannot be changed' USING ERRCODE = 'WF220';
  END IF;
  -- Anything that puts a version to work: the money, an approval and a department it was asked for.
  IF NEW.state = 'live' AND (OLD.state <> 'live' OR NEW.live_version IS DISTINCT FROM OLD.live_version OR NEW.department IS DISTINCT FROM OLD.department) THEN
    PERFORM wf._wm_gate(NEW.request_id);
    IF NOT EXISTS (SELECT 1 FROM wf.ws_agent_versions v WHERE v.agent_id = NEW.id AND v.version = NEW.live_version AND v.approved_at IS NOT NULL) THEN
      RAISE EXCEPTION 'that version is not approved' USING ERRCODE = 'WF216';
    END IF;
    IF NOT NEW.department = ANY (r.departments) THEN RAISE EXCEPTION 'beyond the departments that were confirmed' USING ERRCODE = 'WF214'; END IF;
    IF NEW.switched_on_at IS NULL OR NEW.suggest_until IS NULL THEN RAISE EXCEPTION 'that cannot be changed' USING ERRCODE = 'WF220'; END IF;
    IF NEW.live_version IS DISTINCT FROM OLD.live_version AND NEW.suggest_until < clock_timestamp() + interval '13 days 23 hours'
       AND NOT (OLD.previous_version IS NOT DISTINCT FROM NEW.live_version) THEN
      RAISE EXCEPTION 'a new version starts with two weeks of suggestions' USING ERRCODE = 'WF220';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_agent_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.ws_made_agents FOR EACH ROW EXECUTE FUNCTION wf.workspace_agent_guard();

-- ---- telling people ----
CREATE FUNCTION wf._wm_tell(p_company text, p_body text) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT wf._ws_notify(u.id, 'agent_news', p_body) FROM wf.ws_users u WHERE u.company = p_company AND u.is_admin AND u.status = 'active'
$$;
CREATE FUNCTION wf._wm_event(p_type text, p_company text, p_request uuid, p_quote uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.ws_maker_events (type, company, request_id, quote_id) VALUES (p_type, p_company, p_request, p_quote) ON CONFLICT DO NOTHING
$$;
CREATE FUNCTION wf._wm_name(r wf.ws_agent_requests) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT regexp_replace(COALESCE(NULLIF((r).spec->>'name', ''), 'your agent'), '[\u0001-\u001f\u007f-\u009f\u200B-\u200F\u202A-\u202E\u2066-\u2069]', '', 'g')
$$;
-- A line in the company's history.
CREATE FUNCTION wf._wm_history(me wf.ws_users, p_action text, r wf.ws_agent_requests, p_department text DEFAULT NULL) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES ((me).company, (me).id, p_action,
    jsonb_strip_nulls(jsonb_build_object('agent', wf._wm_name(r), 'department', p_department)));
  SELECT wf._ws_audit('workspace_maker', (me).company, jsonb_build_object('what', p_action, 'request', (r).id, 'by', (me).id));
$$;

-- "Paid" is announced once, whether the money or the acceptance came first.
CREATE FUNCTION wf._wm_note_paid(p_quote uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes; r wf.ws_agent_requests;
BEGIN
  SELECT * INTO q FROM wf.ws_quotes x WHERE x.id = p_quote;
  IF NOT wf._wm_paid_by_money(q.id) OR EXISTS (SELECT 1 FROM wf.ws_maker_events e WHERE e.quote_id = q.id AND e.type = 'quotePaid') THEN RETURN; END IF;
  SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = q.request_id;
  PERFORM wf._wm_event('quotePaid', q.company, r.id, q.id);
  PERFORM wf._wm_tell(q.company, 'Payment received for ' || wf._wm_name(r) || '. It can now be made.');
END $$;

CREATE FUNCTION wf.workspace_payment_maker() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes; r wf.ws_agent_requests; v_agent uuid;
BEGIN
  SELECT * INTO q FROM wf.ws_quotes x WHERE x.reference = NEW.reference AND x.state = 'accepted';
  IF q.id IS NULL THEN RETURN NULL; END IF;
  PERFORM wf._wm_note_paid(q.id);
  -- Money taken back: the gate is shut again from this moment, and an agent at work is paused
  -- (unless another full payment or a waiver still covers it). Say so.
  IF TG_OP = 'UPDATE' AND (NEW.refunded_paise > OLD.refunded_paise OR (NEW.status = 'refunded' AND OLD.status <> 'refunded')) THEN
    SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = q.request_id;
    PERFORM wf._wm_event('paymentTakenBack', q.company, r.id, q.id);
    IF NOT wf._wm_paid(q.id) THEN
      UPDATE wf.ws_made_agents SET state = 'paused' WHERE request_id = r.id AND state = 'live' RETURNING id INTO v_agent;
      IF v_agent IS NOT NULL THEN
        PERFORM wf._ws_audit('workspace_maker_paused_by_refund', q.company, jsonb_build_object('agent', v_agent, 'quote', q.id, 'payment', NEW.provider_id));
      END IF;
      PERFORM wf._wm_tell(q.company, CASE WHEN EXISTS (SELECT 1 FROM wf.ws_made_agents a WHERE a.request_id = r.id AND a.switched_on_at IS NOT NULL)
        THEN 'A payment for ' || wf._wm_name(r) || ' was refunded. It is paused, and cannot be switched on again or changed until it is paid.'
        ELSE 'A payment for ' || wf._wm_name(r) || ' was refunded. Work on it has stopped.' END);
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_payment_maker AFTER INSERT OR UPDATE ON wf.ws_payments FOR EACH ROW EXECUTE FUNCTION wf.workspace_payment_maker();

-- ---- the price list and quotes ----
CREATE FUNCTION wf._wm_paise(p_value jsonb, p_min bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p_value) = 'number' AND (p_value #>> '{}') ~ '^[0-9]{1,12}$' THEN (p_value #>> '{}')::bigint BETWEEN p_min AND 100000000000 ELSE false END
$$;
CREATE FUNCTION wf._wm_words(p_value jsonb, p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_typeof(p_value) = 'string' AND length(btrim(p_value #>> '{}')) BETWEEN 1 AND p_max
    AND (p_value #>> '{}') !~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]', false)
$$;
CREATE FUNCTION wf._wm_extras(p_extras jsonb) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_extras) IS DISTINCT FROM 'array' OR jsonb_array_length(p_extras) > 20
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_extras) e WHERE NOT (wf._wm_words(e->'name', 100) AND wf._wm_paise(e->'paise', 1))) THEN
    RAISE EXCEPTION 'extra work is a list of a name and an amount' USING ERRCODE = 'WF153';
  END IF;
  RETURN (SELECT COALESCE(sum((e->>'paise')::bigint), 0) FROM jsonb_array_elements(p_extras) e);
END $$;

CREATE FUNCTION wf._wm_size(r wf.ws_agent_requests) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN cardinality((r).outside) > 0 OR jsonb_array_length((r).rights->'readFiles') >= 3 OR cardinality(wf._wm_permissions((r).rights)) >= 5 THEN 'complex'
              WHEN ((r).rights->>'courierSend')::boolean OR ((r).rights->>'readList')::boolean OR jsonb_array_length((r).rights->'readFiles') >= 2 THEN 'connected'
              ELSE 'simple' END
$$;

-- A new draft from the current price list. The caller holds the company lock.
CREATE FUNCTION wf._wm_draft(r wf.ws_agent_requests) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_price_lists; s text := wf._wm_size(r); v_id uuid;
BEGIN
  SELECT * INTO p FROM wf.ws_price_lists ORDER BY id DESC LIMIT 1;
  IF p.id IS NULL THEN RAISE EXCEPTION 'set a price list first' USING ERRCODE = 'WF217'; END IF;
  INSERT INTO wf.ws_quotes (company, request_id, version, size, setup_paise, monthly_paise, included, not_included, delivery, valid_days, ai_usd_month)
  VALUES (r.company, r.id, 1 + (SELECT count(*) FROM wf.ws_quotes q WHERE q.request_id = r.id), s,
    (p.data->'setup'->>s)::bigint, (p.data->'monthly'->>s)::bigint, p.data->>'included', p.data->>'notIncluded', p.data->'delivery'->>s,
    (p.data->>'validDays')::integer, r.ai_usd_month) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION wf._wm_send(p_quote uuid, p_by text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes; r wf.ws_agent_requests;
BEGIN
  UPDATE wf.ws_quotes SET state = 'sent', sent_at = clock_timestamp(), sent_by = p_by,
         valid_until = (clock_timestamp() AT TIME ZONE 'UTC')::date + valid_days WHERE id = p_quote AND state = 'draft' RETURNING * INTO q;
  IF q.id IS NULL THEN RAISE EXCEPTION 'the quote is not open' USING ERRCODE = 'WF212'; END IF;
  SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = q.request_id;
  PERFORM wf._wm_event('quoteSent', q.company, r.id, q.id);
  PERFORM wf._wm_tell(q.company, 'A quote for ' || wf._wm_name(r) || ' is ready. Open Our agents to read it.');
END $$;

CREATE FUNCTION wf._wm_stage(r wf.ws_agent_requests) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes; a wf.ws_made_agents;
BEGIN
  IF r.state = 'proposed' THEN RETURN 'proposed to your admin'; END IF;
  IF r.state = 'draft' THEN RETURN 'being described'; END IF;
  IF r.state = 'cancelled' THEN RETURN 'cancelled'; END IF;
  SELECT * INTO a FROM wf.ws_made_agents x WHERE x.request_id = r.id;
  IF a.state = 'removed' THEN RETURN 'removed'; END IF;
  IF a.state = 'live' THEN RETURN 'live'; END IF;
  IF a.state = 'paused' THEN RETURN 'paused'; END IF;
  SELECT * INTO q FROM wf.ws_quotes x WHERE x.request_id = r.id AND x.state <> 'draft' ORDER BY x.version DESC LIMIT 1;
  IF q.id IS NULL OR q.state = 'replaced' THEN RETURN 'waiting for a quote'; END IF;
  IF q.state = 'declined' THEN RETURN 'quote declined'; END IF;
  IF q.state = 'sent' THEN
    RETURN CASE WHEN q.valid_until < (clock_timestamp() AT TIME ZONE 'UTC')::date THEN 'quote expired' ELSE 'quote ready' END;
  END IF;
  IF NOT wf._wm_paid(q.id) THEN RETURN 'waiting for payment'; END IF;
  IF EXISTS (SELECT 1 FROM wf.ws_agent_versions v WHERE v.agent_id = a.id AND v.approved_at IS NOT NULL) THEN RETURN 'ready to switch on'; END IF;
  RETURN CASE WHEN a.id IS NULL THEN 'being made' ELSE 'being checked' END;
END $$;

-- ---- what a request says ----
-- Words only, masked by the app before they arrive; the database refuses what still shows an address or long number.
CREATE FUNCTION wf._wm_spec(p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE k text; v jsonb; e jsonb;
BEGIN
  IF jsonb_typeof(p_spec) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'not well formed' USING ERRCODE = 'WF153'; END IF;
  FOR k, v IN SELECT * FROM jsonb_each(p_spec) LOOP
    IF k = 'examples' THEN
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 3 THEN RAISE EXCEPTION 'three examples' USING ERRCODE = 'WF153'; END IF;
      FOR e IN SELECT * FROM jsonb_array_elements(v) LOOP
        IF jsonb_typeof(e->'input') IS DISTINCT FROM 'string' OR jsonb_typeof(e->'wanted') IS DISTINCT FROM 'string'
           OR (SELECT count(*) FROM jsonb_object_keys(e)) <> 2 THEN RAISE EXCEPTION 'an example has an input and a wanted result' USING ERRCODE = 'WF153'; END IF;
        PERFORM wf._ws_feedback_text(e->>'input'), wf._ws_feedback_text(e->>'wanted');
      END LOOP;
    ELSIF k IN ('name', 'purpose', 'trigger', 'steps', 'never', 'judged', 'type', 'howOften', 'outsideNote') THEN
      IF jsonb_typeof(v) <> 'string' OR (k = 'name' AND length(v #>> '{}') > 60) THEN RAISE EXCEPTION 'not well formed' USING ERRCODE = 'WF153'; END IF;
      PERFORM wf._ws_feedback_text(v #>> '{}');
    ELSE
      RAISE EXCEPTION 'not well formed' USING ERRCODE = 'WF153';
    END IF;
  END LOOP;
  RETURN p_spec;
END $$;

CREATE FUNCTION wf._wm_complete(r wf.ws_agent_requests) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM unnest(ARRAY['name', 'purpose', 'trigger', 'steps', 'never', 'judged']) k WHERE length(btrim(COALESCE((r).spec->>k, ''))) = 0)
    AND COALESCE((r).spec->>'type' IN ('sort', 'draft', 'check', 'summarise', 'answer'), false)
    AND COALESCE((r).spec->>'howOften' IN ('few_a_week', 'few_a_day', 'dozens_a_day', 'hundreds_a_day'), false)
    AND cardinality((r).departments) > 0
    AND CASE WHEN jsonb_typeof((r).spec->'examples') = 'array' THEN jsonb_array_length((r).spec->'examples') = 3
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements((r).spec->'examples') e WHERE btrim(e->>'input') = '' OR btrim(e->>'wanted') = '') ELSE false END
$$;

-- My company's request, or "not found". Someone who is not an admin sees only their own.
CREATE FUNCTION wf._wm_request(me wf.ws_users, p_id uuid) RETURNS wf.ws_agent_requests
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests;
BEGIN
  SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = p_id AND x.company = me.company AND (me.is_admin OR x.made_by = me.id);
  IF r.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN r;
END $$;
CREATE FUNCTION wf._wm_agent(me wf.ws_users, p_id uuid) RETURNS wf.ws_made_agents
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_made_agents;
BEGIN
  SELECT * INTO a FROM wf.ws_made_agents x WHERE x.id = p_id AND x.company = me.company;
  IF a.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN a;
END $$;

-- ---- members ----
CREATE FUNCTION wf._wm_write(me wf.ws_users, p_request uuid, p_state text, p_spec jsonb, p_rights jsonb, p_departments text[], p_outside text[]) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests; v_departments text[] := wf._ws_slugs(me.company, p_departments); v_id uuid;
BEGIN
  PERFORM wf._wm_spec(p_spec);
  IF NOT wf._wm_rights_ok(me.company, p_rights) OR p_outside IS NULL OR NOT p_outside <@ ARRAY['email', 'bank', 'software'] THEN
    RAISE EXCEPTION 'the list of rights is not well formed' USING ERRCODE = 'WF153';
  END IF;
  IF p_request IS NULL THEN
    IF (SELECT count(*) FROM wf.ws_agent_requests x WHERE x.company = me.company AND x.state IN ('proposed', 'draft')) >= 20
       OR (SELECT count(*) FROM wf.ws_agent_requests x WHERE x.company = me.company AND x.created_at > clock_timestamp() - interval '24 hours') >= 50 THEN
      RAISE EXCEPTION 'too many open requests' USING ERRCODE = 'WF219';
    END IF;
    INSERT INTO wf.ws_agent_requests (company, made_by, state, spec, rights, departments, outside)
    VALUES (me.company, me.id, p_state, p_spec, p_rights, v_departments, p_outside) RETURNING id INTO v_id;
    RETURN v_id;
  END IF;
  r := wf._wm_request(me, p_request);
  IF r.state NOT IN ('proposed', 'draft') THEN RAISE EXCEPTION 'a confirmed request cannot be changed' USING ERRCODE = 'WF220'; END IF;
  UPDATE wf.ws_agent_requests SET state = p_state, spec = p_spec, rights = p_rights, departments = v_departments, outside = p_outside WHERE id = r.id;
  RETURN r.id;
END $$;

-- Anyone may propose; only the admin takes it further.
CREATE FUNCTION wf.ws_maker_propose(p_token_hash text, p_spec jsonb, p_rights jsonb, p_departments text[], p_outside text[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_id uuid;
BEGIN
  v_id := wf._wm_write(me, NULL, 'proposed', p_spec, p_rights, p_departments, p_outside);
  PERFORM wf._wm_tell(me.company, 'A colleague proposed a new agent. Open Our agents to read it.');
  PERFORM wf._ws_audit('workspace_maker', me.company, jsonb_build_object('what', 'proposed', 'request', v_id, 'by', me.id));
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_maker_save(p_token_hash text, p_request uuid, p_spec jsonb, p_rights jsonb, p_departments text[], p_outside text[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN wf._wm_write(me, p_request, 'draft', p_spec, p_rights, p_departments, p_outside);
END $$;

-- The admin agrees with "This is what I understood". p_ai_usd is the app's estimate of the AI cost a month.
CREATE FUNCTION wf.ws_maker_confirm(p_token_hash text, p_request uuid, p_ai_usd numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_agent_requests; p wf.ws_price_lists; v_quote uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  r := wf._wm_request(me, p_request);
  IF r.state <> 'draft' THEN RAISE EXCEPTION 'not possible as the request stands' USING ERRCODE = 'WF210'; END IF;
  IF NOT wf._wm_complete(r) THEN RAISE EXCEPTION 'the request is not complete' USING ERRCODE = 'WF211'; END IF;
  IF p_ai_usd IS NULL OR p_ai_usd NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'not well formed' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_agent_requests SET state = 'confirmed', confirmed_by = me.id, confirmed_at = clock_timestamp(), ai_usd_month = p_ai_usd
   WHERE id = r.id RETURNING * INTO r;
  PERFORM wf._wm_history(me, 'agent_requested', r);
  PERFORM wf._wm_event('agentRequested', me.company, r.id, NULL);
  PERFORM wf._wm_tell(me.company, 'Your request for ' || wf._wm_name(r) || ' was received. A quote will follow.');
  SELECT * INTO p FROM wf.ws_price_lists ORDER BY id DESC LIMIT 1;
  IF p.id IS NOT NULL THEN
    v_quote := wf._wm_draft(r);
    -- Only if the owner switched it on, and only for standard sizes.
    IF p.auto_send AND wf._wm_size(r) <> 'complex' THEN PERFORM wf._wm_send(v_quote, 'automatic'); END IF;
  END IF;
END $$;

CREATE FUNCTION wf.ws_maker_cancel(p_token_hash text, p_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_agent_requests;
BEGIN
  r := wf._wm_request(me, p_request);
  -- Once money arrived or work began, it is not dropped from here.
  IF r.state = 'cancelled' OR (NOT me.is_admin AND r.state <> 'proposed')
     OR EXISTS (SELECT 1 FROM wf.ws_made_agents a WHERE a.request_id = r.id)
     OR EXISTS (SELECT 1 FROM wf.ws_quotes q JOIN wf.ws_payments p ON p.reference = q.reference
                 WHERE q.request_id = r.id AND p.status = 'captured' AND p.refunded_paise < p.amount_paise) THEN
    RAISE EXCEPTION 'not possible as the request stands' USING ERRCODE = 'WF210';
  END IF;
  UPDATE wf.ws_quotes SET state = 'cancelled' WHERE request_id = r.id AND state IN ('draft', 'sent', 'accepted');
  UPDATE wf.ws_agent_requests SET state = 'cancelled' WHERE id = r.id;
  PERFORM wf._wm_history(me, 'agent_request_cancelled', r);
END $$;

CREATE FUNCTION wf._wm_quote_of_mine(me wf.ws_users, p_quote uuid) RETURNS wf.ws_quotes
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes;
BEGIN
  SELECT * INTO q FROM wf.ws_quotes x WHERE x.id = p_quote AND x.company = me.company AND x.state <> 'draft';
  IF q.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN q;
END $$;

CREATE FUNCTION wf.ws_maker_quote_decide(p_token_hash text, p_quote uuid, p_accept boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); q wf.ws_quotes; r wf.ws_agent_requests;
BEGIN
  PERFORM wf._ws_admin(me);
  q := wf._wm_quote_of_mine(me, p_quote);
  IF p_accept IS NULL OR q.state <> 'sent' OR (p_accept AND q.valid_until < (clock_timestamp() AT TIME ZONE 'UTC')::date) THEN
    RAISE EXCEPTION 'the quote is not open' USING ERRCODE = 'WF212';
  END IF;
  UPDATE wf.ws_quotes SET state = CASE WHEN p_accept THEN 'accepted' ELSE 'declined' END, decided_at = clock_timestamp(), decided_by = me.id WHERE id = q.id;
  r := wf._wm_request(me, q.request_id);
  PERFORM wf._wm_history(me, CASE WHEN p_accept THEN 'agent_quote_accepted' ELSE 'agent_quote_declined' END, r);
  IF p_accept THEN
    PERFORM wf._wm_tell(me.company, 'The quote for ' || wf._wm_name(r) || ' was accepted. Work starts when the payment has arrived.');
    PERFORM wf._wm_note_paid(q.id);
  END IF;
END $$;

-- What a version may see and do, for the plain words the company reads.
CREATE FUNCTION wf._wm_access(p_definition jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('permissions', p_definition->'permissions', 'proposes', p_definition->'proposes')
$$;

CREATE FUNCTION wf._wm_agent_json(a wf.ws_made_agents) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (a).id, 'name', (a).name, 'state', (a).state, 'department', (a).department,
    'version', (a).live_version, 'previous', (a).previous_version, 'switchedOn', wf._ws_day((a).switched_on_at), 'suggestUntil', wf._ws_day((a).suggest_until),
    'suggestOnly', COALESCE((a).suggest_until > clock_timestamp(), true),
    -- The newest approved version: the live one's rights, or what would be switched on.
    'latest', (SELECT jsonb_build_object('version', v.version, 'access', wf._wm_access(v.definition)) FROM wf.ws_agent_versions v
                WHERE v.agent_id = (a).id AND v.approved_at IS NOT NULL ORDER BY v.version DESC LIMIT 1),
    'live', (SELECT wf._wm_access(v.definition) FROM wf.ws_agent_versions v WHERE v.agent_id = (a).id AND v.version = (a).live_version))
$$;

CREATE FUNCTION wf._wm_quote_json(q wf.ws_quotes) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (q).id, 'version', (q).version, 'state', (q).state, 'size', (q).size, 'setupPaise', (q).setup_paise,
    'monthlyPaise', (q).monthly_paise, 'extras', (q).extras, 'duePaise', (q).setup_paise + (q).extras_paise, 'included', (q).included,
    'notIncluded', (q).not_included, 'delivery', (q).delivery, 'validDays', (q).valid_days, 'validUntil', to_char((q).valid_until, 'YYYY-MM-DD'),
    'aiUsdMonth', (q).ai_usd_month, 'reference', (q).reference, 'paid', wf._wm_paid((q).id),
    'waived', EXISTS (SELECT 1 FROM wf.ws_quote_waivers w WHERE w.quote_id = (q).id AND w.withdrawn_at IS NULL))
$$;

-- The list on "Our agents": an admin's all, anyone else's own proposals.
CREATE FUNCTION wf.ws_maker_requests(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'name', wf._wm_name(r), 'stage', wf._wm_stage(r), 'date', wf._ws_day(r.created_at)) ORDER BY r.created_at DESC), '[]')
    FROM (SELECT * FROM wf.ws_agent_requests x WHERE x.company = me.company AND (me.is_admin OR x.made_by = me.id) ORDER BY x.created_at DESC LIMIT 100) r);
END $$;

CREATE FUNCTION wf.ws_maker_request(p_token_hash text, p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_agent_requests;
BEGIN
  r := wf._wm_request(me, p_request);
  RETURN jsonb_build_object('id', r.id, 'state', r.state, 'stage', wf._wm_stage(r), 'name', wf._wm_name(r), 'spec', r.spec, 'rights', r.rights,
    'departments', r.departments, 'outside', r.outside,
    -- Money is the admin's to see. A draft quote is the owner's alone.
    'quote', CASE WHEN me.is_admin THEN (SELECT wf._wm_quote_json(q) FROM wf.ws_quotes q WHERE q.request_id = r.id AND q.state <> 'draft' ORDER BY q.version DESC LIMIT 1) END,
    'agent', CASE WHEN me.is_admin THEN (SELECT wf._wm_agent_json(a) FROM wf.ws_made_agents a WHERE a.request_id = r.id) END);
END $$;

-- The agents at work in my departments, in plain facts.
CREATE FUNCTION wf.ws_maker_agents(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(wf._wm_agent_json(a) ORDER BY a.name, a.id), '[]') FROM wf.ws_made_agents a
    WHERE a.company = me.company AND a.state IN ('live', 'paused') AND wf._ws_in_department(me, a.department));
END $$;

-- Switch on the newest approved version, for one of the confirmed departments.
CREATE FUNCTION wf.ws_maker_switch_on(p_token_hash text, p_agent uuid, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); a wf.ws_made_agents; r wf.ws_agent_requests; v_version integer;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._wm_hold_money((wf._wm_agent(me, p_agent)).request_id);
  a := wf._wm_agent(me, p_agent);
  r := wf._wm_request(me, a.request_id);
  IF a.state = 'removed' THEN RAISE EXCEPTION 'not possible for this agent now' USING ERRCODE = 'WF218'; END IF;
  SELECT max(v.version) INTO v_version FROM wf.ws_agent_versions v WHERE v.agent_id = a.id AND v.approved_at IS NOT NULL;
  IF v_version IS NULL THEN RAISE EXCEPTION 'not approved yet' USING ERRCODE = 'WF216'; END IF;
  IF p_department IS NULL OR NOT p_department = ANY (r.departments) THEN RAISE EXCEPTION 'beyond the departments that were confirmed' USING ERRCODE = 'WF214'; END IF;
  IF a.state = 'live' AND a.live_version = v_version AND a.department = p_department THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_made_agents SET state = 'live', department = p_department,
    previous_version = CASE WHEN live_version IS NOT NULL AND live_version <> v_version THEN live_version ELSE previous_version END,
    suggest_until = CASE WHEN live_version IS DISTINCT FROM v_version THEN clock_timestamp() + interval '14 days' ELSE suggest_until END,
    live_version = v_version, switched_on_at = COALESCE(switched_on_at, clock_timestamp()) WHERE id = a.id;
  PERFORM wf._wm_history(me, 'agent_switched_on', r, p_department);
  PERFORM wf._wm_tell(me.company, wf._wm_name(r) || ' is switched on. For the first two weeks everything it does is a suggestion.');
END $$;

-- pause, resume, undo (to the version before) and remove.
CREATE FUNCTION wf.ws_maker_act(p_token_hash text, p_agent uuid, p_act text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); a wf.ws_made_agents; r wf.ws_agent_requests;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._wm_hold_money((wf._wm_agent(me, p_agent)).request_id);
  a := wf._wm_agent(me, p_agent);
  r := wf._wm_request(me, a.request_id);
  IF p_act = 'pause' AND a.state = 'live' THEN
    UPDATE wf.ws_made_agents SET state = 'paused' WHERE id = a.id;
  ELSIF p_act = 'resume' AND a.state = 'paused' THEN
    UPDATE wf.ws_made_agents SET state = 'live' WHERE id = a.id;
  ELSIF p_act = 'undo' AND a.state IN ('live', 'paused') AND a.previous_version IS NOT NULL THEN
    UPDATE wf.ws_made_agents SET state = 'live', live_version = a.previous_version, previous_version = a.live_version WHERE id = a.id;
  ELSIF p_act = 'remove' AND a.state <> 'removed' THEN
    UPDATE wf.ws_made_agents SET state = 'removed' WHERE id = a.id;
  ELSE
    RAISE EXCEPTION 'not possible for this agent now' USING ERRCODE = 'WF218';
  END IF;
  PERFORM wf._wm_history(me, CASE p_act WHEN 'pause' THEN 'agent_paused' WHEN 'resume' THEN 'agent_resumed' WHEN 'undo' THEN 'agent_version_undone' ELSE 'agent_removed' END, r, a.department);
END $$;

-- ---- the owner (wf_human) ----
CREATE FUNCTION wf.ws_owner_maker_price_set(p_operator text, p_data jsonb, p_auto_send boolean) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id bigint; s text;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR p_auto_send IS NULL OR NOT wf._wm_words(p_data->'included', 2000) OR NOT wf._wm_words(p_data->'notIncluded', 2000)
     OR NOT wf._wm_number(p_data->'validDays', 1, 90) OR (p_data->>'validDays') !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'the price list is not complete' USING ERRCODE = 'WF153';
  END IF;
  FOREACH s IN ARRAY ARRAY['simple', 'connected', 'complex'] LOOP
    IF NOT (wf._wm_paise(p_data->'setup'->s, 1) AND wf._wm_paise(p_data->'monthly'->s, 0) AND wf._wm_words(p_data->'delivery'->s, 200)) THEN
      RAISE EXCEPTION 'every size needs a setup fee, a monthly fee and a delivery time' USING ERRCODE = 'WF153';
    END IF;
  END LOOP;
  PERFORM wf._wm_extras(p_data->'extras');
  INSERT INTO wf.ws_price_lists (data, auto_send, who) VALUES (p_data, p_auto_send, p_operator) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_maker_price_set', '-', jsonb_build_object('list', v_id, 'operator', p_operator, 'autoSend', p_auto_send));
  RETURN v_id;
END $$;

-- Puts back the list before this one, if this one still stands.
CREATE FUNCTION wf.ws_owner_maker_price_undo(p_operator text, p_list bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_price_lists;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_list IS DISTINCT FROM (SELECT max(id) FROM wf.ws_price_lists) THEN RAISE EXCEPTION 'it has changed since' USING ERRCODE = 'WF157'; END IF;
  SELECT * INTO p FROM wf.ws_price_lists WHERE id < p_list ORDER BY id DESC LIMIT 1;
  IF p.id IS NULL THEN RAISE EXCEPTION 'there is no earlier list' USING ERRCODE = 'WF157'; END IF;
  RETURN wf.ws_owner_maker_price_set(p_operator, p.data, p.auto_send);
END $$;

-- The company lock, then the confirmed request.
CREATE FUNCTION wf._wm_owner_request(p_request uuid) RETURNS wf.ws_agent_requests
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests;
BEGIN
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_agent_requests x WHERE x.id = p_request) FOR NO KEY UPDATE;
  SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = p_request AND x.state IN ('confirmed', 'cancelled');
  IF r.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF r.state = 'cancelled' THEN RAISE EXCEPTION 'not possible as the request stands' USING ERRCODE = 'WF210'; END IF;
  RETURN r;
END $$;
CREATE FUNCTION wf._wm_owner_quote(p_quote uuid) RETURNS wf.ws_quotes
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes;
BEGIN
  PERFORM wf._wm_owner_request((SELECT x.request_id FROM wf.ws_quotes x WHERE x.id = p_quote));
  SELECT * INTO q FROM wf.ws_quotes x WHERE x.id = p_quote;
  RETURN q;
END $$;

-- A new version of the quote. Any earlier one is kept, marked replaced. A paid one stays.
CREATE FUNCTION wf.ws_owner_maker_quote_draft(p_operator text, p_request uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests; v_id uuid;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  r := wf._wm_owner_request(p_request);
  IF EXISTS (SELECT 1 FROM wf.ws_made_agents a WHERE a.request_id = r.id)
     OR EXISTS (SELECT 1 FROM wf.ws_quotes q WHERE q.request_id = r.id AND wf._wm_paid(q.id)) THEN
    RAISE EXCEPTION 'it is paid or being made: the quote stays' USING ERRCODE = 'WF210';
  END IF;
  UPDATE wf.ws_quotes SET state = 'replaced' WHERE request_id = r.id AND state IN ('draft', 'sent', 'accepted');
  v_id := wf._wm_draft(r);
  PERFORM wf._ws_audit('workspace_maker_quote_drafted', r.company, jsonb_build_object('quote', v_id, 'operator', p_operator));
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_owner_maker_quote_edit(p_operator text, p_quote uuid, p_setup bigint, p_monthly bigint, p_extras jsonb, p_included text, p_not_included text, p_delivery text, p_valid_days integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes; v_extras bigint;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  q := wf._wm_owner_quote(p_quote);
  IF q.state <> 'draft' THEN RAISE EXCEPTION 'the quote is not open' USING ERRCODE = 'WF212'; END IF;
  v_extras := wf._wm_extras(p_extras);
  BEGIN
    UPDATE wf.ws_quotes SET setup_paise = p_setup, monthly_paise = p_monthly, extras = p_extras, extras_paise = v_extras,
      included = btrim(p_included), not_included = btrim(p_not_included), delivery = btrim(p_delivery), valid_days = p_valid_days WHERE id = q.id;
  EXCEPTION WHEN check_violation OR not_null_violation THEN RAISE EXCEPTION 'check the amounts and the words' USING ERRCODE = 'WF153';
  END;
  PERFORM wf._ws_audit('workspace_maker_quote_changed', q.company, jsonb_build_object('quote', q.id, 'operator', p_operator, 'setup', p_setup, 'extras', v_extras, 'monthly', p_monthly));
END $$;

CREATE FUNCTION wf.ws_owner_maker_quote_send(p_operator text, p_quote uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  q := wf._wm_owner_quote(p_quote);
  PERFORM wf._wm_send(q.id, p_operator);
  PERFORM wf._ws_audit('workspace_maker_quote_sent', q.company, jsonb_build_object('quote', q.id, 'operator', p_operator));
END $$;

-- Giving one free is its own act, with a reason, and can be withdrawn before it is switched on.
CREATE FUNCTION wf.ws_owner_maker_waive(p_operator text, p_quote uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes; r wf.ws_agent_requests;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  q := wf._wm_owner_quote(p_quote);
  IF q.state <> 'accepted' OR wf._wm_paid(q.id) THEN RAISE EXCEPTION 'the quote is not open' USING ERRCODE = 'WF212'; END IF;
  IF length(btrim(COALESCE(p_reason, ''))) NOT BETWEEN 10 AND 500 OR p_reason ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'give a reason of 10 to 500 characters' USING ERRCODE = 'WF153'; END IF;
  INSERT INTO wf.ws_quote_waivers (quote_id, reason, who) VALUES (q.id, btrim(p_reason), p_operator);
  SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = q.request_id;
  PERFORM wf._wm_tell(q.company, 'The setup fee for ' || wf._wm_name(r) || ' was waived. It can now be made.');
  PERFORM wf._ws_audit('workspace_maker_waived', q.company, jsonb_build_object('quote', q.id, 'operator', p_operator, 'reason', btrim(p_reason)));
END $$;

CREATE FUNCTION wf.ws_owner_maker_unwaive(p_operator text, p_quote uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  q := wf._wm_owner_quote(p_quote);
  IF EXISTS (SELECT 1 FROM wf.ws_made_agents a WHERE a.request_id = q.request_id AND a.switched_on_at IS NOT NULL) THEN
    RAISE EXCEPTION 'it was already delivered' USING ERRCODE = 'WF157';
  END IF;
  UPDATE wf.ws_quote_waivers SET withdrawn_at = clock_timestamp(), withdrawn_by = p_operator WHERE quote_id = q.id AND withdrawn_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._ws_audit('workspace_maker_waiver_withdrawn', q.company, jsonb_build_object('quote', q.id, 'operator', p_operator));
END $$;

CREATE FUNCTION wf.ws_owner_maker_build(p_operator text, p_request uuid, p_definition jsonb, p_written_by text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_agent_requests; a wf.ws_made_agents; v_version integer;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  r := wf._wm_owner_request(p_request);
  SELECT * INTO a FROM wf.ws_made_agents x WHERE x.request_id = r.id;
  IF a.id IS NULL THEN
    INSERT INTO wf.ws_made_agents (company, request_id, name) VALUES (r.company, r.id, wf._wm_name(r)) RETURNING * INTO a;
    PERFORM wf._wm_tell(r.company, wf._wm_name(r) || ' is being made.');
  END IF;
  IF a.state = 'removed' THEN RAISE EXCEPTION 'not possible for this agent now' USING ERRCODE = 'WF218'; END IF;
  SELECT COALESCE(max(v.version), 0) + 1 INTO v_version FROM wf.ws_agent_versions v WHERE v.agent_id = a.id;
  INSERT INTO wf.ws_agent_versions (agent_id, version, definition, written_by, built_by) VALUES (a.id, v_version, p_definition, p_written_by, p_operator);
  PERFORM wf._ws_audit('workspace_maker_built', r.company, jsonb_build_object('agent', a.id, 'version', v_version, 'operator', p_operator));
  RETURN jsonb_build_object('agent', a.id, 'version', v_version);
END $$;

CREATE FUNCTION wf.ws_owner_maker_check(p_operator text, p_agent uuid, p_version integer, p_checks jsonb, p_passed boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_made_agents;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  SELECT * INTO a FROM wf.ws_made_agents x WHERE x.id = p_agent;
  IF a.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._wm_owner_request(a.request_id);
  IF p_passed IS NULL OR jsonb_typeof(p_checks) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'not well formed' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_agent_versions SET checks = p_checks, passed = p_passed WHERE agent_id = a.id AND version = p_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_audit('workspace_maker_checked', a.company, jsonb_build_object('agent', a.id, 'version', p_version, 'passed', p_passed, 'operator', p_operator));
END $$;

CREATE FUNCTION wf.ws_owner_maker_approve(p_operator text, p_agent uuid, p_version integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_made_agents; r wf.ws_agent_requests;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  SELECT * INTO a FROM wf.ws_made_agents x WHERE x.id = p_agent;
  IF a.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  r := wf._wm_owner_request(a.request_id);
  IF a.state = 'removed' THEN RAISE EXCEPTION 'not possible for this agent now' USING ERRCODE = 'WF218'; END IF;
  UPDATE wf.ws_agent_versions SET approved_at = clock_timestamp(), approved_by = p_operator
   WHERE agent_id = a.id AND version = p_version AND passed AND approved_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'the checks have not passed' USING ERRCODE = 'WF216'; END IF;
  PERFORM wf._wm_event('agentReady', a.company, r.id, NULL);
  PERFORM wf._wm_tell(a.company, wf._wm_name(r) || ' is ready. Read what it may see and do, then switch it on under Our agents.');
  PERFORM wf._ws_audit('workspace_maker_approved', a.company, jsonb_build_object('agent', a.id, 'version', p_version, 'operator', p_operator));
END $$;

-- What the owner sees: confirmed requests (never a company's drafts), quotes, agents, events.
CREATE FUNCTION wf.ws_owner_maker_overview() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object(
    'priceList', (SELECT jsonb_build_object('id', p.id, 'data', p.data, 'autoSend', p.auto_send, 'by', p.who, 'at', p.at) FROM wf.ws_price_lists p ORDER BY p.id DESC LIMIT 1),
    'requests', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'company', r.company, 'name', wf._wm_name(r), 'stage', wf._wm_stage(r),
        'date', wf._ws_day(r.confirmed_at), 'spec', r.spec, 'rights', r.rights, 'departments', r.departments, 'outside', r.outside,
        'quotes', (SELECT COALESCE(jsonb_agg(wf._wm_quote_json(q) ORDER BY q.version DESC), '[]') FROM wf.ws_quotes q WHERE q.request_id = r.id),
        'agent', (SELECT jsonb_build_object('id', a.id, 'state', a.state, 'department', a.department, 'version', a.live_version,
                    'switchedOn', wf._ws_day(a.switched_on_at),
                    'versions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('version', v.version, 'passed', v.passed, 'checks', v.checks,
                        'approved', v.approved_at IS NOT NULL, 'definition', v.definition, 'writtenBy', v.written_by) ORDER BY v.version DESC), '[]')
                      FROM wf.ws_agent_versions v WHERE v.agent_id = a.id))
                    FROM wf.ws_made_agents a WHERE a.request_id = r.id)) ORDER BY r.confirmed_at DESC), '[]')
      FROM (SELECT * FROM wf.ws_agent_requests x WHERE x.confirmed_at IS NOT NULL ORDER BY x.confirmed_at DESC LIMIT 200) r),
    -- From the day it is switched on until it is removed; a pause does not stop the fee.
    'fees', (SELECT COALESCE(jsonb_agg(jsonb_build_object('company', f.company, 'agents', f.n, 'monthlyPaise', f.paise) ORDER BY f.company), '[]')
      FROM (SELECT a.company, count(*) AS n, sum(q.monthly_paise) AS paise FROM wf.ws_made_agents a
              JOIN wf.ws_quotes q ON q.request_id = a.request_id AND q.state = 'accepted'
             WHERE a.switched_on_at IS NOT NULL AND a.state <> 'removed' GROUP BY a.company) f),
    'events', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'type', e.type, 'company', e.company, 'request', e.request_id, 'at', e.at) ORDER BY e.id DESC), '[]')
      FROM (SELECT * FROM wf.ws_maker_events ORDER BY id DESC LIMIT 200) e))
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
            AND p.proname ~ '^(_wm_|ws_maker_|ws_owner_maker_|workspace_(price_list_kept|payment_source|payment_maker|request_guard|quote_guard|version_guard|agent_guard))' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname LIKE 'ws\_owner\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname LIKE 'ws\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
