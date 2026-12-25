-- 0063: What's new, in the dashboard, and ready questions for kinds of business (ADR-0075).
--   * ws_news lists a person's own notices: what waits, and what was read in the last 30 days.
--     Security notices keep their rules: only ws_dismiss_notice, by that person, ends one.
--   * A person who asked for work is told when it arrived, or that it could not be done
--     (work_ready). Never a word of the question or the answer.
--   * ws_news_prefs: which ordinary kinds a person wants to hear of. Security, the admin's tasks,
--     other departments' requests and everything not named are always shown.
--   * ws_business_kinds: the kind of business a company's admin chose. It only chooses which of
--     our own example questions and file lists are shown.
--   * Replaced: wf.ws_undo, from 0046, with one more thing it can undo (the kind of business).
-- Rollback: the matching down file. Changes keeps its lines.

-- ---- what each person wants to hear of ----
CREATE TABLE wf.ws_news_prefs (
  user_id  uuid PRIMARY KEY,
  company  text NOT NULL,
  files    boolean NOT NULL DEFAULT true,
  parcels  boolean NOT NULL DEFAULT true,
  work     boolean NOT NULL DEFAULT true,
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company) ON DELETE CASCADE
);

CREATE FUNCTION wf._nw_wanted(p wf.ws_news_prefs, p_kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE
    WHEN p_kind IN ('files_new', 'files_handed', 'agent_filed') THEN COALESCE((p).files, true)
    WHEN p_kind LIKE 'parcel\_%' THEN COALESCE((p).parcels, true)
    WHEN p_kind = 'work_ready' OR p_kind LIKE 'result\_%' THEN COALESCE((p).work, true)
    ELSE true END
$$;

-- A general "a result arrived" says nothing more to somebody who was told their own work is ready.
CREATE FUNCTION wf._nw_said_already(n_user uuid, n_kind text, n_department text, n_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT n_kind IN ('result_new', 'result_restricted') AND EXISTS (SELECT 1 FROM wf.ws_notices w
    WHERE w.user_id = n_user AND w.kind = 'work_ready' AND w.department = n_department AND w.created_at >= n_at - interval '1 minute')
$$;

-- The department where a notice without one is dealt with, from the company's own parcels and department names.
CREATE FUNCTION wf._nw_place(me wf.ws_users, p_kind text, p_body text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN p_kind = 'goal_task' THEN
    (SELECT d.slug FROM wf.ws_departments d WHERE d.company = (me).company AND p_body = wf._gl_task_words(d.company, d.slug) AND wf._ws_in_department(me, d.slug) ORDER BY d.slug LIMIT 1)
  ELSE (
  SELECT CASE WHEN p_kind = 'parcel_new' THEN p.to_department ELSE p.from_department END
    FROM wf.ws_parcels p
   WHERE p.company = (me).company AND p_kind LIKE 'parcel\_%'
     AND p_body = CASE WHEN p_kind = 'parcel_new'
       THEN 'A parcel from ' || wf._ws_department_name(p.company, p.from_department) || ' is waiting in the ' || wf._ws_department_name(p.company, p.to_department) || ' Courier.'
       ELSE wf._ws_department_name(p.company, p.to_department) || ' ' || substr(p_kind, 8) || ' a parcel that you sent from ' || wf._ws_department_name(p.company, p.from_department) || '.' END
     AND wf._ws_in_department(me, CASE WHEN p_kind = 'parcel_new' THEN p.to_department ELSE p.from_department END)
   ORDER BY p.sent_at DESC LIMIT 1)
  END
$$;

-- ---- the list ----
CREATE FUNCTION wf.ws_news(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); p wf.ws_news_prefs; v_new jsonb; v_read jsonb;
BEGIN
  SELECT * INTO p FROM wf.ws_news_prefs x WHERE x.user_id = me.id;
  -- What waits is exactly what ws_my_notices says waits, less what this person does not want to hear of.
  SELECT COALESCE(jsonb_agg(e.v || jsonb_build_object('place', COALESCE(e.v->>'department', wf._nw_place(me, n.kind, n.body)))
           ORDER BY n.created_at DESC, n.id DESC), '[]') INTO v_new
    FROM jsonb_array_elements(wf.ws_my_notices(p_token_hash)) e(v)
    JOIN wf.ws_notices n ON n.id = (e.v->>'id')::bigint AND n.user_id = me.id
   WHERE (n.security OR wf._nw_wanted(p, n.kind)) AND NOT wf._nw_said_already(me.id, n.kind, n.department, n.created_at);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'at', n.created_at, 'kind', n.kind, 'security', n.security, 'department', n.department,
           'place', COALESCE(n.department, wf._nw_place(me, n.kind, n.body)),
           'text', CASE WHEN n.kind = 'files_new' THEN n.body || '.' ELSE replace(n.body, 'A colleague', 'Someone') END)
           ORDER BY n.created_at DESC, n.id DESC), '[]') INTO v_read
    FROM (SELECT x.* FROM wf.ws_notices x
           WHERE x.user_id = me.id AND x.dismissed_at > clock_timestamp() - interval '30 days'
             AND (x.department IS NULL OR wf._ws_in_department(me, x.department))
             AND (x.kind <> 'result_restricted' OR me.is_admin)
             AND (x.security OR wf._nw_wanted(p, x.kind))
             AND NOT wf._nw_said_already(me.id, x.kind, x.department, x.created_at)
           ORDER BY x.created_at DESC, x.id DESC LIMIT 100) n;
  RETURN jsonb_build_object('new', v_new, 'read', v_read);
END $$;

-- One notice, by the same rules as Dismiss. A general result notice behind it goes along.
CREATE FUNCTION wf.ws_news_read(p_token_hash text, p_notice bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users; n wf.ws_notices;
BEGIN
  PERFORM wf.ws_dismiss_notice(p_token_hash, p_notice);
  me := wf._ws_me(p_token_hash);
  SELECT * INTO n FROM wf.ws_notices x WHERE x.id = p_notice AND x.user_id = me.id;
  IF n.kind = 'work_ready' THEN
    UPDATE wf.ws_notices x SET dismissed_at = clock_timestamp()
     WHERE x.user_id = me.id AND x.department = n.department AND x.kind IN ('result_new', 'result_restricted') AND x.dismissed_at IS NULL;
  END IF;
END $$;

-- Every ordinary one. A security notice is ended one at a time, by its own button.
CREATE FUNCTION wf.ws_news_read_all(p_token_hash text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_n integer;
BEGIN
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE user_id = me.id AND dismissed_at IS NULL AND NOT security;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

CREATE FUNCTION wf.ws_news_prefs(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); p wf.ws_news_prefs;
BEGIN
  SELECT * INTO p FROM wf.ws_news_prefs x WHERE x.user_id = me.id;
  RETURN jsonb_build_object('files', COALESCE(p.files, true), 'parcels', COALESCE(p.parcels, true), 'work', COALESCE(p.work, true));
END $$;

CREATE FUNCTION wf.ws_news_prefs_set(p_token_hash text, p_files boolean, p_parcels boolean, p_work boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  IF p_files IS NULL OR p_parcels IS NULL OR p_work IS NULL THEN RAISE EXCEPTION 'say yes or no' USING ERRCODE = 'WF153'; END IF;
  INSERT INTO wf.ws_news_prefs (user_id, company, files, parcels, work) VALUES (me.id, me.company, p_files, p_parcels, p_work)
  ON CONFLICT (user_id) DO UPDATE SET files = EXCLUDED.files, parcels = EXCLUDED.parcels, work = EXCLUDED.work;
END $$;

-- ---- "your work is ready" ----
-- A notice of finished work carries its department, as a result's does, so it vanishes with the right to it.
-- The admin's tasks and other departments' requests (built apart from this) may carry one too.
ALTER TABLE wf.ws_notices DROP CONSTRAINT ws_notices_files,
  ADD CONSTRAINT ws_notices_files CHECK (
    CASE WHEN kind = 'files_new' THEN department IS NOT NULL AND from_change IS NOT NULL
         WHEN kind LIKE 'result\_%' OR kind = 'work_ready' THEN department IS NOT NULL AND from_change IS NULL
         WHEN kind IN ('goal_task', 'file_wanted', 'wanted_done') THEN from_change IS NULL
         ELSE department IS NULL AND from_change IS NULL END);
CREATE UNIQUE INDEX ws_notices_work_ready ON wf.ws_notices (user_id, department) WHERE kind = 'work_ready' AND dismissed_at IS NULL;

-- One waiting notice for each person and department, saying the latest. Fixed words and our own names only.
CREATE FUNCTION wf._nw_ready(p_ask uuid, p_how text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE a wf.ws_asks; u wf.ws_users; v_body text;
BEGIN
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = p_ask;
  IF a.id IS NULL OR a.practice THEN RETURN; END IF;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = a.asked_by AND x.company = a.company;
  IF u.id IS NULL OR u.status <> 'active' OR NOT wf._ws_in_department(u, a.department) THEN RETURN; END IF;
  v_body := CASE WHEN a.advisor THEN 'Your answer from Ambrose' ELSE 'Your work from the ' || wf._ws_department_name(a.company, a.department) || ' agent' END
    || CASE p_how WHEN 'failed' THEN ' could not be done. Open Outcome.' WHEN 'nothing' THEN ' is done: there was nothing new to make. Open Outcome.' ELSE ' is ready. Open Outcome.' END;
  INSERT INTO wf.ws_notices (company, user_id, kind, body, department) VALUES (a.company, u.id, 'work_ready', v_body, a.department)
  ON CONFLICT (user_id, department) WHERE kind = 'work_ready' AND dismissed_at IS NULL
  DO UPDATE SET body = EXCLUDED.body, created_at = clock_timestamp();
END $$;

-- Arrived: whatever made it, a request is behind it directly or through its job.
CREATE FUNCTION wf.workspace_work_arrived() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e wf.ws_errands; v_ask uuid;
BEGIN
  SELECT * INTO e FROM wf.ws_errands x WHERE x.id = NEW.errand_id;
  SELECT j.ask_id INTO v_ask FROM wf.ws_job_made m JOIN wf.ws_jobs j ON j.id = m.job_id
   WHERE m.company = e.company AND m.maker = e.maker AND m.ref = e.ref;
  IF v_ask IS NULL AND e.maker = 'ask' THEN SELECT a.id INTO v_ask FROM wf.ws_asks a WHERE a.id::text || '/' || a.returns = e.ref; END IF;
  IF v_ask IS NOT NULL THEN PERFORM wf._nw_ready(v_ask, 'ready'); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_work_arrived AFTER INSERT ON wf.ws_receipts FOR EACH ROW EXECUTE FUNCTION wf.workspace_work_arrived();

-- Failed, or done with nothing new. Not the jobs a restore closes: those are listed by the restore itself.
CREATE FUNCTION wf.workspace_work_ended() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._nw_ready(NEW.ask_id, CASE WHEN NEW.state = 'failed' THEN 'failed' ELSE 'nothing' END);
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_work_ended AFTER UPDATE OF state ON wf.ws_jobs FOR EACH ROW
  WHEN (NEW.ask_id IS NOT NULL AND OLD.state IS DISTINCT FROM NEW.state
        AND ((NEW.state = 'failed' AND NEW.reason IS DISTINCT FROM 'restored') OR (NEW.state = 'done' AND NEW.reason = 'nothing_new')))
  EXECUTE FUNCTION wf.workspace_work_ended();

-- ---- the kind of business ----
CREATE TABLE wf.ws_business_kinds (
  company  text PRIMARY KEY REFERENCES wf.ws_companies (project_id) ON DELETE CASCADE,
  kind     text NOT NULL CHECK (kind IN ('online_shop', 'counter_shop', 'clinic', 'restaurant', 'workshop', 'wholesaler', 'services', 'coaching', 'real_estate', 'other')),
  -- "Add these files first" put away.
  hidden   boolean NOT NULL DEFAULT false,
  set_by   uuid NOT NULL,
  set_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (set_by, company) REFERENCES wf.ws_users (id, company)
);

CREATE FUNCTION wf.ws_business(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); b wf.ws_business_kinds;
BEGIN
  SELECT * INTO b FROM wf.ws_business_kinds x WHERE x.company = me.company;
  RETURN jsonb_build_object('kind', b.kind, 'hidden', COALESCE(b.hidden, false),
    -- Which departments hold a file, for an admin's list. Names no file and opens none.
    'filled', CASE WHEN me.is_admin THEN (SELECT COALESCE(jsonb_agg(DISTINCT f.department), '[]') FROM wf.ws_files f WHERE f.company = me.company AND f.state = 'active') ELSE '[]' END);
END $$;

CREATE FUNCTION wf._nw_business_put(me wf.ws_users, p_kind text, p_undoes bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_old text; v_id bigint;
BEGIN
  SELECT b.kind INTO v_old FROM wf.ws_business_kinds b WHERE b.company = me.company;
  IF v_old IS NOT DISTINCT FROM p_kind THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  IF p_kind IS NULL THEN
    DELETE FROM wf.ws_business_kinds WHERE company = me.company;
  ELSE
    INSERT INTO wf.ws_business_kinds (company, kind, set_by) VALUES (me.company, p_kind, me.id)
    ON CONFLICT (company) DO UPDATE SET kind = EXCLUDED.kind, hidden = false, set_by = EXCLUDED.set_by, set_at = clock_timestamp();
  END IF;
  INSERT INTO wf.ws_changes (company, who, action, before, after, undoable, undoes)
  VALUES (me.company, me.id, 'business_kind', jsonb_build_object('kind', v_old), jsonb_build_object('kind', p_kind), true, p_undoes) RETURNING id INTO v_id;
  PERFORM wf._ws_audit('workspace_business_kind', me.company, jsonb_build_object('change', v_id, 'by', me.id));
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_business_set(p_token_hash text, p_kind text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF COALESCE(p_kind IN ('online_shop', 'counter_shop', 'clinic', 'restaurant', 'workshop', 'wholesaler', 'services', 'coaching', 'real_estate', 'other'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'that is not a kind of business' USING ERRCODE = 'WF153';
  END IF;
  RETURN wf._nw_business_put(me, p_kind, NULL);
END $$;

CREATE FUNCTION wf.ws_business_hide(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  UPDATE wf.ws_business_kinds SET hidden = true WHERE company = me.company;
END $$;

-- 0046's undo, and the kind of business (a company setting, so there is no person's state to compare).
CREATE OR REPLACE FUNCTION wf.ws_undo(p_token_hash text, p_change bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_changes; v_id bigint;
BEGIN
  PERFORM wf._ws_admin(me);
  SELECT * INTO c FROM wf.ws_changes x WHERE x.id = p_change AND x.company = me.company AND x.undoable AND x.undone_by IS NULL;
  IF c.action = 'business_kind' THEN
    IF (SELECT b.kind FROM wf.ws_business_kinds b WHERE b.company = me.company) IS DISTINCT FROM c.after->>'kind' THEN
      RAISE EXCEPTION 'this has changed since' USING ERRCODE = 'WF157';
    END IF;
    v_id := wf._nw_business_put(me, c.before->>'kind', c.id);
    UPDATE wf.ws_changes SET undone_by = v_id WHERE id = c.id;
    RETURN v_id;
  END IF;
  IF c.before->>'status' = 'disabled' AND c.after->>'status' <> 'disabled' THEN
    PERFORM wf._ws_fresh_gate(me, p_token_hash, 'user_disable', c.target::text);
  END IF;
  IF c.before->>'isAdmin' = 'true' AND c.after->>'isAdmin' = 'false' THEN
    PERFORM wf._ws_fresh_gate(me, p_token_hash, 'make_admin', c.target::text);
  END IF;
  RETURN wf._ws_undo_inner(p_token_hash, p_change);
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_nw_|ws_news|ws_business|workspace_work_)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig); END IF;
  END LOOP;
END $$;
