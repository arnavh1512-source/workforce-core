-- 0051: the AI money page (ADR-0059): what a company's AI calls cost, job by job, and
-- what is left of the month's limit and of the credit the company says it loaded.
--   * Every usage record of a company with a site gets one line in wf.ws_ai_spend, in
--     whole millionths of a dollar, at the price of that day. The runner writes the job
--     into the record's correlation id, so the line and the record are one transaction.
--     A second settlement of the same reservation is not recorded at all.
--   * A call whose usage is unknown (cut off, timed out, the runner died) is counted at
--     its worst case and marked.
--   * A company admin may set a monthly limit at or below what the owner allows, enter
--     the credit they loaded or looked up, and a rupee rate. Each can be undone.
--   * Admins are told at 50, 80 and 100 percent of the limit, and when the credit is low.
--     At the limit, jobs wait.
--   * New error codes:
--       WF285  that amount or date cannot be right
--       WF286  there is nothing to undo
--       WF287  that limit is above what the app's owner allows
-- Rollback: the matching down file. It drops the lines, the entries and the warnings;
-- usage records stay.

CREATE TABLE wf.ws_ai_spend (
  id          bigserial PRIMARY KEY,
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  job_id      uuid REFERENCES wf.ws_jobs (id), -- null: not matched to a job
  department  text,
  agent       text NOT NULL,
  model       text NOT NULL,
  cost_micro  bigint NOT NULL CHECK (cost_micro >= 0),
  test        boolean NOT NULL DEFAULT false,
  unknown     boolean NOT NULL DEFAULT false,
  reservation text UNIQUE,
  at          timestamptz NOT NULL
);
CREATE INDEX ws_ai_spend_company ON wf.ws_ai_spend (company, at);

-- A real call that was reserved and is not yet settled or given back.
CREATE TABLE wf.ws_ai_open (
  reservation uuid PRIMARY KEY,
  job_id      uuid NOT NULL REFERENCES wf.ws_jobs (id),
  fence       bigint NOT NULL,
  company     text NOT NULL,
  agent       text NOT NULL,
  model       text NOT NULL,
  worst_usd   numeric(14, 8) NOT NULL CHECK (worst_usd >= 0),
  expires_at  timestamptz NOT NULL
);

-- What a company admin entered. Never changed: a new row replaces, undo marks one removed.
CREATE TABLE wf.ws_ai_settings (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL,
  what       text NOT NULL CHECK (what IN ('credit_loaded', 'credit_left', 'rate', 'limit')),
  -- millionths of a dollar; for 'rate', paise for one dollar
  amount     bigint NOT NULL CHECK (amount >= 0),
  day        date,
  -- Only Claude today; a second provider keeps its own "left" (briefs/open-models.md).
  provider   text NOT NULL DEFAULT 'anthropic',
  set_by     uuid NOT NULL,
  set_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  FOREIGN KEY (set_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_ai_settings_company ON wf.ws_ai_settings (company, what, id);

CREATE TABLE wf.ws_ai_warned (
  company text NOT NULL,
  what    text NOT NULL,
  ref     text NOT NULL,
  at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company, what, ref)
);
-- A job was refused by the limit: no more jobs of this company while month and limit are the same.
CREATE TABLE wf.ws_ai_hold (
  company text NOT NULL,
  month   timestamptz NOT NULL,
  cap_usd numeric(12, 2) NOT NULL,
  PRIMARY KEY (company, month, cap_usd)
);

-- ---- the limit: what the owner allows, or the company's own lower one ----
CREATE FUNCTION wf._am_entry(p_company text, VARIADIC p_what text[]) RETURNS wf.ws_ai_settings
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT s FROM wf.ws_ai_settings s WHERE s.company = p_company AND s.what = ANY (p_what) AND s.removed_at IS NULL ORDER BY s.id DESC LIMIT 1
$$;
CREATE FUNCTION wf._am_ceiling(p_company text) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT c.monthly_cap_usd FROM wf.project_spend_caps c WHERE c.project_id = p_company), wf.default_spend_cap_usd())
$$;
-- 0038's function: now the lower of the two. LEAST passes over a missing one.
CREATE OR REPLACE FUNCTION wf._spend_cap(p_project text) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT LEAST(wf._am_ceiling(p_project), round((wf._am_entry(p_project, 'limit')).amount / 1000000.0, 2))
$$;

CREATE FUNCTION wf._am_held(p_company text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_ai_hold h WHERE h.company = p_company AND h.month = wf._month_start() AND h.cap_usd = wf._spend_cap(p_company))
$$;
CREATE FUNCTION wf._am_waits(p_company text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps'), 'enforce') = 'enforce'
     AND (wf._am_held(p_company) OR (wf._month_spent(p_company) > 0 AND wf._month_spent(p_company) >= wf._spend_cap(p_company)))
$$;
-- 0048's function, with the limit added last.
CREATE OR REPLACE FUNCTION wf._wr_missing(p_company text, p_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_runner_setups;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = p_company) THEN RETURN 'no_key'; END IF;
  IF p_kind = 'key_test' THEN RETURN NULL; END IF;
  s := wf._wr_setup(p_company, p_kind);
  IF p_kind <> 'front_desk' AND COALESCE(cardinality(s.file_ids), 0) = 0 THEN RETURN 'no_files'; END IF;
  IF p_kind = 'finance' AND COALESCE(s.sector, '') = '' THEN RETURN 'no_info'; END IF;
  IF p_kind IN ('sales', 'front_desk') AND COALESCE(s.info, '') = '' THEN RETURN 'no_info'; END IF;
  IF wf._am_waits(p_company) THEN RETURN 'spend_cap'; END IF;
  RETURN NULL;
END $$;

-- ---- warnings ----
CREATE FUNCTION wf._am_dollars(p_micro numeric) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT '$' || to_char(p_micro / 1000000.0, 'FM999999990.00') $$;
CREATE FUNCTION wf._am_tell(p_company text, p_kind text, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u record;
BEGIN
  FOR u IN SELECT x.id FROM wf.ws_users x WHERE x.company = p_company AND x.is_admin AND x.status = 'active' LOOP
    PERFORM wf._ws_notify(u.id, p_kind, p_body);
  END LOOP;
END $$;
-- What the credit entry says is left: what was measured since is taken from it. Test runs cost nothing.
CREATE FUNCTION wf._am_credit_used(e wf.ws_ai_settings) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(sum(x.cost_micro), 0)::bigint FROM wf.ws_ai_spend x WHERE x.company = (e).company AND NOT x.test
     AND x.at >= CASE WHEN (e).what = 'credit_loaded' THEN (e).day::timestamp AT TIME ZONE 'Asia/Kolkata' ELSE (e).set_at END
$$;
CREATE FUNCTION wf._am_warn(p_company text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_cap numeric := wf._spend_cap(p_company); v_used numeric := wf._month_spent(p_company); v_level integer; l integer; n integer; v_new boolean := false;
  e wf.ws_ai_settings; v_left bigint; v_week numeric; v_first timestamptz;
BEGIN
  v_level := CASE WHEN wf._am_held(p_company) OR (v_used > 0 AND v_used >= v_cap) THEN 100
                  WHEN v_used > 0 AND v_used >= 0.8 * v_cap THEN 80
                  WHEN v_used > 0 AND v_used >= 0.5 * v_cap THEN 50 ELSE 0 END;
  -- Levels passed at once are all marked; only the highest is said.
  FOREACH l IN ARRAY ARRAY[50, 80, 100] LOOP
    CONTINUE WHEN l > v_level;
    INSERT INTO wf.ws_ai_warned (company, what, ref) VALUES (p_company, 'limit_' || l, wf._month_start()::date || ' ' || v_cap) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF l = v_level THEN v_new := n > 0; END IF;
  END LOOP;
  IF v_new THEN
    PERFORM wf._am_tell(p_company, 'ai_limit', CASE v_level
      WHEN 100 THEN 'This month''s AI limit of ' || wf._am_dollars(v_cap * 1000000) || ' does not leave room for more: AI jobs wait. Open AI money to see why.'
      ELSE 'Your agents have used ' || v_level || '% of this month''s AI limit of ' || wf._am_dollars(v_cap * 1000000) || '.' END);
  END IF;
  e := wf._am_entry(p_company, 'credit_loaded', 'credit_left');
  IF e.id IS NULL THEN RETURN; END IF;
  SELECT min(x.at) INTO v_first FROM wf.ws_ai_spend x WHERE x.company = p_company AND NOT x.test AND x.cost_micro > 0;
  IF v_first IS NULL THEN RETURN; END IF;
  v_left := e.amount - wf._am_credit_used(e);
  -- An average week, from the last four weeks (or from the first call, but never less than a week).
  SELECT COALESCE(sum(x.cost_micro), 0) * 7 / greatest(7, least(28, extract(epoch FROM clock_timestamp() - v_first) / 86400)) INTO v_week
    FROM wf.ws_ai_spend x WHERE x.company = p_company AND NOT x.test AND x.at > clock_timestamp() - interval '28 days';
  IF v_left < greatest(v_week, 2000000) THEN
    INSERT INTO wf.ws_ai_warned (company, what, ref) VALUES (p_company, 'credit', e.id::text) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      PERFORM wf._am_tell(p_company, 'ai_credit', 'Your Anthropic credit is running out: about ' || wf._am_dollars(greatest(v_left, 0)) || ' is left by our measure. Check the Console and add credit.');
    END IF;
  END IF;
END $$;
-- 0050's function: money notices are for those who are admins now.
CREATE OR REPLACE FUNCTION wf._ws_notice_live(n wf.ws_notices) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE
    WHEN (n).security THEN true
    WHEN (n).kind IN ('ai_limit', 'ai_credit') AND NOT EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = (n).user_id AND u.is_admin) THEN false
    WHEN (n).kind = 'agents_stopped' THEN EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL
      AND (s.project_id IS NULL OR s.project_id = (n).company) AND s.stopped_at <= (n).created_at)
    WHEN (n).kind = 'files_new' THEN true -- its count is of the last 14 days only
    WHEN (n).created_at <= clock_timestamp() - interval '14 days' THEN false
    WHEN (n).kind = 'parcel_new' THEN EXISTS (SELECT 1 FROM wf.ws_parcels p WHERE p.company = (n).company AND p.status = 'new'
      AND (n).body = 'A parcel from ' || wf._ws_department_name(p.company, p.from_department) || ' is waiting in the ' || wf._ws_department_name(p.company, p.to_department) || ' Courier.')
    WHEN (n).body = 'A colleague proposed a new agent. Open Our agents to read it.' THEN
      EXISTS (SELECT 1 FROM wf.ws_agent_requests r WHERE r.company = (n).company AND r.state = 'proposed')
    ELSE true END
$$;

-- ---- one line for every usage record of a company with a site ----
-- The runner's correlation id is wsjob:<job>:<r real | t test | u unknown>:<reservation>:<the pipeline's own>.
CREATE FUNCTION wf.usage_money() RETURNS trigger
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
  VALUES (NEW.project_id, j.id, j.kind, NEW.agent, NEW.model, ceil(NEW.cost_usd * 1000000), COALESCE(m[2] = 't', false) AND j.id IS NOT NULL,
          COALESCE(m[2] = 'u', false) AND j.id IS NOT NULL, v_res, NEW.created_at);
  IF NEW.cost_usd > 0 THEN PERFORM wf._am_warn(NEW.project_id); END IF;
  RETURN NEW;
END $$;
-- Fires after usage_records_project (by name), which fills the company in.
CREATE TRIGGER ws_usage_money BEFORE INSERT ON wf.usage_records FOR EACH ROW EXECUTE FUNCTION wf.usage_money();

-- What was recorded before: matched only where the job's own objective says so.
INSERT INTO wf.ws_ai_spend (company, job_id, department, agent, model, cost_micro, at)
SELECT u.project_id, j.id, j.kind, u.agent, u.model, ceil(u.cost_usd * 1000000), u.created_at
  FROM wf.usage_records u JOIN wf.ws_companies c ON c.project_id = u.project_id
  LEFT JOIN wf.ws_jobs j ON j.objective = u.objective_id AND j.company = u.project_id
 WHERE u.cost_usd > 0;

-- ---- the runner ----
CREATE FUNCTION wf.wr_call_open(p_job uuid, p_fence bigint, p_reservation uuid, p_agent text, p_model text, p_worst numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); r wf.spend_reservations;
BEGIN
  SELECT * INTO r FROM wf.spend_reservations x WHERE x.id = p_reservation AND x.project_id = j.company;
  IF r.id IS NULL THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  INSERT INTO wf.ws_ai_open (reservation, job_id, fence, company, agent, model, worst_usd, expires_at)
  VALUES (p_reservation, j.id, j.fence, j.company, left(p_agent, 200), left(p_model, 200), p_worst, r.expires_at);
END $$;
CREATE FUNCTION wf.wr_call_close(p_reservation uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS
$$ DELETE FROM wf.ws_ai_open WHERE reservation = p_reservation $$;
-- Calls whose runner is gone (or whose time is up): counted at their worst, once.
CREATE FUNCTION wf._am_lost() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE o wf.ws_ai_open; n integer := 0;
BEGIN
  FOR o IN SELECT x.* FROM wf.ws_ai_open x WHERE x.expires_at <= clock_timestamp()
             OR NOT EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.id = x.job_id AND j.fence = x.fence AND j.state = 'working' AND j.lease_until > clock_timestamp())
           ORDER BY x.reservation FOR UPDATE SKIP LOCKED LOOP
    INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd, correlation_id)
    VALUES (o.company, o.agent, o.model, 0, 0, o.worst_usd, 'wsjob:' || o.job_id || ':u:' || o.reservation || ':lost');
    DELETE FROM wf.spend_reservations r WHERE r.id = o.reservation;
    DELETE FROM wf.ws_ai_open x WHERE x.reservation = o.reservation;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
CREATE FUNCTION wf.wr_calls_lost() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT wf._am_lost() $$;
-- The limit refused a job. If money has gone this month, the job waits (not a try) and so do
-- the next ones. If none has, the job alone is too big for the limit: waiting would not help.
CREATE FUNCTION wf.wr_cap_wait(p_job uuid, p_fence bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps'), 'enforce') <> 'enforce' OR wf._month_spent(j.company) <= 0 THEN RETURN false; END IF;
  INSERT INTO wf.ws_ai_hold (company, month, cap_usd) VALUES (j.company, wf._month_start(), wf._spend_cap(j.company)) ON CONFLICT DO NOTHING;
  PERFORM wf.wr_release(p_job, p_fence);
  PERFORM wf._am_warn(j.company);
  PERFORM wf._ws_audit('workspace_job_waits_for_limit', j.company, jsonb_build_object('job', j.id));
  RETURN true;
END $$;

-- ---- people ----
CREATE FUNCTION wf._am_job(me wf.ws_users, p_company text, p_job uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs; v_hidden boolean; v_results jsonb;
BEGIN
  SELECT * INTO j FROM wf.ws_jobs x WHERE x.id = p_job AND x.company = p_company;
  SELECT COALESCE(bool_or(r.admins_only) AND NOT (me).is_admin, false),
         COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'agent', r.agent, 'level', r.level) ORDER BY r.arrived_at, r.id)
                    FILTER (WHERE wf._rs_may(me, r.department, r.admins_only)), '[]')
    INTO v_hidden, v_results
    FROM wf.ws_job_made m JOIN wf.ws_errands e ON e.company = m.company AND e.maker = m.maker AND e.ref = m.ref
    JOIN wf.ws_results r ON r.errand_id = e.id AND r.removed_at IS NULL
   WHERE m.job_id = j.id;
  RETURN jsonb_build_object('state', j.state, 'hidden', v_hidden, 'results', CASE WHEN v_hidden THEN '[]'::jsonb ELSE v_results END,
    'question', CASE WHEN NOT v_hidden THEN (SELECT a.question FROM wf.ws_asks a WHERE a.id = j.ask_id AND a.company = p_company) END,
    'regular', EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.id = j.ask_id AND a.schedule_id IS NOT NULL));
END $$;

-- One month (UTC, as the limit counts). Staff get their departments' jobs; totals, the limit
-- and the credit are the admins'.
CREATE FUNCTION wf.ws_money(p_token_hash text, p_month date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_from timestamptz; v_to timestamptz; v_month date; v_depts text[]; e wf.ws_ai_settings; rate wf.ws_ai_settings;
  v_cap numeric; v_own wf.ws_ai_settings; v_used bigint;
BEGIN
  PERFORM wf._am_lost();
  v_month := date_trunc('month', COALESCE(p_month, (wf._month_start() AT TIME ZONE 'UTC')::date))::date;
  v_from := v_month::timestamp AT TIME ZONE 'UTC';
  v_to := (v_month + interval '1 month') AT TIME ZONE 'UTC';
  v_depts := ARRAY(SELECT d.slug FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug));
  rate := wf._am_entry(me.company, 'rate');
  e := wf._am_entry(me.company, 'credit_loaded', 'credit_left');
  v_own := wf._am_entry(me.company, 'limit');
  v_cap := wf._spend_cap(me.company);
  v_used := ceil(wf._month_spent(me.company) * 1000000);
  RETURN jsonb_build_object(
    'month', to_char(v_month, 'YYYY-MM'),
    'months', (SELECT COALESCE(jsonb_agg(m ORDER BY m DESC), '[]') FROM (
                 SELECT DISTINCT to_char(x.at AT TIME ZONE 'UTC', 'YYYY-MM') AS m FROM wf.ws_ai_spend x
                  WHERE x.company = me.company AND (me.is_admin OR x.department = ANY (v_depts))
                 UNION SELECT to_char(wf._month_start() AT TIME ZONE 'UTC', 'YYYY-MM')) a),
    'rate', CASE WHEN rate.id IS NOT NULL THEN jsonb_build_object('paise', rate.amount, 'day', rate.day) END,
    'total', CASE WHEN me.is_admin THEN (
       SELECT jsonb_build_object(
         'monthMicro', COALESCE(sum(x.cost_micro) FILTER (WHERE x.at >= v_from AND x.at < v_to), 0),
         'allMicro', COALESCE(sum(x.cost_micro), 0),
         'since', (SELECT min(c.at) FROM wf.ws_changes c WHERE c.company = me.company AND c.action = 'ai_key_added'),
         'testJobs', count(DISTINCT x.job_id) FILTER (WHERE x.test AND x.at >= v_from AND x.at < v_to),
         'unmatchedMicro', COALESCE(sum(x.cost_micro) FILTER (WHERE x.job_id IS NULL AND x.at >= v_from AND x.at < v_to), 0))
         FROM wf.ws_ai_spend x WHERE x.company = me.company) END,
    'limit', CASE WHEN me.is_admin THEN jsonb_build_object('capMicro', (v_cap * 1000000)::bigint, 'ceilingMicro', (wf._am_ceiling(me.company) * 1000000)::bigint,
         'ownMicro', v_own.amount, 'usedMicro', v_used, 'waiting', wf._am_waits(me.company),
         'enforced', COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'spend_caps'), 'enforce') = 'enforce') END,
    'credit', CASE WHEN me.is_admin AND e.id IS NOT NULL THEN jsonb_build_object('how', e.what, 'amountMicro', e.amount, 'day', e.day, 'at', e.set_at,
         'usedMicro', wf._am_credit_used(e), 'leftMicro', e.amount - wf._am_credit_used(e)) END,
    'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', g.department, 'name', wf._ws_department_name(me.company, g.department),
                             'micro', g.micro, 'jobs', g.jobs) ORDER BY g.micro DESC, g.department), '[]')
                      FROM (SELECT x.department, sum(x.cost_micro) AS micro, count(DISTINCT x.job_id) AS jobs FROM wf.ws_ai_spend x
                             WHERE x.company = me.company AND x.job_id IS NOT NULL AND x.department = ANY (v_depts) AND x.at >= v_from AND x.at < v_to
                             GROUP BY x.department) g),
    'jobs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('job', g.job_id, 'at', g.at, 'department', g.department, 'departmentName', wf._ws_department_name(me.company, g.department),
                       'micro', g.micro, 'test', g.test, 'unknown', g.unknown, 'models', g.models) || wf._am_job(me, me.company, g.job_id) ORDER BY g.at DESC, g.job_id), '[]')
               FROM (SELECT x.job_id, x.department, max(x.at) AS at, sum(x.cost_micro) AS micro, bool_and(x.test) AS test, bool_or(x.unknown) AS unknown,
                            jsonb_agg(DISTINCT x.model) AS models
                       FROM wf.ws_ai_spend x WHERE x.company = me.company AND x.job_id IS NOT NULL AND x.department = ANY (v_depts) AND x.at >= v_from AND x.at < v_to
                      GROUP BY x.job_id, x.department ORDER BY max(x.at) DESC LIMIT 2000) g));
END $$;

-- What the job behind a result cost. Only for someone who may open the result.
CREATE FUNCTION wf.ws_money_result(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results; v_job uuid;
BEGIN
  r := wf._rs_mine(me, p_result);
  SELECT m.job_id INTO v_job FROM wf.ws_errands e JOIN wf.ws_job_made m ON m.company = e.company AND m.maker = e.maker AND m.ref = e.ref
   WHERE e.id = r.errand_id AND e.company = me.company;
  IF v_job IS NULL THEN RETURN NULL; END IF;
  RETURN (SELECT CASE WHEN count(*) = 0 THEN NULL ELSE jsonb_build_object('micro', sum(x.cost_micro), 'test', bool_and(x.test), 'unknown', bool_or(x.unknown),
            'shared', greatest(1, (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = v_job))) END
            FROM wf.ws_ai_spend x WHERE x.job_id = v_job AND x.company = me.company);
END $$;

-- What a job of this department has cost this company: the average of the last 20 real, finished
-- ones, only when there are at least 5.
CREATE FUNCTION wf.ws_money_estimate(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  RETURN (SELECT jsonb_build_object('jobs', count(*), 'averageMicro', CASE WHEN count(*) >= 5 THEN round(avg(g.micro))::bigint END)
            FROM (SELECT sum(x.cost_micro) AS micro FROM wf.ws_ai_spend x JOIN wf.ws_jobs j ON j.id = x.job_id
                   WHERE x.company = me.company AND x.department = d.slug AND j.state = 'done'
                   GROUP BY j.id, j.finished_at HAVING NOT bool_or(x.test) AND sum(x.cost_micro) > 0
                   ORDER BY j.finished_at DESC LIMIT 20) g);
END $$;

CREATE FUNCTION wf.ws_money_set(p_token_hash text, p_what text, p_amount bigint, p_day date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_today date := (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date; v_day date;
BEGIN
  PERFORM wf._ws_admin(me);
  IF COALESCE(p_what, '') NOT IN ('credit_loaded', 'credit_left', 'rate', 'limit') OR p_amount IS NULL OR p_amount < 0 OR p_amount > 1000000000000
     OR (p_what = 'rate' AND p_amount NOT BETWEEN 1000 AND 100000)
     OR (p_what IN ('credit_loaded', 'rate') AND (p_day IS NULL OR p_day > v_today OR p_day < v_today - 800)) THEN
    RAISE EXCEPTION 'that amount or date cannot be right' USING ERRCODE = 'WF285';
  END IF;
  IF p_what = 'limit' AND p_amount > wf._am_ceiling(me.company) * 1000000 THEN
    RAISE EXCEPTION 'above what the owner allows' USING ERRCODE = 'WF287';
  END IF;
  v_day := CASE WHEN p_what IN ('credit_loaded', 'rate') THEN p_day END;
  INSERT INTO wf.ws_ai_settings (company, what, amount, day, set_by) VALUES (me.company, p_what, p_amount, v_day, me.id);
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, 'ai_money_' || split_part(p_what, '_', 1));
  PERFORM wf._ws_audit('workspace_ai_money_set', me.company, jsonb_build_object('by', me.id, 'what', p_what, 'amount', p_amount, 'day', v_day));
  IF p_what = 'limit' THEN DELETE FROM wf.ws_ai_hold WHERE company = me.company; END IF;
  PERFORM wf._am_warn(me.company);
END $$;
-- Back to the entry before the latest one.
CREATE FUNCTION wf.ws_money_undo(p_token_hash text, p_what text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); e wf.ws_ai_settings;
BEGIN
  PERFORM wf._ws_admin(me);
  e := wf._am_entry(me.company, VARIADIC CASE p_what WHEN 'credit' THEN ARRAY['credit_loaded', 'credit_left'] WHEN 'rate' THEN ARRAY['rate'] WHEN 'limit' THEN ARRAY['limit'] ELSE '{}'::text[] END);
  IF e.id IS NULL THEN RAISE EXCEPTION 'there is nothing to undo' USING ERRCODE = 'WF286'; END IF;
  UPDATE wf.ws_ai_settings SET removed_at = clock_timestamp() WHERE id = e.id;
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, 'ai_money_undone');
  PERFORM wf._ws_audit('workspace_ai_money_undone', me.company, jsonb_build_object('by', me.id, 'entry', e.id));
  IF p_what = 'limit' THEN DELETE FROM wf.ws_ai_hold WHERE company = me.company; END IF;
  PERFORM wf._am_warn(me.company);
END $$;

-- ---- the owner: the limit, how much of it is used, nothing else ----
CREATE FUNCTION wf.ws_owner_ai_money() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_object_agg(c.project_id, jsonb_build_object('capMicro', (wf._spend_cap(c.project_id) * 1000000)::bigint,
           'percent', CASE WHEN wf._spend_cap(c.project_id) > 0 THEN floor(100 * wf._month_spent(c.project_id) / wf._spend_cap(c.project_id)) ELSE 100 END)), '{}')
    FROM wf.ws_companies c
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_am_|wr_call|wr_cap_wait$|usage_money$|ws_money|ws_owner_ai_money$)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname = 'ws_owner_ai_money' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname ~ '^ws_money' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wr_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_runner', f.sig);
    END IF;
  END LOOP;
END $$;
