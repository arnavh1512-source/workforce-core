-- 0057: changes in a connected tool, each with a person's yes (ADR-0070).
--   * Off for every tool until a company admin, freshly confirmed, allows it for that one tool.
--   * An agent can only prepare. A prepared change does nothing: it waits for a company admin.
--   * What is prepared says what the value was; the program looks again just before and changes nothing if that is no longer so.
--   * Every decision is in the history, and a change that was made can be undone the same way.
ALTER TABLE wf.ws_links ADD COLUMN may_change boolean NOT NULL DEFAULT false;

-- Which changes exist at all, and what a new value may look like. src/connectors says the same; a test compares them.
CREATE FUNCTION wf._tc_ok(p_tool text, p_action text, p_to text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(CASE p_tool || '.' || p_action
    WHEN 'shopify.set_price' THEN p_to ~ '^\d{1,7}(\.\d{1,2})?$' AND p_to !~ '^0+(\.0+)?$'
    WHEN 'shopify.set_stock' THEN p_to ~ '^\d{1,6}$'
    WHEN 'shopify.set_status' THEN p_to IN ('active', 'draft')
    WHEN 'meta_ads.set_campaign' THEN p_to IN ('active', 'paused') END, false)
$$;

CREATE TABLE wf.ws_tool_changes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL,
  link_id      uuid NOT NULL,
  department   text NOT NULL,
  job_id       uuid REFERENCES wf.ws_jobs (id),
  position     integer NOT NULL,
  tool         text NOT NULL,
  action       text NOT NULL,
  target       jsonb NOT NULL CHECK (jsonb_typeof(target) = 'object' AND octet_length(target::text) <= 2000),
  from_value   text NOT NULL CHECK (length(from_value) BETWEEN 1 AND 60),
  to_value     text NOT NULL CHECK (length(to_value) BETWEEN 1 AND 60),
  why          text NOT NULL CHECK (length(why) <= 300),
  admins_only  boolean NOT NULL,
  prepared_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  state        text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared', 'approved', 'done', 'failed', 'declined')),
  reason       text CHECK (reason IN ('moved', 'not_one', 'many_places', 'rejected', 'refused', 'no_access', 'not_found', 'unreachable', 'changed', 'too_big', 'settings', 'crashed', 'not_allowed')),
  decided_by   uuid,
  decided_at   timestamptz,
  done_at      timestamptz,
  undoes       uuid REFERENCES wf.ws_tool_changes (id),
  fence        bigint,
  worker       text,
  lease_until  timestamptz,
  attempts     integer NOT NULL DEFAULT 0,
  CHECK (from_value <> to_value),
  CHECK ((state = 'prepared') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CHECK ((job_id IS NULL) = (undoes IS NOT NULL)),
  FOREIGN KEY (link_id, company) REFERENCES wf.ws_links (id, company),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (decided_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_tool_changes_department ON wf.ws_tool_changes (company, department, prepared_at DESC);
CREATE INDEX ws_tool_changes_job ON wf.ws_tool_changes (job_id);
CREATE UNIQUE INDEX ws_tool_changes_undone_once ON wf.ws_tool_changes (undoes) WHERE state IN ('approved', 'done');
CREATE SEQUENCE wf.ws_tool_change_fence_seq;

-- ---- allowing ----
CREATE FUNCTION wf.ws_link_allow(p_token_hash text, p_link uuid, p_allow boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.ws_links;
BEGIN
  PERFORM wf._ws_admin(me);
  l := wf._lk_mine(me, p_link);
  IF p_allow IS NULL THEN RAISE EXCEPTION 'yes or no' USING ERRCODE = 'WF153'; END IF;
  -- To forbid it again asks for nothing: that must always be quick.
  IF p_allow THEN
    IF NOT (l.tool IN ('shopify', 'meta_ads')) THEN RAISE EXCEPTION 'that tool only reads' USING ERRCODE = 'WF302'; END IF;
    PERFORM wf._ws_fresh_strict(p_token_hash, 'tool_key', '');
  END IF;
  IF l.may_change = p_allow THEN RETURN l.department; END IF;
  UPDATE wf.ws_links SET may_change = p_allow WHERE id = l.id;
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, CASE WHEN p_allow THEN 'tool_changes_allowed' ELSE 'tool_changes_forbidden' END, jsonb_build_object('tool', l.tool, 'department', l.department));
  PERFORM wf._ws_audit('workspace_tool_changes_allowed', me.company, jsonb_build_object('by', me.id, 'link', l.id, 'allowed', p_allow));
  RETURN l.department;
END $$;

CREATE OR REPLACE FUNCTION wf.ws_links(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', l.id, 'tool', l.tool, 'settings', l.settings, 'status', l.status, 'reason', l.reason,
            'syncedAt', l.synced_at, 'reading', l.wanted_at IS NOT NULL, 'setAt', l.set_at, 'mayChange', l.may_change,
            'setBy', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = l.set_by AND u.company = l.company)) ORDER BY l.set_at, l.id), '[]')
            FROM wf.ws_links l WHERE l.company = me.company AND l.department = d.slug AND l.removed_at IS NULL);
END $$;

-- ---- people ----
CREATE FUNCTION wf._tc_json(c wf.ws_tool_changes) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (c).id, 'tool', (c).tool, 'action', (c).action, 'target', (c).target, 'from', (c).from_value, 'to', (c).to_value, 'why', (c).why,
    'state', (c).state, 'reason', (c).reason, 'preparedAt', (c).prepared_at, 'decidedAt', (c).decided_at, 'doneAt', (c).done_at, 'by', wf._rs_person((c).company, (c).decided_by),
    'isUndo', (c).undoes IS NOT NULL,
    'undone', COALESCE((SELECT u.state FROM wf.ws_tool_changes u WHERE u.undoes = (c).id ORDER BY u.prepared_at DESC LIMIT 1), 'no'),
    -- A prepared change is for the numbers of that week.
    'old', (c).state = 'prepared' AND (c).prepared_at < clock_timestamp() - interval '7 days',
    'connected', EXISTS (SELECT 1 FROM wf.ws_links l WHERE l.id = (c).link_id AND l.removed_at IS NULL AND l.may_change))
$$;
CREATE FUNCTION wf.ws_result_changes(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results := wf._rs_mine(me, p_result);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(wf._tc_json(c) ORDER BY c.position, c.id), '[]') FROM wf.ws_tool_changes c JOIN wf.ws_jobs j ON j.id = c.job_id
            JOIN wf.ws_asks o ON o.id = j.ask_id JOIN wf.ws_errands e ON e.maker = 'ask' AND e.company = o.company AND e.ref = o.id::text || '/' || o.returns
           WHERE e.id = r.errand_id AND c.company = me.company);
END $$;
-- Everything that was decided for a department's tools, newest first.
CREATE FUNCTION wf.ws_tool_change_list(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  RETURN (SELECT COALESCE(jsonb_agg(wf._tc_json(x.c) ORDER BY (x.c).decided_at DESC, (x.c).id), '[]') FROM (
            SELECT c FROM wf.ws_tool_changes c WHERE c.company = me.company AND c.department = d.slug AND c.state <> 'prepared' AND wf._rs_may(me, c.department, c.admins_only)
             ORDER BY c.decided_at DESC, c.id LIMIT 50) x);
END $$;

-- Yes or no to some of them. All or none: one that does not fit stops the lot.
CREATE FUNCTION wf.ws_change_decide(p_token_hash text, p_changes uuid[], p_yes boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_tool_changes; v_id uuid; n integer := 0;
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_yes IS NULL OR COALESCE(cardinality(p_changes), 0) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'choose at least one' USING ERRCODE = 'WF153'; END IF;
  IF p_yes THEN PERFORM wf._stop_guard(me.company); END IF;
  FOR v_id IN SELECT DISTINCT x FROM unnest(p_changes) x ORDER BY x LOOP
    SELECT * INTO c FROM wf.ws_tool_changes x WHERE x.id = v_id AND x.company = me.company FOR UPDATE;
    IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
    -- One that failed may be tried again: the value is looked at again anyway.
    IF NOT (c.state = 'prepared' OR (p_yes AND c.state = 'failed')) THEN RAISE EXCEPTION 'that was decided already' USING ERRCODE = 'WF158'; END IF;
    IF p_yes AND (c.prepared_at < clock_timestamp() - interval '7 days'
        OR NOT EXISTS (SELECT 1 FROM wf.ws_links l WHERE l.id = c.link_id AND l.removed_at IS NULL AND l.may_change)) THEN
      RAISE EXCEPTION 'too old, or changes are not allowed for that tool' USING ERRCODE = 'WF302';
    END IF;
    UPDATE wf.ws_tool_changes SET state = CASE WHEN p_yes THEN 'approved' ELSE 'declined' END, reason = NULL, decided_by = me.id, decided_at = clock_timestamp(), attempts = 0 WHERE id = c.id;
    INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, CASE WHEN p_yes THEN 'tool_change_approved' ELSE 'tool_change_declined' END, jsonb_build_object('tool', c.tool, 'department', c.department));
    PERFORM wf._ws_audit('workspace_tool_change_decided', me.company, jsonb_build_object('by', me.id, 'change', c.id, 'yes', p_yes));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
CREATE FUNCTION wf.ws_change_undo(p_token_hash text, p_change uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_tool_changes; v_id uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  SELECT * INTO c FROM wf.ws_tool_changes x WHERE x.id = p_change AND x.company = me.company FOR UPDATE;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF c.state <> 'done' OR c.undoes IS NOT NULL OR NOT wf._tc_ok(c.tool, c.action, c.from_value)
     OR EXISTS (SELECT 1 FROM wf.ws_tool_changes u WHERE u.undoes = c.id AND u.state IN ('approved', 'done')) THEN
    RAISE EXCEPTION 'there is nothing to undo' USING ERRCODE = 'WF157';
  END IF;
  PERFORM wf._stop_guard(me.company);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_links l WHERE l.id = c.link_id AND l.removed_at IS NULL AND l.may_change) THEN
    RAISE EXCEPTION 'changes are not allowed for that tool' USING ERRCODE = 'WF302';
  END IF;
  INSERT INTO wf.ws_tool_changes (company, link_id, department, position, tool, action, target, from_value, to_value, why, admins_only, state, decided_by, decided_at, undoes)
  VALUES (c.company, c.link_id, c.department, c.position, c.tool, c.action, c.target, c.to_value, c.from_value, 'Undo', c.admins_only, 'approved', me.id, clock_timestamp(), c.id) RETURNING id INTO v_id;
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'tool_change_undone', jsonb_build_object('tool', c.tool, 'department', c.department));
  PERFORM wf._ws_audit('workspace_tool_change_undone', me.company, jsonb_build_object('by', me.id, 'change', c.id));
  RETURN v_id;
END $$;

-- ---- the agents: what may be prepared for this job, and preparing it ----
CREATE FUNCTION wf.wr_can_change(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'role' OR j.stand_in THEN RETURN '[]'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('link', l.id, 'tool', l.tool, 'department', l.department) ORDER BY l.set_at, l.id), '[]')
            FROM wf.ws_links l WHERE l.company = j.company AND l.removed_at IS NULL AND l.may_change AND l.status = 'working' AND wf._wr_scope(j.ask_id) IN ('*', l.department));
END $$;
CREATE FUNCTION wf.wr_prepare(p_job uuid, p_fence bigint, p_changes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); v jsonb; n integer := 0; l wf.ws_links; v_allowed jsonb := wf.wr_can_change(p_job, p_fence);
BEGIN
  PERFORM wf._stop_guard(j.company);
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) > 20 THEN RAISE EXCEPTION 'at most twenty changes' USING ERRCODE = 'WF153'; END IF;
  -- A job that is done again prepares again.
  DELETE FROM wf.ws_tool_changes WHERE job_id = j.id AND state = 'prepared';
  FOR v IN SELECT x FROM jsonb_array_elements(p_changes) x LOOP
    IF NOT v_allowed @> jsonb_build_array(jsonb_build_object('link', v->>'link')) THEN RAISE EXCEPTION 'changes are not allowed for that tool' USING ERRCODE = 'WF302'; END IF;
    SELECT * INTO l FROM wf.ws_links x WHERE x.id = (v->>'link')::uuid AND x.company = j.company;
    IF NOT wf._tc_ok(l.tool, v->>'action', v->>'to') THEN RAISE EXCEPTION 'that change does not exist' USING ERRCODE = 'WF302'; END IF;
    n := n + 1;
    INSERT INTO wf.ws_tool_changes (company, link_id, department, job_id, position, tool, action, target, from_value, to_value, why, admins_only)
    VALUES (j.company, l.id, l.department, j.id, n, l.tool, v->>'action', v->'target', v->>'from', v->>'to', left(COALESCE(v->>'why', ''), 300), (SELECT a.admins_only FROM wf.ws_asks a WHERE a.id = j.ask_id));
  END LOOP;
END $$;

-- ---- the program that carries them out ----
CREATE FUNCTION wf.wr_change_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_tool_changes; l wf.ws_links; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  PERFORM pg_advisory_xact_lock(hashtext('wf.change_claim'), 0);
  UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'crashed', fence = NULL, lease_until = NULL WHERE state = 'approved' AND attempts >= 3 AND lease_until <= clock_timestamp();
  -- Forbidden or disconnected after the yes: then it is not made.
  UPDATE wf.ws_tool_changes x SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
   WHERE x.state = 'approved' AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp())
     AND NOT EXISTS (SELECT 1 FROM wf.ws_links k WHERE k.id = x.link_id AND k.removed_at IS NULL AND k.may_change);
  SELECT x.* INTO c FROM wf.ws_tool_changes x
   WHERE x.state = 'approved' AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp()) AND NOT wf._stopped(x.company)
     AND EXISTS (SELECT 1 FROM wf.ws_companies k WHERE k.project_id = x.company AND k.disabled_at IS NULL)
     -- One at a time for each tool, in the order they were approved.
     AND NOT EXISTS (SELECT 1 FROM wf.ws_tool_changes o WHERE o.link_id = x.link_id AND o.id <> x.id AND o.state = 'approved' AND (o.lease_until > clock_timestamp() OR (o.decided_at, o.position, o.id) < (x.decided_at, x.position, x.id)))
   ORDER BY x.decided_at, x.position, x.id LIMIT 1 FOR UPDATE;
  IF c.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_tool_changes SET fence = nextval('wf.ws_tool_change_fence_seq'), worker = left(p_worker, 200), attempts = attempts + 1, lease_until = clock_timestamp() + make_interval(secs => v_secs)
   WHERE id = c.id RETURNING * INTO c;
  SELECT * INTO l FROM wf.ws_links x WHERE x.id = c.link_id;
  RETURN jsonb_build_object('change', c.id, 'fence', c.fence, 'company', c.company, 'tool', c.tool, 'settings', l.settings, 'action', c.action, 'target', c.target, 'from', c.from_value, 'to', c.to_value);
END $$;
CREATE FUNCTION wf._tc_held(p_change uuid, p_fence bigint) RETURNS wf.ws_tool_changes
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_tool_changes;
BEGIN
  SELECT * INTO c FROM wf.ws_tool_changes x WHERE x.id = p_change FOR UPDATE;
  IF c.id IS NULL OR c.state <> 'approved' OR p_fence IS NULL OR c.fence IS DISTINCT FROM p_fence OR c.lease_until <= clock_timestamp() THEN
    RAISE EXCEPTION 'that change is not open' USING ERRCODE = 'WF303';
  END IF;
  RETURN c;
END $$;
CREATE FUNCTION wf.wr_change_key(p_change uuid, p_fence bigint)
RETURNS TABLE (company text, key_version integer, nonce bytea, sealed bytea, wrapped bytea, master_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_tool_changes := wf._tc_held(p_change, p_fence);
BEGIN
  PERFORM wf._stop_guard(c.company);
  RETURN QUERY SELECT l.company, l.key_version, l.nonce, l.sealed, k.wrapped, k.master_version FROM wf.ws_links l JOIN wf.ws_file_keys k ON k.company = l.company AND k.version = l.key_version
    WHERE l.id = c.link_id AND l.company = c.company AND l.removed_at IS NULL AND l.may_change;
  IF NOT FOUND THEN RAISE EXCEPTION 'that change is not open' USING ERRCODE = 'WF303'; END IF;
END $$;
CREATE FUNCTION wf.wr_change_done(p_change uuid, p_fence bigint, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_tool_changes := wf._tc_held(p_change, p_fence);
BEGIN
  UPDATE wf.ws_tool_changes SET state = CASE WHEN p_reason IS NULL THEN 'done' ELSE 'failed' END, reason = p_reason, done_at = CASE WHEN p_reason IS NULL THEN clock_timestamp() END,
         fence = NULL, worker = NULL, lease_until = NULL WHERE id = c.id;
  -- What we have on file is no longer so: read it again.
  UPDATE wf.ws_links SET wanted_at = clock_timestamp(), attempts = 0 WHERE id = c.link_id AND removed_at IS NULL AND wanted_at IS NULL AND (p_reason IS NULL OR p_reason = 'moved');
  PERFORM wf._ws_audit('workspace_tool_change_made', c.company, jsonb_build_object('change', c.id, 'reason', p_reason));
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_tc_|ws_link_allow$|ws_result_changes$|ws_tool_change_list$|ws_change_decide$|ws_change_undo$|wr_can_change$|wr_prepare$|wr_change_)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wr_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_runner', f.sig);
    END IF;
  END LOOP;
END $$;
