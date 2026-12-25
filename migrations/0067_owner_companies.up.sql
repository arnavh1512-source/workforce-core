-- 0067: the app's owner runs the companies (ADR-0080).
--   * A department can be switched off (ws_departments.off_at). Nothing is deleted. Off means
--     hidden: wf._ws_in_department, which every "may I open this department" check goes through,
--     says no; the functions that read the table themselves are replaced here, each from its last
--     version (named above each one).
--   * New, for the operator (wf_human) only: ws_owner_department_set, ws_owner_create_company_with,
--     ws_owner_overview, ws_owner_company_work. The last two give counts only: never a question,
--     an answer, a file name, a person or an amount spent.
--   * Error codes: WF330  at least one department must stay on.
-- Rollback: the matching down file. It switches every department on again.

ALTER TABLE wf.ws_departments ADD COLUMN off_at timestamptz;
ALTER TABLE wf.ws_departments ADD CONSTRAINT ws_departments_outcome_on CHECK (slug <> 'outcome' OR off_at IS NULL);

CREATE FUNCTION wf._ws_off(p_company text, p_slug text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = p_company AND d.slug = p_slug AND d.off_at IS NOT NULL)
$$;

-- _ws_in_department: from 0036
CREATE OR REPLACE FUNCTION wf._ws_in_department(me wf.ws_users, p_slug text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = (me).company AND d.slug = p_slug AND d.off_at IS NULL
    AND ((me).is_admin OR EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = (me).id AND m.department = d.slug)))
$$;

-- ws_me: from 0036
CREATE OR REPLACE FUNCTION wf.ws_me(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN jsonb_build_object('userId', me.id, 'company', me.company, 'email', me.email, 'name', me.display_name, 'isAdmin', me.is_admin,
    'companyName', (SELECT c.name FROM wf.ws_companies c WHERE c.project_id = me.company),
    'csrf', (SELECT s.csrf FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash),
    'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name) ORDER BY d.position), '[]')
                      FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug)),
    -- Switched off (0067): names only, so that the history still reads and a person knows why theirs is gone.
    'offDepartments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name, 'mine',
                          EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = me.id AND m.department = d.slug)) ORDER BY d.position), '[]')
                         FROM wf.ws_departments d WHERE d.company = me.company AND d.off_at IS NOT NULL));
END $$;

-- ws_list_users: from 0036
CREATE OR REPLACE FUNCTION wf.ws_list_users(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email, 'name', u.display_name, 'isAdmin', u.is_admin,
            'status', u.status, 'departments', (SELECT COALESCE(jsonb_agg(m.department ORDER BY m.department), '[]') FROM wf.ws_memberships m WHERE m.user_id = u.id AND NOT wf._ws_off(u.company, m.department))) ORDER BY u.email), '[]')
            FROM wf.ws_users u WHERE u.company = me.company);
END $$;

-- _ws_slugs: from 0036
CREATE OR REPLACE FUNCTION wf._ws_slugs(p_company text, p_departments text[]) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p_departments IS NULL THEN RAISE EXCEPTION 'say which departments (it may be none)' USING ERRCODE = 'WF153'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_departments) x(slug)
              WHERE NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = p_company AND d.slug = x.slug AND d.off_at IS NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  RETURN ARRAY(SELECT DISTINCT x.slug FROM unnest(p_departments) x(slug) ORDER BY 1);
END $$;

-- ws_set_departments: from 0036
CREATE OR REPLACE FUNCTION wf.ws_set_departments(p_token_hash text, p_user uuid, p_departments text[]) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  RETURN wf._ws_change(me, 'departments', u.id, jsonb_build_object('departments', to_jsonb(ARRAY(SELECT x.slug FROM (SELECT unnest(wf._ws_slugs(me.company, p_departments)) AS slug
      -- What is switched off is not on the form: the person keeps it.
      UNION SELECT m.department FROM wf.ws_memberships m WHERE m.user_id = u.id AND wf._ws_off(me.company, m.department)) x ORDER BY 1))), NULL);
END $$;

-- ws_owner_companies: from 0036
CREATE OR REPLACE FUNCTION wf.ws_owner_companies() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.project_id, 'name', c.name, 'createdAt', c.created_at, 'disabled', c.disabled_at IS NOT NULL,
    'departments', (SELECT count(*) FROM wf.ws_departments d WHERE d.company = c.project_id AND d.off_at IS NULL),
    'active', (SELECT count(*) FROM wf.ws_users u WHERE u.company = c.project_id AND u.status = 'active'),
    'invited', (SELECT count(*) FROM wf.ws_users u WHERE u.company = c.project_id AND u.status = 'invited'),
    'switchedOff', (SELECT count(*) FROM wf.ws_users u WHERE u.company = c.project_id AND u.status = 'disabled'),
    'admins', wf._ws_admins(c.project_id),
    'invitedAdmins', (SELECT COALESCE(jsonb_agg(jsonb_build_object('email', u.email, 'name', u.display_name, 'status', u.status) ORDER BY u.created_at), '[]')
                        FROM wf.ws_users u WHERE u.company = c.project_id AND u.invited_by_owner)
    ) ORDER BY c.project_id), '[]')
    FROM wf.ws_companies c
$$;

-- ws_file_move: from 0037
CREATE OR REPLACE FUNCTION wf.ws_file_move(p_token_hash text, p_file uuid, p_department text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file_active(me, p_file);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = p_department AND d.off_at IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF NOT wf._ws_in_department(me, p_department) THEN RAISE EXCEPTION 'you are not in that department' USING ERRCODE = 'WF160'; END IF;
  RETURN wf._ws_file_apply(me, f, 'moved', jsonb_build_object('department', p_department), NULL);
END $$;

-- _ws_suggestion: from 0041
CREATE OR REPLACE FUNCTION wf._ws_suggestion(me wf.ws_users, p_suggestion uuid) RETURNS wf.ws_suggestions
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_suggestions;
BEGIN
  SELECT * INTO s FROM wf.ws_suggestions x WHERE x.id = p_suggestion AND x.company = me.company;
  IF s.id IS NULL OR wf._ws_off(s.company, s.department) OR wf._ws_off(s.company, s.target) OR NOT COALESCE(s.only_for = me.id, wf._ws_in_department(me, s.department)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  RETURN s;
END $$;

-- _ws_question: from 0041
CREATE OR REPLACE FUNCTION wf._ws_question(me wf.ws_users, p_question uuid) RETURNS wf.ws_questions
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE q wf.ws_questions;
BEGIN
  SELECT * INTO q FROM wf.ws_questions x WHERE x.id = p_question AND x.company = me.company;
  IF q.id IS NULL OR wf._ws_off(q.company, q.department) OR NOT COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF q.state <> 'open' OR q.released_at IS NULL THEN RAISE EXCEPTION 'the question is not open' USING ERRCODE = 'WF183'; END IF;
  RETURN q;
END $$;

-- _ws_item_json: from 0041
CREATE OR REPLACE FUNCTION wf._ws_item_json(i wf.ws_inbox_items) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (i).id, 'department', (i).department, 'departmentName', wf._ws_department_name((i).company, (i).department), 'chosen', (i).chosen,
    'name', (i).name, 'kind', (i).kind, 'size', (i).size, 'addedAt', (i).added_at, 'state', (i).state, 'file', (i).placed_file,
    'job', (SELECT j.state FROM wf.ws_agent_jobs j WHERE j.item_id = (i).id ORDER BY j.created_at DESC, j.id LIMIT 1),
    'unreadable', (SELECT j.unreadable FROM wf.ws_agent_jobs j WHERE j.item_id = (i).id ORDER BY j.created_at DESC, j.id LIMIT 1),
    'suggestion', (SELECT s.id FROM wf.ws_suggestions s WHERE s.item_id = (i).id AND s.state = 'waiting' AND NOT (wf._ws_off(s.company, s.department) OR wf._ws_off(s.company, s.target))),
    'question', (SELECT q.id FROM wf.ws_agent_jobs j JOIN wf.ws_question_jobs l ON l.job_id = j.id JOIN wf.ws_questions q ON q.id = l.question_id
                  WHERE j.item_id = (i).id AND j.state = 'asked' AND q.state = 'open' AND NOT wf._ws_off(q.company, q.department) LIMIT 1))
$$;

-- ws_suggestions: from 0041
CREATE OR REPLACE FUNCTION wf.ws_suggestions(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  IF p_department IS NOT NULL THEN d := wf._ws_require_department(me, p_department); END IF;
  RETURN (SELECT COALESCE(jsonb_agg(wf._ws_suggestion_json(x.s) ORDER BY x.first DESC, (x.s).created_at DESC, (x.s).id), '[]') FROM (
    SELECT s AS s, s.state = 'waiting' AS first FROM wf.ws_suggestions s
     WHERE s.company = me.company AND COALESCE(s.only_for = me.id, wf._ws_in_department(me, s.department))
       AND (d.slug IS NULL OR s.department = d.slug) AND s.state <> 'expired' AND NOT (wf._ws_off(s.company, s.department) OR wf._ws_off(s.company, s.target))
     ORDER BY 2 DESC, s.created_at DESC, s.id LIMIT 100) x);
END $$;

-- ws_questions: from 0041
CREATE OR REPLACE FUNCTION wf.ws_questions(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d record;
BEGIN
  FOR d IN SELECT DISTINCT q.department FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NULL AND NOT wf._ws_off(q.company, q.department)
             AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department)) ORDER BY 1 LOOP
    PERFORM wf._ws_questions_release(me.company, d.department);
  END LOOP;
  RETURN jsonb_build_object(
    'held', (SELECT count(*) FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NULL AND NOT wf._ws_off(q.company, q.department)
               AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department))),
    'questions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q.id, 'agent', wf._ws_agent_name(q.agent), 'text', q.text,
        'department', wf._ws_department_name(q.company, q.department), 'item', q.item_id,
        'file', (SELECT i.name FROM wf.ws_inbox_items i WHERE i.id = q.item_id),
        'options', (SELECT jsonb_agg(jsonb_build_object('slug', o.slug, 'name', wf._ws_department_name(q.company, o.slug),
                       'mine', EXISTS (SELECT 1 FROM wf.ws_inbox_items i WHERE i.id = q.item_id
                                  AND CASE WHEN i.chosen THEN o.slug = i.department ELSE wf._ws_in_department(me, o.slug) END)) ORDER BY o.n)
                      FROM unnest(q.options) WITH ORDINALITY o(slug, n) WHERE NOT wf._ws_off(q.company, o.slug))) ORDER BY q.usefulness DESC, q.created_at, q.id), '[]')
      FROM (SELECT * FROM wf.ws_questions x WHERE x.company = me.company AND x.state = 'open' AND x.released_at IS NOT NULL AND NOT wf._ws_off(x.company, x.department)
              AND (x.snoozed_until IS NULL OR x.snoozed_until <= clock_timestamp())
              AND COALESCE(x.only_for = me.id, wf._ws_in_department(me, x.department))
             ORDER BY x.usefulness DESC, x.created_at, x.id LIMIT 100) q));
END $$;

-- ws_question_answer: from 0041
CREATE OR REPLACE FUNCTION wf.ws_question_answer(p_token_hash text, p_question uuid, p_answer text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); q wf.ws_questions;
BEGIN
  q := wf._ws_question(me, p_question);
  IF p_answer IS NULL OR wf._ws_off(me.company, p_answer) OR NOT p_answer = ANY (q.options) THEN RAISE EXCEPTION 'choose one of the answers' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_questions SET state = 'answered', answer = p_answer, answered_by = me.id, answered_at = clock_timestamp() WHERE id = q.id;
  UPDATE wf.ws_agent_jobs j SET state = 'queued', answer = p_answer, attempts = 0, finished_at = NULL
    FROM wf.ws_question_jobs l WHERE l.question_id = q.id AND j.id = l.job_id AND j.state = 'asked';
  PERFORM wf._ws_audit('workspace_question_answered', me.company, jsonb_build_object('question', q.id, 'by', me.id));
END $$;

-- ws_agent_counts: from 0041
CREATE OR REPLACE FUNCTION wf.ws_agent_counts(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d record;
BEGIN
  FOR d IN SELECT DISTINCT q.department FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NULL AND NOT wf._ws_off(q.company, q.department)
             AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department)) ORDER BY 1 LOOP
    PERFORM wf._ws_questions_release(me.company, d.department);
  END LOOP;
  RETURN jsonb_build_object(
    'suggestions', (SELECT count(*) FROM wf.ws_suggestions s WHERE s.company = me.company AND s.state = 'waiting' AND NOT (wf._ws_off(s.company, s.department) OR wf._ws_off(s.company, s.target))
                      AND COALESCE(s.only_for = me.id, wf._ws_in_department(me, s.department))),
    'questions', (SELECT count(*) FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NOT NULL AND NOT wf._ws_off(q.company, q.department)
                      AND (q.snoozed_until IS NULL OR q.snoozed_until <= clock_timestamp())
                      AND COALESCE(q.only_for = me.id, wf._ws_in_department(me, q.department))));
END $$;

-- ws_guide_search: from 0041
CREATE OR REPLACE FUNCTION wf.ws_guide_search(p_token_hash text, p_words text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); w text[]; d record; v_out jsonb;
BEGIN
  SELECT array_agg(lower(x)) INTO w FROM (SELECT x FROM unnest(p_words) x WHERE length(x) BETWEEN 2 AND 40 LIMIT 8) y;
  IF w IS NULL THEN RETURN '{"files": [], "parcels": [], "suggestions": [], "questions": [], "inbox": []}'; END IF;
  SELECT jsonb_build_object(
    'files', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'title', f.name, 'department', f.department, 'where', wf._ws_department_name(f.company, f.department)) ORDER BY f.added_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_files x WHERE x.company = me.company AND x.state = 'active' AND wf._ws_in_department(me, x.department)
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.name)) > 0) ORDER BY x.added_at DESC LIMIT 10) f),
    'parcels', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'department', NULL,
                 'where', wf._ws_department_name(p.company, p.from_department) || ' to ' || wf._ws_department_name(p.company, p.to_department)) ORDER BY p.sent_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_parcels x WHERE x.company = me.company
               AND (wf._ws_in_department(me, x.from_department) OR (x.status <> 'withdrawn' AND wf._ws_in_department(me, x.to_department)))
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.title)) > 0) ORDER BY x.sent_at DESC LIMIT 10) p),
    'suggestions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'title', s.new_name, 'department', NULL, 'where', wf._ws_department_name(s.company, s.target)) ORDER BY s.created_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_suggestions x WHERE x.company = me.company AND COALESCE(x.only_for = me.id, wf._ws_in_department(me, x.department)) AND x.state = 'waiting' AND NOT (wf._ws_off(x.company, x.department) OR wf._ws_off(x.company, x.target))
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.new_name)) > 0) ORDER BY x.created_at DESC LIMIT 10) s),
    'questions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q.id, 'title', q.name, 'department', NULL, 'where', wf._ws_department_name(q.company, q.department)) ORDER BY q.created_at DESC), '[]')
       FROM (SELECT x.*, i.name FROM wf.ws_questions x JOIN wf.ws_inbox_items i ON i.id = x.item_id WHERE x.company = me.company AND x.state = 'open' AND x.released_at IS NOT NULL AND NOT wf._ws_off(x.company, x.department)
               AND COALESCE(x.only_for = me.id, wf._ws_in_department(me, x.department))
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(i.name || ' ' || x.text)) > 0) ORDER BY x.created_at DESC LIMIT 10) q),
    'inbox', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.name, 'department', NULL, 'where', 'your Inbox') ORDER BY i.added_at DESC), '[]')
       FROM (SELECT * FROM wf.ws_inbox_items x WHERE x.company = me.company AND x.owner = me.id AND x.state = 'waiting'
               AND EXISTS (SELECT 1 FROM unnest(w) k WHERE position(k IN lower(x.name)) > 0) ORDER BY x.added_at DESC LIMIT 10) i))
    INTO v_out;
  FOR d IN SELECT DISTINCT x->>'department' AS slug FROM jsonb_array_elements(v_out->'files') x LOOP
    PERFORM wf._ws_note_admin_view(me, d.slug);
  END LOOP;
  RETURN v_out;
END $$;

-- wa_job_suggest: from 0041
CREATE OR REPLACE FUNCTION wf.wa_job_suggest(p_job uuid, p_fence bigint, p_target text, p_name text, p_why text, p_sureness text, p_missing text[],
  p_version text, p_model text, p_cost numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs := wf._wa_job(p_job, p_fence); i wf.ws_inbox_items; u wf.ws_users; s wf.ws_suggestions;
        v_own boolean; v_from text; v_name text; v_missing text[]; v_auto boolean := false;
BEGIN
  SELECT * INTO i FROM wf.ws_inbox_items t WHERE t.id = j.item_id;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = i.owner;
  IF i.state <> 'waiting' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF182'; END IF;
  IF NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = j.company AND d.slug = p_target AND d.off_at IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  v_name := wf._ws_file_name(p_name);
  IF NOT wf._ws_file_ending_ok(v_name, i.kind) THEN RAISE EXCEPTION 'the name must end like its kind' USING ERRCODE = 'WF163'; END IF;
  SELECT COALESCE(array_agg(wf._ws_agent_text(m, 60)), '{}') INTO v_missing FROM unnest(COALESCE(p_missing, '{}')) m;
  v_own := CASE WHEN i.chosen THEN p_target = i.department ELSE wf._ws_in_department(u, p_target) END;
  v_from := CASE WHEN v_own THEN p_target WHEN i.chosen THEN i.department
                 ELSE COALESCE((SELECT d.slug FROM wf.ws_departments d WHERE d.company = j.company AND d.off_at IS NULL AND wf._ws_member_of(u.id, d.slug) ORDER BY d.position LIMIT 1), i.department) END;
  UPDATE wf.ws_suggestions SET state = 'expired' WHERE item_id = i.id AND state = 'waiting';
  INSERT INTO wf.ws_suggestions (company, department, only_for, agent, kind, job_id, item_id, target, new_name, why, sureness, missing)
  VALUES (j.company, v_from, i.owner, j.agent, CASE WHEN v_own THEN 'file_place' ELSE 'file_send_by_courier' END, j.id, i.id,
          p_target, v_name, wf._ws_agent_text(p_why, 400), p_sureness, v_missing)
  RETURNING * INTO s;
  UPDATE wf.ws_agent_jobs SET state = 'done', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp(),
         version = p_version, model = p_model, cost_usd = COALESCE(p_cost, 0) WHERE id = j.id;
  PERFORM wf._ws_audit('workspace_suggestion_made', j.company, jsonb_build_object('suggestion', s.id, 'job', j.id, 'agent', j.agent));
  -- The permission is read here, under the company's lock: one withdrawn a moment ago is gone.
  IF s.kind = 'file_place' AND s.sureness = 'sure' AND cardinality(v_missing) = 0 AND u.status = 'active'
     AND wf._ws_member_of(u.id, p_target)
     AND EXISTS (SELECT 1 FROM wf.ws_agent_permissions p WHERE p.company = j.company AND p.department = p_target AND p.agent = j.agent
                   AND p.kind = s.kind AND p.withdrawn_at IS NULL) THEN
    BEGIN
      PERFORM wf._ws_suggestion_apply(u, s, 'done', true);
      v_auto := true;
    EXCEPTION WHEN OTHERS THEN
      v_auto := false;  -- it stays in the Inbox with the suggestion waiting
    END;
    IF v_auto THEN
      PERFORM wf._ws_parcel_notice(u.id, 'agent_filed', 'The ' || wf._ws_agent_name(j.agent) || ' filed a file of yours into '
        || wf._ws_department_name(j.company, p_target) || ' without asking, as your admin allows. You can undo it under Suggestions.');
    END IF;
  END IF;
  RETURN jsonb_build_object('suggestion', s.id, 'automatic', v_auto);
END $$;

-- wa_job_ask: from 0041
CREATE OR REPLACE FUNCTION wf.wa_job_ask(p_job uuid, p_fence bigint, p_text text, p_options text[], p_usefulness integer, p_result jsonb,
  p_version text, p_model text, p_cost numeric) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs := wf._wa_job(p_job, p_fence); i wf.ws_inbox_items; v_text text; v_print text; v_id uuid;
BEGIN
  SELECT * INTO i FROM wf.ws_inbox_items t WHERE t.id = j.item_id;
  IF i.state <> 'waiting' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF182'; END IF;
  v_text := wf._ws_agent_text(p_text, 300);
  IF NOT wf._ws_question_ok(v_text) THEN RAISE EXCEPTION 'a question may not ask for that' USING ERRCODE = 'WF184'; END IF;
  IF p_options IS NULL OR cardinality(p_options) NOT BETWEEN 1 AND 3
     OR EXISTS (SELECT 1 FROM unnest(p_options) o WHERE NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = j.company AND d.slug = o AND d.off_at IS NULL)) THEN
    RAISE EXCEPTION 'the answers are not well formed' USING ERRCODE = 'WF153';
  END IF;
  v_print := encode(sha256(convert_to(v_text || '|' || array_to_string(p_options, ',') || '|' || (SELECT b.sha256 FROM wf.ws_blobs b WHERE b.id = i.blob_id), 'UTF8')), 'hex');
  SELECT q.id INTO v_id FROM wf.ws_questions q WHERE q.company = j.company AND q.department = j.department AND q.only_for = i.owner AND q.fingerprint = v_print AND q.state = 'open';
  IF v_id IS NULL THEN
    INSERT INTO wf.ws_questions (company, department, only_for, agent, item_id, text, options, usefulness, fingerprint)
    VALUES (j.company, j.department, i.owner, j.agent, i.id, v_text, p_options, p_usefulness, v_print) RETURNING id INTO v_id;
  END IF;
  INSERT INTO wf.ws_question_jobs (question_id, job_id) VALUES (v_id, j.id)
    ON CONFLICT (job_id) DO UPDATE SET question_id = EXCLUDED.question_id;
  UPDATE wf.ws_agent_jobs SET state = 'asked', masked_text = NULL, lease_until = NULL, result = p_result, version = p_version, model = p_model,
         cost_usd = COALESCE(p_cost, 0) WHERE id = j.id;
  PERFORM wf._ws_questions_release(j.company, j.department);
  PERFORM wf._ws_audit('workspace_question_asked', j.company, jsonb_build_object('question', v_id, 'job', j.id, 'agent', j.agent));
  RETURN v_id;
END $$;

-- ws_maker_switch_on: from 0043
CREATE OR REPLACE FUNCTION wf.ws_maker_switch_on(p_token_hash text, p_agent uuid, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); a wf.ws_made_agents; r wf.ws_agent_requests; v_version integer;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._wm_hold_money((wf._wm_agent(me, p_agent)).request_id);
  a := wf._wm_agent(me, p_agent);
  r := wf._wm_request(me, a.request_id);
  IF a.state = 'removed' THEN RAISE EXCEPTION 'not possible for this agent now' USING ERRCODE = 'WF218'; END IF;
  SELECT max(v.version) INTO v_version FROM wf.ws_agent_versions v WHERE v.agent_id = a.id AND v.approved_at IS NOT NULL;
  IF v_version IS NULL THEN RAISE EXCEPTION 'not approved yet' USING ERRCODE = 'WF216'; END IF;
  IF p_department IS NOT NULL AND wf._ws_off(me.company, p_department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF p_department IS NULL OR NOT p_department = ANY (r.departments) THEN RAISE EXCEPTION 'beyond the departments that were confirmed' USING ERRCODE = 'WF214'; END IF;
  IF a.state = 'live' AND a.live_version = v_version AND a.department = p_department THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_made_agents SET state = 'live', department = p_department,
    previous_version = CASE WHEN live_version IS NOT NULL AND live_version <> v_version THEN live_version ELSE previous_version END,
    suggest_until = CASE WHEN live_version IS DISTINCT FROM v_version THEN clock_timestamp() + interval '14 days' ELSE suggest_until END,
    live_version = v_version, switched_on_at = COALESCE(switched_on_at, clock_timestamp()) WHERE id = a.id;
  PERFORM wf._wm_history(me, 'agent_switched_on', r, p_department);
  PERFORM wf._wm_tell(me.company, wf._wm_name(r) || ' is switched on. For the first two weeks everything it does is a suggestion.');
END $$;

-- ws_maker_act: from 0043
CREATE OR REPLACE FUNCTION wf.ws_maker_act(p_token_hash text, p_agent uuid, p_act text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); a wf.ws_made_agents; r wf.ws_agent_requests;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._wm_hold_money((wf._wm_agent(me, p_agent)).request_id);
  a := wf._wm_agent(me, p_agent);
  r := wf._wm_request(me, a.request_id);
  IF a.department IS NOT NULL AND wf._ws_off(me.company, a.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF p_act = 'pause' AND a.state = 'live' THEN
    UPDATE wf.ws_made_agents SET state = 'paused' WHERE id = a.id;
  ELSIF p_act = 'resume' AND a.state = 'paused' THEN
    UPDATE wf.ws_made_agents SET state = 'live' WHERE id = a.id;
  ELSIF p_act = 'undo' AND a.state IN ('live', 'paused') AND a.previous_version IS NOT NULL THEN
    UPDATE wf.ws_made_agents SET state = 'live', live_version = a.previous_version, previous_version = a.live_version WHERE id = a.id;
  ELSIF p_act = 'remove' AND a.state <> 'removed' THEN
    UPDATE wf.ws_made_agents SET state = 'removed' WHERE id = a.id;
  ELSE
    RAISE EXCEPTION 'not possible for this agent now' USING ERRCODE = 'WF218';
  END IF;
  PERFORM wf._wm_history(me, CASE p_act WHEN 'pause' THEN 'agent_paused' WHEN 'resume' THEN 'agent_resumed' WHEN 'undo' THEN 'agent_version_undone' ELSE 'agent_removed' END, r, a.department);
END $$;

-- wa_job_claim: from 0044
CREATE OR REPLACE FUNCTION wf.wa_job_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_agent_jobs; i wf.ws_inbox_items; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock(); -- 0044: a stopped company's jobs stay in line
  UPDATE wf.ws_agent_jobs SET state = 'failed', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x WHERE x.state = 'running' AND x.lease_until <= clock_timestamp() AND x.attempts >= 3 FOR UPDATE SKIP LOCKED);
  -- A disabled person or company: their files wait, unread.
  UPDATE wf.ws_agent_jobs SET state = 'cancelled', masked_text = NULL, lease_until = NULL, finished_at = clock_timestamp()
   WHERE id IN (SELECT x.id FROM wf.ws_agent_jobs x JOIN wf.ws_inbox_items t ON t.id = x.item_id
                  JOIN wf.ws_users u ON u.id = t.owner JOIN wf.ws_companies c ON c.project_id = x.company
                 WHERE x.state = 'queued' AND (u.status = 'disabled' OR c.disabled_at IS NOT NULL) FOR UPDATE OF x SKIP LOCKED);
  SELECT * INTO j FROM wf.ws_agent_jobs x
   WHERE (x.state = 'queued' OR (x.state = 'running' AND x.lease_until <= clock_timestamp()))
     -- A file added in a department that is switched off waits with it.
     AND NOT EXISTS (SELECT 1 FROM wf.ws_inbox_items t WHERE t.id = x.item_id AND t.chosen AND wf._ws_off(t.company, t.department))
     AND NOT EXISTS (SELECT 1 FROM wf.stops s WHERE s.ended_at IS NULL AND (s.project_id IS NULL OR s.project_id = x.company))
   ORDER BY x.created_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF j.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_agent_jobs SET state = 'running', fence = nextval('wf.ws_agent_fence_seq'), worker = left(p_worker, 200),
         lease_until = clock_timestamp() + make_interval(secs => v_secs), attempts = attempts + 1
   WHERE id = j.id RETURNING * INTO j;
  SELECT * INTO i FROM wf.ws_inbox_items t WHERE t.id = j.item_id;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'agent', j.agent, 'company', j.company, 'name', j.safe_name, 'kind', i.kind,
    'unreadable', j.unreadable, 'holding', i.department, 'chosen', i.chosen, 'answer', j.answer, 'result', j.result,
    'departments', (SELECT jsonb_agg(d.slug ORDER BY d.position) FROM wf.ws_departments d WHERE d.company = j.company AND d.off_at IS NULL),
    'own', (SELECT COALESCE(jsonb_agg(d.slug ORDER BY d.position), '[]') FROM wf.ws_departments d, wf.ws_users u
             WHERE d.company = j.company AND d.off_at IS NULL AND u.id = i.owner
               AND CASE WHEN i.chosen THEN d.slug = i.department ELSE wf._ws_in_department(u, d.slug) END));
END $$;

-- ws_parcel_targets: from 0047
CREATE OR REPLACE FUNCTION wf.ws_parcel_targets(p_token_hash text, p_from text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_from);
  RETURN jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name),
    'targets', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', x.slug, 'name', x.name) ORDER BY x.position), '[]')
                  FROM wf.ws_departments x WHERE x.company = me.company AND x.slug <> d.slug AND x.slug <> 'outcome' AND x.off_at IS NULL));
END $$;

-- wa_ask_claim: from 0047
CREATE OR REPLACE FUNCTION wf.wa_ask_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  SELECT * INTO a FROM wf.ws_asks x
   WHERE (x.state = 'asked' OR (x.state = 'working' AND x.lease_until <= clock_timestamp())) AND NOT wf._stopped(x.company) AND (x.state = 'working' OR NOT wf._ws_off(x.company, x.department))
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = x.company AND c.disabled_at IS NULL)
   ORDER BY x.created_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF a.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_asks SET state = 'working', fence = nextval('wf.ws_errand_fence_seq'), worker = left(p_worker, 200), lease_until = clock_timestamp() + make_interval(secs => v_secs)
   WHERE id = a.id RETURNING * INTO a;
  RETURN jsonb_build_object('ask', a.id, 'fence', a.fence, 'company', a.company, 'department', a.department, 'question', a.question,
    'missing', (SELECT e.missing FROM wf.ws_errands e WHERE e.company = a.company AND e.maker = 'ask' AND e.ref = a.id::text || '/' || (a.returns - 1)));
END $$;

-- ws_schedule_end: from 0047
CREATE OR REPLACE FUNCTION wf.ws_schedule_end(p_token_hash text, p_schedule uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE id = p_schedule AND company = me.company AND ended_at IS NULL AND NOT wf._ws_off(company, department);
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_audit('workspace_schedule_ended', me.company, jsonb_build_object('by', me.id, 'schedule', p_schedule));
END $$;

-- ws_sales_leads: from 0048
CREATE OR REPLACE FUNCTION wf.ws_sales_leads(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_require_department(me, 'sales');
  PERFORM wf._ws_note_admin_view(me, 'sales');
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.business_name, 'city', l.city,
            'doNotContact', l.status = 'do_not_contact' OR wf._sales_blocked(l)) ORDER BY l.created_at DESC, l.id), '[]')
            FROM (SELECT * FROM wf.sales_leads x WHERE x.project_id = me.company ORDER BY x.created_at DESC, x.id LIMIT 500) l);
END $$;

-- ws_sales_lead_dnc: from 0048
CREATE OR REPLACE FUNCTION wf.ws_sales_lead_dnc(p_token_hash text, p_lead uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.sales_leads; v_why text; k record;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_require_department(me, 'sales');
  l := wf._wr_lead(me.company, p_lead);
  v_why := wf._ws_parcel_text(p_reason, 300);
  IF v_why IS NULL THEN RAISE EXCEPTION 'say why' USING ERRCODE = 'WF153'; END IF;
  FOR k IN SELECT * FROM (VALUES ('business', wf._sales_business_key(l.dedupe_key)), ('phone', l.phone_hash), ('email', l.email_hash)) v(kind, value) WHERE v.value IS NOT NULL LOOP
    PERFORM wf.sales_dnc_add(me.company, k.kind, k.value, v_why, me.email);
  END LOOP;
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, 'lead_do_not_contact');
  PERFORM wf._ws_audit('workspace_lead_do_not_contact', me.company, jsonb_build_object('by', me.id, 'lead', l.id));
END $$;

-- ws_sales_lead_remove: from 0048
CREATE OR REPLACE FUNCTION wf.ws_sales_lead_remove(p_token_hash text, p_lead uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); l wf.sales_leads;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_require_department(me, 'sales');
  l := wf._wr_lead(me.company, p_lead);
  PERFORM wf.sales_lead_erase(me.company, l.id, wf.sales_lead_erase_preview(me.company, l.id)->>'fingerprint', me.email, COALESCE(wf._ws_parcel_text(p_reason, 300), ''));
  INSERT INTO wf.ws_changes (company, who, action) VALUES (me.company, me.id, 'lead_removed');
  PERFORM wf._ws_audit('workspace_lead_removed', me.company, jsonb_build_object('by', me.id));
END $$;

-- _ws_parcel_send: from 0050
CREATE OR REPLACE FUNCTION wf._ws_parcel_send(me wf.ws_users, p_from text, p_to text, p_file wf.ws_files, p_title text, p_note text) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_parcels; v_note text; u record;
BEGIN
  PERFORM wf._ws_require_department(me, p_from);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = p_to AND d.off_at IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF p_to = p_from THEN RAISE EXCEPTION 'send it to another department' USING ERRCODE = 'WF153'; END IF;
  v_note := COALESCE(wf._ws_parcel_text(p_note, 2000), '');
  -- 50 written requests a person a day. The caller holds the company lock, so two cannot both be the 50th.
  IF p_file.id IS NULL AND (SELECT count(*) FROM wf.ws_parcels x WHERE x.company = me.company AND x.sender = me.id AND x.kind = 'request'
       AND x.sent_at > clock_timestamp() - interval '24 hours') >= 50 THEN
    RAISE EXCEPTION 'too many requests today' USING ERRCODE = 'WF260';
  END IF;
  INSERT INTO wf.ws_parcels (company, from_department, to_department, kind, title, note, source_file, blob_id, file_kind, size, sender)
  VALUES (me.company, p_from, p_to, CASE WHEN p_file.id IS NULL THEN 'request' ELSE 'file' END,
          CASE WHEN p_file.id IS NULL THEN wf._ws_parcel_title(p_title) ELSE p_file.name END, v_note,
          p_file.id, p_file.blob_id, p_file.kind, p_file.size, me.id)
  RETURNING * INTO p;
  PERFORM wf._ws_note_admin_view(me, p_from);
  PERFORM wf._ws_parcel_log(me, p, 'sent', NULL, NULL, NULL);
  FOR u IN SELECT x.id FROM wf.ws_memberships m JOIN wf.ws_users x ON x.id = m.user_id
            WHERE m.company = me.company AND m.department = p_to AND x.status <> 'disabled' AND x.id <> me.id LOOP
    PERFORM wf._ws_parcel_notice(u.id, 'parcel_new', 'A parcel from ' || wf._ws_department_name(me.company, p_from)
      || ' is waiting in the ' || wf._ws_department_name(me.company, p_to) || ' Courier.');
  END LOOP;
  RETURN p.id;
END $$;

-- _lk_fetching: from 0056
CREATE OR REPLACE FUNCTION wf._lk_fetching(p_ask uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_asks a JOIN wf.ws_links l ON l.company = a.company
                  WHERE a.id = p_ask AND l.removed_at IS NULL AND l.wanted_at > clock_timestamp() - interval '3 minutes' AND wf._wr_scope(a.id) IN ('*', l.department) AND NOT wf._ws_off(l.company, l.department))
$$;

-- wr_link_claim: from 0056
CREATE OR REPLACE FUNCTION wf.wr_link_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE l wf.ws_links; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  -- A reading that lost its program three times is not tried a fourth time.
  UPDATE wf.ws_links SET wanted_at = NULL, status = 'not_working', reason = 'crashed', fence = NULL, lease_until = NULL, attempts = 0
   WHERE wanted_at IS NOT NULL AND attempts >= 3 AND lease_until <= clock_timestamp();
  SELECT x.* INTO l FROM wf.ws_links x
   WHERE x.wanted_at IS NOT NULL AND x.removed_at IS NULL AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp()) AND NOT wf._stopped(x.company) AND NOT wf._ws_off(x.company, x.department)
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = x.company AND c.disabled_at IS NULL)
   ORDER BY x.wanted_at, x.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF l.id IS NULL THEN RETURN NULL; END IF;
  UPDATE wf.ws_links SET fence = nextval('wf.ws_link_fence_seq'), worker = left(p_worker, 200), attempts = attempts + 1, lease_until = clock_timestamp() + make_interval(secs => v_secs)
   WHERE id = l.id RETURNING * INTO l;
  RETURN jsonb_build_object('link', l.id, 'fence', l.fence, 'company', l.company, 'department', l.department, 'tool', l.tool, 'settings', l.settings);
END $$;

-- ws_result_changes: from 0057
CREATE OR REPLACE FUNCTION wf.ws_result_changes(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results := wf._rs_mine(me, p_result);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(wf._tc_json(c) ORDER BY c.position, c.id), '[]') FROM wf.ws_tool_changes c JOIN wf.ws_jobs j ON j.id = c.job_id
            JOIN wf.ws_asks o ON o.id = j.ask_id JOIN wf.ws_errands e ON e.maker = 'ask' AND e.company = o.company AND e.ref = o.id::text || '/' || o.returns
           WHERE e.id = r.errand_id AND c.company = me.company AND NOT wf._ws_off(c.company, c.department));
END $$;

-- ws_change_decide: from 0057
CREATE OR REPLACE FUNCTION wf.ws_change_decide(p_token_hash text, p_changes uuid[], p_yes boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_tool_changes; v_id uuid; n integer := 0;
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_yes IS NULL OR COALESCE(cardinality(p_changes), 0) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'choose at least one' USING ERRCODE = 'WF153'; END IF;
  IF p_yes THEN PERFORM wf._stop_guard(me.company); END IF;
  FOR v_id IN SELECT DISTINCT x FROM unnest(p_changes) x ORDER BY x LOOP
    SELECT * INTO c FROM wf.ws_tool_changes x WHERE x.id = v_id AND x.company = me.company FOR UPDATE;
    IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
    IF wf._ws_off(me.company, c.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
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

-- ws_change_undo: from 0057
CREATE OR REPLACE FUNCTION wf.ws_change_undo(p_token_hash text, p_change uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_tool_changes; v_id uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  SELECT * INTO c FROM wf.ws_tool_changes x WHERE x.id = p_change AND x.company = me.company FOR UPDATE;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF wf._ws_off(me.company, c.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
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

-- wr_files: from 0059
CREATE OR REPLACE FUNCTION wf.wr_files(p_job uuid, p_fence bigint)
RETURNS TABLE (company text, name text, kind text, blob_id uuid, key_version integer, nonce bytea, content bytea, wrapped bytea, master_version integer, link uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); s wf.ws_runner_setups;
BEGIN
  PERFORM wf._stop_guard(j.company);
  IF j.kind = 'role' THEN
    -- link: which connected tool gave the file. A name proves nothing: anybody can upload one of that name.
    RETURN QUERY SELECT j.company, x.name, x.kind, x.id, x.key_version, x.nonce, x.content, x.wrapped, x.master_version,
        (SELECT m.link_id FROM wf.ws_link_files m JOIN wf.ws_links l ON l.id = m.link_id AND l.removed_at IS NULL WHERE m.file_id = x.file_id AND m.company = j.company LIMIT 1) FROM (
      SELECT f.name, f.kind, b.id, b.key_version, b.nonce, b.content, k.wrapped, k.master_version, f.added_at, f.id AS file_id,
             sum(octet_length(b.content)) OVER (ORDER BY f.added_at DESC, f.id) AS so_far, row_number() OVER (ORDER BY f.added_at DESC, f.id) AS n
        FROM wf.ws_files f JOIN wf.ws_blobs b ON b.id = f.blob_id AND b.company = f.company
        JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
       WHERE f.company = j.company AND f.state = 'active' AND COALESCE(j.scope, wf._wr_scope(j.ask_id)) IN ('*', f.department)
         -- Who reads everything does not read what is switched off. A department's own work under way finishes.
         AND (COALESCE(j.scope, wf._wr_scope(j.ask_id)) <> '*' OR NOT wf._ws_off(f.company, f.department))) x
     WHERE x.n <= 100 AND x.so_far <= 40 * 1024 * 1024 ORDER BY x.added_at, x.file_id;
    RETURN;
  END IF;
  s := wf._wr_setup(j.company, j.kind);
  RETURN QUERY SELECT j.company, f.name, f.kind, b.id, b.key_version, b.nonce, b.content, k.wrapped, k.master_version, NULL::uuid
    FROM wf.ws_files f JOIN wf.ws_blobs b ON b.id = f.blob_id AND b.company = f.company
    JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
   WHERE f.id = ANY (s.file_ids) AND f.company = j.company AND f.department = j.kind AND f.state = 'active'
   ORDER BY f.added_at, f.id;
END $$;

-- wr_can_change: from 0059
CREATE OR REPLACE FUNCTION wf.wr_can_change(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'role' OR j.stand_in THEN RETURN '[]'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('link', l.id, 'tool', l.tool, 'department', l.department) ORDER BY l.set_at, l.id), '[]')
            FROM wf.ws_links l WHERE l.company = j.company AND l.removed_at IS NULL AND l.may_change AND l.status = 'working' AND COALESCE(j.scope, wf._wr_scope(j.ask_id)) IN ('*', l.department) AND NOT wf._ws_off(l.company, l.department));
END $$;

-- wr_change_claim: from 0060
CREATE OR REPLACE FUNCTION wf.wr_change_claim(p_worker text, p_lease_seconds numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_tool_changes; l wf.ws_links; v_secs numeric := least(greatest(COALESCE(p_lease_seconds, 300), 0.05), 900);
BEGIN
  PERFORM wf._stop_lock();
  PERFORM pg_advisory_xact_lock(hashtext('wf.change_claim'), 0);
  UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'crashed', fence = NULL, lease_until = NULL WHERE state = 'approved' AND attempts >= 3 AND lease_until <= clock_timestamp();
  -- Forbidden or disconnected after the yes: then it is not made.
  UPDATE wf.ws_tool_changes x SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
   WHERE x.state = 'approved' AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp())
     AND (NOT EXISTS (SELECT 1 FROM wf.ws_links k WHERE k.id = x.link_id AND k.removed_at IS NULL AND k.may_change)
          -- Nor when whoever said yes may not say it any more.
          OR NOT EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = x.decided_by AND u.company = x.company AND u.is_admin AND u.status = 'active'));
  SELECT x.* INTO c FROM wf.ws_tool_changes x
   WHERE x.state = 'approved' AND (x.lease_until IS NULL OR x.lease_until <= clock_timestamp()) AND NOT wf._stopped(x.company) AND NOT wf._ws_off(x.company, x.department)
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

-- _gl_agent_stuck: from 0061
CREATE OR REPLACE FUNCTION wf._gl_agent_stuck(p_ask uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_goal_parts;
BEGIN
  SELECT x.* INTO p FROM wf.ws_goal_parts x JOIN wf.ws_goals g ON g.id = x.goal_id
   WHERE x.ask_id = p_ask AND x.taken_back_at IS NULL AND x.mark IS NULL AND g.state = 'open';
  IF p.id IS NOT NULL AND NOT wf._ws_off(p.company, p.department) THEN
    PERFORM wf._gl_tell_admins(p.company, 'goal_stuck', wf._ws_department_name(p.company, p.department) || ' is stuck on a goal. Open Goals.', NULL);
  END IF;
END $$;

-- ws_goal_list: from 0061
CREATE OR REPLACE FUNCTION wf.ws_goal_list(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'words', g.words, 'due', g.due, 'state', g.state, 'at', g.created_at,
      'total', c.total, 'done', c.done, 'stuck', c.stuck,
      'late', COALESCE(g.state <> 'closed' AND g.due < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AND (c.total = 0 OR c.done < c.total), false))
      ORDER BY (g.state = 'closed'), g.created_at DESC), '[]')
    FROM (SELECT * FROM wf.ws_goals x WHERE x.company = me.company ORDER BY (x.state = 'closed'), x.created_at DESC LIMIT 100) g
    CROSS JOIN LATERAL (
      SELECT count(*) AS total, count(*) FILTER (WHERE s->>'state' = 'done') AS done, count(*) FILTER (WHERE s->>'state' = 'stuck') AS stuck
        FROM (SELECT wf._gl_state(me, p) AS s FROM wf.ws_goal_parts p WHERE p.goal_id = g.id AND p.taken_back_at IS NULL AND NOT wf._ws_off(p.company, p.department)) x) c);
END $$;

-- ws_goal: from 0061
CREATE OR REPLACE FUNCTION wf.ws_goal(p_token_hash text, p_goal uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); g wf.ws_goals; j wf.ws_jobs; v_parts jsonb;
BEGIN
  PERFORM wf._ws_admin(me);
  g := wf._gl_goal(me, p_goal);
  SELECT * INTO j FROM wf.ws_jobs x WHERE x.goal_id = g.id ORDER BY x.created_at DESC, x.id DESC LIMIT 1;
  SELECT COALESCE(jsonb_agg(wf._gl_state(me, p) ORDER BY d.position, p.added_at, p.id), '[]') INTO v_parts
    FROM wf.ws_goal_parts p JOIN wf.ws_departments d ON d.company = p.company AND d.slug = p.department AND d.off_at IS NULL WHERE p.goal_id = g.id;
  RETURN jsonb_build_object('id', g.id, 'words', g.words, 'due', g.due, 'state', g.state, 'at', g.created_at, 'by', wf._rs_person(g.company, g.created_by),
    'late', COALESCE(g.state <> 'closed' AND g.due < (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
              AND (g.state = 'draft' OR EXISTS (SELECT 1 FROM wf.ws_goal_parts p WHERE p.goal_id = g.id AND p.taken_back_at IS NULL AND p.mark IS DISTINCT FROM 'done' AND NOT wf._ws_off(p.company, p.department))), false),
    'parts', v_parts, 'proposal', CASE WHEN g.proposal IS NOT NULL THEN g.proposal || jsonb_build_object('parts', (SELECT COALESCE(jsonb_agg(x.v ORDER BY x.n), '[]')
      FROM jsonb_array_elements(g.proposal->'parts') WITH ORDINALITY x(v, n) WHERE NOT wf._ws_off(g.company, x.v->>'department'))) END, 'standIn', COALESCE(g.stand_in, false), 'stopped', wf._stopped(g.company),
    'split', CASE WHEN j.id IS NULL THEN jsonb_build_object('state', 'none', 'why', NULL) ELSE jsonb_build_object('state', j.state,
      'why', CASE WHEN j.state = 'failed' THEN j.reason WHEN j.state = 'waiting' THEN CASE WHEN wf._stopped(g.company) THEN 'stopped' ELSE COALESCE(wf._wr_missing(g.company, j.kind), 'queued') END END) END,
    'noKey', NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = g.company));
END $$;

-- wr_goal: from 0061
CREATE OR REPLACE FUNCTION wf.wr_goal(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'goal_split' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  PERFORM wf._stop_guard(j.company);
  RETURN (SELECT jsonb_build_object('words', g.words, 'due', g.due, 'departments',
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name) ORDER BY d.position), '[]') FROM wf.ws_departments d WHERE d.company = g.company AND d.slug <> 'outcome' AND d.off_at IS NULL))
    FROM wf.ws_goals g WHERE g.id = j.goal_id AND g.company = j.company);
END $$;

-- wr_goal_split: from 0061
CREATE OR REPLACE FUNCTION wf.wr_goal_split(p_job uuid, p_fence bigint, p_split jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'goal_split' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  PERFORM wf._stop_guard(j.company);
  IF COALESCE(jsonb_typeof(p_split->'parts'), '') <> 'array' OR jsonb_array_length(p_split->'parts') > 13 OR COALESCE(length(p_split->>'left'), 0) > 500
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_split->'parts') x WHERE COALESCE(length(x->>'task'), 0) NOT BETWEEN 1 AND 500
                  OR NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = j.company AND d.slug = x->>'department' AND d.slug <> 'outcome')) THEN
    RAISE EXCEPTION 'the finished work is not well formed' USING ERRCODE = 'WF256';
  END IF;
  UPDATE wf.ws_goals SET proposal = jsonb_build_object('parts', (SELECT COALESCE(jsonb_agg(x.v ORDER BY x.n), '[]') FROM jsonb_array_elements(p_split->'parts') WITH ORDINALITY x(v, n) WHERE NOT wf._ws_off(j.company, x.v->>'department')), 'left', p_split->>'left'), stand_in = j.stand_in WHERE id = j.goal_id AND state = 'draft';
  UPDATE wf.ws_jobs SET state = 'done', lease_until = NULL, finished_at = clock_timestamp() WHERE id = j.id;
  PERFORM wf._ws_audit('workspace_job_done', j.company, jsonb_build_object('job', j.id));
END $$;

-- _ws_wanted_new: from 0062
CREATE OR REPLACE FUNCTION wf._ws_wanted_new(me wf.ws_users, p_from text, p_to text, p_what text, p_job uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments; p wf.ws_wanted; v_what text; v_to text := NULLIF(p_to, '');
BEGIN
  d := wf._ws_require_department(me, p_from);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF v_to IS NOT NULL AND (v_to = 'outcome' OR NOT EXISTS (SELECT 1 FROM wf.ws_departments x WHERE x.company = me.company AND x.slug = v_to AND x.off_at IS NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF v_to = d.slug THEN RAISE EXCEPTION 'ask another department' USING ERRCODE = 'WF153'; END IF;
  v_what := wf._ws_parcel_text(p_what, 500);
  IF v_what IS NULL THEN RAISE EXCEPTION 'say what you need' USING ERRCODE = 'WF153'; END IF;
  IF (SELECT count(*) FROM wf.ws_wanted w WHERE w.company = me.company AND w.from_department = d.slug AND w.state = 'open' AND NOT wf._ws_wanted_stale(w)) >= 20 THEN
    RAISE EXCEPTION 'twenty requests of that department are open' USING ERRCODE = 'WF313';
  END IF;
  IF (SELECT count(*) FROM wf.ws_wanted w WHERE w.company = me.company AND w.asker = me.id AND w.asked_at > clock_timestamp() - interval '24 hours') >= 50 THEN
    RAISE EXCEPTION 'too many requests today' USING ERRCODE = 'WF314';
  END IF;
  INSERT INTO wf.ws_wanted (company, from_department, asker, chosen, what, by_agent, job_id, placed_at)
  VALUES (me.company, d.slug, me.id, v_to, v_what, p_job IS NOT NULL, p_job, NULL) RETURNING * INTO p;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._ws_wanted_log(p, me.id, 'asked', v_to);
  IF v_to IS NOT NULL THEN
    INSERT INTO wf.ws_wanted_targets (wanted_id, company, department) VALUES (p.id, me.company, v_to);
    PERFORM wf._ws_wanted_asks(p, v_to);
  END IF;
  RETURN p.id;
END $$;

-- _ws_wanted_files: from 0062
CREATE OR REPLACE FUNCTION wf._ws_wanted_files(p_company text, p_not text, p_only text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'kind', x.kind, 'department', x.department,
           'departmentName', wf._ws_department_name(p_company, x.department), 'known', wf._ws_wanted_known(p_company, x.id),
           'auto', NOT wf._ws_wanted_restricted(x.department) AND EXISTS (SELECT 1 FROM wf.ws_wanted_open o WHERE o.file_id = x.id))
           ORDER BY x.added_at DESC, x.id), '[]')
    FROM (SELECT * FROM wf.ws_files f WHERE f.company = p_company AND f.state = 'active' AND f.department <> COALESCE(p_not, '') AND NOT wf._ws_off(f.company, f.department)
            AND f.department = COALESCE(p_only, f.department) ORDER BY f.added_at DESC, f.id LIMIT 5000) x
$$;

-- wc_wanted_place: from 0062
CREATE OR REPLACE FUNCTION wf.wc_wanted_place(p_wanted uuid, p_departments text[], p_file uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_wanted; f wf.ws_files; marker wf.ws_users; v_department text; v_stopped boolean;
BEGIN
  PERFORM wf._stop_lock();
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_wanted x WHERE x.id = p_wanted) FOR NO KEY UPDATE;
  SELECT * INTO p FROM wf.ws_wanted x WHERE x.id = p_wanted;
  IF p.id IS NULL OR p.state <> 'open' OR wf._ws_wanted_stale(p) THEN RETURN; END IF;
  v_stopped := wf._stopped(p.company);
  IF p.placed_at IS NULL THEN
    UPDATE wf.ws_wanted SET placed_at = clock_timestamp() WHERE id = p.id;
    IF p.chosen IS NULL THEN
      FOR v_department IN SELECT d.slug FROM wf.ws_departments d WHERE d.company = p.company AND d.slug = ANY (p_departments[1:2]) AND d.slug NOT IN (p.from_department, 'outcome') AND d.off_at IS NULL ORDER BY d.position LOOP
        INSERT INTO wf.ws_wanted_targets (wanted_id, company, department) VALUES (p.id, p.company, v_department);
        PERFORM wf._ws_wanted_asks(p, v_department);
      END LOOP;
      IF NOT EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id) THEN
        PERFORM wf._ws_wanted_notice(u.id, 'file_wanted', wf._ws_department_name(p.company, p.from_department)
            || ' asked for a file and no department was found for it. Open Files asked for.', NULL)
          FROM wf.ws_users u WHERE u.company = p.company AND u.is_admin AND u.status = 'active' AND u.id <> p.asker;
      END IF;
    END IF;
  END IF;
  IF v_stopped OR p.auto_done THEN RETURN; END IF;
  UPDATE wf.ws_wanted SET auto_done = true WHERE id = p.id;
  SELECT x.* INTO f FROM wf.ws_files x JOIN wf.ws_wanted_open o ON o.file_id = x.id
   WHERE x.id = p_file AND x.company = p.company AND x.state = 'active' AND x.department <> p.from_department
     AND x.department = COALESCE(p.chosen, x.department) AND NOT wf._ws_wanted_restricted(x.department) AND NOT wf._ws_off(x.company, x.department);
  IF f.id IS NULL THEN RETURN; END IF;
  SELECT u.* INTO marker FROM wf.ws_wanted_open o JOIN wf.ws_users u ON u.id = o.set_by WHERE o.file_id = f.id;
  IF wf._ws_wanted_send(marker, p, f, true) THEN
    PERFORM wf._ws_wanted_tell(p, f.department, 'wanted_done', wf._ws_department_name(p.company, p.from_department) || ' asked '
      || wf._ws_department_name(p.company, f.department) || ' for a file, and one that goes without asking was sent. Open '
      || wf._ws_department_name(p.company, f.department) || '.');
  END IF;
END $$;

-- ws_business: from 0063
CREATE OR REPLACE FUNCTION wf.ws_business(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); b wf.ws_business_kinds;
BEGIN
  SELECT * INTO b FROM wf.ws_business_kinds x WHERE x.company = me.company;
  RETURN jsonb_build_object('kind', b.kind, 'hidden', COALESCE(b.hidden, false),
    -- Which departments hold a file, for an admin's list. Names no file and opens none.
    'filled', CASE WHEN me.is_admin THEN (SELECT COALESCE(jsonb_agg(DISTINCT f.department), '[]') FROM wf.ws_files f WHERE f.company = me.company AND f.state = 'active' AND NOT wf._ws_off(f.company, f.department)) ELSE '[]' END);
END $$;

-- ws_schedule_set_advisor: from 0064
CREATE OR REPLACE FUNCTION wf.ws_schedule_set_advisor(p_token_hash text, p_question text, p_every text, p_day integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_q text; v_id uuid;
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_require_department(me, 'reports');
  v_q := wf._ws_parcel_text(p_question, 2000);
  IF v_q IS NULL OR COALESCE(p_every IN ('day', 'week', 'month'), false) IS NOT TRUE
     OR COALESCE(p_day BETWEEN 1 AND CASE p_every WHEN 'day' THEN 1 WHEN 'week' THEN 7 ELSE 28 END, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'say what, how often and on which day' USING ERRCODE = 'WF153';
  END IF;
  IF (SELECT count(*) FROM wf.ws_schedules s WHERE s.company = me.company AND s.department = 'reports' AND s.ended_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'ten regular requests are set for that department already' USING ERRCODE = 'WF254';
  END IF;
  INSERT INTO wf.ws_schedules (company, department, question, every, day, made_by, advisor) VALUES (me.company, 'reports', v_q, p_every, p_day, me.id, true) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_schedule_set', me.company, jsonb_build_object('by', me.id, 'schedule', v_id));
  RETURN v_id;
END $$;

-- ws_advisor_schedules: from 0064
CREATE OR REPLACE FUNCTION wf.ws_advisor_schedules(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN jsonb_build_object(
    'schedules', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'question', s.question, 'every', s.every, 'day', s.day,
          'by', wf._rs_person(s.company, s.made_by), 'next', to_char(wf._ar_next(s), 'YYYY-MM-DD'),
          'last', (SELECT wf._rs_line(a) FROM wf.ws_asks a WHERE a.schedule_id = s.id ORDER BY a.created_at DESC LIMIT 1)) ORDER BY s.created_at), '[]')
        FROM wf.ws_schedules s WHERE s.company = me.company AND s.advisor AND s.ended_at IS NULL AND NOT wf._ws_off(s.company, s.department))) || (
    SELECT jsonb_build_object('jobs', count(*), 'averageMicro', CASE WHEN count(*) >= 5 THEN round(avg(g.micro))::bigint END)
      FROM (SELECT sum(x.cost_micro) AS micro FROM wf.ws_ai_spend x JOIN wf.ws_jobs j ON j.id = x.job_id JOIN wf.ws_asks a ON a.id = j.ask_id
             WHERE x.company = me.company AND a.advisor AND a.about_result IS NULL AND j.state = 'done'
             GROUP BY j.id, j.finished_at HAVING NOT bool_or(x.test) AND sum(x.cost_micro) > 0
             ORDER BY j.finished_at DESC LIMIT 20) g);
END $$;

-- wc_schedules: from 0064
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

-- wr_memory: from 0065
CREATE OR REPLACE FUNCTION wf.wr_memory(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); a wf.ws_asks; v_all boolean;
BEGIN
  IF j.kind <> 'role' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  PERFORM wf._stop_guard(j.company);
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = j.ask_id AND x.company = j.company;
  -- '*': an admin's request. Anything else reads one department, and nothing kept for admins.
  v_all := COALESCE(j.scope, wf._wr_scope(j.ask_id)) = '*';
  RETURN jsonb_build_object(
    'note', (SELECT v.body FROM wf.ws_howto h JOIN wf.ws_howto_versions v ON v.company = h.company AND v.department = h.department AND v.version = h.in_use
              WHERE h.company = j.company AND h.department = a.department AND NOT a.advisor),
    'others', (SELECT COALESCE(jsonb_agg(jsonb_build_object('department', v.department, 'name', wf._ws_department_name(v.company, v.department), 'note', v.body) ORDER BY v.department), '[]')
                 FROM wf.ws_howto h JOIN wf.ws_howto_versions v ON v.company = h.company AND v.department = h.department AND v.version = h.in_use
                WHERE h.company = j.company AND a.advisor AND (v_all OR h.department = a.department) AND (h.department = a.department OR NOT wf._ws_off(h.company, h.department))),
    'answers', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'question', x.question, 'reply', x.reply, 'at', x.at, 'by', x.by_role) ORDER BY x.at DESC, x.id), '[]')
                  FROM wf.ws_company_answers x
                 WHERE x.company = j.company AND x.department = a.department AND (NOT x.admins_only OR v_all) AND x.ask_id <> a.id));
END $$;

-- wr_wanted_can: from 0066
CREATE OR REPLACE FUNCTION wf.wr_wanted_can(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); a wf.ws_asks; u wf.ws_users;
BEGIN
  IF j.kind <> 'role' OR COALESCE(j.scope, wf._wr_scope(j.ask_id)) = '*' THEN RETURN '[]'; END IF;
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = j.ask_id AND x.company = j.company;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = a.asked_by AND x.company = j.company;
  -- The work of a goal is the department's: the admin who gave it out asked nobody for a file.
  IF a.schedule_id IS NOT NULL OR a.goal_part IS NOT NULL OR COALESCE(a.practice, false) OR u.status IS DISTINCT FROM 'active' OR NOT wf._ws_in_department(u, a.department) THEN RETURN '[]'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name) ORDER BY d.position), '[]')
            FROM wf.ws_departments d WHERE d.company = j.company AND d.slug NOT IN (a.department, 'outcome') AND d.off_at IS NULL);
END $$;

-- wr_claim: from 0066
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
  -- Whoever asked has lost their access since: their work is not taken up again. Regular work and the work of a goal are the department's and go on.
  WITH gone AS (
    UPDATE wf.ws_asks x SET state = 'cancelled', lease_until = NULL FROM wf.ws_jobs g, wf.ws_users u
     WHERE g.ask_id = x.id AND x.state IN ('asked', 'working') AND u.id = x.asked_by AND u.company = x.company
       AND ((x.schedule_id IS NULL AND x.goal_part IS NULL AND u.status <> 'active')
         -- Ambrose's report goes with its admin.
         OR (x.advisor AND x.schedule_id IS NOT NULL AND (u.status <> 'active' OR NOT u.is_admin)))
       AND (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp())) RETURNING x.id)
  UPDATE wf.ws_jobs j2 SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp() FROM gone WHERE j2.ask_id = gone.id;
  -- A goal's split and a draft of a note have no request: they go with the admin who wanted them.
  UPDATE wf.ws_jobs g SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp()
   WHERE g.kind IN ('goal_split', 'howto_draft') AND (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp()))
     AND NOT EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = g.company AND u.status = 'active' AND u.is_admin
                      AND u.id = COALESCE(g.howto_by, (SELECT o.created_by FROM wf.ws_goals o WHERE o.id = g.goal_id)));
  SELECT g.* INTO j FROM wf.ws_jobs g
   WHERE (g.state = 'waiting' OR (g.state = 'working' AND g.lease_until <= clock_timestamp()))
     AND NOT wf._stopped(g.company) AND NOT wf._wr_paused(g.company, g.kind)
     -- Nothing of a department that is switched off is begun (0067). What was begun may be taken up again.
     AND (g.state = 'working' OR NOT EXISTS (SELECT 1 FROM wf.ws_asks x WHERE x.id = g.ask_id AND wf._ws_off(x.company, x.department)))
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
         started_at = clock_timestamp(), lease_until = clock_timestamp() + make_interval(secs => v_secs), objective = NULL, file_left = false
   WHERE id = j.id RETURNING * INTO j;
  IF j.ask_id IS NOT NULL THEN
    UPDATE wf.ws_asks SET state = 'working', lease_until = j.lease_until WHERE id = j.ask_id RETURNING * INTO a;
    -- Decided once, when the work begins: what it may read, and who may read what comes of it.
    IF j.kind = 'role' AND j.scope IS NULL THEN UPDATE wf.ws_jobs SET scope = wf._wr_scope(j.ask_id) WHERE id = j.id RETURNING * INTO j; END IF;
    s := wf._wr_setup(j.company, j.kind);
  END IF;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'department', a.department, 'advisor', COALESCE(a.advisor, false), 'about', wf._wr_about(a), 'scope', j.scope, 'standIn', j.stand_in,
    'question', a.question, 'practice', COALESCE(a.practice, false), 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;

-- _gl_mark: from 0066
CREATE OR REPLACE FUNCTION wf._gl_mark(me wf.ws_users, p_part uuid, p_mark text, p_note text) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_goal_parts; v_note text;
BEGIN
  p := wf._gl_part(me, p_part);
  IF (SELECT g.state FROM wf.ws_goals g WHERE g.id = p.goal_id) <> 'open' OR p.taken_back_at IS NOT NULL OR p.mark IS NOT DISTINCT FROM p_mark THEN
    RAISE EXCEPTION 'that is not possible any more' USING ERRCODE = 'WF158';
  END IF;
  -- Done, undone and stuck in turn would fill Changes without end.
  IF (SELECT count(*) FROM wf.ws_changes c WHERE c.company = me.company AND c.who = me.id AND c.action IN ('goal_done', 'goal_stuck', 'goal_undone') AND c.at > clock_timestamp() - interval '24 hours') >= 100 THEN
    RAISE EXCEPTION 'a hundred marks in a day' USING ERRCODE = 'WF304';
  END IF;
  v_note := wf._ws_parcel_text(p_note, 500);
  IF p_mark = 'stuck' AND v_note IS NULL THEN RAISE EXCEPTION 'say why' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_goal_parts SET mark = p_mark, mark_by = CASE WHEN p_mark IS NOT NULL THEN me.id END,
         mark_at = CASE WHEN p_mark IS NOT NULL THEN clock_timestamp() END, mark_note = v_note WHERE id = p.id;
  PERFORM wf._ws_note_admin_view(me, p.department);
  PERFORM wf._gl_log(me, CASE p_mark WHEN 'done' THEN 'goal_done' WHEN 'stuck' THEN 'goal_stuck' ELSE 'goal_undone' END, p.department, p.goal_id, p.id);
  IF p_mark = 'stuck' THEN
    PERFORM wf._gl_tell_admins(me.company, 'goal_stuck', wf._ws_department_name(me.company, p.department) || ' is stuck on a goal. Open Goals.', me.id);
  ELSIF p_mark = 'done' AND NOT EXISTS (SELECT 1 FROM wf.ws_goal_parts x WHERE x.goal_id = p.goal_id AND x.taken_back_at IS NULL AND x.mark IS DISTINCT FROM 'done' AND NOT wf._ws_off(x.company, x.department)) THEN
    PERFORM wf._gl_tell_admins(me.company, 'goal_done', 'Every department has finished a goal. Open Goals.', me.id);
  END IF;
  RETURN p.department;
END $$;

-- ---- switching a department off and on ----
-- What waits for it is cancelled or closed. What it has, and what is under way, stays.
-- The caller holds the company's lock.
CREATE FUNCTION wf._ow_quiet(p_company text, p_slug text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE w wf.ws_wanted; v_ids uuid[];
BEGIN
  -- A runner takes a job under this lock, and Dash's round of regular work skips rows that are held.
  PERFORM pg_advisory_xact_lock(hashtext('wf.runner_claim'), 0);
  PERFORM 1 FROM wf.ws_schedules s WHERE s.company = p_company AND s.department = p_slug FOR UPDATE;
  -- Jobs before their requests, as a runner takes them.
  WITH f AS (
    UPDATE wf.ws_jobs g SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp()
     WHERE g.company = p_company AND g.state = 'waiting'
       AND (g.howto_department = p_slug OR EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.id = g.ask_id AND a.department = p_slug AND a.state IN ('asked', 'working')))
    RETURNING g.ask_id)
  SELECT COALESCE(array_agg(f.ask_id) FILTER (WHERE f.ask_id IS NOT NULL), '{}') INTO v_ids FROM f;
  UPDATE wf.ws_asks SET state = 'cancelled', lease_until = NULL
   WHERE company = p_company AND department = p_slug AND (state = 'asked' OR (state = 'working' AND id = ANY (v_ids)));
  -- A written request to or from it that nobody has answered. Files sent stay waiting.
  UPDATE wf.ws_parcels SET status = 'withdrawn', decided_at = clock_timestamp()
   WHERE company = p_company AND kind = 'request' AND status = 'new' AND p_slug IN (from_department, to_department);
  -- A request for a file: from it, of it alone, or with no other department left to answer.
  FOR w IN SELECT x.* FROM wf.ws_wanted x WHERE x.company = p_company AND x.state = 'open'
             AND (x.from_department = p_slug OR x.chosen = p_slug
               OR (EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = x.id AND t.department = p_slug AND t.answer IS NULL)
                   AND NOT EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = x.id AND t.answer IS NULL AND NOT wf._ws_off(x.company, t.department)))) LOOP
    UPDATE wf.ws_wanted SET state = 'gone' WHERE id = w.id;
    PERFORM wf._ws_wanted_log(w, NULL, 'gone', p_slug);
  END LOOP;
  PERFORM wf._ws_wanted_quiet(p_company);
  -- What an agent noted about the company may hold its files' words.
  UPDATE wf.ws_jobs SET file_left = true WHERE company = p_company AND state = 'working' AND kind = 'role' AND COALESCE(scope, '*') = '*';
  DELETE FROM wf.ws_briefings WHERE company = p_company AND scope IN ('*', p_slug);
  -- Notices that would lead to it and name no department of their own.
  UPDATE wf.ws_notices n SET dismissed_at = clock_timestamp()
   WHERE n.company = p_company AND n.dismissed_at IS NULL
     AND ((n.kind = 'goal_task' AND n.body = wf._gl_task_words(p_company, p_slug))
       OR (n.kind = 'parcel_new' AND strpos(n.body, ' is waiting in the ' || wf._ws_department_name(p_company, p_slug) || ' Courier.') > 0));
END $$;

CREATE FUNCTION wf.ws_owner_department_set(p_operator text, p_company text, p_department text, p_on boolean, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments; v_reason text := btrim(COALESCE(p_reason, '')); v_change bigint; v_text text;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM wf._ws_company(p_company);
  SELECT * INTO d FROM wf.ws_departments x WHERE x.company = p_company AND x.slug = p_department;
  IF d.slug IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'Outcome is always on' USING ERRCODE = 'WF258'; END IF;
  IF p_on IS NULL OR length(v_reason) NOT BETWEEN 1 AND 500 OR v_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'a reason of 1 to 500 characters is required' USING ERRCODE = 'WF153';
  END IF;
  IF p_on = (d.off_at IS NULL) THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  IF NOT p_on AND NOT EXISTS (SELECT 1 FROM wf.ws_departments x WHERE x.company = p_company AND x.off_at IS NULL AND x.slug NOT IN (d.slug, 'outcome')) THEN
    RAISE EXCEPTION 'at least one department stays on' USING ERRCODE = 'WF330';
  END IF;
  UPDATE wf.ws_departments SET off_at = CASE WHEN p_on THEN NULL ELSE clock_timestamp() END WHERE company = p_company AND slug = d.slug;
  IF NOT p_on THEN PERFORM wf._ow_quiet(p_company, d.slug); END IF;
  INSERT INTO wf.ws_changes (company, operator, action, after)
  VALUES (p_company, p_operator, CASE WHEN p_on THEN 'department_on' ELSE 'department_off' END, jsonb_build_object('department', d.slug, 'reason', v_reason))
  RETURNING ws_changes.id INTO v_change;
  v_text := d.name || CASE WHEN p_on THEN ' is switched on again, by the app''s owner, on ' ELSE ' is switched off, by the app''s owner, on ' END
    || wf._ws_time(clock_timestamp()) || '. Reason given: "' || v_reason || '".'
    || CASE WHEN p_on THEN '' ELSE ' Its files, results and history are kept.' END;
  PERFORM wf._ws_notify(a.id, CASE WHEN p_on THEN 'department_on' ELSE 'department_off' END, v_text)
     FROM wf.ws_users a WHERE a.company = p_company AND a.is_admin AND a.status = 'active';
  -- The reason is free text and stays with the company; the audit log gets no words and no department.
  PERFORM wf._ws_audit('workspace_department_' || CASE WHEN p_on THEN 'on' ELSE 'off' END, p_company, jsonb_build_object('operator', p_operator, 'change', v_change));
END $$;

-- ---- a company in one step: departments, kind of business, first admin ----
CREATE FUNCTION wf.ws_owner_create_company_with(p_operator text, p_company text, p_name text, p_kind text, p_departments text[], p_email text, p_admin_name text,
  p_invite_hash text, p_test boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_chosen text[]; v_admin uuid;
BEGIN
  IF p_test THEN PERFORM wf.ws_owner_create_test_company(p_operator, p_company, p_name);
  ELSE PERFORM wf.ws_owner_create_company(p_operator, p_company, p_name);
  END IF;
  v_chosen := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_departments, '{}')) x WHERE x IS NOT NULL AND x <> 'outcome' ORDER BY 1);
  IF cardinality(v_chosen) = 0 THEN RAISE EXCEPTION 'at least one department' USING ERRCODE = 'WF330'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_chosen) x WHERE NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = p_company AND d.slug = x)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  UPDATE wf.ws_departments SET off_at = clock_timestamp() WHERE company = p_company AND slug <> 'outcome' AND NOT slug = ANY (v_chosen);
  IF FOUND THEN
    INSERT INTO wf.ws_changes (company, operator, action, after) VALUES (p_company, p_operator, 'departments_chosen', jsonb_build_object('departments', to_jsonb(v_chosen)));
  END IF;
  PERFORM wf.ws_owner_invite_admin(p_operator, p_company, p_email, p_admin_name, p_invite_hash);
  IF COALESCE(p_kind, '') <> '' THEN
    SELECT u.id INTO v_admin FROM wf.ws_users u WHERE u.company = p_company AND u.email = wf._ws_email(p_email);
    BEGIN
      INSERT INTO wf.ws_business_kinds (company, kind, set_by) VALUES (p_company, p_kind, v_admin);
    EXCEPTION WHEN check_violation THEN RAISE EXCEPTION 'that is not a kind of business' USING ERRCODE = 'WF153';
    END;
  END IF;
END $$;

-- ---- what the owner sees: counts ----
-- Each request of the last 30 days and how it ended. Practice is left out.
CREATE FUNCTION wf._ow_asks(p_company text, p_since timestamptz)
RETURNS TABLE (department text, at timestamptz, outcome text, reason text, seconds numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT a.department, a.created_at,
         CASE WHEN j.state = 'failed' AND j.reason IS DISTINCT FROM 'cancelled' AND j.reason IS DISTINCT FROM 'restored' THEN 'failed'
              WHEN j.state = 'failed' OR a.state = 'cancelled' THEN 'cancelled'
              WHEN a.state = 'done' THEN 'finished' ELSE 'waiting' END,
         j.reason,
         (SELECT extract(epoch FROM min(r.arrived_at) - a.created_at) FROM wf.ws_errands e JOIN wf.ws_results r ON r.errand_id = e.id
           WHERE e.company = a.company AND ((e.maker = 'ask' AND e.ref = a.id::text || '/' || a.returns)
              OR EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id AND m.company = e.company AND m.maker = e.maker AND m.ref = e.ref)))
    FROM wf.ws_asks a LEFT JOIN wf.ws_jobs j ON j.ask_id = a.id
   WHERE a.company = p_company AND a.created_at >= p_since AND NOT a.practice
$$;

CREATE FUNCTION wf.ws_owner_company_work(p_company text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_since timestamptz := clock_timestamp() - interval '30 days';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = p_company) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN (
    WITH asks AS MATERIALIZED (SELECT * FROM wf._ow_asks(p_company, v_since)),
    decisions AS (
      SELECT r.department, c.action, count(*) AS n FROM wf.ws_result_changes c JOIN wf.ws_results r ON r.id = c.result_id
       WHERE c.company = p_company AND c.at >= v_since AND c.undone_by IS NULL AND c.action IN ('accepted', 'changed', 'not_right') AND NOT wf._tr_practice(r.errand_id)
       GROUP BY 1, 2),
    weeks AS (
      SELECT g::date AS week FROM generate_series(date_trunc('week', v_since AT TIME ZONE 'Asia/Kolkata'),
                                                 date_trunc('week', clock_timestamp() AT TIME ZONE 'Asia/Kolkata'), interval '7 days') g)
    SELECT jsonb_build_object(
      'departments', (SELECT jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name, 'on', d.off_at IS NULL,
          'asked', (SELECT count(*) FROM asks a WHERE a.department = d.slug),
          'finished', (SELECT count(*) FROM asks a WHERE a.department = d.slug AND a.outcome = 'finished'),
          'failed', (SELECT count(*) FROM asks a WHERE a.department = d.slug AND a.outcome = 'failed'),
          'waiting', (SELECT count(*) FROM asks a WHERE a.department = d.slug AND a.outcome = 'waiting'),
          'reasons', (SELECT COALESCE(jsonb_object_agg(x.reason, x.n), '{}') FROM (
                        SELECT COALESCE(a.reason, 'failed') AS reason, count(*) AS n FROM asks a WHERE a.department = d.slug AND a.outcome = 'failed' GROUP BY 1) x),
          'averageSeconds', (SELECT round(avg(a.seconds)) FROM asks a WHERE a.department = d.slug),
          'accepted', COALESCE((SELECT x.n FROM decisions x WHERE x.department = d.slug AND x.action = 'accepted'), 0),
          'changed', COALESCE((SELECT x.n FROM decisions x WHERE x.department = d.slug AND x.action = 'changed'), 0),
          'notRight', COALESCE((SELECT x.n FROM decisions x WHERE x.department = d.slug AND x.action = 'not_right'), 0),
          'regular', (SELECT count(*) FROM wf.ws_schedules s WHERE s.company = p_company AND s.department = d.slug AND s.ended_at IS NULL),
          'goalsOpen', (SELECT count(*) FROM wf.ws_goal_parts p JOIN wf.ws_goals g ON g.id = p.goal_id AND g.state = 'open'
                         WHERE p.company = p_company AND p.department = d.slug AND p.taken_back_at IS NULL AND p.mark IS DISTINCT FROM 'done'),
          'goalsDone', (SELECT count(*) FROM wf.ws_goal_parts p WHERE p.company = p_company AND p.department = d.slug AND p.taken_back_at IS NULL
                         AND p.mark = 'done' AND p.mark_at >= v_since),
          'filesAsked', (SELECT count(*) FROM wf.ws_wanted w WHERE w.company = p_company AND w.from_department = d.slug AND w.asked_at >= v_since),
          'filesAskedOfIt', (SELECT count(*) FROM wf.ws_wanted_targets t JOIN wf.ws_wanted w ON w.id = t.wanted_id
                              WHERE t.company = p_company AND t.department = d.slug AND w.asked_at >= v_since)) ORDER BY d.position)
        FROM wf.ws_departments d WHERE d.company = p_company AND d.slug <> 'outcome'),
      'weeks', (SELECT jsonb_agg(jsonb_build_object('week', k.week,
          'asked', (SELECT count(*) FROM asks a WHERE date_trunc('week', a.at AT TIME ZONE 'Asia/Kolkata')::date = k.week),
          'finished', (SELECT count(*) FROM asks a WHERE date_trunc('week', a.at AT TIME ZONE 'Asia/Kolkata')::date = k.week AND a.outcome = 'finished'),
          'failed', (SELECT count(*) FROM asks a WHERE date_trunc('week', a.at AT TIME ZONE 'Asia/Kolkata')::date = k.week AND a.outcome = 'failed')) ORDER BY k.week DESC)
        FROM weeks k)));
END $$;

-- One line for every company. "Last used" is when a person last did something.
CREATE FUNCTION wf.ws_owner_overview() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.project_id, 'name', c.name, 'createdAt', c.created_at, 'disabled', c.disabled_at IS NOT NULL,
    'test', c.own_test,
    'active', (SELECT count(*) FROM wf.ws_users u WHERE u.company = c.project_id AND u.status = 'active'),
    'admins', wf._ws_admins(c.project_id),
    'departments', (SELECT COALESCE(jsonb_agg(d.name ORDER BY d.position), '[]') FROM wf.ws_departments d WHERE d.company = c.project_id AND d.off_at IS NULL AND d.slug <> 'outcome'),
    'work', (SELECT jsonb_build_object('asked', count(*), 'finished', count(*) FILTER (WHERE a.outcome = 'finished'),
               'failed', count(*) FILTER (WHERE a.outcome = 'failed'), 'waiting', count(*) FILTER (WHERE a.outcome = 'waiting'))
               FROM wf._ow_asks(c.project_id, clock_timestamp() - interval '30 days') a),
    'lastUsed', GREATEST(
       (SELECT max(s.last_seen) FROM wf.ws_sessions s JOIN wf.ws_users u ON u.id = s.user_id WHERE u.company = c.project_id),
       (SELECT max(x.at) FROM wf.ws_changes x WHERE x.company = c.project_id AND x.who IS NOT NULL)),
    'aiKey', (SELECT k.status FROM wf.ws_ai_keys k WHERE k.company = c.project_id),
    'percent', CASE WHEN wf._spend_cap(c.project_id) > 0 THEN floor(100 * wf._month_spent(c.project_id) / wf._spend_cap(c.project_id)) ELSE 100 END,
    'help', (SELECT count(*) FROM wf.ws_help_threads t WHERE t.company = c.project_id AND t.sent_at IS NOT NULL AND wf._wh_waiting(t)),
    -- Feedback the company sent that is not checked yet (ADR-0049).
    'feedback', (SELECT count(*) FROM wf._ws_feedback_visible() f WHERE f.company = c.project_id AND f.result IS NULL)
  ) ORDER BY c.project_id), '[]')
    FROM wf.ws_companies c
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_ow_|_ws_off$|ws_owner_department_set$|ws_owner_create_company_with$|ws_owner_overview$|ws_owner_company_work$)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_owner_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig); END IF;
  END LOOP;
END $$;
