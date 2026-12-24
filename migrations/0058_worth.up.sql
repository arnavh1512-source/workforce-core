-- 0058: what the agents' work was worth (ADR-0071).
--   * Only what a person says about one finished result: the time it would have taken them, and money saved or earned.
--     Nothing is estimated by us or by an agent.
--   * Money counts when a company admin says it or confirms it, and always with how they know.
--   * The maker of the app sees nothing until a company admin shares the totals. Using the company's name or words
--     in sales is a yes of its own. Both can be taken back, and are then gone from the owner's page at once.
--   * Once a month, and only after real work arrived, the admins are asked. No AI, no cost.
CREATE TABLE wf.ws_worth (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company       text NOT NULL,
  result_id     uuid NOT NULL REFERENCES wf.ws_results (id),
  who           uuid NOT NULL,
  minutes       integer NOT NULL CHECK (minutes IN (0, 15, 30, 60, 120, 240, 480, 960, 2400)),
  money_paise   bigint CHECK (money_paise BETWEEN 1 AND 100000000000),
  money_kind    text CHECK (money_kind IN ('saved', 'earned')),
  how           text CHECK (length(how) BETWEEN 3 AND 300),
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_by  uuid,
  confirmed_at  timestamptz,
  -- Said again, taken back, or an admin did not agree.
  ended_at      timestamptz,
  CHECK ((money_paise IS NULL) = (money_kind IS NULL) AND (money_paise IS NULL) = (how IS NULL)),
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL) AND (confirmed_by IS NULL OR money_paise IS NOT NULL)),
  FOREIGN KEY (who, company) REFERENCES wf.ws_users (id, company),
  FOREIGN KEY (confirmed_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE UNIQUE INDEX ws_worth_one ON wf.ws_worth (result_id) WHERE ended_at IS NULL;
CREATE INDEX ws_worth_company ON wf.ws_worth (company, at);

CREATE TABLE wf.ws_worth_sharing (
  company   text PRIMARY KEY REFERENCES wf.ws_companies (project_id) ON DELETE CASCADE,
  totals    boolean NOT NULL,
  may_name  boolean NOT NULL,
  quote     text CHECK (length(quote) BETWEEN 3 AND 300),
  set_by    uuid NOT NULL,
  set_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- A name or a quote without the numbers would be praise without proof.
  CHECK (totals OR (NOT may_name AND quote IS NULL)),
  FOREIGN KEY (set_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE TABLE wf.ws_worth_asked (
  company  text NOT NULL REFERENCES wf.ws_companies (project_id) ON DELETE CASCADE,
  month    text NOT NULL,
  PRIMARY KEY (company, month)
);

CREATE FUNCTION wf._wo_month(p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT to_char(p_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') $$;
-- Real finished work: no practice, nothing made without real AI, nothing deleted, nothing a person called not right.
CREATE FUNCTION wf._wo_real(r wf.ws_results) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT (r).removed_at IS NULL AND NOT wf._wr_stand_in((r).errand_id) AND NOT wf._tr_practice((r).errand_id) AND (r).status <> 'not_right' $$;
CREATE FUNCTION wf._wo_json(w wf.ws_worth) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN (w).id IS NULL THEN NULL ELSE jsonb_build_object('id', (w).id, 'result', (w).result_id, 'minutes', (w).minutes, 'moneyPaise', (w).money_paise, 'moneyKind', (w).money_kind,
    'how', (w).how, 'by', wf._rs_person((w).company, (w).who), 'at', (w).at, 'confirmed', (w).confirmed_by IS NOT NULL) END
$$;

-- ---- one result ----
CREATE FUNCTION wf.ws_worth_of(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results := wf._rs_mine(me, p_result);
BEGIN
  RETURN jsonb_build_object('ask', wf._wo_real(r), 'said', (SELECT wf._wo_json(w) || jsonb_build_object('mine', me.is_admin OR w.who = me.id) FROM wf.ws_worth w WHERE w.result_id = r.id AND w.ended_at IS NULL));
END $$;
CREATE FUNCTION wf.ws_worth_set(p_token_hash text, p_result uuid, p_minutes integer, p_money_paise bigint, p_money_kind text, p_how text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results := wf._rs_mine(me, p_result); v_how text := NULLIF(btrim(COALESCE(p_how, '')), ''); v_id uuid;
BEGIN
  IF NOT wf._wo_real(r) THEN RAISE EXCEPTION 'nothing is asked about this result' USING ERRCODE = 'WF252'; END IF;
  IF p_money_paise IS NULL THEN v_how := NULL; END IF;
  IF COALESCE(p_minutes IN (0, 15, 30, 60, 120, 240, 480, 960, 2400), false) IS NOT TRUE OR (p_money_paise IS NULL) <> (p_money_kind IS NULL)
     OR (p_money_paise IS NOT NULL AND (p_money_paise NOT BETWEEN 1 AND 100000000000 OR p_money_kind NOT IN ('saved', 'earned') OR COALESCE(length(v_how), 0) NOT BETWEEN 3 AND 300)) THEN
    RAISE EXCEPTION 'say how long it would have taken, and for money how you know' USING ERRCODE = 'WF153';
  END IF;
  -- What somebody else said stays, unless an admin says otherwise.
  IF NOT me.is_admin AND EXISTS (SELECT 1 FROM wf.ws_worth w WHERE w.result_id = r.id AND w.ended_at IS NULL AND w.who <> me.id) THEN
    RAISE EXCEPTION 'somebody else said it already' USING ERRCODE = 'WF158';
  END IF;
  UPDATE wf.ws_worth SET ended_at = clock_timestamp() WHERE result_id = r.id AND ended_at IS NULL;
  INSERT INTO wf.ws_worth (company, result_id, who, minutes, money_paise, money_kind, how, confirmed_by, confirmed_at)
  VALUES (me.company, r.id, me.id, p_minutes, p_money_paise, p_money_kind, v_how, CASE WHEN me.is_admin AND p_money_paise IS NOT NULL THEN me.id END, CASE WHEN me.is_admin AND p_money_paise IS NOT NULL THEN clock_timestamp() END)
  RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_worth_said', me.company, jsonb_build_object('by', me.id, 'result', r.id));
  RETURN v_id;
END $$;
-- Whoever said it, or an admin.
CREATE FUNCTION wf.ws_worth_remove(p_token_hash text, p_result uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_results := wf._rs_mine(me, p_result);
BEGIN
  UPDATE wf.ws_worth SET ended_at = clock_timestamp() WHERE result_id = r.id AND ended_at IS NULL AND (who = me.id OR me.is_admin);
  IF NOT FOUND THEN RAISE EXCEPTION 'nothing to take back' USING ERRCODE = 'WF158'; END IF;
END $$;
-- Money somebody else named: an admin confirms it, or does not agree and it is taken out. The time stays.
CREATE FUNCTION wf.ws_worth_confirm(p_token_hash text, p_worth uuid, p_yes boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); w wf.ws_worth;
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_yes IS NULL THEN RAISE EXCEPTION 'yes or no' USING ERRCODE = 'WF153'; END IF;
  SELECT * INTO w FROM wf.ws_worth x WHERE x.id = p_worth AND x.company = me.company FOR UPDATE;
  IF w.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF w.ended_at IS NOT NULL OR w.money_paise IS NULL OR w.confirmed_by IS NOT NULL THEN RAISE EXCEPTION 'there is nothing to confirm' USING ERRCODE = 'WF158'; END IF;
  IF p_yes THEN UPDATE wf.ws_worth SET confirmed_by = me.id, confirmed_at = clock_timestamp() WHERE id = w.id;
  ELSE
    UPDATE wf.ws_worth SET ended_at = clock_timestamp() WHERE id = w.id;
    INSERT INTO wf.ws_worth (company, result_id, who, minutes) VALUES (w.company, w.result_id, w.who, w.minutes);
  END IF;
  PERFORM wf._ws_audit('workspace_worth_confirmed', me.company, jsonb_build_object('by', me.id, 'worth', w.id, 'yes', p_yes));
END $$;

-- ---- the sums: by month of the result's arrival. Only confirmed money. ----
CREATE FUNCTION wf._wo_months(p_company text, p_departments text[], p_admins_too boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.month DESC), '[]') FROM (
    SELECT wf._wo_month(r.arrived_at) AS month, count(*) AS answers, count(w.id) AS said, COALESCE(sum(w.minutes), 0) AS minutes,
           COALESCE(sum(w.money_paise) FILTER (WHERE w.money_kind = 'saved' AND w.confirmed_by IS NOT NULL), 0) AS "savedPaise",
           COALESCE(sum(w.money_paise) FILTER (WHERE w.money_kind = 'earned' AND w.confirmed_by IS NOT NULL), 0) AS "earnedPaise"
      FROM wf.ws_results r LEFT JOIN wf.ws_worth w ON w.result_id = r.id AND w.ended_at IS NULL
     WHERE r.company = p_company AND wf._wo_real(r) AND (p_departments IS NULL OR r.department = ANY (p_departments)) AND (p_admins_too OR NOT r.admins_only)
     GROUP BY 1) m
$$;
CREATE FUNCTION wf.ws_worth(p_token_hash text) RETURNS jsonb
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
                SELECT to_char(s.at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, sum(s.cost_micro) AS micro FROM wf.ws_ai_spend s WHERE s.company = me.company GROUP BY 1) a),
       'monthlyPaise', (SELECT p.base_paise + p.per_department_paise * p.departments FROM wf.ws_plans p WHERE p.company = me.company)) END,
    'sharing', CASE WHEN me.is_admin THEN COALESCE((SELECT jsonb_build_object('totals', s.totals, 'mayName', s.may_name, 'quote', s.quote, 'by', wf._rs_person(s.company, s.set_by), 'at', s.set_at)
                 FROM wf.ws_worth_sharing s WHERE s.company = me.company), '{"totals": false, "mayName": false, "quote": null}') END);
END $$;

CREATE FUNCTION wf.ws_worth_share(p_token_hash text, p_totals boolean, p_may_name boolean, p_quote text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_quote text := NULLIF(wf._ws_feedback_text(p_quote), '');
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_totals IS NULL OR p_may_name IS NULL OR (v_quote IS NOT NULL AND length(v_quote) NOT BETWEEN 3 AND 300) THEN RAISE EXCEPTION 'choose what to share' USING ERRCODE = 'WF153'; END IF;
  -- Without the numbers nothing is shared.
  INSERT INTO wf.ws_worth_sharing (company, totals, may_name, quote, set_by) VALUES (me.company, p_totals, p_totals AND p_may_name, CASE WHEN p_totals THEN v_quote END, me.id)
  ON CONFLICT (company) DO UPDATE SET totals = EXCLUDED.totals, may_name = EXCLUDED.may_name, quote = EXCLUDED.quote, set_by = EXCLUDED.set_by, set_at = clock_timestamp();
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'worth_shared', jsonb_build_object('totals', p_totals, 'name', p_totals AND p_may_name, 'quote', p_totals AND v_quote IS NOT NULL));
  PERFORM wf._ws_audit('workspace_worth_shared', me.company, jsonb_build_object('by', me.id, 'totals', p_totals, 'name', p_totals AND p_may_name));
END $$;

-- ---- the maker of the app: only what is shared now. Totals, never a result, a department or a person. ----
CREATE FUNCTION wf.ws_owner_worth() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object(
    'companies', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.project_id, 'name', c.name, 'mayName', s.may_name, 'quote', s.quote, 'sharedAt', s.set_at,
        'since', (SELECT to_char(min(r.arrived_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') FROM wf.ws_results r WHERE r.company = c.project_id AND wf._wo_real(r)),
        'months', wf._wo_months(c.project_id, NULL, true)) ORDER BY c.name, c.project_id), '[]')
      FROM wf.ws_worth_sharing s JOIN wf.ws_companies c ON c.project_id = s.company WHERE s.totals AND c.disabled_at IS NULL AND NOT c.own_test),
    -- How many do not share, so that nobody takes the ones above for all.
    'notShared', (SELECT count(*) FROM wf.ws_companies c WHERE c.disabled_at IS NULL AND NOT c.own_test AND NOT EXISTS (SELECT 1 FROM wf.ws_worth_sharing s WHERE s.company = c.project_id AND s.totals)))
$$;

-- ---- once a month the admins are asked, if there was real work ----
CREATE FUNCTION wf.wc_worth_ask(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_now timestamp := COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata'; v_month text := to_char(v_now - interval '1 month', 'YYYY-MM'); c record; n integer := 0;
BEGIN
  IF extract(day FROM v_now) > 7 OR extract(hour FROM v_now) < 9 THEN RETURN 0; END IF;
  FOR c IN SELECT r.company, count(*) AS answers FROM wf.ws_results r JOIN wf.ws_companies k ON k.project_id = r.company AND k.disabled_at IS NULL
            WHERE wf._wo_real(r) AND wf._wo_month(r.arrived_at) = v_month AND NOT wf._stopped(r.company)
              AND NOT EXISTS (SELECT 1 FROM wf.ws_worth_asked a WHERE a.company = r.company AND a.month = v_month)
            GROUP BY r.company HAVING count(*) >= 3 LOOP
    INSERT INTO wf.ws_worth_asked (company, month) VALUES (c.company, v_month) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO wf.ws_notices (company, user_id, kind, body)
    SELECT c.company, u.id, 'worth_ask', 'Last month ' || c.answers || ' answers arrived. What were they worth to your company?' FROM wf.ws_users u WHERE u.company = c.company AND u.is_admin AND u.status = 'active';
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ---- a result that is deleted for good takes the words about it along ----
CREATE FUNCTION wf._wo_wiped() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_jobs uuid[];
BEGIN
  UPDATE wf.ws_worth SET money_paise = NULL, money_kind = NULL, how = NULL, confirmed_by = NULL, confirmed_at = NULL, ended_at = COALESCE(ended_at, clock_timestamp()) WHERE result_id = NEW.id;
  -- Changes prepared with it (0057): one nobody decided goes; of one that was, what was changed stays, so that it can be undone, but not why.
  v_jobs := ARRAY(SELECT j.id FROM wf.ws_errands e JOIN wf.ws_asks o ON e.maker = 'ask' AND o.company = e.company AND e.ref = o.id::text || '/' || o.returns JOIN wf.ws_jobs j ON j.ask_id = o.id WHERE e.id = NEW.errand_id);
  DELETE FROM wf.ws_tool_changes WHERE job_id = ANY (v_jobs) AND state = 'prepared';
  UPDATE wf.ws_tool_changes SET why = '' WHERE job_id = ANY (v_jobs);
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_result_wiped AFTER UPDATE OF removed_at ON wf.ws_results FOR EACH ROW WHEN (NEW.removed_at IS NOT NULL AND OLD.removed_at IS NULL) EXECUTE FUNCTION wf._wo_wiped();

-- Two more things people can give feedback about.
ALTER TABLE wf.ws_feedback DROP CONSTRAINT ws_feedback_topic_check;
ALTER TABLE wf.ws_feedback ADD CONSTRAINT ws_feedback_topic_check CHECK (topic IN ('home', 'files', 'courier', 'account', 'file_sorter', 'guide', 'competitor_analyst', 'marketing', 'other', 'answers', 'tools'));

-- 0042's functions, with the two topics.
CREATE OR REPLACE FUNCTION wf.ws_feedback_send(p_token_hash text, p_rating integer, p_topic text, p_body text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_body text; v_id bigint;
BEGIN
  v_body := wf._ws_feedback_text(p_body);
  IF length(v_body) > 2500 OR p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5
     OR p_topic IS NULL OR p_topic NOT IN ('home', 'files', 'courier', 'account', 'file_sorter', 'guide', 'competitor_analyst', 'marketing', 'other', 'answers', 'tools') THEN
    RAISE EXCEPTION 'a rating of 1 to 5, a topic from the list and a short text are needed' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_feedback f WHERE f.user_id = me.id AND f.created_at > clock_timestamp() - interval '24 hours') >= 20
     OR (SELECT count(*) FROM wf.ws_feedback f WHERE f.company = me.company AND f.created_at > clock_timestamp() - interval '24 hours') >= 500 THEN
    RAISE EXCEPTION 'too much feedback today' USING ERRCODE = 'WF200';
  END IF;
  INSERT INTO wf.ws_feedback (company, user_id, rating, topic, body) VALUES (me.company, me.id, p_rating, p_topic, v_body) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_feedback_sent', me.company, jsonb_build_object('feedback', v_id, 'by', me.id));
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION wf.ws_owner_feedback_check(p_operator text, p_id bigint, p_answered boolean, p_result text, p_reason text, p_kind text,
                                           p_topic text, p_duplicate_of bigint, p_question text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE f wf.ws_feedback; v_company text; v_ask boolean;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_result IS NULL OR p_kind IS NULL OR p_topic IS NULL OR p_reason IS NULL OR (p_result = 'duplicate') <> (p_duplicate_of IS NOT NULL)
     OR p_topic NOT IN ('home', 'files', 'courier', 'account', 'file_sorter', 'guide', 'competitor_analyst', 'marketing', 'other', 'answers', 'tools') THEN
    RAISE EXCEPTION 'a check needs a result, a kind, a topic and a reason' USING ERRCODE = 'WF153';
  END IF;
  SELECT x.company INTO v_company FROM wf.ws_feedback x WHERE x.id = p_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_company(v_company); -- the same lock as the company's own writes
  SELECT * INTO f FROM wf.ws_feedback x WHERE x.id = p_id;
  IF f.withdrawn_at IS NOT NULL OR f.result IS NOT NULL OR (f.answer IS NOT NULL) IS DISTINCT FROM p_answered THEN RETURN false; END IF;
  IF p_duplicate_of IS NOT NULL AND NOT EXISTS (SELECT 1 FROM wf.ws_feedback o WHERE o.id = p_duplicate_of AND o.company = f.company
       AND o.id <> f.id AND o.withdrawn_at IS NULL AND o.result = 'clear') THEN
    RETURN false;
  END IF;
  v_ask := p_result = 'unclear' AND p_question IS NOT NULL AND f.question IS NULL;
  UPDATE wf.ws_feedback SET result = p_result, check_reason = p_reason, kind = p_kind, checked_topic = p_topic, duplicate_of = p_duplicate_of,
         checked_at = clock_timestamp(), question = CASE WHEN v_ask THEN p_question ELSE question END
   WHERE id = f.id;
  IF v_ask AND EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = f.user_id AND u.status = 'active') THEN
    PERFORM wf._ws_notify(f.user_id, 'feedback_question', 'About the feedback you sent on ' || wf._ws_day(f.created_at)
      || ': one question is waiting for you under Give feedback.');
  END IF;
  RETURN true;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^(_wo_|ws_worth|ws_owner_worth$|wc_worth_ask$)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname = 'ws_owner_worth' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wc_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_carrier', f.sig);
    END IF;
  END LOOP;
END $$;
