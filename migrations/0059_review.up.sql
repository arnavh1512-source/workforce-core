-- 0059: what the security review of 2026-12-24 found inside one company (docs/security/review-2026-12-24.md).
--   * What a job may read is decided once, when the work begins; what was made from all files is for admins, whatever happens to the asker meanwhile.
--   * An admin's follow-up question is not shown to the department in a result's history.
--   * Who loses their access, or their admin rights, leaves nothing running that needed them.
--   * A briefing goes when a file it was made from goes.
--   * A new sign-in link for somebody who has an account needs a fresh "it is you".
--   * The runner is told which connected tool gave a file.
--   * Limits where one person could go on without end.
ALTER TABLE wf.ws_jobs ADD COLUMN scope text;
-- Work that is under way right now keeps what it began with, as far as that can still be told.
UPDATE wf.ws_jobs j SET scope = CASE WHEN a.admins_only THEN '*' ELSE wf._wr_scope(j.ask_id) END FROM wf.ws_asks a WHERE a.id = j.ask_id AND j.kind = 'role' AND j.state = 'working';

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
    -- Decided once, when the work begins: what it may read, and who may read what comes of it.
    IF j.kind = 'role' AND j.scope IS NULL THEN UPDATE wf.ws_jobs SET scope = wf._wr_scope(j.ask_id) WHERE id = j.id RETURNING * INTO j; END IF;
    s := wf._wr_setup(j.company, j.kind);
  END IF;
  RETURN jsonb_build_object('job', j.id, 'fence', j.fence, 'company', j.company, 'kind', j.kind, 'department', a.department, 'advisor', COALESCE(a.advisor, false), 'about', wf._wr_about(a), 'scope', j.scope, 'standIn', j.stand_in,
    'question', a.question, 'practice', COALESCE(a.practice, false), 'info', COALESCE(s.info, ''), 'sector', COALESCE(s.sector, ''), 'previousObjective', v_old,
    'made', (SELECT count(*) FROM wf.ws_job_made m WHERE m.job_id = j.id));
END $$;

DROP FUNCTION wf.wr_files(uuid, bigint);
CREATE FUNCTION wf.wr_files(p_job uuid, p_fence bigint)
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
       WHERE f.company = j.company AND f.state = 'active' AND COALESCE(j.scope, wf._wr_scope(j.ask_id)) IN ('*', f.department)) x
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
REVOKE ALL ON FUNCTION wf.wr_files(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.wr_files(uuid, bigint) TO wf_runner;

CREATE OR REPLACE FUNCTION wf.ws_new_link(p_token_hash text, p_user uuid, p_invite_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users; v_purpose text;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  IF u.status = 'disabled' THEN RAISE EXCEPTION 'this person is disabled; enable them first' USING ERRCODE = 'WF158'; END IF;
  v_purpose := CASE u.status WHEN 'invited' THEN 'invite' ELSE 'reset' END;
  -- A link opens the account of somebody who has one, and takes their passkeys away: an unattended session must not be enough.
  IF v_purpose = 'reset' THEN PERFORM wf._ws_fresh_strict(p_token_hash, 'reset_link', u.id::text); END IF;
  PERFORM wf._ws_link(u.id, v_purpose, p_invite_hash, me.id);
  PERFORM wf._ws_event(me.company, me.id, NULL, v_purpose || '_link_made', u.id);
  PERFORM wf._ws_audit('workspace_link_made', me.company, jsonb_build_object('by', me.id, 'user', u.id, 'purpose', v_purpose));
  RETURN v_purpose;
END $$;

CREATE OR REPLACE FUNCTION wf.wr_briefing(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  RETURN (SELECT b.body FROM wf.ws_briefings b WHERE b.company = j.company AND b.scope = COALESCE(j.scope, wf._wr_scope(j.ask_id)));
END $$;

CREATE OR REPLACE FUNCTION wf.wr_briefing_set(p_job uuid, p_fence bigint, p_body jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'role' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  INSERT INTO wf.ws_briefings (company, scope, body) VALUES (j.company, COALESCE(j.scope, wf._wr_scope(j.ask_id)), p_body)
  ON CONFLICT (company, scope) DO UPDATE SET body = EXCLUDED.body, made_at = clock_timestamp();
END $$;

CREATE OR REPLACE FUNCTION wf.wr_can_change(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'role' OR j.stand_in THEN RETURN '[]'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('link', l.id, 'tool', l.tool, 'department', l.department) ORDER BY l.set_at, l.id), '[]')
            FROM wf.ws_links l WHERE l.company = j.company AND l.removed_at IS NULL AND l.may_change AND l.status = 'working' AND COALESCE(j.scope, wf._wr_scope(j.ask_id)) IN ('*', l.department));
END $$;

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
    'madeAt', clock_timestamp(), 'restricted', a.admins_only OR EXISTS (SELECT 1 FROM wf.ws_jobs k WHERE k.ask_id = a.id AND k.scope = '*') OR (EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.ask_id = a.id AND j.kind = 'role') AND COALESCE(w->>'scope', '*') = '*'));
END $$;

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

CREATE OR REPLACE FUNCTION wf._rs_ask(me wf.ws_users, p_department text, p_question text, p_about uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments; v_q text; v_id uuid;
BEGIN
  d := wf._ws_require_department(me, p_department);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'ask a department' USING ERRCODE = 'WF258'; END IF;
  v_q := wf._ws_parcel_text(p_question, 2000);
  IF v_q IS NULL THEN RAISE EXCEPTION 'say what you want done' USING ERRCODE = 'WF153'; END IF;
  IF (SELECT count(*) FROM wf.ws_asks a WHERE a.company = me.company AND a.department = d.slug AND a.state IN ('asked', 'working')) >= 20 THEN
    RAISE EXCEPTION 'twenty requests are open for that department already' USING ERRCODE = 'WF254';
  END IF;
  -- Asking and cancelling in turn would never reach the twenty: each request may cost money.
  IF (SELECT count(*) FROM wf.ws_asks a WHERE a.company = me.company AND a.asked_by = me.id AND a.created_at > clock_timestamp() - interval '24 hours') >= 100 THEN
    RAISE EXCEPTION 'a hundred requests in a day' USING ERRCODE = 'WF304';
  END IF;
  INSERT INTO wf.ws_asks (company, department, asked_by, question, about_result) VALUES (me.company, d.slug, me.id, v_q, p_about) RETURNING id INTO v_id;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._ws_audit('workspace_work_asked', me.company, jsonb_build_object('by', me.id, 'ask', v_id));
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION wf.ws_worth_set(p_token_hash text, p_result uuid, p_minutes integer, p_money_paise bigint, p_money_kind text, p_how text) RETURNS uuid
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
  IF (SELECT count(*) FROM wf.ws_worth w WHERE w.result_id = r.id) >= 50 THEN RAISE EXCEPTION 'said fifty times' USING ERRCODE = 'WF304'; END IF;
  UPDATE wf.ws_worth SET ended_at = clock_timestamp() WHERE result_id = r.id AND ended_at IS NULL;
  INSERT INTO wf.ws_worth (company, result_id, who, minutes, money_paise, money_kind, how, confirmed_by, confirmed_at)
  VALUES (me.company, r.id, me.id, p_minutes, p_money_paise, p_money_kind, v_how, CASE WHEN me.is_admin AND p_money_paise IS NOT NULL THEN me.id END, CASE WHEN me.is_admin AND p_money_paise IS NOT NULL THEN clock_timestamp() END)
  RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_worth_said', me.company, jsonb_build_object('by', me.id, 'result', r.id));
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION wf._wo_wiped() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_jobs uuid[];
BEGIN
  UPDATE wf.ws_worth SET money_paise = NULL, money_kind = NULL, how = NULL, confirmed_by = NULL, confirmed_at = NULL, ended_at = COALESCE(ended_at, clock_timestamp()) WHERE result_id = NEW.id;
  -- Changes prepared with it (0057): one nobody decided goes; of one that was, what was changed stays, so that it can be undone, but not why.
  v_jobs := ARRAY(SELECT j.id FROM wf.ws_errands e JOIN wf.ws_asks o ON e.maker = 'ask' AND o.company = e.company AND e.ref = o.id::text || '/' || o.returns JOIN wf.ws_jobs j ON j.ask_id = o.id WHERE e.id = NEW.errand_id);
  DELETE FROM wf.ws_tool_changes WHERE job_id = ANY (v_jobs) AND state = 'prepared';
  UPDATE wf.ws_tool_changes SET why = '' WHERE job_id = ANY (v_jobs);
  -- One that failed is not tried again on the word of an answer nobody can read any more.
  UPDATE wf.ws_tool_changes SET state = 'declined', reason = NULL WHERE job_id = ANY (v_jobs) AND state = 'failed';
  RETURN NULL;
END $$;

-- ---- somebody lost access, or stopped being an admin ----
CREATE FUNCTION wf._ws_rights_lost() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_gone boolean := NEW.status <> 'active';
BEGIN
  -- Regular work is the department's, not one person's: it goes on.
  -- Who only stops being an admin keeps their request: it reads their department's files, and what an admin asked stays for admins.
  UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = NEW.company AND asked_by = NEW.id AND state = 'asked' AND schedule_id IS NULL AND v_gone;
  UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
   WHERE company = NEW.company AND decided_by = NEW.id AND state = 'approved' AND (lease_until IS NULL OR lease_until <= clock_timestamp());
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE company = NEW.company AND user_id = NEW.id AND kind = 'worth_ask' AND dismissed_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_rights_lost AFTER UPDATE OF status, is_admin ON wf.ws_users FOR EACH ROW
  WHEN ((OLD.status = 'active' AND NEW.status <> 'active') OR (OLD.is_admin AND NOT NEW.is_admin)) EXECUTE FUNCTION wf._ws_rights_lost();

-- ---- a file went, or went to another department ----
CREATE FUNCTION wf._wr_file_left() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  DELETE FROM wf.ws_briefings WHERE company = OLD.company AND scope IN ('*', OLD.department);
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_file_left AFTER UPDATE OF state, department ON wf.ws_files FOR EACH ROW
  WHEN (OLD.state = 'active' AND (NEW.state <> 'active' OR NEW.department <> OLD.department)) EXECUTE FUNCTION wf._wr_file_left();
-- What is kept today may be from files that are gone.
DELETE FROM wf.ws_briefings;

REVOKE ALL ON FUNCTION wf._ws_rights_lost(), wf._wr_file_left() FROM PUBLIC;
