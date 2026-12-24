-- 0056: connected tools (ADR-0069).
--   * A company's admin connects a tool (its shop, payments, HR system...) to the one department it belongs to.
--   * Its key is sealed with the company's own data key and has no function that gives it to the site: only the
--     program that reads tools (role wf_runner) opens it, and only for a reading of that same company that it holds.
--   * What is read becomes that department's files, so every rule for files holds for it.
--   * Nothing runs by itself: a tool is read when it is connected, when a person says so, or when somebody asks.
--   * Regular work may be daily, where a company admin sets it.

-- Where a tool may live. The site's list of tools (src/connectors) must say the same; a test compares them.
CREATE FUNCTION wf._lk_home(p_tool text, p_department text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(CASE p_tool
    WHEN 'shopify' THEN p_department = 'sales'
    WHEN 'razorpay' THEN p_department = 'finance'
    WHEN 'keka' THEN p_department = 'hr'
    WHEN 'meta_ads' THEN p_department = 'marketing'
    WHEN 'google_drive' THEN p_department <> 'outcome' END, false)
$$;

CREATE TABLE wf.ws_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL REFERENCES wf.ws_companies (project_id),
  department   text NOT NULL,
  tool         text NOT NULL,
  -- What is no secret: the shop's address, an account number.
  settings     jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 2000),
  key_version  integer,
  nonce        bytea CHECK (octet_length(nonce) = 12),
  sealed       bytea CHECK (octet_length(sealed) BETWEEN 17 AND 16400),
  set_by       uuid NOT NULL,
  set_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'working', 'not_working')),
  reason       text CHECK (reason IN ('refused', 'no_access', 'not_found', 'unreachable', 'changed', 'too_big', 'settings', 'no_space', 'crashed')),
  synced_at    timestamptz,
  -- Someone waits for fresh data since then.
  wanted_at    timestamptz DEFAULT clock_timestamp(),
  fence        bigint,
  worker       text,
  lease_until  timestamptz,
  attempts     integer NOT NULL DEFAULT 0,
  removed_at   timestamptz,
  UNIQUE (id, company),
  CHECK (wf._lk_home(tool, department)),
  -- A disconnected tool keeps no key.
  CHECK ((removed_at IS NULL) = (sealed IS NOT NULL) AND (sealed IS NULL) = (nonce IS NULL) AND (sealed IS NULL) = (key_version IS NULL)),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (company, key_version) REFERENCES wf.ws_file_keys (company, version),
  FOREIGN KEY (set_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE UNIQUE INDEX ws_links_one ON wf.ws_links (company, department, tool) WHERE removed_at IS NULL;
CREATE SEQUENCE wf.ws_link_fence_seq;

-- Which file holds what a tool gave, and a keyed fingerprint of it, so the same data is not stored twice.
CREATE TABLE wf.ws_link_files (
  link_id  uuid NOT NULL,
  company  text NOT NULL,
  name     text NOT NULL,
  file_id  uuid NOT NULL REFERENCES wf.ws_files (id),
  mac      text NOT NULL CHECK (length(mac) = 64),
  PRIMARY KEY (link_id, name),
  FOREIGN KEY (link_id, company) REFERENCES wf.ws_links (id, company)
);

-- ---- people ----
CREATE FUNCTION wf._lk_mine(me wf.ws_users, p_link uuid) RETURNS wf.ws_links
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.ws_links;
BEGIN
  SELECT * INTO l FROM wf.ws_links x WHERE x.id = p_link AND x.company = me.company AND x.removed_at IS NULL;
  IF l.id IS NULL OR NOT wf._ws_in_department(me, l.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN l;
END $$;

CREATE FUNCTION wf.ws_links(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', l.id, 'tool', l.tool, 'settings', l.settings, 'status', l.status, 'reason', l.reason,
            'syncedAt', l.synced_at, 'reading', l.wanted_at IS NOT NULL, 'setAt', l.set_at,
            'setBy', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = l.set_by AND u.company = l.company)) ORDER BY l.set_at, l.id), '[]')
            FROM wf.ws_links l WHERE l.company = me.company AND l.department = d.slug AND l.removed_at IS NULL);
END $$;

-- Before the form with the key is shown: only an admin who just confirmed gets it.
CREATE FUNCTION wf.ws_link_open(p_token_hash text, p_department text, p_tool text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF NOT wf._lk_home(p_tool, d.slug) THEN RAISE EXCEPTION 'that tool does not belong to that department' USING ERRCODE = 'WF300'; END IF;
  IF NOT wf._ws_fresh_has('company', p_token_hash, 'tool_key', '') THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = 'tool_key ';
  END IF;
END $$;

CREATE FUNCTION wf.ws_link_set(p_token_hash text, p_department text, p_tool text, p_settings jsonb, p_key_version integer, p_nonce bytea, p_sealed bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; l wf.ws_links; v_had boolean;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF NOT wf._lk_home(p_tool, d.slug) THEN RAISE EXCEPTION 'that tool does not belong to that department' USING ERRCODE = 'WF300'; END IF;
  PERFORM wf._ws_fresh_strict(p_token_hash, 'tool_key', '');
  SELECT * INTO l FROM wf.ws_links x WHERE x.company = me.company AND x.department = d.slug AND x.tool = p_tool AND x.removed_at IS NULL FOR UPDATE;
  v_had := l.id IS NOT NULL;
  IF v_had AND l.settings IS NOT DISTINCT FROM p_settings THEN
    -- The same account with a new key. A reading that is under way with the old key no longer counts.
    UPDATE wf.ws_links SET key_version = p_key_version, nonce = p_nonce, sealed = p_sealed, set_by = me.id, set_at = clock_timestamp(),
           status = 'new', reason = NULL, wanted_at = clock_timestamp(), fence = NULL, worker = NULL, lease_until = NULL, attempts = 0 WHERE id = l.id;
  ELSE
    -- Another account: a tool of its own, so that its data never lands in the first one's files.
    IF v_had THEN PERFORM wf._lk_end(l.id); END IF;
    INSERT INTO wf.ws_links (company, department, tool, settings, key_version, nonce, sealed, set_by)
    VALUES (me.company, d.slug, p_tool, p_settings, p_key_version, p_nonce, p_sealed, me.id) RETURNING * INTO l;
  END IF;
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, CASE WHEN v_had THEN 'tool_replaced' ELSE 'tool_connected' END, jsonb_build_object('tool', p_tool, 'department', d.slug));
  PERFORM wf._ws_audit('workspace_tool_set', me.company, jsonb_build_object('by', me.id, 'link', l.id, 'tool', p_tool));
  RETURN l.id;
END $$;

CREATE FUNCTION wf._lk_end(p_link uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  UPDATE wf.ws_links SET removed_at = clock_timestamp(), key_version = NULL, nonce = NULL, sealed = NULL, wanted_at = NULL, fence = NULL, worker = NULL, lease_until = NULL WHERE id = p_link
$$;
-- The key goes at once. The files stay: they are the department's, and it can put them in the bin.
CREATE FUNCTION wf.ws_link_remove(p_token_hash text, p_link uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.ws_links;
BEGIN
  PERFORM wf._ws_admin(me);
  l := wf._lk_mine(me, p_link);
  PERFORM wf._lk_end(l.id);
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'tool_disconnected', jsonb_build_object('tool', l.tool, 'department', l.department));
  PERFORM wf._ws_audit('workspace_tool_removed', me.company, jsonb_build_object('by', me.id, 'link', l.id, 'tool', l.tool));
  RETURN l.department;
END $$;
CREATE FUNCTION wf.ws_link_read(p_token_hash text, p_link uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.ws_links := wf._lk_mine(me, p_link);
BEGIN
  UPDATE wf.ws_links SET wanted_at = clock_timestamp(), attempts = 0 WHERE id = l.id AND wanted_at IS NULL;
  RETURN l.department;
END $$;

-- ---- somebody asked: the tools the answer may use are read first, if they were not in the last hour ----
CREATE FUNCTION wf._lk_wanted() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_scope text;
BEGIN
  IF NEW.ask_id IS NULL OR wf._tr_practice_ask(NEW.ask_id) THEN RETURN NULL; END IF;
  v_scope := wf._wr_scope(NEW.ask_id);
  UPDATE wf.ws_links l SET wanted_at = clock_timestamp(), attempts = 0
   WHERE l.company = NEW.company AND l.removed_at IS NULL AND l.status = 'working' AND l.wanted_at IS NULL
     AND l.synced_at < clock_timestamp() - interval '1 hour' AND v_scope IN ('*', l.department);
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_job_tools AFTER INSERT OR UPDATE OF kind ON wf.ws_jobs FOR EACH ROW WHEN (NEW.kind = 'role') EXECUTE FUNCTION wf._lk_wanted();
CREATE FUNCTION wf._lk_fetching(p_ask uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_asks a JOIN wf.ws_links l ON l.company = a.company
                  WHERE a.id = p_ask AND l.removed_at IS NULL AND l.wanted_at > clock_timestamp() - interval '3 minutes' AND wf._wr_scope(a.id) IN ('*', l.department))
$$;
CREATE OR REPLACE FUNCTION wf.wr_claim(p_worker text, p_lease_seconds numeric, p_real boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs; a wf.ws_asks; s wf.ws_runner_setups; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 120), 0.05), 900); v_old uuid;
BEGIN
  PERFORM wf._stop_lock();
  PERFORM pg_advisory_xact_lock(hashtext('wf.runner_claim'), 0);
  -- A job that lost its runner three times is not tried a fourth time.
  UPDATE wf.ws_asks x SET state = 'cancelled', lease_until = NULL FROM wf.ws_jobs g
   WHERE g.ask_id = x.id AND g.state = 'working' AND g.lease_until <= clock_timestamp() AND g.attempts >= 3 AND x.state IN ('asked', 'working');
  UPDATE wf.ws_jobs SET state = 'failed', reason = 'crashed', lease_until = NULL, finished_at = clock_timestamp()
   WHERE state = 'working' AND lease_until <= clock_timestamp() AND attempts >= 3;
  SELECT g.* INTO j FROM wf.ws_jobs g
   WHERE (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp()))
     AND NOT wf._stopped(g.company) AND NOT wf._wr_paused(g.company, g.kind)
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = g.company AND c.disabled_at IS NULL)
     AND (g.ask_id IS NULL OR EXISTS (SELECT 1 FROM wf.ws_asks x WHERE x.id = g.ask_id AND x.state IN ('asked', 'working')))
     -- Its department's tools are being read for it: a moment's patience, never more than three minutes.
     AND (g.state = 'working' OR NOT wf._lk_fetching(g.ask_id))
     AND (g.state = 'working' OR ((wf._tr_practice_ask(g.ask_id) OR wf._wr_missing(g.company, g.kind) IS NULL)
          AND NOT EXISTS (SELECT 1 FROM wf.ws_jobs o WHERE o.company = g.company AND o.state = 'working')))
   -- Fair: the company served longest ago first, then the oldest job.
   ORDER BY (SELECT max(o.started_at) FROM wf.ws_jobs o WHERE o.company = g.company) NULLS FIRST, g.created_at, g.id
   LIMIT 1 FOR UPDATE;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  v_old := j.objective;
  UPDATE wf.ws_jobs SET state = 'working', fence = nextval('wf.ws_job_fence_seq'), worker = left(p_worker, 200), attempts = attempts + 1,
         -- Work already made keeps the mark it was made with.
         stand_in = CASE WHEN EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id) THEN stand_in ELSE p_real IS NOT TRUE OR wf._tr_practice_ask(j.ask_id) END,
         started_at = clock_timestamp(), lease_until = clock_timestamp() + make_interval(secs => v_secs), objective = NULL
   WHERE id = j.id RETURNING * INTO j;
  IF j.ask_id IS NOT NULL THEN
    UPDATE wf.ws_asks SET state = 'working', lease_until = j.lease_until WHERE id = j.ask_id RETURNING * INTO a;
    s := wf._wr_setup(j.company, j.kind);
  END IF;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'department', a.department, 'advisor', COALESCE(a.advisor, false), 'about', wf._wr_about(a), 'scope', CASE WHEN j.kind = 'role' THEN wf._wr_scope(j.ask_id) END, 'standIn', j.stand_in,
    'question', a.question, 'practice', COALESCE(a.practice, false), 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;

-- ---- the program that reads tools ----
CREATE FUNCTION wf.wr_link_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.ws_links; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  -- A reading that lost its program three times is not tried a fourth time.
  UPDATE wf.ws_links SET wanted_at = NULL, status = 'not_working', reason = 'crashed', fence = NULL, lease_until = NULL, attempts = 0
   WHERE wanted_at IS NOT NULL AND attempts >= 3 AND lease_until <= clock_timestamp();
  SELECT x.* INTO l FROM wf.ws_links x
   WHERE x.wanted_at IS NOT NULL AND x.removed_at IS NULL AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp()) AND NOT wf._stopped(x.company)
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = x.company AND c.disabled_at IS NULL)
   ORDER BY x.wanted_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF l.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_links SET fence = nextval('wf.ws_link_fence_seq'), worker = left(p_worker, 200), attempts = attempts + 1, lease_until = clock_timestamp() + make_interval(secs => v_secs)
   WHERE id = l.id RETURNING * INTO l;
  RETURN jsonb_build_object('link', l.id, 'fence', l.fence, 'company', l.company, 'department', l.department, 'tool', l.tool, 'settings', l.settings);
END $$;
CREATE FUNCTION wf._lk_held(p_link uuid, p_fence bigint) RETURNS wf.ws_links
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.ws_links;
BEGIN
  SELECT * INTO l FROM wf.ws_links x WHERE x.id = p_link FOR UPDATE;
  IF l.id IS NULL OR l.removed_at IS NOT NULL OR p_fence IS NULL OR l.fence IS DISTINCT FROM p_fence OR l.lease_until <= clock_timestamp() THEN
    RAISE EXCEPTION 'that reading is not open' USING ERRCODE = 'WF301';
  END IF;
  RETURN l;
END $$;
CREATE FUNCTION wf.wr_link_key(p_link uuid, p_fence bigint)
RETURNS TABLE (company text, key_version integer, nonce bytea, sealed bytea, wrapped bytea, master_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.ws_links := wf._lk_held(p_link, p_fence);
BEGIN
  PERFORM wf._stop_guard(l.company);
  RETURN QUERY SELECT l.company, l.key_version, l.nonce, l.sealed, k.wrapped, k.master_version FROM wf.ws_file_keys k WHERE k.company = l.company AND k.version = l.key_version;
END $$;
-- One file of what was read. True: it was stored; false: nothing new, or a person put it in the bin.
CREATE FUNCTION wf.wr_link_file(p_link uuid, p_fence bigint, p_name text, p_kind text, p_blob uuid, p_nonce bytea, p_content bytea, p_mac text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.ws_links; f wf.ws_files; m wf.ws_link_files; u wf.ws_users; v_name text; v_company text;
BEGIN
  -- The company's lock comes first everywhere, so that nothing waits in a circle.
  SELECT x.company INTO v_company FROM wf.ws_links x WHERE x.id = p_link;
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = v_company FOR NO KEY UPDATE;
  l := wf._lk_held(p_link, p_fence);
  PERFORM wf._stop_guard(l.company);
  v_name := wf._ws_file_name(p_name);
  IF NOT wf._ws_file_ending_ok(v_name, p_kind) THEN RAISE EXCEPTION 'the name must end like its kind' USING ERRCODE = 'WF163'; END IF;
  SELECT * INTO m FROM wf.ws_link_files x WHERE x.link_id = l.id AND x.name = v_name;
  SELECT * INTO f FROM wf.ws_files x WHERE x.id = m.file_id AND x.company = l.company;
  IF f.id IS NOT NULL AND f.department = l.department AND (f.state <> 'active' OR m.mac = p_mac) THEN RETURN false; END IF;
  INSERT INTO wf.ws_blobs (id, company, key_version, nonce, content) VALUES (p_blob, l.company, l.key_version, p_nonce, p_content);
  IF f.id IS NOT NULL AND f.department = l.department THEN
    UPDATE wf.ws_files x SET blob_id = b.id, size = b.size, added_at = clock_timestamp() FROM wf.ws_blobs b WHERE x.id = f.id AND b.id = p_blob;
    UPDATE wf.ws_link_files SET mac = p_mac WHERE link_id = l.id AND name = v_name;
  ELSE
    -- New, or a person moved the old one to another department: that one stays as it is.
    SELECT * INTO u FROM wf.ws_users x WHERE x.id = l.set_by AND x.company = l.company;
    INSERT INTO wf.ws_link_files (link_id, company, name, file_id, mac) VALUES (l.id, l.company, v_name, wf._ws_file_new(u, l.department, v_name, p_kind, p_blob, 'added'), p_mac)
    ON CONFLICT (link_id, name) DO UPDATE SET file_id = EXCLUDED.file_id, mac = EXCLUDED.mac;
  END IF;
  RETURN true;
END $$;
-- p_reason NULL: all was read. p_names: everything the tool has; a file it no longer has goes to the bin, where a person can bring it back.
CREATE FUNCTION wf.wr_link_done(p_link uuid, p_fence bigint, p_reason text, p_names text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.ws_links; r record; u wf.ws_users; v_state jsonb; v_company text;
BEGIN
  SELECT x.company INTO v_company FROM wf.ws_links x WHERE x.id = p_link;
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = v_company FOR NO KEY UPDATE;
  l := wf._lk_held(p_link, p_fence);
  IF p_reason IS NULL AND p_names IS NOT NULL THEN
    SELECT * INTO u FROM wf.ws_users x WHERE x.id = l.set_by AND x.company = l.company;
    FOR r IN SELECT f.* FROM wf.ws_link_files m JOIN wf.ws_files f ON f.id = m.file_id WHERE m.link_id = l.id AND NOT m.name = ANY (p_names) AND f.state = 'active' AND f.department = l.department LOOP
      v_state := jsonb_build_object('name', r.name, 'department', r.department);
      UPDATE wf.ws_files SET state = 'removed' WHERE id = r.id;
      PERFORM wf._ws_file_log(u, r.id, 'removed', v_state || '{"state": "active"}', v_state || '{"state": "removed"}', NULL);
    END LOOP;
    DELETE FROM wf.ws_link_files m WHERE m.link_id = l.id AND NOT m.name = ANY (p_names);
  END IF;
  UPDATE wf.ws_links SET wanted_at = NULL, fence = NULL, worker = NULL, lease_until = NULL, attempts = 0, reason = p_reason,
         synced_at = CASE WHEN p_reason IS NULL THEN clock_timestamp() ELSE synced_at END,
         -- A tool that cannot be reached for a moment is not broken.
         status = CASE WHEN p_reason IS NULL THEN 'working' WHEN p_reason = 'unreachable' AND status = 'working' THEN 'working' ELSE 'not_working' END WHERE id = l.id;
END $$;

-- ---- regular work may be daily ----
ALTER TABLE wf.ws_schedules DROP CONSTRAINT ws_schedules_every_check, DROP CONSTRAINT ws_schedules_check;
ALTER TABLE wf.ws_schedules ADD CONSTRAINT ws_schedules_every_check CHECK (every IN ('day', 'week', 'month')),
  ADD CONSTRAINT ws_schedules_check CHECK (CASE every WHEN 'day' THEN day = 1 WHEN 'week' THEN day BETWEEN 1 AND 7 ELSE day BETWEEN 1 AND 28 END);
CREATE OR REPLACE FUNCTION wf.ws_schedule_set(p_token_hash text, p_department text, p_question text, p_every text, p_day integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_q text; v_id uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'ask a department' USING ERRCODE = 'WF258'; END IF;
  v_q := wf._ws_parcel_text(p_question, 2000);
  IF v_q IS NULL OR COALESCE(p_every IN ('day', 'week', 'month'), false) IS NOT TRUE
     OR COALESCE(p_day BETWEEN 1 AND CASE p_every WHEN 'day' THEN 1 WHEN 'week' THEN 7 ELSE 28 END, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'say what, how often and on which day' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_schedules s WHERE s.company = me.company AND s.department = d.slug AND s.ended_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'ten regular requests are set for that department already' USING ERRCODE = 'WF254';
  END IF;
  INSERT INTO wf.ws_schedules (company, department, question, every, day, made_by) VALUES (me.company, d.slug, v_q, p_every, p_day, me.id) RETURNING id INTO v_id;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._ws_audit('workspace_schedule_set', me.company, jsonb_build_object('by', me.id, 'schedule', v_id));
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION wf.wc_schedules(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_schedules; today date := (COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata')::date; v_period text; v_due date; n integer := 0; c integer;
BEGIN
  PERFORM wf._stop_lock();
  FOR s IN SELECT x.* FROM wf.ws_schedules x JOIN wf.ws_companies co ON co.project_id = x.company
           WHERE x.ended_at IS NULL AND co.disabled_at IS NULL AND NOT wf._stopped(x.company) ORDER BY x.id FOR UPDATE OF x SKIP LOCKED LOOP
    IF s.every = 'day' THEN
      -- In the morning, not at midnight.
      CONTINUE WHEN extract(hour FROM COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata') < 6;
      v_due := today; v_period := to_char(today, 'YYYY-MM-DD');
    ELSIF s.every = 'week' THEN
      v_due := date_trunc('week', today)::date + (s.day - 1); v_period := to_char(today, 'IYYY-"W"IW');
    ELSE
      v_due := date_trunc('month', today)::date + (s.day - 1); v_period := to_char(today, 'YYYY-MM');
    END IF;
    -- Not before its day, and not for a day that had passed when the schedule was made.
    CONTINUE WHEN today < v_due OR v_due < (s.created_at AT TIME ZONE 'Asia/Kolkata')::date;
    INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period)
    VALUES (s.company, s.department, s.made_by, s.question, s.id, v_period) ON CONFLICT (schedule_id, period) DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT;
    n := n + c;
  END LOOP;
  RETURN n;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^(_lk_|ws_link|wr_link_)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wr_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_runner', f.sig);
    END IF;
  END LOOP;
END $$;
