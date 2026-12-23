-- 0048: each company's own AI key, and one runner for the four departments' agents (ADR-0057).
--   * The key arrives already sealed (AES-256-GCM, the company's data key, a purpose of
--     its own, bound to the company). No member function returns it. Only the runner
--     (role wf_runner) reads it, and only for a job of that same company that it holds.
--   * An "Ask for work" (and so regular work) in Finance, Sales, Reports or Front desk
--     makes a job. One working job per company; the company served longest ago goes first.
--   * A job holds no content. Finished work goes to Outcome the way it did already; the
--     job is linked to it in the same transaction, so a restart never makes it twice.
--   * New error codes:
--       WF270  there is no AI key
--       WF271  there is nothing to undo
--       WF272  this job is not yours any more
--       WF273  that department has no agent
--       WF274  that is not an AI key
-- Rollback: the matching down file. It drops the keys, the setups and the jobs.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wf_runner') THEN
    BEGIN
      CREATE ROLE wf_runner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;
END $$;
GRANT USAGE ON SCHEMA wf TO wf_runner;

CREATE TABLE wf.ws_ai_keys (
  company      text PRIMARY KEY REFERENCES wf.ws_companies (project_id),
  key_version  integer NOT NULL,
  nonce        bytea NOT NULL CHECK (octet_length(nonce) = 12),
  sealed       bytea NOT NULL CHECK (octet_length(sealed) BETWEEN 36 AND 516),
  last4        text NOT NULL CHECK (length(last4) = 4),
  set_by       uuid NOT NULL,
  set_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  status       text NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'working', 'not_working')),
  tested_at    timestamptz,
  FOREIGN KEY (company, key_version) REFERENCES wf.ws_file_keys (company, version),
  FOREIGN KEY (set_by, company) REFERENCES wf.ws_users (id, company)
);

-- What each department's agent works from. A change is a new version, so it can be undone.
CREATE TABLE wf.ws_runner_setups (
  company     text NOT NULL,
  department  text NOT NULL CHECK (department IN ('finance', 'sales', 'reports', 'front_desk')),
  version     integer NOT NULL,
  file_ids    uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(file_ids) <= 20),
  info        text NOT NULL DEFAULT '' CHECK (length(info) <= 8000),
  sector      text NOT NULL DEFAULT '' CHECK (sector IN ('', 'clinic', 'cafe', 'hotel', 'retail')),
  set_by      uuid NOT NULL,
  set_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company, department, version),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (set_by, company) REFERENCES wf.ws_users (id, company)
);

CREATE SEQUENCE wf.ws_job_fence_seq;
CREATE TABLE wf.ws_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL REFERENCES wf.ws_companies (project_id),
  kind         text NOT NULL CHECK (kind IN ('finance', 'sales', 'reports', 'front_desk', 'key_test')),
  ask_id       uuid UNIQUE,  -- no foreign key: the ask is checked when the job is claimed
  state        text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'working', 'done', 'failed')),
  reason       text CHECK (reason ~ '^[a-z_]{1,40}$'),
  stand_in     boolean NOT NULL DEFAULT true,
  fence        bigint,
  worker       text CHECK (length(worker) <= 200),
  lease_until  timestamptz,
  attempts     integer NOT NULL DEFAULT 0,
  objective    uuid,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at   timestamptz,
  finished_at  timestamptz,
  CHECK ((state = 'working') = (lease_until IS NOT NULL)),
  CHECK ((kind = 'key_test') = (ask_id IS NULL))
);
CREATE UNIQUE INDEX ws_jobs_one_per_company ON wf.ws_jobs (company) WHERE state = 'working';
CREATE INDEX ws_jobs_open ON wf.ws_jobs (created_at) WHERE state IN ('waiting', 'working');
CREATE INDEX ws_jobs_company ON wf.ws_jobs (company, started_at);

CREATE TABLE wf.ws_job_made (
  company  text NOT NULL,
  maker    text NOT NULL,
  ref      text NOT NULL,
  job_id   uuid NOT NULL REFERENCES wf.ws_jobs (id),
  PRIMARY KEY (company, maker, ref)
);
CREATE INDEX ws_job_made_job ON wf.ws_job_made (job_id);

-- ---- asking makes a job ----
CREATE FUNCTION wf.workspace_job_asked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (NEW.company, NEW.department, NEW.id) ON CONFLICT (ask_id) DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_job_asked AFTER INSERT ON wf.ws_asks FOR EACH ROW
  -- A question about a result is not a new job: it would run the whole job again, at its full cost.
  WHEN (NEW.department IN ('finance', 'sales', 'reports', 'front_desk') AND NEW.about_result IS NULL) EXECUTE FUNCTION wf.workspace_job_asked();
INSERT INTO wf.ws_jobs (company, kind, ask_id, created_at)
SELECT a.company, a.department, a.id, a.created_at FROM wf.ws_asks a WHERE a.state = 'asked' AND a.about_result IS NULL AND a.department IN ('finance', 'sales', 'reports', 'front_desk');

-- Finished work of a company's working job belongs to that job, in the same transaction.
CREATE FUNCTION wf.workspace_job_made() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_ref text := CASE TG_ARGV[0] WHEN 'shop_reports' THEN to_jsonb(NEW)->>'key' || '#' || (to_jsonb(NEW)->>'version') ELSE to_jsonb(NEW)->>'id' END;
BEGIN
  INSERT INTO wf.ws_job_made (company, maker, ref, job_id)
  SELECT j.company, TG_ARGV[0], v_ref, j.id FROM wf.ws_jobs j WHERE j.company = NEW.project_id AND j.kind = TG_ARGV[1] AND j.state = 'working'
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_job_made AFTER INSERT ON wf.diag_reports FOR EACH ROW EXECUTE FUNCTION wf.workspace_job_made('diagnosis', 'finance');
CREATE TRIGGER workspace_job_made AFTER INSERT ON wf.sales_drafts FOR EACH ROW EXECUTE FUNCTION wf.workspace_job_made('sales', 'sales');
CREATE TRIGGER workspace_job_made AFTER INSERT ON wf.project_documents FOR EACH ROW WHEN (NEW.kind = 'report') EXECUTE FUNCTION wf.workspace_job_made('shop_reports', 'reports');

-- ---- helpers ----
CREATE FUNCTION wf._wr_setup(p_company text, p_department text) RETURNS wf.ws_runner_setups
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT s FROM wf.ws_runner_setups s WHERE s.company = p_company AND s.department = p_department ORDER BY s.version DESC LIMIT 1
$$;
-- What a job of this kind still waits for, or nothing.
CREATE FUNCTION wf._wr_missing(p_company text, p_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_runner_setups;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = p_company) THEN RETURN 'no_key'; END IF;
  IF p_kind = 'key_test' THEN RETURN NULL; END IF;
  s := wf._wr_setup(p_company, p_kind);
  IF p_kind <> 'front_desk' AND COALESCE(cardinality(s.file_ids), 0) = 0 THEN RETURN 'no_files'; END IF;
  IF p_kind = 'finance' AND COALESCE(s.sector, '') = '' THEN RETURN 'no_info'; END IF;
  IF p_kind IN ('sales', 'front_desk') AND COALESCE(s.info, '') = '' THEN RETURN 'no_info'; END IF;
  RETURN NULL;
END $$;
-- Late-payment and refund pauses concern made agents only (decision 22). Those do not run
-- here yet: this is where their pause is asked when they do.
CREATE FUNCTION wf._wr_paused(p_company text, p_kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT false $$;

-- ---- people: the key ----
CREATE FUNCTION wf.ws_ai_key(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN COALESCE((SELECT jsonb_build_object('set', true, 'last4', k.last4, 'setAt', k.set_at, 'status', k.status, 'testedAt', k.tested_at,
      'testing', EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.company = me.company AND j.kind = 'key_test' AND j.state IN ('waiting', 'working')))
    FROM wf.ws_ai_keys k WHERE k.company = me.company), '{"set": false}'::jsonb);
END $$;
-- Asks for the fresh check before the key form is shown, so a key is never sent back to a page.
CREATE FUNCTION wf.ws_ai_key_open(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF NOT wf._ws_fresh_has('company', p_token_hash, 'ai_key', '') THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = 'ai_key ';
  END IF;
END $$;
CREATE FUNCTION wf.ws_ai_key_set(p_token_hash text, p_key_version integer, p_nonce bytea, p_sealed bytea, p_last4 text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_had boolean;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_fresh_strict(p_token_hash, 'ai_key', '');
  v_had := EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = me.company);
  INSERT INTO wf.ws_ai_keys (company, key_version, nonce, sealed, last4, set_by) VALUES (me.company, p_key_version, p_nonce, p_sealed, p_last4, me.id)
  ON CONFLICT (company) DO UPDATE SET key_version = EXCLUDED.key_version, nonce = EXCLUDED.nonce, sealed = EXCLUDED.sealed, last4 = EXCLUDED.last4,
    set_by = EXCLUDED.set_by, set_at = clock_timestamp(), status = 'untested', tested_at = NULL;
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, CASE WHEN v_had THEN 'ai_key_replaced' ELSE 'ai_key_added' END);
  PERFORM wf._ws_audit('workspace_ai_key_set', me.company, jsonb_build_object('by', me.id));
END $$;
CREATE FUNCTION wf.ws_ai_key_remove(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_fresh_strict(p_token_hash, 'ai_key', '');
  DELETE FROM wf.ws_ai_keys WHERE company = me.company;
  IF NOT FOUND THEN RAISE EXCEPTION 'there is no AI key' USING ERRCODE = 'WF270'; END IF;
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, 'ai_key_removed');
  PERFORM wf._ws_audit('workspace_ai_key_removed', me.company, jsonb_build_object('by', me.id));
END $$;
CREATE FUNCTION wf.ws_ai_key_test(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = me.company) THEN RAISE EXCEPTION 'there is no AI key' USING ERRCODE = 'WF270'; END IF;
  INSERT INTO wf.ws_jobs (company, kind) SELECT me.company, 'key_test'
   WHERE NOT EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.company = me.company AND j.kind = 'key_test' AND j.state IN ('waiting', 'working'));
END $$;

-- The site and the runner refuse the real provider unless the monthly cap really stops.
CREATE FUNCTION wf.ws_spend_cap_enforced() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps'), 'enforce') = 'enforce'
$$;

-- ---- people: what the agent works from ----
CREATE FUNCTION wf.ws_runner_setup(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments; s wf.ws_runner_setups;
BEGIN
  d := wf._ws_require_department(me, p_department);
  IF d.slug NOT IN ('finance', 'sales', 'reports', 'front_desk') THEN RAISE EXCEPTION 'that department has no agent' USING ERRCODE = 'WF273'; END IF;
  s := wf._wr_setup(me.company, d.slug);
  RETURN jsonb_build_object('info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'version', COALESCE(s.version, 0),
    'files', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'chosen', f.id = ANY (COALESCE(s.file_ids, '{}'))) ORDER BY f.added_at DESC, f.id), '[]')
                FROM (SELECT * FROM wf.ws_files x WHERE x.company = me.company AND x.department = d.slug AND x.state = 'active' ORDER BY x.added_at DESC, x.id LIMIT 200) f),
    'missing', wf._wr_missing(me.company, d.slug));
END $$;
CREATE FUNCTION wf._wr_setup_add(me wf.ws_users, p_department text, p_files uuid[], p_info text, p_sector text, p_action text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_runner_setups (company, department, version, file_ids, info, sector, set_by)
  SELECT me.company, p_department, COALESCE(max(s.version), 0) + 1, p_files, p_info, p_sector, me.id
    FROM wf.ws_runner_setups s WHERE s.company = me.company AND s.department = p_department;
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, p_action, jsonb_build_object('department', p_department, 'files', cardinality(p_files)));
  PERFORM wf._ws_audit('workspace_' || p_action, me.company, jsonb_build_object('by', me.id, 'department', p_department));
END $$;
CREATE FUNCTION wf.ws_runner_setup_set(p_token_hash text, p_department text, p_files uuid[], p_info text, p_sector text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_files uuid[];
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  IF d.slug NOT IN ('finance', 'sales', 'reports', 'front_desk') THEN RAISE EXCEPTION 'that department has no agent' USING ERRCODE = 'WF273'; END IF;
  v_files := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_files, '{}')) x WHERE x IS NOT NULL);
  -- Only this company's files, in this department: another's is "not found".
  IF EXISTS (SELECT 1 FROM unnest(v_files) x WHERE NOT EXISTS (SELECT 1 FROM wf.ws_files f
              WHERE f.id = x AND f.company = me.company AND f.department = d.slug AND f.state = 'active')) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF cardinality(v_files) > 20 OR length(COALESCE(p_info, '')) > 8000 OR COALESCE(p_sector, '') NOT IN ('', 'clinic', 'cafe', 'hotel', 'retail') THEN
    RAISE EXCEPTION 'too many files or too much text' USING ERRCODE = 'WF153';
  END IF;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._wr_setup_add(me, d.slug, v_files, btrim(COALESCE(p_info, '')), COALESCE(p_sector, ''), 'agent_setup');
END $$;
CREATE FUNCTION wf.ws_runner_setup_undo(p_token_hash text, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; s wf.ws_runner_setups; p wf.ws_runner_setups;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._ws_require_department(me, p_department);
  s := wf._wr_setup(me.company, d.slug);
  IF s.version IS NULL THEN RAISE EXCEPTION 'there is nothing to undo' USING ERRCODE = 'WF271'; END IF;
  SELECT * INTO p FROM wf.ws_runner_setups x WHERE x.company = me.company AND x.department = d.slug AND x.version = s.version - 1;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._wr_setup_add(me, d.slug, COALESCE(p.file_ids, '{}'), COALESCE(p.info, ''), COALESCE(p.sector, ''), 'agent_setup_undone');
END $$;

-- ---- the owner: set or not, working or not. Nothing else. ----
CREATE FUNCTION wf.ws_owner_ai_keys() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_object_agg(k.company, k.status), '{}') FROM wf.ws_ai_keys k
$$;

-- ---- the runner ----
CREATE FUNCTION wf.wr_claim(p_worker text, p_lease_seconds numeric, p_real boolean) RETURNS jsonb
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
     AND (g.state = 'working' OR (wf._wr_missing(g.company, g.kind) IS NULL
          AND NOT EXISTS (SELECT 1 FROM wf.ws_jobs o WHERE o.company = g.company AND o.state = 'working')))
   -- Fair: the company served longest ago first, then the oldest job.
   ORDER BY (SELECT max(o.started_at) FROM wf.ws_jobs o WHERE o.company = g.company) NULLS FIRST, g.created_at, g.id
   LIMIT 1 FOR UPDATE;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  v_old := j.objective;
  UPDATE wf.ws_jobs SET state = 'working', fence = nextval('wf.ws_job_fence_seq'), worker = left(p_worker, 200), attempts = attempts + 1,
         -- Work already made keeps the mark it was made with.
         stand_in = CASE WHEN EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id) THEN stand_in ELSE p_real IS NOT TRUE END,
         started_at = clock_timestamp(), lease_until = clock_timestamp() + make_interval(secs => v_secs), objective = NULL
   WHERE id = j.id RETURNING * INTO j;
  IF j.ask_id IS NOT NULL THEN
    UPDATE wf.ws_asks SET state = 'working', lease_until = j.lease_until WHERE id = j.ask_id RETURNING * INTO a;
    s := wf._wr_setup(j.company, j.kind);
  END IF;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'standIn', j.stand_in,
    'question', a.question, 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;
-- The job, held by this claim and still within its lease.
CREATE FUNCTION wf._wr_job(p_job uuid, p_fence bigint) RETURNS wf.ws_jobs
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs;
BEGIN
  SELECT * INTO j FROM wf.ws_jobs x WHERE x.id = p_job FOR UPDATE;
  IF j.id IS NULL OR j.state <> 'working' OR j.fence IS DISTINCT FROM p_fence THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  RETURN j;
END $$;
CREATE FUNCTION wf.wr_renew(p_job uuid, p_fence bigint, p_lease_seconds numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); v_until timestamptz := clock_timestamp() + make_interval(secs => least(greatest(COALESCE(p_lease_seconds, 120), 0.05), 900));
BEGIN
  UPDATE wf.ws_jobs SET lease_until = v_until WHERE id = j.id;
  UPDATE wf.ws_asks SET lease_until = v_until WHERE id = j.ask_id AND state = 'working';
END $$;
CREATE FUNCTION wf.wr_objective(p_job uuid, p_fence bigint, p_objective uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  UPDATE wf.ws_jobs SET objective = p_objective WHERE id = j.id;
END $$;
-- The chosen files of this job's company and department, sealed, with that company's wrapped data key.
CREATE FUNCTION wf.wr_files(p_job uuid, p_fence bigint)
RETURNS TABLE (company text, name text, kind text, blob_id uuid, key_version integer, nonce bytea, content bytea, wrapped bytea, master_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); s wf.ws_runner_setups;
BEGIN
  PERFORM wf._stop_guard(j.company);
  s := wf._wr_setup(j.company, j.kind);
  RETURN QUERY SELECT j.company, f.name, f.kind, b.id, b.key_version, b.nonce, b.content, k.wrapped, k.master_version
    FROM wf.ws_files f JOIN wf.ws_blobs b ON b.id = f.blob_id AND b.company = f.company
    JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
   WHERE f.id = ANY (s.file_ids) AND f.company = j.company AND f.department = j.kind AND f.state = 'active'
   ORDER BY f.added_at, f.id;
END $$;
-- The AI key of this job's company, still sealed.
CREATE FUNCTION wf.wr_ai_key(p_job uuid, p_fence bigint)
RETURNS TABLE (company text, key_version integer, nonce bytea, sealed bytea, wrapped bytea, master_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  PERFORM wf._stop_guard(j.company);
  RETURN QUERY SELECT j.company, a.key_version, a.nonce, a.sealed, k.wrapped, k.master_version
    FROM wf.ws_ai_keys a JOIN wf.ws_file_keys k ON k.company = a.company AND k.version = a.key_version WHERE a.company = j.company;
END $$;
-- Back into the queue, not counted as a try: agents were stopped, or the key or setup is gone.
CREATE FUNCTION wf.wr_release(p_job uuid, p_fence bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  UPDATE wf.ws_jobs SET state = 'waiting', lease_until = NULL, attempts = attempts - 1 WHERE id = j.id;
  UPDATE wf.ws_asks SET state = 'asked', lease_until = NULL WHERE id = j.ask_id AND state = 'working';
END $$;
CREATE FUNCTION wf.wr_fail(p_job uuid, p_fence bigint, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  UPDATE wf.ws_jobs SET state = 'failed', reason = p_reason, lease_until = NULL, finished_at = clock_timestamp() WHERE id = j.id;
  UPDATE wf.ws_asks SET state = 'cancelled', lease_until = NULL WHERE id = j.ask_id AND state = 'working';
  PERFORM wf._ws_audit('workspace_job_failed', j.company, jsonb_build_object('job', j.id, 'reason', p_reason));
END $$;
-- p_work: an answer to carry (as an asked-for result). Null: the maker's own row is carried already.
CREATE FUNCTION wf.wr_finish(p_job uuid, p_fence bigint, p_work jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs; a wf.ws_asks; v_reason text;
BEGIN
  j := wf._wr_job(p_job, p_fence);
  PERFORM wf._stop_guard(j.company);
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = j.ask_id FOR UPDATE;
  IF p_work IS NOT NULL THEN
    IF COALESCE(jsonb_typeof(p_work), '') <> 'object' OR pg_column_size(p_work) > 262144 THEN RAISE EXCEPTION 'the finished work is not well formed' USING ERRCODE = 'WF256'; END IF;
    INSERT INTO wf.ws_job_made (company, maker, ref, job_id) VALUES (j.company, 'ask', a.id::text || '/' || a.returns, j.id);
    PERFORM wf._rs_hand(j.company, 'ask', a.id::text || '/' || a.returns, a.department);
  ELSIF NOT EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id) THEN
    v_reason := 'nothing_new';
  END IF;
  UPDATE wf.ws_asks SET state = 'done', work = p_work, lease_until = NULL WHERE id = j.ask_id;
  UPDATE wf.ws_jobs SET state = 'done', reason = v_reason, lease_until = NULL, finished_at = clock_timestamp() WHERE id = j.id;
  PERFORM wf._ws_audit('workspace_job_done', j.company, jsonb_build_object('job', j.id));
END $$;
CREATE FUNCTION wf.wr_key_tested(p_job uuid, p_fence bigint, p_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'key_test' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  UPDATE wf.ws_ai_keys SET status = p_status, tested_at = clock_timestamp() WHERE company = j.company;
  UPDATE wf.ws_jobs SET state = 'done', lease_until = NULL, finished_at = clock_timestamp() WHERE id = j.id;
END $$;

-- ---- Sales leads: the company's admin keeps the do-not-contact list on the company site ----
CREATE FUNCTION wf.ws_sales_leads(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_note_admin_view(me, 'sales');
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.business_name, 'city', l.city,
            'doNotContact', l.status = 'do_not_contact' OR wf._sales_blocked(l)) ORDER BY l.created_at DESC, l.id), '[]')
            FROM (SELECT * FROM wf.sales_leads x WHERE x.project_id = me.company ORDER BY x.created_at DESC, x.id LIMIT 500) l);
END $$;
CREATE FUNCTION wf._wr_lead(p_company text, p_lead uuid) RETURNS wf.sales_leads
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.sales_leads;
BEGIN
  SELECT * INTO l FROM wf.sales_leads x WHERE x.id = p_lead AND x.project_id = p_company;
  IF l.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN l;
END $$;
-- By its name and city, and by its phone and email where it has them. Never taken off again.
CREATE FUNCTION wf.ws_sales_lead_dnc(p_token_hash text, p_lead uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.sales_leads; v_why text; k record;
BEGIN
  PERFORM wf._ws_admin(me);
  l := wf._wr_lead(me.company, p_lead);
  v_why := wf._ws_parcel_text(p_reason, 300);
  IF v_why IS NULL THEN RAISE EXCEPTION 'say why' USING ERRCODE = 'WF153'; END IF;
  FOR k IN SELECT * FROM (VALUES ('business', wf._sales_business_key(l.dedupe_key)), ('phone', l.phone_hash), ('email', l.email_hash)) v(kind, value) WHERE v.value IS NOT NULL LOOP
    PERFORM wf.sales_dnc_add(me.company, k.kind, k.value, v_why, me.email);
  END LOOP;
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, 'lead_do_not_contact');
  PERFORM wf._ws_audit('workspace_lead_do_not_contact', me.company, jsonb_build_object('by', me.id, 'lead', l.id));
END $$;
-- The same deletion the console had (ADR-0040): the lead, its drafts and their copies in Outcome.
CREATE FUNCTION wf.ws_sales_lead_remove(p_token_hash text, p_lead uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.sales_leads;
BEGIN
  PERFORM wf._ws_admin(me);
  l := wf._wr_lead(me.company, p_lead);
  PERFORM wf.sales_lead_erase(me.company, l.id, wf.sales_lead_erase_preview(me.company, l.id)->>'fingerprint', me.email, COALESCE(wf._ws_parcel_text(p_reason, 300), ''));
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, 'lead_removed');
  PERFORM wf._ws_audit('workspace_lead_removed', me.company, jsonb_build_object('by', me.id));
END $$;
CREATE FUNCTION wf.wr_sales_erased(p_job uuid, p_fence bigint, p_dedupe_key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  RETURN EXISTS (SELECT 1 FROM wf.sales_do_not_contact d WHERE d.project_id = j.company AND d.kind = 'business' AND d.value_norm = wf._sales_business_key(p_dedupe_key));
END $$;

-- ---- what people see: the asked line now says where the job is, and results say if no real AI made them ----
CREATE FUNCTION wf._wr_stand_in(p_errand uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_errands e JOIN wf.ws_job_made m ON m.company = e.company AND m.maker = e.maker AND m.ref = e.ref
                   JOIN wf.ws_jobs j ON j.id = m.job_id WHERE e.id = p_errand AND j.stand_in)
$$;
CREATE OR REPLACE FUNCTION wf._rs_row(r wf.ws_results) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (r).id, 'department', (r).department, 'departmentName', wf._ws_department_name((r).company, (r).department),
    'kind', (r).kind, 'title', (r).title, 'answer', COALESCE((r).edited->>'answer', (r).answer), 'agent', (r).agent, 'level', (r).level,
    'madeAt', (r).made_at, 'arrivedAt', (r).arrived_at, 'status', (r).status, 'adminsOnly', (r).admins_only, 'changed', (r).edited IS NOT NULL,
    'standIn', wf._wr_stand_in((r).errand_id))
$$;
CREATE OR REPLACE FUNCTION wf._rs_line(a wf.ws_asks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (a).id, 'department', (a).department, 'departmentName', wf._ws_department_name((a).company, (a).department),
    'question', (a).question, 'by', wf._rs_person((a).company, (a).asked_by), 'at', (a).created_at, 'regular', (a).schedule_id IS NOT NULL,
    'state', CASE WHEN j.state = 'failed' THEN 'failed' WHEN j.reason = 'nothing_new' THEN 'nothing_new'
                  WHEN (a).state <> 'done' THEN (a).state
                  WHEN e.state = 'delivered' THEN 'arrived' WHEN e.state = 'returned' THEN 'sent_back' WHEN e.state = 'withdrawn' THEN 'cancelled' ELSE 'being_carried' END,
    'why', CASE WHEN j.state = 'failed' THEN j.reason
                WHEN j.id IS NULL AND (a).about_result IS NOT NULL AND (a).state = 'asked' THEN 'no_answerer'
                WHEN j.state = 'waiting' AND (a).state = 'asked' THEN CASE WHEN wf._stopped((a).company) THEN 'stopped' ELSE COALESCE(wf._wr_missing((a).company, j.kind), 'queued') END END,
    'result', (SELECT r.id FROM wf.ws_results r WHERE r.errand_id = e.id AND r.removed_at IS NULL))
    FROM (SELECT 1) one
    LEFT JOIN wf.ws_jobs j ON j.ask_id = (a).id
    LEFT JOIN LATERAL (
      SELECT x.* FROM wf.ws_errands x WHERE x.company = (a).company AND (
             (x.maker = 'ask' AND x.ref = (a).id::text || '/' || (a).returns)
          OR (x.maker <> 'ask' AND EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id AND m.company = x.company AND m.maker = x.maker AND m.ref = x.ref)))
       ORDER BY (x.state = 'delivered') DESC, x.created_at DESC LIMIT 1) e ON true
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_wr_|wr_|workspace_job_|ws_ai_key|ws_runner_|ws_sales_|ws_spend_cap_enforced$|ws_owner_ai_keys$)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname = 'ws_owner_ai_keys' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname = 'ws_spend_cap_enforced' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member, wf_runner', f.sig);
    ELSIF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wr_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_runner', f.sig);
    END IF;
  END LOOP;
END $$;
