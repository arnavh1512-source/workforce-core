-- 0065: what a company teaches its agents (ADR-0077).
--   * "How we do it": a department's own note. An admin writes it, or an agent drafts it from that
--     department's files. Nothing is used until an admin approves it; each approval is a version.
--   * "What we told the agents": a person's reply to an agent that asked something back is kept for
--     that department. An admin's reply is for admins' questions only.
-- Both are data to an agent. Nothing here reads them to decide who may do what.
--   * Replaced, one line each: wf._wr_missing (from 0061) and wf._wr_file_left (from 0060).
-- Rollback: the matching down file.

CREATE TABLE wf.ws_howto_versions (
  company     text NOT NULL,
  department  text NOT NULL CHECK (department <> 'outcome'),
  version     integer NOT NULL CHECK (version >= 1),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 6000),
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company, department, version),
  FOREIGN KEY (approved_by, company) REFERENCES wf.ws_users (id, company)
);
-- Which version is in use. in_use NULL: stopped, and stopped_at says which one it was.
CREATE TABLE wf.ws_howto (
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  department  text NOT NULL,
  in_use      integer,
  stopped_at  integer,
  PRIMARY KEY (company, department)
);
CREATE TABLE wf.ws_howto_drafts (
  company     text NOT NULL,
  department  text NOT NULL CHECK (department <> 'outcome'),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 6000),
  made_by     uuid NOT NULL,
  made_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  from_files  boolean NOT NULL DEFAULT false,
  stand_in    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (company, department),
  FOREIGN KEY (made_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE TABLE wf.ws_company_answers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  department  text NOT NULL,
  admins_only boolean NOT NULL DEFAULT false,
  question    text NOT NULL CHECK (length(question) BETWEEN 1 AND 600),
  reply       text NOT NULL CHECK (length(reply) BETWEEN 1 AND 2000),
  by_user     uuid NOT NULL,
  -- "an admin" or "someone in Sales": all an agent is told about who said it.
  by_role     text NOT NULL,
  ask_id      uuid NOT NULL,   -- the request that was the reply
  result_id   uuid NOT NULL,   -- the answer that asked; it may be deleted later
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  used_at     timestamptz,
  FOREIGN KEY (by_user, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_company_answers_department ON wf.ws_company_answers (company, department, at DESC);
CREATE INDEX ws_company_answers_result ON wf.ws_company_answers (result_id);
REVOKE ALL ON wf.ws_howto_versions, wf.ws_howto, wf.ws_howto_drafts, wf.ws_company_answers FROM PUBLIC;

-- A draft is a job of its own, as a goal's split is: no request.
ALTER TABLE wf.ws_jobs ADD COLUMN howto_department text, ADD COLUMN howto_by uuid REFERENCES wf.ws_users (id);
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_kind_check;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_kind_check CHECK (kind IN ('finance', 'sales', 'reports', 'front_desk', 'key_test', 'role', 'goal_split', 'howto_draft'));
ALTER TABLE wf.ws_jobs DROP CONSTRAINT ws_jobs_check1;
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_check1 CHECK ((kind IN ('key_test', 'goal_split', 'howto_draft')) = (ask_id IS NULL));
ALTER TABLE wf.ws_jobs ADD CONSTRAINT ws_jobs_howto CHECK ((kind = 'howto_draft') = (howto_department IS NOT NULL AND howto_by IS NOT NULL));
CREATE INDEX ws_jobs_howto_department ON wf.ws_jobs (company, howto_department) WHERE howto_department IS NOT NULL;

-- 0061's function: a draft needs what a role job needs, the key and room under the limit.
CREATE OR REPLACE FUNCTION wf._wr_missing(p_company text, p_kind text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE s wf.ws_runner_setups;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_ai_keys k WHERE k.company = p_company) THEN RETURN 'no_key'; END IF;
  IF p_kind = 'key_test' THEN RETURN NULL; END IF;
  IF p_kind IN ('role', 'goal_split', 'howto_draft') THEN RETURN CASE WHEN wf._am_waits(p_company) THEN 'spend_cap' END; END IF;
  s := wf._wr_setup(p_company, p_kind);
  IF p_kind <> 'front_desk' AND COALESCE(cardinality(s.file_ids), 0) = 0 THEN RETURN 'no_files'; END IF;
  IF p_kind = 'finance' AND COALESCE(s.sector, '') = '' THEN RETURN 'no_info'; END IF;
  IF p_kind IN ('sales', 'front_desk') AND COALESCE(s.info, '') = '' THEN RETURN 'no_info'; END IF;
  IF wf._am_waits(p_company) THEN RETURN 'spend_cap'; END IF;
  RETURN NULL;
END $$;

-- 0060's function: a draft under way also learned from the file that left.
CREATE OR REPLACE FUNCTION wf._wr_file_left() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  -- Work under way read that file: what it learned from it is not kept (wr_briefing_set, wr_howto_drafted). Before the DELETE, so that one written meanwhile is seen.
  UPDATE wf.ws_jobs SET file_left = true WHERE company = OLD.company AND state = 'working'
     AND ((kind = 'role' AND COALESCE(scope, '*') IN ('*', OLD.department)) OR (kind = 'howto_draft' AND howto_department = OLD.department));
  DELETE FROM wf.ws_briefings WHERE company = OLD.company AND scope IN ('*', OLD.department);
  RETURN NULL;
END $$;

-- ---- a reply to an agent that asked back is kept ----
-- At the end of the transaction, when the request is what it will be (whose words, for whom).
CREATE FUNCTION wf.workspace_answer_kept() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; r wf.ws_results; u wf.ws_users; v_question text;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = NEW.id;
  IF a.id IS NULL OR a.practice THEN RETURN NULL; END IF;
  SELECT * INTO r FROM wf.ws_results x WHERE x.id = a.about_result AND x.company = a.company AND x.removed_at IS NULL;
  SELECT btrim(o.work->>'asksBack') INTO v_question FROM wf.ws_errands e
    JOIN wf.ws_asks o ON e.maker = 'ask' AND o.company = e.company AND e.ref = o.id::text || '/' || o.returns
   WHERE e.id = r.errand_id AND o.practice IS NOT TRUE;
  IF COALESCE(v_question, '') = '' THEN RETURN NULL; END IF;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = a.asked_by AND x.company = a.company;
  INSERT INTO wf.ws_company_answers (company, department, admins_only, question, reply, by_user, by_role, ask_id, result_id)
  VALUES (a.company, r.department, a.admins_only OR r.admins_only, left(v_question, 600), left(a.question, 2000), u.id,
          CASE WHEN u.is_admin THEN 'an admin' ELSE 'someone in ' || wf._ws_department_name(a.company, r.department) END, a.id, r.id);
  -- Two hundred for a department: the ones unused longest go.
  DELETE FROM wf.ws_company_answers x WHERE x.id IN (
    SELECT y.id FROM wf.ws_company_answers y WHERE y.company = a.company AND y.department = r.department
     ORDER BY COALESCE(y.used_at, y.at) DESC, y.at DESC, y.id OFFSET 200);
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER workspace_answer_kept AFTER INSERT ON wf.ws_asks DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.about_result IS NOT NULL) EXECUTE FUNCTION wf.workspace_answer_kept();

-- ---- helpers ----
-- A department of mine that has a way of working: not Outcome.
CREATE FUNCTION wf._cm_department(me wf.ws_users, p_department text) RETURNS wf.ws_departments
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'choose a department' USING ERRCODE = 'WF258'; END IF;
  RETURN d;
END $$;
CREATE FUNCTION wf._cm_log(me wf.ws_users, p_action text, p_department text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, p_action, jsonb_build_object('department', p_department));
  PERFORM wf._ws_audit('workspace_' || p_action, me.company, jsonb_build_object('by', me.id, 'department', p_department));
END $$;
CREATE FUNCTION wf._cm_text(p_text text, p_max integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v text := wf._ws_parcel_text(p_text, p_max);
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'write something' USING ERRCODE = 'WF153'; END IF;
  RETURN v;
END $$;
CREATE FUNCTION wf._cm_cancel(p_company text, p_department text) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  UPDATE wf.ws_jobs SET state = 'failed', reason = 'cancelled', lease_until = NULL, finished_at = clock_timestamp()
   WHERE company = p_company AND howto_department = p_department AND state IN ('waiting', 'working')
$$;
-- A kept answer this person may see; anything else is "not found".
CREATE FUNCTION wf._cm_may(me wf.ws_users, x wf.ws_company_answers) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((x).company = (me).company AND wf._ws_in_department(me, (x).department) AND (NOT (x).admins_only OR (me).is_admin), false)
$$;
CREATE FUNCTION wf._cm_answer(me wf.ws_users, p_answer uuid) RETURNS wf.ws_company_answers
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE x wf.ws_company_answers;
BEGIN
  SELECT * INTO x FROM wf.ws_company_answers y WHERE y.id = p_answer AND y.company = me.company;
  IF x.id IS NULL OR NOT wf._cm_may(me, x) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN x;
END $$;
-- One kept answer as the site shows it. A person who was removed has no name here.
CREATE FUNCTION wf._cm_line(me wf.ws_users, x wf.ws_company_answers) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (x).id, 'question', (x).question, 'reply', (x).reply, 'at', (x).at, 'adminsOnly', (x).admins_only,
    'by', (SELECT CASE WHEN u.status = 'active' THEN u.display_name END FROM wf.ws_users u WHERE u.id = (x).by_user AND u.company = (x).company),
    'mine', (x).by_user = (me).id, 'mayEdit', (me).is_admin, 'mayDelete', (me).is_admin OR (x).by_user = (me).id,
    'result', (SELECT r.id FROM wf.ws_results r WHERE r.id = (x).result_id AND r.company = (x).company AND r.removed_at IS NULL AND wf._rs_may(me, r.department, r.admins_only)),
    'gone', NOT EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = (x).result_id AND r.company = (x).company AND r.removed_at IS NULL))
$$;

-- ---- people ----
CREATE FUNCTION wf.ws_howto(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments; h wf.ws_howto; t wf.ws_howto_drafts; j wf.ws_jobs; v_use jsonb;
BEGIN
  d := wf._cm_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  SELECT * INTO h FROM wf.ws_howto x WHERE x.company = me.company AND x.department = d.slug;
  SELECT jsonb_build_object('version', v.version, 'body', v.body, 'at', v.approved_at, 'by', wf._rs_person(v.company, v.approved_by)) INTO v_use
    FROM wf.ws_howto_versions v WHERE v.company = me.company AND v.department = d.slug AND v.version = h.in_use;
  IF me.is_admin THEN
    SELECT * INTO t FROM wf.ws_howto_drafts x WHERE x.company = me.company AND x.department = d.slug;
    SELECT * INTO j FROM wf.ws_jobs x WHERE x.company = me.company AND x.howto_department = d.slug ORDER BY x.created_at DESC, x.id DESC LIMIT 1;
  END IF;
  RETURN jsonb_build_object('department', d.slug, 'name', d.name, 'inUse', v_use,
    'canBack', h.stopped_at IS NOT NULL OR COALESCE(h.in_use, 0) > 1,
    'draft', CASE WHEN t.body IS NOT NULL THEN jsonb_build_object('body', t.body, 'at', t.made_at, 'by', wf._rs_person(t.company, t.made_by), 'fromFiles', t.from_files, 'standIn', t.stand_in) END,
    'job', CASE WHEN j.id IS NOT NULL THEN jsonb_build_object('state', j.state, 'why', CASE WHEN j.state = 'failed' THEN j.reason
             WHEN j.state = 'waiting' THEN CASE WHEN wf._stopped(me.company) THEN 'stopped' ELSE COALESCE(wf._wr_missing(me.company, j.kind), 'queued') END END) END,
    'answers', (SELECT COALESCE(jsonb_agg(wf._cm_line(me, x) ORDER BY x.at DESC, x.id), '[]') FROM wf.ws_company_answers x
                 WHERE x.company = me.company AND x.department = d.slug AND wf._cm_may(me, x)));
END $$;

CREATE FUNCTION wf.ws_howto_save(p_token_hash text, p_department text, p_body text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._cm_department(me, p_department);
  INSERT INTO wf.ws_howto_drafts (company, department, body, made_by) VALUES (me.company, d.slug, wf._cm_text(p_body, 6000), me.id)
  ON CONFLICT (company, department) DO UPDATE SET body = EXCLUDED.body, made_by = EXCLUDED.made_by, made_at = clock_timestamp();
  PERFORM wf._ws_audit('workspace_howto_saved', me.company, jsonb_build_object('by', me.id, 'department', d.slug));
END $$;

-- The yes: what the admin saw and changed becomes a new version, and the one in use.
CREATE FUNCTION wf.ws_howto_use(p_token_hash text, p_department text, p_body text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_body text; v_n integer;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._cm_department(me, p_department);
  v_body := wf._cm_text(p_body, 6000);
  SELECT COALESCE(max(x.version), 0) + 1 INTO v_n FROM wf.ws_howto_versions x WHERE x.company = me.company AND x.department = d.slug;
  INSERT INTO wf.ws_howto_versions (company, department, version, body, approved_by) VALUES (me.company, d.slug, v_n, v_body, me.id);
  INSERT INTO wf.ws_howto (company, department, in_use) VALUES (me.company, d.slug, v_n)
  ON CONFLICT (company, department) DO UPDATE SET in_use = EXCLUDED.in_use, stopped_at = NULL;
  DELETE FROM wf.ws_howto_drafts WHERE company = me.company AND department = d.slug;
  PERFORM wf._cm_cancel(me.company, d.slug);
  PERFORM wf._cm_log(me, 'howto_used', d.slug);
  RETURN v_n;
END $$;

CREATE FUNCTION wf.ws_howto_draft(p_token_hash text, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._cm_department(me, p_department);
  IF EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.company = me.company AND j.howto_department = d.slug AND j.state IN ('waiting', 'working')) THEN
    RAISE EXCEPTION 'the agent has it already' USING ERRCODE = 'WF158';
  END IF;
  -- Each may cost money.
  IF (SELECT count(*) FROM wf.ws_jobs j WHERE j.company = me.company AND j.kind = 'howto_draft' AND j.created_at > clock_timestamp() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'twenty drafts in a day' USING ERRCODE = 'WF304';
  END IF;
  INSERT INTO wf.ws_jobs (company, kind, howto_department, howto_by) VALUES (me.company, 'howto_draft', d.slug, me.id);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  PERFORM wf._ws_audit('workspace_howto_draft_asked', me.company, jsonb_build_object('by', me.id, 'department', d.slug));
END $$;

CREATE FUNCTION wf.ws_howto_discard(p_token_hash text, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._cm_department(me, p_department);
  DELETE FROM wf.ws_howto_drafts WHERE company = me.company AND department = d.slug;
  PERFORM wf._cm_cancel(me.company, d.slug);
  PERFORM wf._ws_audit('workspace_howto_discarded', me.company, jsonb_build_object('by', me.id, 'department', d.slug));
END $$;

CREATE FUNCTION wf.ws_howto_stop(p_token_hash text, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._cm_department(me, p_department);
  UPDATE wf.ws_howto SET stopped_at = in_use, in_use = NULL WHERE company = me.company AND department = d.slug AND in_use IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'nothing is in use' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._cm_log(me, 'howto_stopped', d.slug);
END $$;

-- Undo: after "Stop using it" the same one again, otherwise the version before.
CREATE FUNCTION wf.ws_howto_back(p_token_hash text, p_department text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments;
BEGIN
  PERFORM wf._ws_admin(me);
  d := wf._cm_department(me, p_department);
  UPDATE wf.ws_howto SET in_use = COALESCE(stopped_at, in_use - 1), stopped_at = NULL
   WHERE company = me.company AND department = d.slug AND (stopped_at IS NOT NULL OR in_use > 1);
  IF NOT FOUND THEN RAISE EXCEPTION 'there is no version before' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._cm_log(me, 'howto_back', d.slug);
END $$;

CREATE FUNCTION wf.ws_answer_edit(p_token_hash text, p_answer uuid, p_reply text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); x wf.ws_company_answers := wf._cm_answer(me, p_answer);
BEGIN
  PERFORM wf._ws_admin(me);
  UPDATE wf.ws_company_answers SET reply = wf._cm_text(p_reply, 2000) WHERE id = x.id;
  PERFORM wf._cm_log(me, 'answer_changed', x.department);
  RETURN x.department;
END $$;

CREATE FUNCTION wf.ws_answer_delete(p_token_hash text, p_answer uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); x wf.ws_company_answers := wf._cm_answer(me, p_answer);
BEGIN
  IF x.by_user <> me.id THEN PERFORM wf._ws_admin(me); END IF;
  DELETE FROM wf.ws_company_answers WHERE id = x.id;
  PERFORM wf._cm_log(me, 'answer_deleted', x.department);
  RETURN x.department;
END $$;

-- What was kept from a reply to this result, for its page.
CREATE FUNCTION wf.ws_answers_of_result(p_token_hash text, p_result uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); r wf.ws_results;
BEGIN
  r := wf._rs_mine(me, p_result);
  RETURN (SELECT COALESCE(jsonb_agg(wf._cm_line(me, x) ORDER BY x.at, x.id), '[]') FROM wf.ws_company_answers x WHERE x.result_id = r.id AND wf._cm_may(me, x));
END $$;

-- ---- the runner ----
-- What a role job is told of the company: its department's note, for the adviser the others too, and the kept answers.
CREATE FUNCTION wf.wr_memory(p_job uuid, p_fence bigint) RETURNS jsonb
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
                WHERE h.company = j.company AND a.advisor AND (v_all OR h.department = a.department)),
    'answers', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'question', x.question, 'reply', x.reply, 'at', x.at, 'by', x.by_role) ORDER BY x.at DESC, x.id), '[]')
                  FROM wf.ws_company_answers x
                 WHERE x.company = j.company AND x.department = a.department AND (NOT x.admins_only OR v_all) AND x.ask_id <> a.id));
END $$;

-- Which of them the job was given, so that the ones never used are the first to go.
CREATE FUNCTION wf.wr_memory_used(p_job uuid, p_fence bigint, p_answers uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  UPDATE wf.ws_company_answers SET used_at = clock_timestamp() WHERE company = j.company AND id = ANY (p_answers[1:10]);
END $$;

CREATE FUNCTION wf._cm_job(p_job uuid, p_fence bigint) RETURNS wf.ws_jobs
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'howto_draft' THEN RAISE EXCEPTION 'this job is not yours any more' USING ERRCODE = 'WF272'; END IF;
  PERFORM wf._stop_guard(j.company);
  RETURN j;
END $$;
CREATE FUNCTION wf.wr_howto(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._cm_job(p_job, p_fence);
BEGIN
  RETURN jsonb_build_object('department', j.howto_department, 'name', wf._ws_department_name(j.company, j.howto_department));
END $$;

-- The files of the draft's one department, sealed, as wf.wr_files gives them.
CREATE FUNCTION wf.wr_howto_files(p_job uuid, p_fence bigint)
RETURNS TABLE (company text, name text, kind text, blob_id uuid, key_version integer, nonce bytea, content bytea, wrapped bytea, master_version integer, link uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._cm_job(p_job, p_fence);
BEGIN
  RETURN QUERY SELECT j.company, x.name, x.kind, x.id, x.key_version, x.nonce, x.content, x.wrapped, x.master_version, NULL::uuid FROM (
    SELECT f.name, f.kind, b.id, b.key_version, b.nonce, b.content, k.wrapped, k.master_version, f.added_at, f.id AS file_id,
           sum(octet_length(b.content)) OVER (ORDER BY f.added_at DESC, f.id) AS so_far, row_number() OVER (ORDER BY f.added_at DESC, f.id) AS n
      FROM wf.ws_files f JOIN wf.ws_blobs b ON b.id = f.blob_id AND b.company = f.company
      JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
     WHERE f.company = j.company AND f.state = 'active' AND f.department = j.howto_department) x
   WHERE x.n <= 100 AND x.so_far <= 40 * 1024 * 1024 ORDER BY x.added_at, x.file_id;
END $$;

-- The draft waits for an admin. Nothing of it is used by itself.
CREATE FUNCTION wf.wr_howto_drafted(p_job uuid, p_fence bigint, p_body text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._cm_job(p_job, p_fence);
BEGIN
  IF COALESCE(length(btrim(p_body)), 0) NOT BETWEEN 1 AND 6000 THEN RAISE EXCEPTION 'the finished work is not well formed' USING ERRCODE = 'WF256'; END IF;
  -- A file it read has gone since.
  IF j.file_left THEN
    UPDATE wf.ws_jobs SET state = 'failed', reason = 'bad_file', lease_until = NULL, finished_at = clock_timestamp() WHERE id = j.id;
    RETURN;
  END IF;
  INSERT INTO wf.ws_howto_drafts (company, department, body, made_by, from_files, stand_in) VALUES (j.company, j.howto_department, p_body, j.howto_by, true, j.stand_in)
  ON CONFLICT (company, department) DO UPDATE SET body = EXCLUDED.body, made_by = EXCLUDED.made_by, made_at = clock_timestamp(), from_files = true, stand_in = EXCLUDED.stand_in;
  UPDATE wf.ws_jobs SET state = 'done', lease_until = NULL, finished_at = clock_timestamp() WHERE id = j.id;
  PERFORM wf._ws_audit('workspace_job_done', j.company, jsonb_build_object('job', j.id));
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_cm_|ws_howto|ws_answer|wr_howto|wr_memory|workspace_answer_)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig); END IF;
    IF f.proname ~ '^wr_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_runner', f.sig); END IF;
  END LOOP;
END $$;
