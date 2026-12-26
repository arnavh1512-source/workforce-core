-- 0077: Find my money (ADR-0095): the same figures every week from the company's own lists, and what came of each case.
--   * Code of the site works the figures out; the database keeps them. One picture for each week (Indian
--     Monday), the first of them for comparing. A case is the same case next week by its key.
--   * All of it is for company admins, because it joins the lists of every department. A person who was
--     given a case sees that case, and says what came of it.
--   * What the lists show (an amount came down, a case is gone) is kept apart from what people say.
--   * Reading the lists is written in Changes once for each time the figures are made.
--   * No new error code. Rollback: the matching down file. The files are untouched.

CREATE TABLE wf.ws_find_weeks (
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  week       date NOT NULL CHECK (extract(isodow FROM week) = 1),
  made_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  made_by    uuid NOT NULL,
  mark       text NOT NULL CHECK (length(mark) BETWEEN 1 AND 100), -- which files and rules it was made from
  figures    jsonb NOT NULL CHECK (jsonb_typeof(figures) = 'object' AND octet_length(figures::text) <= 1024),
  sources    jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND octet_length(sources::text) <= 65536),
  as_of      jsonb NOT NULL CHECK (jsonb_typeof(as_of) = 'object' AND octet_length(as_of::text) <= 1024),
  PRIMARY KEY (company, week),
  FOREIGN KEY (made_by, company) REFERENCES wf.ws_users (id, company)
);

CREATE TABLE wf.ws_find_cases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company      text NOT NULL REFERENCES wf.ws_companies (project_id),
  kind         text NOT NULL CHECK (kind IN ('overdue', 'idle', 'twice', 'dearer', 'below_cost')),
  key          text NOT NULL CHECK (length(key) BETWEEN 1 AND 1000),
  body         jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 65536),
  amount       bigint NOT NULL CHECK (amount >= 0),  -- paise, in the newest list; 0 when it is not there any more
  peak         bigint NOT NULL CHECK (peak >= amount),
  first_week   date NOT NULL,
  first_amount bigint NOT NULL,
  seen         jsonb NOT NULL DEFAULT '[]',          -- the amount of each week, the last 60
  gone_at      timestamptz,
  who          uuid,
  due          date,
  outcome      text CHECK (outcome IN ('promised', 'paid', 'disputed', 'credit_note', 'written_off', 'done', 'not_money')),
  outcome_on   date,
  note         text CHECK (length(note) <= 500),
  CHECK ((outcome = 'promised') IS NOT TRUE OR outcome_on IS NOT NULL),
  FOREIGN KEY (who, company) REFERENCES wf.ws_users (id, company),
  UNIQUE (company, kind, key)
);
CREATE INDEX ws_find_cases_who ON wf.ws_find_cases (company, who) WHERE who IS NOT NULL;

CREATE TABLE wf.ws_find_log (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  case_id    uuid NOT NULL REFERENCES wf.ws_find_cases (id),
  who        uuid NOT NULL,
  before     jsonb NOT NULL,
  after      jsonb NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  undoes     bigint REFERENCES wf.ws_find_log (id),
  undone_by  bigint REFERENCES wf.ws_find_log (id)
);
CREATE INDEX ws_find_log_case ON wf.ws_find_log (case_id, id);
CREATE TRIGGER ws_find_log_append_only BEFORE UPDATE OR DELETE ON wf.ws_find_log FOR EACH ROW EXECUTE FUNCTION wf.ws_changes_append_only();

-- A list an admin does not want counted.
CREATE TABLE wf.ws_find_skipped (file_id uuid PRIMARY KEY REFERENCES wf.ws_files (id), company text NOT NULL REFERENCES wf.ws_companies (project_id));

REVOKE ALL ON wf.ws_find_weeks, wf.ws_find_cases, wf.ws_find_log, wf.ws_find_skipped FROM PUBLIC;

-- ---- the lists ----
CREATE FUNCTION wf.ws_find_sources(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN jsonb_build_object(
    'mark', (SELECT w.mark FROM wf.ws_find_weeks w WHERE w.company = me.company ORDER BY w.week DESC LIMIT 1),
    'week', (SELECT max(w.week) FROM wf.ws_find_weeks w WHERE w.company = me.company),
    'files', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'kind', x.kind, 'department', x.department, 'size', x.size, 'addedAt', x.added_at,
                'skipped', EXISTS (SELECT 1 FROM wf.ws_find_skipped s WHERE s.file_id = x.id)) ORDER BY x.added_at DESC, x.id), '[]')
        FROM (SELECT * FROM wf.ws_files f WHERE f.company = me.company AND f.state = 'active' AND f.kind IN ('csv', 'xlsx') AND wf._ws_in_department(me, f.department)
               ORDER BY f.added_at DESC, f.id LIMIT 60) x));
END $$;

-- One list, still encrypted, for making the figures. That they were made is written in Changes, once.
CREATE FUNCTION wf.ws_find_content(p_token_hash text, p_file uuid)
RETURNS TABLE (company text, blob_id uuid, key_version integer, wrapped bytea, master_version integer, nonce bytea, content bytea, name text, kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); f wf.ws_files;
BEGIN
  PERFORM wf._ws_admin(me);
  f := wf._ws_file(me, p_file);
  IF f.state <> 'active' OR f.kind NOT IN ('csv', 'xlsx') THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN QUERY SELECT b.company, b.id, b.key_version, k.wrapped, k.master_version, b.nonce, b.content, f.name, f.kind
    FROM wf.ws_blobs b JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
   WHERE b.id = f.blob_id AND b.company = me.company;
END $$;

CREATE FUNCTION wf.ws_find_skip(p_token_hash text, p_file uuid, p_skip boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files;
BEGIN
  PERFORM wf._ws_admin(me);
  f := wf._ws_file(me, p_file);
  IF p_skip THEN INSERT INTO wf.ws_find_skipped (file_id, company) VALUES (f.id, me.company) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM wf.ws_find_skipped s WHERE s.file_id = f.id AND s.company = me.company; END IF;
END $$;

-- ---- one week's picture ----
CREATE FUNCTION wf.ws_find_save(p_token_hash text, p_mark text, p_figures jsonb, p_sources jsonb, p_as_of jsonb, p_cases jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_week date := date_trunc('week', clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date; x record; v_kind text;
BEGIN
  PERFORM wf._ws_admin(me);
  IF jsonb_typeof(p_cases) IS DISTINCT FROM 'array' OR jsonb_array_length(p_cases) > 1000 THEN RAISE EXCEPTION 'the figures are not well formed' USING ERRCODE = 'WF153'; END IF;
  BEGIN
    INSERT INTO wf.ws_find_weeks AS w (company, week, made_by, mark, figures, sources, as_of) VALUES (me.company, v_week, me.id, p_mark, p_figures, p_sources, p_as_of)
    ON CONFLICT (company, week) DO UPDATE SET made_at = clock_timestamp(), made_by = excluded.made_by, mark = excluded.mark, figures = excluded.figures, sources = excluded.sources, as_of = excluded.as_of;
    FOR x IN SELECT c->>'kind' AS kind, c->>'key' AS key, (c->>'amount')::bigint AS amount, c - 'kind' - 'key' - 'amount' AS body FROM jsonb_array_elements(p_cases) c LOOP
      INSERT INTO wf.ws_find_cases AS k (company, kind, key, body, amount, peak, first_week, first_amount, seen)
      VALUES (me.company, x.kind, x.key, x.body, x.amount, x.amount, v_week, x.amount, jsonb_build_array(jsonb_build_object('week', v_week, 'amount', x.amount)))
      ON CONFLICT (company, kind, key) DO UPDATE SET body = excluded.body, amount = excluded.amount, peak = greatest(k.peak, excluded.amount), gone_at = NULL, seen = wf._fm_seen(k.seen, v_week, excluded.amount);
    END LOOP;
  EXCEPTION WHEN check_violation OR not_null_violation OR invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'the figures are not well formed' USING ERRCODE = 'WF153';
  END;
  -- Not in the newest list any more. Only where there is a list of that kind, and it was not cut short.
  FOR v_kind IN SELECT jsonb_object_keys(p_as_of) LOOP
    CONTINUE WHEN (SELECT count(*) FROM jsonb_array_elements(p_cases) c WHERE c->>'kind' = v_kind) >= 200;
    UPDATE wf.ws_find_cases k SET amount = 0, gone_at = clock_timestamp(), seen = wf._fm_seen(k.seen, v_week, 0)
     WHERE k.company = me.company AND k.kind = v_kind AND k.gone_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_cases) c WHERE c->>'kind' = k.kind AND c->>'key' = k.key);
  END LOOP;
  PERFORM wf._ws_event(me.company, me.id, NULL, 'find_money_made', NULL);
  PERFORM wf._ws_audit('workspace_find_money', me.company, jsonb_build_object('by', me.id, 'week', v_week, 'cases', jsonb_array_length(p_cases)));
END $$;

CREATE FUNCTION wf._fm_seen(p_seen jsonb, p_week date, p_amount bigint) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_agg(y.v ORDER BY y.v->>'week') FROM (
    SELECT v FROM (SELECT v FROM jsonb_array_elements(p_seen) v WHERE v->>'week' <> p_week::text
                   UNION ALL SELECT jsonb_build_object('week', p_week, 'amount', p_amount)) z ORDER BY v->>'week' DESC LIMIT 60) y
$$;

-- ---- cases ----
CREATE FUNCTION wf._fm_json(k wf.ws_find_cases) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT (k).body || jsonb_build_object('id', (k).id, 'kind', (k).kind, 'amount', (k).amount, 'peak', (k).peak, 'firstWeek', (k).first_week, 'firstAmount', (k).first_amount,
    'seen', (k).seen, 'gone', (k).gone_at, 'who', (SELECT jsonb_build_object('id', u.id, 'name', u.display_name, 'active', u.status = 'active') FROM wf.ws_users u WHERE u.id = (k).who),
    'due', (k).due, 'outcome', (k).outcome, 'outcomeOn', (k).outcome_on, 'note', (k).note)
$$;

-- A case I may see: an admin any, somebody else only one that was given to them.
CREATE FUNCTION wf._fm_case(me wf.ws_users, p_case uuid) RETURNS wf.ws_find_cases
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE k wf.ws_find_cases;
BEGIN
  SELECT * INTO k FROM wf.ws_find_cases x WHERE x.id = p_case AND x.company = me.company AND (me.is_admin OR x.who = me.id);
  IF k.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN k;
END $$;

CREATE FUNCTION wf.ws_find_page(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN jsonb_build_object(
    'weeks', CASE WHEN me.is_admin THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('week', w.week, 'madeAt', w.made_at, 'figures', w.figures, 'sources', w.sources, 'asOf', w.as_of) ORDER BY w.week), '[]')
                FROM wf.ws_find_weeks w WHERE w.company = me.company AND (w.week = (SELECT min(a.week) FROM wf.ws_find_weeks a WHERE a.company = me.company)
                   OR w.week IN (SELECT b.week FROM wf.ws_find_weeks b WHERE b.company = me.company ORDER BY b.week DESC LIMIT 2))) ELSE '[]' END,
    'cases', (SELECT COALESCE(jsonb_agg(wf._fm_json(k) ORDER BY k.amount DESC, k.id), '[]') FROM wf.ws_find_cases k
               WHERE k.company = me.company AND (me.is_admin OR k.who = me.id)
                 AND (k.gone_at IS NULL OR k.outcome IS NOT NULL OR k.kind = 'overdue')),
    'people', CASE WHEN me.is_admin THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.display_name) ORDER BY u.display_name, u.id), '[]')
                FROM wf.ws_users u WHERE u.company = me.company AND u.status = 'active') ELSE '[]' END);
END $$;

CREATE FUNCTION wf.ws_find_case(p_token_hash text, p_case uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); k wf.ws_find_cases := wf._fm_case(me, p_case);
BEGIN
  RETURN jsonb_build_object('case', wf._fm_json(k),
    'asOf', (SELECT w.as_of->>k.kind FROM wf.ws_find_weeks w WHERE w.company = me.company ORDER BY w.week DESC LIMIT 1),
    'people', CASE WHEN me.is_admin THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.display_name) ORDER BY u.display_name, u.id), '[]')
                FROM wf.ws_users u WHERE u.company = me.company AND u.status = 'active') ELSE '[]' END,
    'log', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', l.id, 'at', l.at, 'by', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = l.who),
              'after', l.after || CASE WHEN l.after ? 'who' THEN jsonb_build_object('name', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = (l.after->>'who')::uuid)) ELSE '{}' END,
              'undoes', l.undoes, 'undoneBy', l.undone_by,
              'undo', l.undoes IS NULL AND l.undone_by IS NULL AND (me.is_admin OR l.who = me.id)
                      AND NOT EXISTS (SELECT 1 FROM wf.ws_find_log n WHERE n.case_id = k.id AND n.id > l.id AND n.undoes IS NULL AND n.undone_by IS NULL)) ORDER BY l.id DESC), '[]')
              FROM (SELECT * FROM wf.ws_find_log g WHERE g.case_id = k.id ORDER BY g.id DESC LIMIT 100) l));
END $$;

-- The only writer of what people decide about a case.
CREATE FUNCTION wf._fm_put(me wf.ws_users, k wf.ws_find_cases, p_after jsonb, p_undoes bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_before jsonb; v_id bigint;
BEGIN
  SELECT jsonb_object_agg(e.key, COALESCE(to_jsonb(k)->e.key, 'null')) INTO v_before FROM jsonb_object_keys(p_after) e(key);
  IF v_before = p_after THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_find_cases c SET
      who = CASE WHEN p_after ? 'who' THEN (p_after->>'who')::uuid ELSE c.who END, due = CASE WHEN p_after ? 'due' THEN (p_after->>'due')::date ELSE c.due END,
      outcome = CASE WHEN p_after ? 'outcome' THEN p_after->>'outcome' ELSE c.outcome END, outcome_on = CASE WHEN p_after ? 'outcome_on' THEN (p_after->>'outcome_on')::date ELSE c.outcome_on END,
      note = CASE WHEN p_after ? 'note' THEN p_after->>'note' ELSE c.note END WHERE c.id = k.id;
  INSERT INTO wf.ws_find_log (company, case_id, who, before, after, undoes) VALUES (me.company, k.id, me.id, v_before, p_after, p_undoes) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_find_give(p_token_hash text, p_case uuid, p_user uuid, p_due date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); k wf.ws_find_cases;
BEGIN
  PERFORM wf._ws_admin(me);
  k := wf._fm_case(me, p_case);
  IF p_user IS NOT NULL AND NOT EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = p_user AND u.company = me.company AND u.status = 'active') THEN
    RAISE EXCEPTION 'choose somebody of your company' USING ERRCODE = 'WF153';
  END IF;
  IF p_due IS NOT NULL AND (p_user IS NULL OR p_due < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date) THEN RAISE EXCEPTION 'choose a day that has not passed' USING ERRCODE = 'WF153'; END IF;
  PERFORM wf._fm_put(me, k, jsonb_build_object('who', p_user, 'due', p_due), NULL);
  -- Never what it is about: the notice stands on every page.
  IF p_user IS NOT NULL AND p_user IS DISTINCT FROM me.id AND p_user IS DISTINCT FROM k.who THEN
    PERFORM wf._ws_notify(p_user, 'find_money_case', 'You were given a case in Find my money.');
  END IF;
END $$;

CREATE FUNCTION wf.ws_find_say(p_token_hash text, p_case uuid, p_outcome text, p_on date, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); k wf.ws_find_cases := wf._fm_case(me, p_case); v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF COALESCE(p_outcome IN ('promised', 'paid', 'disputed', 'credit_note', 'written_off', 'done', 'not_money'), false) IS NOT TRUE OR length(v_note) > 500
     OR (p_outcome = 'promised' AND (p_on IS NULL OR p_on < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date)) OR (p_outcome IN ('promised', 'paid', 'credit_note', 'disputed', 'written_off') AND k.kind = 'idle' AND p_outcome <> 'written_off') THEN
    RAISE EXCEPTION 'say what came of it' USING ERRCODE = 'WF153';
  END IF;
  -- What is not counted, or given up, is an admin's word.
  IF p_outcome IN ('written_off', 'not_money') THEN PERFORM wf._ws_admin(me); END IF;
  PERFORM wf._fm_put(me, k, jsonb_build_object('outcome', p_outcome, 'outcome_on', CASE WHEN p_outcome = 'promised' THEN p_on END, 'note', v_note), NULL);
END $$;

CREATE FUNCTION wf.ws_find_undo(p_token_hash text, p_log bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.ws_find_log; k wf.ws_find_cases; v_id bigint;
BEGIN
  SELECT * INTO l FROM wf.ws_find_log x WHERE x.id = p_log AND x.company = me.company;
  IF l.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  k := wf._fm_case(me, l.case_id);
  IF NOT me.is_admin AND l.who <> me.id THEN RAISE EXCEPTION 'only a company admin may do this' USING ERRCODE = 'WF152'; END IF;
  IF l.undone_by IS NOT NULL OR l.undoes IS NOT NULL OR EXISTS (SELECT 1 FROM wf.ws_find_log n WHERE n.case_id = k.id AND n.id > l.id AND n.undoes IS NULL AND n.undone_by IS NULL) THEN
    RAISE EXCEPTION 'something was said after it' USING ERRCODE = 'WF157';
  END IF;
  v_id := wf._fm_put(me, k, l.before, l.id);
  UPDATE wf.ws_find_log SET undone_by = v_id WHERE id = l.id;
  RETURN k.id;
END $$;

-- For Home: an admin's figures, and for everybody how many cases wait for them.
CREATE FUNCTION wf.ws_find_home(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN jsonb_build_object(
    'figures', CASE WHEN me.is_admin THEN (SELECT w.figures FROM wf.ws_find_weeks w WHERE w.company = me.company ORDER BY w.week DESC LIMIT 1) END,
    'mine', (SELECT count(*) FROM wf.ws_find_cases k WHERE k.company = me.company AND k.who = me.id AND k.gone_at IS NULL AND (k.outcome IS NULL OR k.outcome IN ('promised', 'disputed'))),
    'broken', CASE WHEN me.is_admin THEN (SELECT count(*) FROM wf.ws_find_cases k WHERE k.company = me.company AND k.gone_at IS NULL AND k.outcome = 'promised'
                AND k.outcome_on < (SELECT (w.as_of->>k.kind)::date FROM wf.ws_find_weeks w WHERE w.company = me.company ORDER BY w.week DESC LIMIT 1)) ELSE 0 END);
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^(_fm_|ws_find_)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig); END IF;
  END LOOP;
END $$;
