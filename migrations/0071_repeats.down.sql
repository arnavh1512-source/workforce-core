-- Takes 0071 back. What was noticed, and which regular job had been taken over, is forgotten; the regular
-- jobs themselves stay as ordinary regular work. The Agent Maker's functions can be called again.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^ws_(owner_)?maker_' LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', f.sig, CASE WHEN f.proname ~ '^ws_owner_' THEN 'wf_human' ELSE 'wf_member' END);
  END LOOP;
END $$;

DROP TRIGGER workspace_repeat_ended ON wf.ws_schedules;
-- _wr_about, as it was
CREATE OR REPLACE FUNCTION wf._wr_about(a wf.ws_asks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('title', r.title, 'asked', o.question, 'text', left(COALESCE(r.edited->>'answer', r.answer) || COALESCE((
           SELECT string_agg(E'\n\n## ' || (s->>'heading') || E'\n' || (s->>'text'), '' ORDER BY n) FROM jsonb_array_elements(r.sections) WITH ORDINALITY AS x(s, n)), ''), 20000))
    FROM wf.ws_results r JOIN wf.ws_errands e ON e.id = r.errand_id
    LEFT JOIN wf.ws_asks o ON e.maker = 'ask' AND o.company = e.company AND e.ref = o.id::text || '/' || o.returns
   WHERE r.id = (a).about_result AND r.company = (a).company AND r.removed_at IS NULL
     -- An answer for admins is handed on only to work that is for admins too.
     AND (NOT r.admins_only OR (a).admins_only)
$$;

-- ws_result, as it was
CREATE OR REPLACE FUNCTION wf.ws_result(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results;
BEGIN
  r := wf._rs_mine(me, p_result);
  PERFORM wf._ws_note_admin_view(me, r.department);
  RETURN wf._rs_row(r) || jsonb_build_object('answer', r.answer, 'saving', r.saving, 'nextStep', r.next_step, 'sources', r.sources, 'sections', r.sections,
    'table', r.tbl, 'edited', r.edited, 'decidedBy', wf._rs_person(r.company, r.decided_by), 'decidedAt', r.decided_at,
    'receipt', (SELECT x.id FROM wf.ws_receipts x WHERE x.result_id = r.id),
    'history', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'at', c.at, 'action', c.action, 'note', CASE WHEN c.action = 'asked' AND NOT me.is_admin AND EXISTS (SELECT 1 FROM wf.ws_asks q WHERE q.about_result = r.id AND q.admins_only AND q.asked_by = c.who) THEN NULL ELSE c.note END, 'by', wf._rs_person(c.company, c.who),
                   'undoes', c.undoes, 'undoneBy', c.undone_by) ORDER BY c.id DESC), '[]') FROM wf.ws_result_changes c WHERE c.result_id = r.id));
END $$;

-- ws_schedules, as it was
CREATE OR REPLACE FUNCTION wf.ws_schedules(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'department', s.department, 'departmentName', wf._ws_department_name(s.company, s.department),
            'question', s.question, 'every', s.every, 'day', s.day) ORDER BY s.created_at), '[]')
            FROM wf.ws_schedules s WHERE s.company = me.company AND s.ended_at IS NULL AND NOT s.advisor AND wf._ws_in_department(me, s.department));
END $$;

-- wc_schedules, as it was
CREATE OR REPLACE FUNCTION wf.wc_schedules(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_schedules; today date := (COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'Asia/Kolkata')::date; v_period text; v_due date; n integer := 0; c integer;
BEGIN
  PERFORM wf._stop_lock();
  FOR s IN SELECT x.* FROM wf.ws_schedules x JOIN wf.ws_companies co ON co.project_id = x.company
           WHERE x.ended_at IS NULL AND co.disabled_at IS NULL AND NOT wf._stopped(x.company) AND NOT wf._ws_off(x.company, x.department) ORDER BY x.id FOR UPDATE OF x SKIP LOCKED LOOP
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

DROP FUNCTION wf.ws_owner_repeats(text);
DROP FUNCTION wf.ws_repeat_now(text, uuid);
DROP FUNCTION wf._rp_run(wf.ws_schedules, timestamptz);
DROP FUNCTION wf._rp_ask(wf.ws_repeats, wf.ws_schedules, text);
DROP FUNCTION wf.workspace_repeat_ended();
DROP FUNCTION wf.ws_repeat_stop(text, uuid);
DROP FUNCTION wf._rp_end(uuid, text);
DROP FUNCTION wf.ws_repeat_take(text, uuid, text, integer);
DROP FUNCTION wf.ws_repeat_company(text, boolean);
DROP FUNCTION wf.ws_repeat_switch(text, boolean);
DROP FUNCTION wf.ws_repeat_dismiss(text, uuid, text);
DROP FUNCTION wf.ws_repeat_answer(text, uuid, text, text, text);
DROP FUNCTION wf._rp_mine(wf.ws_users, uuid);
DROP FUNCTION wf.ws_repeats(text);
DROP FUNCTION wf.ws_repeat_card(text, uuid);
DROP FUNCTION wf.ws_repeat_plan(text);
DROP FUNCTION wf.ws_repeat_note(text, jsonb);
DROP FUNCTION wf.ws_repeat_look(text);
DROP FUNCTION wf._rp_card(wf.ws_repeats);
DROP FUNCTION wf._rp_ready(wf.ws_repeats, jsonb);
DROP FUNCTION wf._rp_facts(wf.ws_repeats);
DROP FUNCTION wf._rp_files(wf.ws_repeats);
DROP FUNCTION wf._rp_result(wf.ws_asks);
DROP FUNCTION wf._rp_stem(text);
DROP FUNCTION wf._rp_counts(wf.ws_users, wf.ws_asks);
DROP FUNCTION wf._rp_off(wf.ws_users);
DROP FUNCTION wf._rp_me(text, boolean);
DROP TABLE wf.ws_repeat_companies, wf.ws_repeat_people, wf.ws_repeats;
DROP INDEX wf.ws_asks_mine;
ALTER TABLE wf.ws_results DROP COLUMN opened_at;
