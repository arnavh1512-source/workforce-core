-- 0073: every time a person reads, and every day or month the software counts, follows India
-- (Asia/Kolkata) (ADR-0091). Stored text and stored times are not touched. Each function is its earlier
-- definition with only the time zone or the wording changed; CREATE OR REPLACE keeps its grants.

-- The first instant of the month in India that holds p_at. A function of its own so a test can ask about any instant.
CREATE FUNCTION wf._month_of(p_at timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS
$$ SELECT date_trunc('month', p_at AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' $$;
REVOKE EXECUTE ON FUNCTION wf._month_of(timestamptz) FROM PUBLIC;

-- ---- The month of the AI limit: every other month sum calls _month_start, so they move together. ----
-- 0038's function.
CREATE OR REPLACE FUNCTION wf._month_start() RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS
$$ SELECT wf._month_of(clock_timestamp()) $$;

-- 0051's function.
CREATE OR REPLACE FUNCTION wf._am_warn(p_company text) RETURNS void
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
    INSERT INTO wf.ws_ai_warned (company, what, ref) VALUES (p_company, 'limit_' || l, (wf._month_start() AT TIME ZONE 'Asia/Kolkata')::date || ' ' || v_cap) ON CONFLICT DO NOTHING;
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

-- 0064's function.
CREATE OR REPLACE FUNCTION wf.ws_money(p_token_hash text, p_month date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_from timestamptz; v_to timestamptz; v_month date; v_depts text[]; e wf.ws_ai_settings; rate wf.ws_ai_settings;
  v_cap numeric; v_own wf.ws_ai_settings; v_used bigint;
BEGIN
  PERFORM wf._am_lost();
  v_month := date_trunc('month', COALESCE(p_month, (wf._month_start() AT TIME ZONE 'Asia/Kolkata')::date))::date;
  v_from := v_month::timestamp AT TIME ZONE 'Asia/Kolkata';
  v_to := (v_month + interval '1 month') AT TIME ZONE 'Asia/Kolkata';
  v_depts := ARRAY(SELECT d.slug FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug));
  rate := wf._am_entry(me.company, 'rate');
  e := wf._am_entry(me.company, 'credit_loaded', 'credit_left');
  v_own := wf._am_entry(me.company, 'limit');
  v_cap := wf._spend_cap(me.company);
  v_used := ceil(wf._month_spent(me.company) * 1000000);
  RETURN jsonb_build_object(
    'month', to_char(v_month, 'YYYY-MM'),
    'months', (SELECT COALESCE(jsonb_agg(m ORDER BY m DESC), '[]') FROM (
                 SELECT DISTINCT to_char(x.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS m FROM wf.ws_ai_spend x
                  WHERE x.company = me.company AND (me.is_admin OR x.department = ANY (v_depts)) AND (me.is_admin OR NOT wf._ar_job(x.job_id))
                 UNION SELECT to_char(wf._month_start() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')) a),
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
                             WHERE x.company = me.company AND x.job_id IS NOT NULL AND x.department = ANY (v_depts) AND x.at >= v_from AND x.at < v_to AND (me.is_admin OR NOT wf._ar_job(x.job_id))
                             GROUP BY x.department) g),
    'jobs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('job', g.job_id, 'at', g.at, 'department', g.department, 'departmentName', wf._ws_department_name(me.company, g.department),
                       'micro', g.micro, 'test', g.test, 'unknown', g.unknown, 'models', g.models) || wf._am_job(me, me.company, g.job_id) ORDER BY g.at DESC, g.job_id), '[]')
               FROM (SELECT x.job_id, x.department, max(x.at) AS at, sum(x.cost_micro) AS micro, bool_and(x.test) AS test, bool_or(x.unknown) AS unknown,
                            jsonb_agg(DISTINCT x.model) AS models
                       FROM wf.ws_ai_spend x WHERE x.company = me.company AND x.job_id IS NOT NULL AND x.department = ANY (v_depts) AND x.at >= v_from AND x.at < v_to AND (me.is_admin OR NOT wf._ar_job(x.job_id))
                      GROUP BY x.job_id, x.department ORDER BY max(x.at) DESC LIMIT 2000) g));
END $$;

-- 0058's function.
CREATE OR REPLACE FUNCTION wf.ws_worth(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_depts text[];
BEGIN
  v_depts := ARRAY(SELECT d.slug FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug));
  RETURN jsonb_build_object(
    'months', wf._wo_months(me.company, v_depts, me.is_admin),
    -- Where the numbers come from, newest first; and the ones an admin has to look at.
    'items', (SELECT COALESCE(jsonb_agg(x.j ORDER BY x.waits DESC, x.at DESC), '[]') FROM (
                SELECT wf._wo_json(w) || jsonb_build_object('title', r.title, 'department', r.department, 'departmentName', wf._ws_department_name(r.company, r.department), 'month', wf._wo_month(r.arrived_at)) AS j,
                       w.at, (w.money_paise IS NOT NULL AND w.confirmed_by IS NULL) AS waits
                  FROM wf.ws_worth w JOIN wf.ws_results r ON r.id = w.result_id
                 WHERE w.company = me.company AND w.ended_at IS NULL AND wf._wo_real(r) AND wf._rs_may(me, r.department, r.admins_only)
                 ORDER BY waits DESC, w.at DESC LIMIT 100) x),
    -- What it cost, by the same month: the company's own AI bill, and what it pays the maker of the app.
    'costs', CASE WHEN me.is_admin THEN jsonb_build_object(
       'ai', (SELECT COALESCE(jsonb_agg(jsonb_build_object('month', a.month, 'micro', a.micro) ORDER BY a.month DESC), '[]') FROM (
                SELECT to_char(s.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month, sum(s.cost_micro) AS micro FROM wf.ws_ai_spend s WHERE s.company = me.company GROUP BY 1) a),
       'monthlyPaise', (SELECT p.base_paise + p.per_department_paise * p.departments FROM wf.ws_plans p WHERE p.company = me.company)) END,
    'sharing', CASE WHEN me.is_admin THEN COALESCE((SELECT jsonb_build_object('totals', s.totals, 'mayName', s.may_name, 'quote', s.quote, 'by', wf._rs_person(s.company, s.set_by), 'at', s.set_at)
                 FROM wf.ws_worth_sharing s WHERE s.company = me.company), '{"totals": false, "mayName": false, "quote": null}') END);
END $$;


-- ---- The day: a day's questions, "later", and how long a price holds. ----
-- 0041's function.
CREATE OR REPLACE FUNCTION wf._ws_questions_release(p_company text, p_department text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_limit integer; v_used integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_questions'), hashtext(p_company || ' ' || p_department));
  v_limit := COALESCE((SELECT l.per_day FROM wf.ws_question_limits l WHERE l.company = p_company AND l.department = p_department), 10);
  SELECT count(*) INTO v_used FROM wf.ws_questions q WHERE q.company = p_company AND q.department = p_department
     AND q.released_at >= date_trunc('day', clock_timestamp(), 'Asia/Kolkata');
  UPDATE wf.ws_questions SET released_at = clock_timestamp() WHERE id IN (
    SELECT q.id FROM wf.ws_questions q WHERE q.company = p_company AND q.department = p_department AND q.state = 'open' AND q.released_at IS NULL
     ORDER BY q.usefulness DESC, q.created_at, q.id LIMIT greatest(v_limit - v_used, 0));
END $$;

-- 0041's function.
CREATE OR REPLACE FUNCTION wf.ws_question_later(p_token_hash text, p_question uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); q wf.ws_questions;
BEGIN
  q := wf._ws_question(me, p_question);
  UPDATE wf.ws_questions SET snoozed_until = date_trunc('day', clock_timestamp(), 'Asia/Kolkata') + interval '1 day' WHERE id = q.id;
END $$;

-- 0043's function.
CREATE OR REPLACE FUNCTION wf._wm_send(p_quote uuid, p_by text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_quotes; r wf.ws_agent_requests;
BEGIN
  UPDATE wf.ws_quotes SET state = 'sent', sent_at = clock_timestamp(), sent_by = p_by,
         valid_until = (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date + valid_days WHERE id = p_quote AND state = 'draft' RETURNING * INTO q;
  IF q.id IS NULL THEN RAISE EXCEPTION 'the quote is not open' USING ERRCODE = 'WF212'; END IF;
  SELECT * INTO r FROM wf.ws_agent_requests x WHERE x.id = q.request_id;
  PERFORM wf._wm_event('quoteSent', q.company, r.id, q.id);
  PERFORM wf._wm_tell(q.company, 'A quote for ' || wf._wm_name(r) || ' is ready. Open Our agents to read it.');
END $$;

-- 0043's function.
CREATE OR REPLACE FUNCTION wf._wm_stage(r wf.ws_agent_requests) RETURNS text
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
    RETURN CASE WHEN q.valid_until < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date THEN 'quote expired' ELSE 'quote ready' END;
  END IF;
  IF NOT wf._wm_paid(q.id) THEN RETURN 'waiting for payment'; END IF;
  IF EXISTS (SELECT 1 FROM wf.ws_agent_versions v WHERE v.agent_id = a.id AND v.approved_at IS NOT NULL) THEN RETURN 'ready to switch on'; END IF;
  RETURN CASE WHEN a.id IS NULL THEN 'being made' ELSE 'being checked' END;
END $$;

-- 0043's function.
CREATE OR REPLACE FUNCTION wf._ws_maker_quote_decide_inner(p_token_hash text, p_quote uuid, p_accept boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); q wf.ws_quotes; r wf.ws_agent_requests;
BEGIN
  PERFORM wf._ws_admin(me);
  q := wf._wm_quote_of_mine(me, p_quote);
  IF p_accept IS NULL OR q.state <> 'sent' OR (p_accept AND q.valid_until < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date) THEN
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


-- ---- Dates and times people read. ----
-- 0042's function.
CREATE OR REPLACE FUNCTION wf._ws_day(p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT to_char(p_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')
$$;

-- 0036's function.
CREATE OR REPLACE FUNCTION wf._ws_time(p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT to_char(p_at AT TIME ZONE 'Asia/Kolkata', 'FMDD Mon YYYY, HH24:MI "(India time)"')
$$;

-- 0045's function.
CREATE OR REPLACE FUNCTION wf._wh_context(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p IS NULL THEN RETURN '{}'; END IF;
  IF jsonb_typeof(p) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_each(p) e WHERE jsonb_typeof(e.value) <> 'string' OR NOT COALESCE(CASE e.key
       WHEN 'page' THEN (e.value #>> '{}') ~ '^/([a-z_-]{1,30}|:id|/){0,12}$' AND length(e.value #>> '{}') <= 100
       WHEN 'at' THEN (e.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} IST$'
       WHEN 'version' THEN (e.value #>> '{}') ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'
       WHEN 'ref' THEN (e.value #>> '{}') ~ '^[0-9a-f]{8}$'
     END, false)) THEN
    RAISE EXCEPTION 'those are not the page''s facts' USING ERRCODE = 'WF153';
  END IF;
  RETURN p;
END $$;

-- 0033's function.
CREATE OR REPLACE FUNCTION wf._diag_consent_problems(p_project text, p_step text, p_models jsonb) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE k wf.diag_consents%ROWTYPE; out text[] := '{}'; m text; d integer;
BEGIN
  SELECT * INTO k FROM wf.diag_consents WHERE project_id = p_project ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN ARRAY['no consent is recorded for this client']; END IF;
  IF k.action = 'withdrawn' THEN RETURN ARRAY[format('consent was withdrawn on %s', to_char(k.recorded_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'))]; END IF;
  IF NOT k.covers_storing THEN out := out || 'the consent in force does not cover storing records'::text; END IF;
  IF p_step = 'ai_reading' THEN
    IF NOT k.covers_ai THEN out := out || 'the consent in force does not cover an AI model reading the records'::text; END IF;
    IF COALESCE(jsonb_typeof(p_models), '') <> 'array' OR jsonb_array_length(p_models) = 0 THEN RETURN out || 'no model was named'::text; END IF;
    FOR m IN SELECT DISTINCT x FROM jsonb_array_elements_text(p_models) x ORDER BY x LOOP
      SELECT r.days INTO d FROM wf.diag_model_retention r WHERE r.model = m;
      IF NOT FOUND THEN out := out || format('%s: how long its provider keeps what it is sent is not recorded here', left(m, 100));
      ELSIF d > k.provider_retention_days THEN out := out || format('%s: its provider keeps what it is sent for %s days, and the consent allows %s', m, d, k.provider_retention_days);
      END IF;
    END LOOP;
  END IF;
  RETURN out;
END $$;


-- ---- How long a client's files are kept: calendar months in India. ----
-- 0033's function.
CREATE OR REPLACE FUNCTION wf._diag_older(p_at timestamptz, p_months integer, p_as_of timestamptz) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT (p_at AT TIME ZONE 'Asia/Kolkata') + make_interval(months => p_months) <= (p_as_of AT TIME ZONE 'Asia/Kolkata')
$$;
