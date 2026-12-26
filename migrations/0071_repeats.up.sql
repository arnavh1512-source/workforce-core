-- 0071: repeated work is taken over by the department's agent (decision 55, ADR-0087), and there are no
-- custom agents any more (decision 56, ADR-0088).
--   * Noticing is code (src/workspace/repeats.ts). The site does it for one person at a time, at most once
--     in twenty hours, from that person's own requests; what it finds is kept here as request ids only.
--   * A taken-over job is a row of wf.ws_schedules (regular work) that wf.wc_schedules runs with more care.
--   * The Agent Maker's functions stay and nobody may call them any more.
-- New error code: WF340  this cannot be taken over as things stand.
-- Replaces: ws_result and _wr_about (0059), ws_schedules (0064), wc_schedules (0067).
-- Rollback: the matching down file.

-- Whether anybody opened a result. What was there before is counted as opened: nothing is claimed about it.
ALTER TABLE wf.ws_results ADD COLUMN opened_at timestamptz;
UPDATE wf.ws_results SET opened_at = arrived_at;
CREATE INDEX ws_asks_mine ON wf.ws_asks (company, asked_by, created_at DESC);

CREATE TABLE wf.ws_repeats (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company        text NOT NULL,
  department     text NOT NULL,
  person         uuid NOT NULL,
  -- The requests that repeat: ids only, the words are read where they are.
  ask_ids        uuid[] NOT NULL CHECK (cardinality(ask_ids) BETWEEN 1 AND 30),
  state          text NOT NULL DEFAULT 'found' CHECK (state IN ('found', 'shown', 'answered', 'taken', 'not_now', 'never')),
  until          timestamptz,
  shown_at       timestamptz,
  needed         text CHECK (needed IN ('yes', 'no', 'unsure')),
  quick_check    text CHECK (quick_check IN ('yes', 'no', 'unsure')),
  cheap_mistake  text CHECK (cheap_mistake IN ('yes', 'no', 'unsure')),
  found_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Once taken over.
  schedule_id    uuid,                            -- a row of wf.ws_schedules
  manual         boolean NOT NULL DEFAULT false,  -- no fixed day: only "Do it now"
  admins_only    boolean NOT NULL DEFAULT false,
  files          text[] NOT NULL DEFAULT '{}',    -- wf._rp_stem of the files it is made from
  input_at       timestamptz,                     -- files added after this are newer than last time
  waiting_period text,
  waiting_since  timestamptz,
  stopped_at     timestamptz,
  stop_why       text CHECK (stop_why IN ('person', 'admin', 'not_right', 'not_opened', 'rights')),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (person, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_repeats_person ON wf.ws_repeats (person);
CREATE INDEX ws_repeats_company ON wf.ws_repeats (company, department);
CREATE UNIQUE INDEX ws_repeats_schedule ON wf.ws_repeats (schedule_id) WHERE schedule_id IS NOT NULL;

CREATE TABLE wf.ws_repeat_people (
  user_id   uuid PRIMARY KEY,
  company   text NOT NULL,
  off       boolean NOT NULL DEFAULT false,
  looked_at timestamptz,
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company)
);
CREATE TABLE wf.ws_repeat_companies (
  company text PRIMARY KEY REFERENCES wf.ws_companies (project_id) ON DELETE CASCADE,
  off     boolean NOT NULL DEFAULT false
);
REVOKE ALL ON wf.ws_repeats, wf.ws_repeat_people, wf.ws_repeat_companies FROM PUBLIC;

-- ---- who is asking ----
-- As wf.ws_town does: a look taken while the town is read is not using the site.
CREATE FUNCTION wf._rp_me(p_token_hash text, p_lock boolean) RETURNS wf.ws_users
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users; v_seen timestamptz;
BEGIN
  IF p_lock THEN
    PERFORM 1 FROM wf.ws_companies c
      WHERE c.project_id = (SELECT u.company FROM wf.ws_sessions s JOIN wf.ws_users u ON u.id = s.user_id WHERE s.token_hash = p_token_hash)
      FOR NO KEY UPDATE;
  END IF;
  SELECT s.last_seen INTO v_seen FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash FOR NO KEY UPDATE;
  me := wf._ws_me(p_token_hash);
  UPDATE wf.ws_sessions SET last_seen = v_seen WHERE token_hash = p_token_hash;
  RETURN me;
END $$;

CREATE FUNCTION wf._rp_off(me wf.ws_users) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT c.off FROM wf.ws_repeat_companies c WHERE c.company = (me).company), false)
      OR COALESCE((SELECT p.off FROM wf.ws_repeat_people p WHERE p.user_id = (me).id), false)
$$;

-- A request that can count: this person's own, in a department they are in, and not regular work, practice,
-- a goal's task, a question about an answer or anything asked of Ambrose.
CREATE FUNCTION wf._rp_counts(me wf.ws_users, a wf.ws_asks) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT (a).company = (me).company AND (a).asked_by = (me).id AND NOT (a).practice AND NOT (a).advisor AND (a).schedule_id IS NULL
     AND (a).goal_part IS NULL AND (a).about_result IS NULL AND (a).state <> 'cancelled' AND (a).question <> '[removed]'
     AND wf._ws_in_department(me, (a).department)
$$;

-- "payments-nov.xlsx" and "payments-dec.xlsx" are the same file, a month apart.
CREATE FUNCTION wf._rp_stem(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT regexp_replace(regexp_replace(lower(p_name),
    '(^|[^a-z])(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)(?![a-z])', '\1', 'g'),
    '[0-9_ .()-]+', '', 'g')
$$;

-- What came of one request, if anything has arrived.
CREATE FUNCTION wf._rp_result(a wf.ws_asks) RETURNS wf.ws_results
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT r.* FROM wf.ws_results r
   WHERE r.removed_at IS NULL AND r.errand_id IN (
     SELECT o.id FROM wf.ws_errands o WHERE o.company = (a).company AND o.maker = 'ask' AND o.ref = (a).id::text || '/' || (a).returns
     UNION ALL
     SELECT o.id FROM wf.ws_jobs j JOIN wf.ws_job_made m ON m.job_id = j.id AND m.company = j.company AND m.maker <> 'ask'
       JOIN wf.ws_errands o ON o.company = m.company AND o.maker = m.maker AND o.ref = m.ref WHERE j.ask_id = (a).id)
   ORDER BY r.arrived_at DESC, r.id DESC LIMIT 1
$$;

-- The files of the department that every accepted answer was made from, the newest of each.
CREATE FUNCTION wf._rp_files(p wf.ws_repeats) RETURNS text[]
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH said AS (
    SELECT r.id, ARRAY(SELECT wf._rp_stem(regexp_replace(s->>'label', '^File: ', '')) FROM jsonb_array_elements(wf._rs_list(r.sources)) s) AS stems
      FROM wf.ws_asks a CROSS JOIN LATERAL wf._rp_result(a) r
     WHERE a.id = ANY ((p).ask_ids) AND a.company = (p).company AND r.status = 'accepted'),
  now_there AS (
    SELECT DISTINCT ON (wf._rp_stem(f.name)) f.name, wf._rp_stem(f.name) AS stem FROM wf.ws_files f
     WHERE f.company = (p).company AND f.department = (p).department AND f.state = 'active'
     ORDER BY wf._rp_stem(f.name), f.added_at DESC, f.id)
  SELECT COALESCE(array_agg(n.name ORDER BY n.name), '{}') FROM now_there n
   WHERE EXISTS (SELECT 1 FROM said) AND NOT EXISTS (SELECT 1 FROM said WHERE NOT n.stem = ANY (said.stems))
$$;

-- What the five steps are held against (src/workspace/repeats.ts, Facts).
CREATE FUNCTION wf._rp_facts(p wf.ws_repeats) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH x AS (
    SELECT a.created_at AS at, r.id AS result, r.status, r.edited IS NOT NULL AS edited, r.opened_at IS NOT NULL OR r.status <> 'new' AS opened
      FROM wf.ws_asks a LEFT JOIN LATERAL wf._rp_result(a) r ON true
     WHERE a.id = ANY ((p).ask_ids) AND a.company = (p).company)
  SELECT jsonb_build_object('times', count(*), 'dates', COALESCE(jsonb_agg(x.at ORDER BY x.at DESC), '[]'),
    'opened', count(*) FILTER (WHERE x.result IS NOT NULL AND x.opened),
    'accepted', count(*) FILTER (WHERE x.status = 'accepted'),
    'changed', count(*) FILTER (WHERE x.edited),
    'notRight', count(*) FILTER (WHERE x.status = 'not_right'),
    'settled', NOT EXISTS (SELECT 1 FROM (SELECT y.edited FROM x y WHERE y.result IS NOT NULL ORDER BY y.at DESC LIMIT 2) z WHERE z.edited),
    'files', to_jsonb(wf._rp_files(p)))
    FROM x
$$;

-- The boxes of wf verdict() for "take_over", asked again at the moment of the press. A test holds the two together.
CREATE FUNCTION wf._rp_ready(p wf.ws_repeats, f jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((p).needed = 'yes' AND (p).quick_check = 'yes' AND (p).cheap_mistake = 'yes' AND (f->>'accepted')::int >= 3
     AND (f->>'notRight')::int * 3 < (f->>'times')::int AND (f->>'settled')::boolean AND jsonb_array_length(f->'files') > 0, false)
$$;

CREATE FUNCTION wf._rp_card(p wf.ws_repeats) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (p).id, 'department', (p).department, 'departmentName', wf._ws_department_name((p).company, (p).department),
    'question', (SELECT a.question FROM wf.ws_asks a WHERE a.id = ANY ((p).ask_ids) AND a.company = (p).company ORDER BY a.created_at DESC, a.id LIMIT 1),
    'state', (p).state, 'shownAt', (p).shown_at,
    'answers', jsonb_build_object('needed', (p).needed, 'quickCheck', (p).quick_check, 'cheapMistake', (p).cheap_mistake),
    'facts', wf._rp_facts(p))
$$;

-- ---- noticing ----
-- Null: nothing to do (switched off, or looked already). Otherwise this person's own requests of the last
-- hundred days, the newest 300, and what was found for them before.
CREATE FUNCTION wf.ws_repeat_look(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._rp_me(p_token_hash, false); n integer;
BEGIN
  IF wf._rp_off(me) THEN RETURN NULL; END IF;
  INSERT INTO wf.ws_repeat_people (user_id, company, looked_at) VALUES (me.id, me.company, clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE SET looked_at = EXCLUDED.looked_at
    WHERE ws_repeat_people.looked_at IS NULL OR ws_repeat_people.looked_at <= clock_timestamp() - interval '20 hours';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'asks', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'department', x.department, 'question', x.question, 'at', x.created_at)), '[]')
               FROM (SELECT a.id, a.department, a.question, a.created_at FROM wf.ws_asks a
                      WHERE a.company = me.company AND a.asked_by = me.id AND a.created_at > clock_timestamp() - interval '100 days' AND wf._rp_counts(me, a)
                      ORDER BY a.created_at DESC LIMIT 300) x),
    'known', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'department', r.department,
                 'question', (SELECT a.question FROM wf.ws_asks a WHERE a.id = ANY (r.ask_ids) AND a.company = r.company ORDER BY a.created_at DESC LIMIT 1))), '[]')
                FROM wf.ws_repeats r WHERE r.person = me.id));
END $$;

-- What the site's code found. Every id is checked to be this person's own, so nothing of anyone else can be
-- named. Then, at most one new card in seven days.
CREATE FUNCTION wf.ws_repeat_note(p_token_hash text, p_found jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._rp_me(p_token_hash, true); x jsonb; v_department text; v_ids uuid[]; r wf.ws_repeats; v_new uuid;
BEGIN
  IF wf._rp_off(me) THEN RETURN; END IF;
  IF COALESCE(jsonb_typeof(p_found), '') <> 'array' OR jsonb_array_length(p_found) > 100 THEN RAISE EXCEPTION 'not well formed' USING ERRCODE = 'WF153'; END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(p_found) LOOP
    v_department := x->>'department';
    v_ids := ARRAY(SELECT a.id FROM wf.ws_asks a WHERE a.company = me.company AND a.asked_by = me.id AND a.department = v_department AND wf._rp_counts(me, a)
                     AND a.id::text IN (SELECT jsonb_array_elements_text(wf._rs_list(x->'asks'))) ORDER BY a.created_at DESC LIMIT 30);
    CONTINUE WHEN cardinality(v_ids) < 3;
    SELECT y.* INTO r FROM wf.ws_repeats y WHERE y.person = me.id AND y.department = v_department AND (y.id::text = x->>'id' OR y.ask_ids && v_ids)
     ORDER BY (y.id::text = x->>'id') IS TRUE DESC, y.found_at LIMIT 1 FOR UPDATE;
    IF r.id IS NULL THEN
      INSERT INTO wf.ws_repeats (company, department, person, ask_ids) VALUES (me.company, v_department, me.id, v_ids);
    ELSE
      UPDATE wf.ws_repeats SET ask_ids = ARRAY(SELECT a.id FROM wf.ws_asks a WHERE a.company = me.company AND a.id = ANY (r.ask_ids || v_ids) ORDER BY a.created_at DESC LIMIT 30) WHERE id = r.id;
    END IF;
  END LOOP;
  -- "Not now" is over after thirty days.
  UPDATE wf.ws_repeats SET state = 'found', until = NULL, shown_at = NULL WHERE person = me.id AND state = 'not_now' AND until <= clock_timestamp();
  IF NOT EXISTS (SELECT 1 FROM wf.ws_repeats y WHERE y.person = me.id AND y.shown_at > clock_timestamp() - interval '7 days') THEN
    SELECT y.id INTO v_new FROM wf.ws_repeats y WHERE y.person = me.id AND y.state = 'found' AND wf._ws_in_department(me, y.department)
     ORDER BY cardinality(y.ask_ids) DESC, y.found_at, y.id LIMIT 1;
    IF v_new IS NOT NULL THEN
      UPDATE wf.ws_repeats SET state = 'shown', shown_at = clock_timestamp() WHERE id = v_new RETURNING * INTO r;
      PERFORM wf._ws_parcel_notice(me.id, 'repeat_card', 'The ' || wf._ws_department_name(me.company, r.department) || ' agent noticed something you keep asking for.');
    END IF;
  END IF;
END $$;

-- ---- what a person sees ----
-- The one card the agent brings: the newest shown that waits for an answer.
CREATE FUNCTION wf.ws_repeat_plan(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._rp_me(p_token_hash, false); r wf.ws_repeats;
BEGIN
  IF wf._rp_off(me) THEN RETURN NULL; END IF;
  SELECT y.* INTO r FROM wf.ws_repeats y WHERE y.person = me.id AND y.company = me.company AND y.state IN ('shown', 'answered') AND wf._ws_in_department(me, y.department)
   ORDER BY y.shown_at DESC, y.id LIMIT 1;
  RETURN CASE WHEN r.id IS NULL THEN NULL ELSE wf._rp_card(r) END;
END $$;

-- One card of this person's own, for its plan page.
CREATE FUNCTION wf.ws_repeat_card(p_token_hash text, p_repeat uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_repeats;
BEGIN
  SELECT y.* INTO r FROM wf.ws_repeats y WHERE y.id = p_repeat AND y.person = me.id AND y.company = me.company AND y.state <> 'found';
  IF r.id IS NULL OR NOT wf._ws_in_department(me, r.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN wf._rp_card(r);
END $$;

-- Their own cards; the standing jobs of their departments (regular work: the department's); for an admin,
-- counts for each department. Nobody's name is in it.
CREATE FUNCTION wf.ws_repeats(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN jsonb_build_object(
    'off', jsonb_build_object('mine', COALESCE((SELECT p.off FROM wf.ws_repeat_people p WHERE p.user_id = me.id), false),
                              'company', COALESCE((SELECT c.off FROM wf.ws_repeat_companies c WHERE c.company = me.company), false)),
    'cards', CASE WHEN wf._rp_off(me) THEN '[]' ELSE (SELECT COALESCE(jsonb_agg(wf._rp_card(y) ORDER BY y.shown_at DESC, y.id), '[]')
               FROM wf.ws_repeats y WHERE y.person = me.id AND y.company = me.company AND y.state IN ('shown', 'answered') AND wf._ws_in_department(me, y.department)) END,
    'jobs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.id, 'department', t.department, 'departmentName', wf._ws_department_name(t.company, t.department),
                 'question', s.question, 'every', s.every, 'day', s.day, 'manual', t.manual, 'mine', t.person = me.id, 'canStop', t.person = me.id OR me.is_admin,
                 'waiting', t.waiting_since IS NOT NULL, 'files', to_jsonb(wf._rp_files(t)),
                 'lastAsked', (SELECT max(a.created_at) FROM wf.ws_asks a WHERE a.schedule_id = s.id),
                 'busy', EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.schedule_id = s.id AND a.state IN ('asked', 'working'))) ORDER BY t.department, s.created_at), '[]')
               FROM wf.ws_repeats t JOIN wf.ws_schedules s ON s.id = t.schedule_id
              WHERE t.company = me.company AND t.state = 'taken' AND s.ended_at IS NULL AND wf._ws_in_department(me, t.department)
                AND (NOT t.admins_only OR me.is_admin OR t.person = me.id)),
    'stopped', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', t.department, 'departmentName', wf._ws_department_name(t.company, t.department),
                 'question', s.question, 'why', t.stop_why, 'at', t.stopped_at) ORDER BY t.stopped_at DESC), '[]')
               FROM wf.ws_repeats t JOIN wf.ws_schedules s ON s.id = t.schedule_id
              WHERE t.person = me.id AND t.stopped_at > clock_timestamp() - interval '30 days' AND wf._ws_in_department(me, t.department)),
    'counts', CASE WHEN me.is_admin THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', d.slug, 'name', d.name, 'found', x.found, 'taken', x.taken, 'stopped', x.stopped) ORDER BY d.position), '[]')
                 FROM (SELECT t.department, count(*) AS found, count(*) FILTER (WHERE t.state = 'taken') AS taken,
                              count(*) FILTER (WHERE t.state <> 'taken' AND t.stopped_at IS NOT NULL) AS stopped
                         FROM wf.ws_repeats t WHERE t.company = me.company GROUP BY t.department) x
                 JOIN wf.ws_departments d ON d.company = me.company AND d.slug = x.department AND d.off_at IS NULL) END);
END $$;

-- ---- what a person does ----
CREATE FUNCTION wf._rp_mine(me wf.ws_users, p_repeat uuid) RETURNS wf.ws_repeats
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_repeats;
BEGIN
  SELECT y.* INTO r FROM wf.ws_repeats y WHERE y.id = p_repeat AND y.person = me.id AND y.company = me.company FOR UPDATE;
  IF r.id IS NULL OR NOT wf._ws_in_department(me, r.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN r;
END $$;

CREATE FUNCTION wf.ws_repeat_answer(p_token_hash text, p_repeat uuid, p_needed text, p_quick text, p_cheap text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_repeats;
BEGIN
  r := wf._rp_mine(me, p_repeat);
  IF r.state NOT IN ('shown', 'answered') THEN RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158'; END IF;
  IF COALESCE(p_needed, 'yes') NOT IN ('yes', 'no', 'unsure') OR COALESCE(p_quick, 'yes') NOT IN ('yes', 'no', 'unsure') OR COALESCE(p_cheap, 'yes') NOT IN ('yes', 'no', 'unsure') THEN
    RAISE EXCEPTION 'yes, no or not sure' USING ERRCODE = 'WF153';
  END IF;
  UPDATE wf.ws_repeats SET state = 'answered', needed = COALESCE(p_needed, needed), quick_check = COALESCE(p_quick, quick_check), cheap_mistake = COALESCE(p_cheap, cheap_mistake) WHERE id = r.id;
END $$;

CREATE FUNCTION wf.ws_repeat_dismiss(p_token_hash text, p_repeat uuid, p_how text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_repeats;
BEGIN
  r := wf._rp_mine(me, p_repeat);
  IF COALESCE(p_how IN ('not_now', 'never'), false) IS NOT TRUE THEN RAISE EXCEPTION 'not now, or never' USING ERRCODE = 'WF153'; END IF;
  IF r.state NOT IN ('shown', 'answered', 'not_now') THEN RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_repeats SET state = p_how, until = CASE WHEN p_how = 'not_now' THEN clock_timestamp() + interval '30 days' END WHERE id = r.id;
END $$;

CREATE FUNCTION wf.ws_repeat_switch(p_token_hash text, p_off boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  IF p_off IS NULL THEN RAISE EXCEPTION 'say yes or no' USING ERRCODE = 'WF153'; END IF;
  INSERT INTO wf.ws_repeat_people (user_id, company, off) VALUES (me.id, me.company, p_off)
  ON CONFLICT (user_id) DO UPDATE SET off = EXCLUDED.off, looked_at = NULL;
END $$;

CREATE FUNCTION wf.ws_repeat_company(p_token_hash text, p_off boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_off IS NULL THEN RAISE EXCEPTION 'say yes or no' USING ERRCODE = 'WF153'; END IF;
  IF COALESCE((SELECT c.off FROM wf.ws_repeat_companies c WHERE c.company = me.company), false) = p_off THEN RETURN; END IF;
  INSERT INTO wf.ws_repeat_companies (company, off) VALUES (me.company, p_off) ON CONFLICT (company) DO UPDATE SET off = EXCLUDED.off;
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, CASE WHEN p_off THEN 'repeats_off' ELSE 'repeats_on' END);
END $$;

-- "Let the agent take it over": it becomes regular work of the department. Everything is checked now.
CREATE FUNCTION wf.ws_repeat_take(p_token_hash text, p_repeat uuid, p_every text, p_day integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_repeats; f jsonb; v_question text; v_at timestamptz; v_admins boolean; v_id uuid;
BEGIN
  r := wf._rp_mine(me, p_repeat);
  IF r.state NOT IN ('shown', 'answered') OR wf._rp_off(me) THEN RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158'; END IF;
  f := wf._rp_facts(r);
  IF NOT wf._rp_ready(r, f) THEN RAISE EXCEPTION 'this cannot be taken over as things stand' USING ERRCODE = 'WF340'; END IF;
  IF p_every IS NOT NULL AND COALESCE(p_day BETWEEN 1 AND CASE p_every WHEN 'day' THEN 1 WHEN 'week' THEN 7 WHEN 'month' THEN 28 END, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'say how often and on which day' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_schedules s WHERE s.company = me.company AND s.department = r.department AND s.ended_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'ten regular requests are set for that department already' USING ERRCODE = 'WF254';
  END IF;
  SELECT a.question, a.created_at INTO v_question, v_at FROM wf.ws_asks a WHERE a.id = ANY (r.ask_ids) AND a.company = me.company ORDER BY a.created_at DESC, a.id LIMIT 1;
  -- What an admin asked stays for admins.
  SELECT bool_or(a.admins_only) INTO v_admins FROM wf.ws_asks a WHERE a.id = ANY (r.ask_ids) AND a.company = me.company;
  INSERT INTO wf.ws_schedules (company, department, question, every, day, made_by)
  VALUES (me.company, r.department, v_question, COALESCE(p_every, 'month'), CASE WHEN p_every IS NULL THEN 1 ELSE p_day END, me.id) RETURNING id INTO v_id;
  UPDATE wf.ws_repeats SET state = 'taken', schedule_id = v_id, manual = p_every IS NULL, admins_only = v_admins AND me.is_admin,
         files = ARRAY(SELECT wf._rp_stem(n) FROM jsonb_array_elements_text(f->'files') n), input_at = v_at,
         waiting_period = NULL, waiting_since = NULL, stopped_at = NULL, stop_why = NULL WHERE id = r.id;
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'repeat_taken', jsonb_build_object('department', r.department));
  PERFORM wf._ws_note_admin_view(me, r.department);
  PERFORM wf._ws_audit('workspace_repeat_taken', me.company, jsonb_build_object('by', me.id, 'schedule', v_id));
  RETURN v_id;
END $$;

-- The job is given back: the schedule ends, what waits of it is cancelled, and it is not suggested for thirty days.
CREATE FUNCTION wf._rp_end(p_repeat uuid, p_why text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r wf.ws_repeats;
BEGIN
  UPDATE wf.ws_repeats SET state = 'not_now', until = clock_timestamp() + interval '30 days', stopped_at = clock_timestamp(), stop_why = p_why,
         waiting_period = NULL, waiting_since = NULL WHERE id = p_repeat AND state = 'taken' RETURNING * INTO r;
  IF r.id IS NULL THEN RETURN; END IF;
  UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE id = r.schedule_id AND ended_at IS NULL;
  UPDATE wf.ws_asks SET state = 'cancelled' WHERE schedule_id = r.schedule_id AND state = 'asked';
END $$;

CREATE FUNCTION wf.ws_repeat_stop(p_token_hash text, p_repeat uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); r wf.ws_repeats;
BEGIN
  SELECT y.* INTO r FROM wf.ws_repeats y WHERE y.id = p_repeat AND y.company = me.company;
  IF r.id IS NULL OR (r.schedule_id IS NULL AND r.person <> me.id) OR NOT wf._ws_in_department(me, r.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF r.person <> me.id AND NOT me.is_admin THEN RAISE EXCEPTION 'only whose job it is, or an admin, can stop it' USING ERRCODE = 'WF152'; END IF;
  -- The schedule first, as Dash's round takes them.
  PERFORM 1 FROM wf.ws_schedules s WHERE s.id = r.schedule_id FOR UPDATE;
  SELECT y.* INTO r FROM wf.ws_repeats y WHERE y.id = p_repeat FOR UPDATE;
  IF r.state <> 'taken' THEN RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._rp_end(r.id, CASE WHEN r.person = me.id THEN 'person' ELSE 'admin' END);
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'repeat_stopped', jsonb_build_object('department', r.department));
  PERFORM wf._ws_audit('workspace_repeat_stopped', me.company, jsonb_build_object('by', me.id, 'schedule', r.schedule_id));
END $$;

-- However else a schedule ends ("Stop repeating"), the job is given back too.
CREATE FUNCTION wf.workspace_repeat_ended() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._rp_end(t.id, 'admin') FROM wf.ws_repeats t WHERE t.schedule_id = NEW.id AND t.state = 'taken';
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_repeat_ended AFTER UPDATE OF ended_at ON wf.ws_schedules FOR EACH ROW
  WHEN (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) EXECUTE FUNCTION wf.workspace_repeat_ended();

-- One request of a taken-over job, made as the person it runs for. The agent is told to say what changed.
CREATE FUNCTION wf._rp_ask(t wf.ws_repeats, s wf.ws_schedules, p_period text) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c integer;
BEGIN
  INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period, admins_only)
  VALUES (s.company, s.department, s.made_by, left(s.question, 1940) || E'\n\nSay first what has changed since last time.', s.id, p_period, t.admins_only)
  ON CONFLICT (schedule_id, period) DO NOTHING;
  GET DIAGNOSTICS c = ROW_COUNT;
  UPDATE wf.ws_repeats SET input_at = clock_timestamp(), waiting_period = NULL, waiting_since = NULL WHERE id = t.id;
  RETURN c;
END $$;

-- Dash's round for one taken-over job. Returns how many requests were made.
CREATE FUNCTION wf._rp_run(s wf.ws_schedules, p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t wf.ws_repeats; u wf.ws_users; today date := (COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata')::date;
  v_due date; v_period text; v_name text; v_newer boolean;
BEGIN
  SELECT y.* INTO t FROM wf.ws_repeats y WHERE y.schedule_id = s.id FOR UPDATE;
  IF t.state <> 'taken' THEN RETURN 0; END IF;
  v_name := wf._ws_department_name(s.company, s.department);
  -- The rights are those of the person who pressed, checked at every run.
  SELECT x.* INTO u FROM wf.ws_users x WHERE x.id = s.made_by AND x.company = s.company;
  IF u.status IS DISTINCT FROM 'active' OR NOT wf._ws_in_department(u, s.department) OR (t.admins_only AND NOT u.is_admin) THEN
    PERFORM wf._rp_end(t.id, 'rights');
    PERFORM wf._ws_parcel_notice(x.id, 'repeat_stopped', 'A regular job in ' || v_name || ' has stopped: the person it ran for cannot have it any more.')
       FROM wf.ws_users x WHERE x.company = s.company AND x.is_admin AND x.status = 'active';
    RETURN 0;
  END IF;
  -- Two in a row that were not right.
  IF (SELECT count(*) = 2 AND bool_and(z.status = 'not_right') FROM (
        SELECT r.status FROM wf.ws_asks a CROSS JOIN LATERAL wf._rp_result(a) r WHERE a.schedule_id = s.id AND r.id IS NOT NULL ORDER BY r.arrived_at DESC, r.id DESC LIMIT 2) z) THEN
    PERFORM wf._rp_end(t.id, 'not_right');
    PERFORM wf._ws_parcel_notice(u.id, 'repeat_stopped', 'The regular job in ' || v_name || ' is yours again: the last two answers were not right.');
    RETURN 0;
  END IF;
  IF NOT t.manual THEN
    IF s.every = 'day' THEN
      IF extract(hour FROM COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata') >= 6 THEN v_due := today; v_period := to_char(today, 'YYYY-MM-DD'); END IF;
    ELSIF s.every = 'week' THEN v_due := date_trunc('week', today)::date + (s.day - 1); v_period := to_char(today, 'IYYY-"W"IW');
    ELSE v_due := date_trunc('month', today)::date + (s.day - 1); v_period := to_char(today, 'YYYY-MM');
    END IF;
    IF v_due <= today AND v_due >= (s.created_at AT TIME ZONE 'Asia/Kolkata')::date AND t.waiting_period IS DISTINCT FROM v_period
       AND NOT EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.schedule_id = s.id AND a.period = v_period) THEN
      -- Three in a row that nobody opened: nothing more is made.
      IF (SELECT count(*) = 3 AND bool_and(z.unread) FROM (
            SELECT r.opened_at IS NULL AND r.status = 'new' AS unread FROM wf.ws_asks a CROSS JOIN LATERAL wf._rp_result(a) r
             WHERE a.schedule_id = s.id AND r.id IS NOT NULL ORDER BY r.arrived_at DESC, r.id DESC LIMIT 3) z) THEN
        PERFORM wf._rp_end(t.id, 'not_opened');
        PERFORM wf._ws_parcel_notice(u.id, 'repeat_stopped', 'The regular job in ' || v_name || ' is yours again: nobody opened the last three answers.');
        RETURN 0;
      END IF;
      UPDATE wf.ws_repeats SET waiting_period = v_period WHERE id = t.id RETURNING * INTO t;
    END IF;
  END IF;
  IF t.waiting_period IS NULL THEN RETURN 0; END IF;
  SELECT EXISTS (SELECT 1 FROM wf.ws_files f WHERE f.company = s.company AND f.department = s.department AND f.state = 'active'
                    AND wf._rp_stem(f.name) = ANY (t.files) AND f.added_at > t.input_at) INTO v_newer;
  IF v_newer THEN RETURN wf._rp_ask(t, s, t.waiting_period); END IF;
  IF t.waiting_since IS NULL THEN
    UPDATE wf.ws_repeats SET waiting_since = clock_timestamp() WHERE id = t.id;
    PERFORM wf._ws_parcel_notice(u.id, 'repeat_file', 'The regular job in ' || v_name || ' is waiting for a newer '
      || COALESCE(NULLIF(array_to_string(wf._rp_files(t), ', '), ''), 'file') || '. Add it in ' || v_name || '.');
  END IF;
  RETURN 0;
END $$;

-- "Do it now": by whose job it is, or an admin. It runs on the files there are.
CREATE FUNCTION wf.ws_repeat_now(p_token_hash text, p_repeat uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); t wf.ws_repeats; s wf.ws_schedules; u wf.ws_users; v_id uuid;
BEGIN
  SELECT y.* INTO t FROM wf.ws_repeats y WHERE y.id = p_repeat AND y.company = me.company;
  -- Before it is a job it is its person's own: nobody else is told that it is there.
  IF t.id IS NULL OR (t.schedule_id IS NULL AND t.person <> me.id) OR NOT wf._ws_in_department(me, t.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF t.person <> me.id AND NOT me.is_admin THEN RAISE EXCEPTION 'only whose job it is, or an admin' USING ERRCODE = 'WF152'; END IF;
  SELECT x.* INTO s FROM wf.ws_schedules x WHERE x.id = t.schedule_id FOR UPDATE;
  SELECT y.* INTO t FROM wf.ws_repeats y WHERE y.id = p_repeat FOR UPDATE;
  SELECT x.* INTO u FROM wf.ws_users x WHERE x.id = t.person AND x.company = me.company;
  IF t.state <> 'taken' OR u.status IS DISTINCT FROM 'active' OR NOT wf._ws_in_department(u, t.department) OR (t.admins_only AND NOT u.is_admin)
     OR EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.schedule_id = s.id AND a.state IN ('asked', 'working')) THEN
    RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158';
  END IF;
  -- Held to the same limits as any request.
  v_id := wf._rs_ask(me, t.department, left(s.question, 1940) || E'\n\nSay first what has changed since last time.', NULL);
  UPDATE wf.ws_asks SET asked_by = t.person, schedule_id = s.id, period = COALESCE(t.waiting_period, 'now-' || v_id::text), admins_only = t.admins_only WHERE id = v_id;
  INSERT INTO wf.ws_jobs (company, kind, ask_id) VALUES (me.company, 'role', v_id) ON CONFLICT (ask_id) DO UPDATE SET kind = 'role';
  UPDATE wf.ws_repeats SET input_at = clock_timestamp(), waiting_period = NULL, waiting_since = NULL WHERE id = t.id;
  RETURN v_id;
END $$;

-- The app's owner: how many, and nothing else.
CREATE FUNCTION wf.ws_owner_repeats(p_company text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('found', count(*), 'taken', count(*) FILTER (WHERE t.state = 'taken'),
    'stopped', count(*) FILTER (WHERE t.state <> 'taken' AND t.stopped_at IS NOT NULL)) FROM wf.ws_repeats t WHERE t.company = p_company
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_rp_|ws_repeat|ws_owner_repeats$|workspace_repeat_ended$)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname = 'ws_owner_repeats' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;

-- ---- replaced ----
-- _wr_about: from 0059
CREATE OR REPLACE FUNCTION wf._wr_about(a wf.ws_asks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((
  SELECT jsonb_build_object('title', r.title, 'asked', o.question, 'text', left(COALESCE(r.edited->>'answer', r.answer) || COALESCE((
           SELECT string_agg(E'\n\n## ' || (s->>'heading') || E'\n' || (s->>'text'), '' ORDER BY n) FROM jsonb_array_elements(r.sections) WITH ORDINALITY AS x(s, n)), ''), 20000))
    FROM wf.ws_results r JOIN wf.ws_errands e ON e.id = r.errand_id
    LEFT JOIN wf.ws_asks o ON e.maker = 'ask' AND o.company = e.company AND e.ref = o.id::text || '/' || o.returns
   WHERE r.id = (a).about_result AND r.company = (a).company AND r.removed_at IS NULL
     -- An answer for admins is handed on only to work that is for admins too.
     AND (NOT r.admins_only OR (a).admins_only)
  ), (
  -- A taken-over job (0071): what it answered last time, so that it can say what changed.
  SELECT jsonb_build_object('title', r.title, 'asked', o.question, 'text', left(COALESCE(r.edited->>'answer', r.answer) || COALESCE((
           SELECT string_agg(E'\n\n## ' || (s->>'heading') || E'\n' || (s->>'text'), '' ORDER BY n) FROM jsonb_array_elements(r.sections) WITH ORDINALITY AS x(s, n)), ''), 20000))
    FROM wf.ws_repeats t JOIN wf.ws_asks o ON o.schedule_id = t.schedule_id AND o.id <> (a).id AND o.created_at < (a).created_at
    CROSS JOIN LATERAL wf._rp_result(o) r
   WHERE t.schedule_id = (a).schedule_id AND r.id IS NOT NULL AND (NOT r.admins_only OR (a).admins_only)
   ORDER BY r.arrived_at DESC, r.id DESC LIMIT 1))
$$;

-- ws_result: from 0059
CREATE OR REPLACE FUNCTION wf.ws_result(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results;
BEGIN
  r := wf._rs_mine(me, p_result);
  PERFORM wf._ws_note_admin_view(me, r.department);
  -- Somebody has opened it (0071): a taken-over job stops when nobody does.
  UPDATE wf.ws_results SET opened_at = clock_timestamp() WHERE id = r.id AND opened_at IS NULL;
  RETURN wf._rs_row(r) || jsonb_build_object('answer', r.answer, 'saving', r.saving, 'nextStep', r.next_step, 'sources', r.sources, 'sections', r.sections,
    'table', r.tbl, 'edited', r.edited, 'decidedBy', wf._rs_person(r.company, r.decided_by), 'decidedAt', r.decided_at,
    'receipt', (SELECT x.id FROM wf.ws_receipts x WHERE x.result_id = r.id),
    'history', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'at', c.at, 'action', c.action, 'note', CASE WHEN c.action = 'asked' AND NOT me.is_admin AND EXISTS (SELECT 1 FROM wf.ws_asks q WHERE q.about_result = r.id AND q.admins_only AND q.asked_by = c.who) THEN NULL ELSE c.note END, 'by', wf._rs_person(c.company, c.who),
                   'undoes', c.undoes, 'undoneBy', c.undone_by) ORDER BY c.id DESC), '[]') FROM wf.ws_result_changes c WHERE c.result_id = r.id));
END $$;

-- ws_schedules: from 0064
CREATE OR REPLACE FUNCTION wf.ws_schedules(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'department', s.department, 'departmentName', wf._ws_department_name(s.company, s.department),
            'question', s.question, 'every', s.every, 'day', s.day) ORDER BY s.created_at), '[]')
            FROM wf.ws_schedules s WHERE s.company = me.company AND s.ended_at IS NULL AND NOT s.advisor
            -- A taken-over job of what an admin asked stays for admins (0071).
            AND (me.is_admin OR NOT EXISTS (SELECT 1 FROM wf.ws_repeats t WHERE t.schedule_id = s.id AND t.admins_only AND t.person <> me.id)) AND wf._ws_in_department(me, s.department));
END $$;

-- wc_schedules: from 0067
CREATE OR REPLACE FUNCTION wf.wc_schedules(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_schedules; today date := (COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata')::date; v_period text; v_due date; n integer := 0; c integer;
BEGIN
  PERFORM wf._stop_lock();
  FOR s IN SELECT x.* FROM wf.ws_schedules x JOIN wf.ws_companies co ON co.project_id = x.company
           WHERE x.ended_at IS NULL AND co.disabled_at IS NULL AND NOT wf._stopped(x.company) AND NOT wf._ws_off(x.company, x.department) ORDER BY x.id FOR UPDATE OF x SKIP LOCKED LOOP
    -- A taken-over job (0071) looks at its files, its answers and its person first.
    IF EXISTS (SELECT 1 FROM wf.ws_repeats t WHERE t.schedule_id = s.id) THEN n := n + wf._rp_run(s, p_now); CONTINUE; END IF;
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
    -- Ambrose's report is its admin's own: without that admin there is none.
    CONTINUE WHEN s.advisor AND NOT EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = s.made_by AND u.company = s.company AND u.status = 'active' AND u.is_admin);
    INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period, advisor, admins_only)
    VALUES (s.company, s.department, s.made_by, s.question, s.id, v_period, s.advisor, s.advisor) ON CONFLICT (schedule_id, period) DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT;
    n := n + c;
  END LOOP;
  RETURN n;
END $$;

-- ---- no custom agents any more (decision 56, ADR-0088) ----
-- Nobody can ask for one, quote it, accept, build or switch on. The functions, and what is stored, stay.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^ws_(owner_)?maker_' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, wf_member, wf_human', f.sig);
  END LOOP;
END $$;
-- Notices that led to the pages that are gone.
UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE kind = 'agent_news' AND dismissed_at IS NULL;
