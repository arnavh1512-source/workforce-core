-- 0053: every department has an agent that knows its role (ADR-0065). A person says what they want,
-- in their own words, and the agent goes through the files for it. An admin's request may use every file of the
-- company, and its answer is for admins; anyone else's uses the files of the department asked. The four older jobs stay.
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_kind_check;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_kind_check CHECK (kind IN ('finance', 'sales', 'reports', 'front_desk', 'key_test', 'role'));

-- What answers share (ADR-0064): '*' from all of the company's files, for admins; otherwise from one department's.
CREATE TABLE wf.ws_briefings (
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  scope       text NOT NULL,
  body        jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object' AND pg_column_size(body) <= 131072),
  made_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company, scope)
);
-- Which files an ask may read, asked again when the job runs: rights may have changed since.
CREATE FUNCTION wf._wr_scope(p_ask uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN u.is_admin AND u.status = 'active' THEN '*' ELSE a.department END FROM wf.ws_asks a JOIN wf.ws_users u ON u.id = a.asked_by AND u.company = a.company WHERE a.id = p_ask
$$;
REVOKE ALL ON wf.ws_briefings FROM PUBLIC;

CREATE FUNCTION wf.ws_ask_role(p_token_hash text, p_department text, p_question text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_id uuid;
BEGIN
  v_id := wf._rs_ask(me, p_department, p_question, NULL);
  -- Same transaction: no runner can have seen the job another trigger made for the older kinds.
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (me.company, 'role', v_id) ON CONFLICT (ask_id) DO UPDATE SET kind = 'role';
  RETURN v_id;
END $$;

-- Regular work of a department without an older job is the role agent's.
CREATE FUNCTION wf.workspace_role_job_due() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (NEW.company, 'role', NEW.id) ON CONFLICT (ask_id) DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_role_job_due AFTER INSERT ON wf.ws_asks FOR EACH ROW
  WHEN (NEW.schedule_id IS NOT NULL AND NEW.about_result IS NULL AND NEW.department NOT IN ('finance', 'sales', 'reports', 'front_desk'))
  EXECUTE FUNCTION wf.workspace_role_job_due();

-- 0051's function: a role job needs the key and room under the limit, nothing else. Without files the agent says so.
CREATE OR REPLACE FUNCTION wf._wr_missing(p_company text, p_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_runner_setups;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = p_company) THEN RETURN 'no_key'; END IF;
  IF p_kind = 'key_test' THEN RETURN NULL; END IF;
  IF p_kind = 'role' THEN RETURN CASE WHEN wf._am_waits(p_company) THEN 'spend_cap' END; END IF;
  s := wf._wr_setup(p_company, p_kind);
  IF p_kind <> 'front_desk' AND COALESCE(cardinality(s.file_ids), 0) = 0 THEN RETURN 'no_files'; END IF;
  IF p_kind = 'finance' AND COALESCE(s.sector, '') = '' THEN RETURN 'no_info'; END IF;
  IF p_kind IN ('sales', 'front_desk') AND COALESCE(s.info, '') = '' THEN RETURN 'no_info'; END IF;
  IF wf._am_waits(p_company) THEN RETURN 'spend_cap'; END IF;
  RETURN NULL;
END $$;

-- 0052's function, which now also says the department.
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
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'department', a.department, 'scope', CASE WHEN j.kind = 'role' THEN wf._wr_scope(j.ask_id) END, 'standIn', j.stand_in,
    'question', a.question, 'practice', COALESCE(a.practice, false), 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;

-- 0048's function; a role job reads what who asked may see, the newest first, up to 100 files and 40 MB.
CREATE OR REPLACE FUNCTION wf.wr_files(p_job uuid, p_fence bigint)
RETURNS TABLE (company text, name text, kind text, blob_id uuid, key_version integer, nonce bytea, content bytea, wrapped bytea, master_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); s wf.ws_runner_setups;
BEGIN
  PERFORM wf._stop_guard(j.company);
  IF j.kind = 'role' THEN
    RETURN QUERY SELECT j.company, x.name, x.kind, x.id, x.key_version, x.nonce, x.content, x.wrapped, x.master_version FROM (
      SELECT f.name, f.kind, b.id, b.key_version, b.nonce, b.content, k.wrapped, k.master_version, f.added_at, f.id AS file_id,
             sum(octet_length(b.content)) OVER (ORDER BY f.added_at DESC, f.id) AS so_far, row_number() OVER (ORDER BY f.added_at DESC, f.id) AS n
        FROM wf.ws_files f JOIN wf.ws_blobs b ON b.id = f.blob_id AND b.company = f.company
        JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
       WHERE f.company = j.company AND f.state = 'active' AND wf._wr_scope(j.ask_id) IN ('*', f.department)) x
     WHERE x.n <= 100 AND x.so_far <= 40 * 1024 * 1024 ORDER BY x.added_at, x.file_id;
    RETURN;
  END IF;
  s := wf._wr_setup(j.company, j.kind);
  RETURN QUERY SELECT j.company, f.name, f.kind, b.id, b.key_version, b.nonce, b.content, k.wrapped, k.master_version
    FROM wf.ws_files f JOIN wf.ws_blobs b ON b.id = f.blob_id AND b.company = f.company
    JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
   WHERE f.id = ANY (s.file_ids) AND f.company = j.company AND f.department = j.kind AND f.state = 'active'
   ORDER BY f.added_at, f.id;
END $$;

-- 0051's function: what a role job spends counts for the department that asked.
CREATE OR REPLACE FUNCTION wf.usage_money() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE m text[]; j wf.ws_jobs; v_res text;
BEGIN
  IF NEW.project_id IS NULL OR NOT EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = NEW.project_id) THEN RETURN NEW; END IF;
  m := regexp_match(NEW.correlation_id, '^wsjob:([0-9a-f-]{36}):([rtu]):([0-9a-f-]{36}):');
  IF m IS NOT NULL THEN
    -- A job of this company only: another's id matches nothing.
    SELECT * INTO j FROM wf.ws_jobs x WHERE x.id::text = m[1] AND x.company = NEW.project_id;
    IF j.id IS NOT NULL THEN v_res := m[3]; END IF;
  END IF;
  IF v_res IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('wf.ai_call:' || v_res, 0));
    DELETE FROM wf.ws_ai_open o WHERE o.reservation::text = v_res;
    -- The same call settled twice: recorded once, here and against the limit.
    IF EXISTS (SELECT 1 FROM wf.ws_ai_spend x WHERE x.reservation = v_res) THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO wf.ws_ai_spend (company, job_id, department, agent, model, cost_micro, test, unknown, reservation, at)
  VALUES (NEW.project_id, j.id, CASE WHEN j.kind = 'role' THEN (SELECT a.department FROM wf.ws_asks a WHERE a.id = j.ask_id) ELSE j.kind END, NEW.agent, NEW.model, ceil(NEW.cost_usd * 1000000), COALESCE(m[2] = 't', false) AND j.id IS NOT NULL,
          COALESCE(m[2] = 'u', false) AND j.id IS NOT NULL, v_res, NEW.created_at);
  IF NEW.cost_usd > 0 THEN PERFORM wf._am_warn(NEW.project_id); END IF;
  RETURN NEW;
END $$;

-- 0047's function: an answer drawn from all of the company's files is for its admins.
CREATE OR REPLACE FUNCTION wf._rs_ask_work(e wf.ws_errands) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; w jsonb;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id::text || '/' || x.returns = e.ref AND x.company = e.company AND x.state = 'done';
  IF a.id IS NULL THEN RETURN NULL; END IF;
  w := a.work;
  RETURN jsonb_build_object('kind', CASE WHEN w->>'kind' IN ('report', 'list', 'text') THEN w->>'kind' ELSE 'report' END,
    'title', wf._rs_clip(w->>'title', 200), 'answer', wf._rs_clip(w->>'answer', 300), 'saving', wf._rs_clip(w->>'saving', 1000), 'nextStep', wf._rs_clip(w->>'nextStep', 500),
    'sources', (SELECT COALESCE(jsonb_agg(jsonb_build_object('label', wf._rs_clip(x->>'label', 200), 'detail', left(x->>'detail', 4000))), '[]')
                  FROM jsonb_array_elements(wf._rs_list(w->'sources')) x WHERE COALESCE(x->>'label', '') <> ''),
    'sections', (SELECT COALESCE(jsonb_agg(jsonb_build_object('heading', x->>'heading', 'text', x->>'text')), '[]')
                  FROM jsonb_array_elements(wf._rs_list(w->'sections')) x WHERE COALESCE(x->>'text', '') <> ''),
    'table', CASE WHEN jsonb_typeof(w->'table'->'columns') = 'array' AND jsonb_typeof(w->'table'->'rows') = 'array'
                   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(wf._rs_list(w->'table'->'rows')) x WHERE jsonb_typeof(x) <> 'array')
              THEN jsonb_build_object('columns', w->'table'->'columns', 'rows', w->'table'->'rows') END,
    'agent', wf._rs_clip(w->>'agent', 100), 'level', CASE WHEN w->>'level' IN ('entry', 'mid', 'senior') THEN w->>'level' ELSE 'entry' END,
    'madeAt', clock_timestamp(), 'restricted', EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.ask_id = a.id AND j.kind = 'role') AND COALESCE(w->>'scope', '*') = '*');
END $$;

CREATE FUNCTION wf.wr_briefing(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  RETURN (SELECT b.body FROM wf.ws_briefings b WHERE b.company = j.company AND b.scope = wf._wr_scope(j.ask_id));
END $$;
CREATE FUNCTION wf.wr_briefing_set(p_job uuid, p_fence bigint, p_body jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'role' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  INSERT INTO wf.ws_briefings (company, scope, body) VALUES (j.company, wf._wr_scope(j.ask_id), p_body)
  ON CONFLICT (company, scope) DO UPDATE SET body = EXCLUDED.body, made_at = clock_timestamp();
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname IN ('ws_ask_role', '_wr_scope', 'workspace_role_job_due', 'wr_briefing', 'wr_briefing_set') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname = 'ws_ask_role' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wr_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_runner', f.sig);
    END IF;
  END LOOP;
END $$;
