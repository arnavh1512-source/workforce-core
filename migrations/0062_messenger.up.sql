-- 0062: Dash as the messenger (ADR-0074). A person, or their department's agent in their name, asks another
-- department for a file. The other department says yes, and the file goes as a Courier parcel that is accepted at once.
--   * The one who asks learns nothing of the other department's files: not names, not how many, not whether there are any.
--   * Which files fit is worked out by code outside (src/workspace/messenger.ts), never by an AI: the answering
--     person's own files for them, and Dash (wf_carrier) for requests that name no department.
--   * A company admin may let single files go without asking; never of HR, Finance, Legal/Compliance or Invoices.
--   * Every write takes the company's lock first.
--   * New error codes:
--       WF313  20 requests of that department are open
--       WF314  50 requests by this person in a day
--       WF315  the request is not waiting any more
--       WF316  three requests for one piece of work
--       WF317  files of this department never go without asking
--       WF318  this cannot be undone
-- No function of an earlier migration is replaced. One constraint is: ws_notices_files.
-- Rollback: the matching down file. It drops every request and mark; files that arrived stay.

CREATE TABLE wf.ws_wanted (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company          text NOT NULL REFERENCES wf.ws_companies (project_id),
  from_department  text NOT NULL,
  asker            uuid NOT NULL,
  chosen           text,      -- the department asked; NULL: "I do not know which"
  what             text NOT NULL CHECK (length(what) BETWEEN 1 AND 500),
  by_agent         boolean NOT NULL DEFAULT false,
  job_id           uuid,
  state            text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'arrived', 'declined', 'none', 'withdrawn', 'expired', 'gone')),
  reason           text CHECK (length(reason) BETWEEN 1 AND 500),
  asked_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  open_since       timestamptz NOT NULL DEFAULT clock_timestamp(),  -- the 14 days count from here
  placed_at        timestamptz,                                     -- Dash has looked for a department
  auto_done        boolean NOT NULL DEFAULT false,                  -- sending without asking has been considered
  sent_from        text,      -- the department the file came from
  parcel_id        uuid REFERENCES wf.ws_parcels (id),
  CHECK ((state = 'arrived') = (parcel_id IS NOT NULL)),
  CHECK (chosen <> from_department),
  FOREIGN KEY (company, from_department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (company, chosen) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (company, sent_from) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (asker, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_wanted_mine ON wf.ws_wanted (company, asker, from_department, asked_at DESC);
CREATE INDEX ws_wanted_open_ones ON wf.ws_wanted (company, asked_at) WHERE state = 'open';

-- The departments that are asked to answer. None: the company's admins are.
CREATE TABLE wf.ws_wanted_targets (
  wanted_id   uuid NOT NULL REFERENCES wf.ws_wanted (id),
  company     text NOT NULL,
  department  text NOT NULL,
  answer      text CHECK (answer IN ('none', 'no')),
  PRIMARY KEY (wanted_id, department),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug)
);
CREATE INDEX ws_wanted_targets_of ON wf.ws_wanted_targets (company, department);

-- Files a company admin lets other departments have without asking.
CREATE TABLE wf.ws_wanted_open (
  file_id  uuid PRIMARY KEY REFERENCES wf.ws_files (id),
  company  text NOT NULL REFERENCES wf.ws_companies (project_id),
  set_by   uuid NOT NULL,
  set_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (set_by, company) REFERENCES wf.ws_users (id, company)
);

CREATE TABLE wf.ws_wanted_log (
  id          bigserial PRIMARY KEY,
  company     text NOT NULL REFERENCES wf.ws_companies (project_id),
  wanted_id   uuid NOT NULL REFERENCES wf.ws_wanted (id),
  who         uuid,   -- NULL: Dash
  action      text NOT NULL CHECK (action IN ('asked', 'sent', 'sent_without_asking', 'none', 'no', 'withdrawn', 'expired', 'gone', 'undone')),
  department  text,
  at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION wf.workspace_wanted_log_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'the history is append-only' USING ERRCODE = 'WF159';
END $$;
CREATE TRIGGER workspace_wanted_log_kept BEFORE UPDATE OR DELETE ON wf.ws_wanted_log FOR EACH ROW EXECUTE FUNCTION wf.workspace_wanted_log_kept();

-- A mark was given for a file where it was. Moved, it is gone.
CREATE FUNCTION wf.workspace_wanted_moved() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  DELETE FROM wf.ws_wanted_open WHERE file_id = OLD.id;
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_wanted_moved AFTER UPDATE OF department ON wf.ws_files FOR EACH ROW
  WHEN (NEW.department <> OLD.department) EXECUTE FUNCTION wf.workspace_wanted_moved();

-- Notices of a request carry a department, so that they vanish with the right to it.
ALTER TABLE wf.ws_notices DROP CONSTRAINT ws_notices_files,
  ADD CONSTRAINT ws_notices_files CHECK (
    CASE WHEN kind = 'files_new' THEN department IS NOT NULL AND from_change IS NOT NULL
         WHEN kind LIKE 'result\_%' THEN department IS NOT NULL AND from_change IS NULL
         WHEN kind IN ('file_wanted', 'wanted_done') THEN from_change IS NULL
         ELSE department IS NULL AND from_change IS NULL END);

-- ---- helpers ----
CREATE FUNCTION wf._ws_wanted_restricted(p_department text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT p_department IN ('hr', 'finance', 'legal', 'invoices')
$$;

CREATE FUNCTION wf._ws_wanted_log(p wf.ws_wanted, p_who uuid, p_action text, p_department text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_wanted_log (company, wanted_id, who, action, department) VALUES (p.company, p.id, p_who, p_action, p_department);
  PERFORM wf._ws_audit('workspace_wanted', p.company, jsonb_build_object('wanted', p.id, 'kind', p_action, 'by', p_who));
END $$;

-- One waiting notice says it (as 0050): the same words are not added again while one waits.
CREATE FUNCTION wf._ws_wanted_notice(p_user uuid, p_kind text, p_body text, p_department text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  INSERT INTO wf.ws_notices (company, user_id, kind, body, department)
  SELECT u.company, u.id, p_kind, p_body, p_department FROM wf.ws_users u
   WHERE u.id = p_user AND u.status <> 'disabled'
     AND NOT EXISTS (SELECT 1 FROM wf.ws_notices n WHERE n.user_id = u.id AND n.kind = p_kind AND n.body = p_body AND n.dismissed_at IS NULL
                     AND n.department IS NOT DISTINCT FROM p_department AND n.created_at > clock_timestamp() - interval '14 days');
END $$;

-- To the people of one department. Names departments only: no words of the request, no file.
CREATE FUNCTION wf._ws_wanted_tell(p wf.ws_wanted, p_department text, p_kind text, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u record;
BEGIN
  FOR u IN SELECT m.user_id FROM wf.ws_memberships m WHERE m.company = p.company AND m.department = p_department AND m.user_id <> p.asker LOOP
    PERFORM wf._ws_wanted_notice(u.user_id, p_kind, p_body, p_department);
  END LOOP;
END $$;

CREATE FUNCTION wf._ws_wanted_asks(p wf.ws_wanted, p_department text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_wanted_tell(p, p_department, 'file_wanted', wf._ws_department_name(p.company, p.from_department) || ' asked '
    || wf._ws_department_name(p.company, p_department) || ' for a file. Open ' || wf._ws_department_name(p.company, p_department) || '.');
END $$;

-- The person who asked, while they can still see the department they asked for.
CREATE FUNCTION wf._ws_wanted_tell_asker(p wf.ws_wanted, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p.asker;
  IF u.status = 'active' AND wf._ws_in_department(u, p.from_department) THEN
    PERFORM wf._ws_wanted_notice(u.id, 'wanted_done', p_body, p.from_department);
  END IF;
END $$;

-- "Somebody asked for a file" goes away when nothing waits there any more.
CREATE FUNCTION wf._ws_wanted_quiet(p_company text) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  UPDATE wf.ws_notices n SET dismissed_at = clock_timestamp()
   WHERE n.company = p_company AND n.kind = 'file_wanted' AND n.dismissed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM wf.ws_wanted w WHERE w.company = p_company AND w.state = 'open' AND CASE
           WHEN n.department IS NULL THEN NOT EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = w.id)
           ELSE EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = w.id AND t.department = n.department AND t.answer IS NULL) END)
$$;

CREATE FUNCTION wf._ws_wanted_stale(p wf.ws_wanted) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT (p).open_since <= clock_timestamp() - interval '14 days'
$$;

-- Records a request for the person me. The caller holds the company lock.
CREATE FUNCTION wf._ws_wanted_new(me wf.ws_users, p_from text, p_to text, p_what text, p_job uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments; p wf.ws_wanted; v_what text; v_to text := NULLIF(p_to, '');
BEGIN
  d := wf._ws_require_department(me, p_from);
  IF d.slug = 'outcome' THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF v_to IS NOT NULL AND (v_to = 'outcome' OR NOT EXISTS (SELECT 1 FROM wf.ws_departments x WHERE x.company = me.company AND x.slug = v_to)) THEN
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

-- The yes: a Courier parcel from the file's department, accepted at once because it was asked for.
-- p_by sends it (who said yes, or the admin who marked the file); the copy is the asker's. The caller holds
-- the company lock and has checked that p_by may send this file. False: the asker cannot receive it.
CREATE FUNCTION wf._ws_wanted_send(p_by wf.ws_users, p wf.ws_wanted, f wf.ws_files, p_auto boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE asker wf.ws_users; q wf.ws_parcels; v_file uuid;
BEGIN
  SELECT * INTO asker FROM wf.ws_users x WHERE x.id = p.asker;
  IF asker.status <> 'active' OR NOT wf._ws_in_department(asker, p.from_department) THEN
    UPDATE wf.ws_wanted SET state = 'gone' WHERE id = p.id;
    PERFORM wf._ws_wanted_log(p, CASE WHEN p_auto THEN NULL ELSE p_by.id END, 'gone', f.department);
    PERFORM wf._ws_wanted_quiet(p.company);
    RETURN false;
  END IF;
  INSERT INTO wf.ws_parcels (company, from_department, to_department, kind, title, note, source_file, blob_id, file_kind, size, sender, status, decided_by, decided_at)
  VALUES (p.company, f.department, p.from_department, 'file', f.name, 'Sent because it was asked for.', f.id, f.blob_id, f.kind, f.size, p_by.id, 'accepted', asker.id, clock_timestamp())
  RETURNING * INTO q;
  PERFORM wf._ws_parcel_log(p_by, q, 'sent', NULL, NULL, NULL);
  v_file := wf._ws_file_new(asker, p.from_department, f.name, f.kind, f.blob_id, 'received');
  UPDATE wf.ws_parcels SET accepted_file = v_file WHERE id = q.id;
  PERFORM wf._ws_parcel_log(asker, q, 'accepted', NULL, v_file, NULL);
  UPDATE wf.ws_wanted SET state = 'arrived', parcel_id = q.id, sent_from = f.department WHERE id = p.id;
  PERFORM wf._ws_wanted_log(p, CASE WHEN p_auto THEN NULL ELSE p_by.id END, CASE WHEN p_auto THEN 'sent_without_asking' ELSE 'sent' END, f.department);
  PERFORM wf._ws_wanted_quiet(p.company);
  PERFORM wf._ws_wanted_tell_asker(p, 'The file you asked ' || wf._ws_department_name(p.company, f.department) || ' for has arrived in '
    || wf._ws_department_name(p.company, p.from_department) || '.');
  RETURN true;
END $$;

-- A request of my company that I may answer: I am in a department it asks, or a company admin.
-- Anything else is "not found".
CREATE FUNCTION wf._ws_wanted_asked_of(me wf.ws_users, p_wanted uuid) RETURNS wf.ws_wanted
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_wanted;
BEGIN
  SELECT * INTO p FROM wf.ws_wanted x WHERE x.id = p_wanted AND x.company = me.company;
  IF p.id IS NULL OR NOT (me.is_admin OR EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id AND wf._ws_in_department(me, t.department))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  RETURN p;
END $$;

CREATE FUNCTION wf._ws_wanted_waiting(p wf.ws_wanted) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p.state <> 'open' OR wf._ws_wanted_stale(p) THEN RAISE EXCEPTION 'this request is not waiting any more' USING ERRCODE = 'WF315'; END IF;
END $$;

-- Whether the copy is still as it arrived, so that the sender can take it back.
CREATE FUNCTION wf._ws_wanted_undoable(p wf.ws_wanted) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT (p).state = 'arrived' AND EXISTS (SELECT 1 FROM wf.ws_parcels q WHERE q.id = (p).parcel_id AND (q.status = 'new'
    OR (q.status = 'accepted' AND EXISTS (SELECT 1 FROM wf.ws_files f WHERE f.id = q.accepted_file AND f.state = 'active' AND f.department = q.to_department AND f.name = q.title))))
$$;

-- What the File Sorter wrote about a file, if it was the one that filed or sent it.
CREATE FUNCTION wf._ws_wanted_known(p_company text, p_file uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT s.why FROM wf.ws_suggestions s JOIN wf.ws_inbox_items i ON i.id = s.item_id
   WHERE s.company = p_company AND (s.file_id = p_file OR i.placed_file = p_file) ORDER BY s.created_at DESC LIMIT 1
$$;

-- The files of one department as the finding reads them.
CREATE FUNCTION wf._ws_wanted_files(p_company text, p_not text, p_only text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'kind', x.kind, 'department', x.department,
           'departmentName', wf._ws_department_name(p_company, x.department), 'known', wf._ws_wanted_known(p_company, x.id),
           'auto', NOT wf._ws_wanted_restricted(x.department) AND EXISTS (SELECT 1 FROM wf.ws_wanted_open o WHERE o.file_id = x.id))
           ORDER BY x.added_at DESC, x.id), '[]')
    FROM (SELECT * FROM wf.ws_files f WHERE f.company = p_company AND f.state = 'active' AND f.department <> COALESCE(p_not, '')
            AND f.department = COALESCE(p_only, f.department) ORDER BY f.added_at DESC, f.id LIMIT 5000) x
$$;

-- ---- member functions: the one who asks ----
CREATE FUNCTION wf.ws_wanted_ask(p_token_hash text, p_from text, p_to text, p_what text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  RETURN wf._ws_wanted_new(me, p_from, p_to, p_what, NULL);
END $$;

-- My own requests from a department, newest first. Of the other side: the department I named, or where the file came from.
CREATE FUNCTION wf.ws_wanted_mine(p_token_hash text, p_from text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_from);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'what', w.what, 'byAgent', w.by_agent, 'at', w.asked_at, 'state', w.state,
            -- One department's "no" is not told while another has not answered.
            'reason', CASE WHEN w.state = 'declined' THEN w.reason END,
            'to', wf._ws_department_name(w.company, w.chosen), 'from', wf._ws_department_name(w.company, w.sent_from),
            'parcel', (SELECT q.id FROM wf.ws_parcels q WHERE q.id = w.parcel_id AND q.status <> 'withdrawn'),
            'file', (SELECT f.id FROM wf.ws_parcels q JOIN wf.ws_files f ON f.id = q.accepted_file
                      WHERE q.id = w.parcel_id AND f.state = 'active' AND f.department = d.slug)) ORDER BY w.asked_at DESC, w.id), '[]')
            FROM (SELECT * FROM wf.ws_wanted x WHERE x.company = me.company AND x.asker = me.id AND x.from_department = d.slug ORDER BY x.asked_at DESC, x.id LIMIT 20) w);
END $$;

CREATE FUNCTION wf.ws_wanted_withdraw(p_token_hash text, p_wanted uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_wanted;
BEGIN
  SELECT * INTO p FROM wf.ws_wanted x WHERE x.id = p_wanted AND x.company = me.company AND x.asker = me.id;
  IF p.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF p.state <> 'open' THEN RAISE EXCEPTION 'this request is not waiting any more' USING ERRCODE = 'WF315'; END IF;
  UPDATE wf.ws_wanted SET state = 'withdrawn' WHERE id = p.id;
  PERFORM wf._ws_wanted_log(p, me.id, 'withdrawn', NULL);
  PERFORM wf._ws_wanted_quiet(me.company);
END $$;

-- ---- member functions: the one who answers ----
-- What waits for a department, oldest first, and what it sent lately.
CREATE FUNCTION wf.ws_wanted_incoming(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  RETURN jsonb_build_object(
    'waiting', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'from', wf._ws_department_name(w.company, w.from_department),
        'asker', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = w.asker AND u.company = w.company),
        'what', w.what, 'byAgent', w.by_agent, 'at', w.asked_at, 'around', w.chosen IS NULL) ORDER BY w.asked_at, w.id), '[]')
      FROM (SELECT x.* FROM wf.ws_wanted x JOIN wf.ws_wanted_targets t ON t.wanted_id = x.id
             WHERE x.company = me.company AND t.department = d.slug AND t.answer IS NULL AND x.state = 'open' AND NOT wf._ws_wanted_stale(x)
             ORDER BY x.asked_at, x.id LIMIT 50) w),
    'sent', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'from', wf._ws_department_name(w.company, w.from_department),
        'asker', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = w.asker AND u.company = w.company),
        'what', w.what, 'at', q.sent_at, 'name', q.title, 'parcel', q.id, 'undo', wf._ws_wanted_undoable(w::wf.ws_wanted)) ORDER BY q.sent_at DESC, w.id), '[]')
      FROM (SELECT x.* FROM wf.ws_wanted x WHERE x.company = me.company AND x.sent_from = d.slug AND x.state = 'arrived' ORDER BY x.asked_at DESC LIMIT 10) w
      JOIN wf.ws_parcels q ON q.id = w.parcel_id));
END $$;

-- Requests that no department is asked about: the company's admins answer them.
CREATE FUNCTION wf.ws_wanted_unplaced(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'from', wf._ws_department_name(w.company, w.from_department), 'fromSlug', w.from_department,
            'asker', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = w.asker AND u.company = w.company),
            'what', w.what, 'byAgent', w.by_agent, 'at', w.asked_at, 'around', true) ORDER BY w.asked_at, w.id), '[]')
            FROM (SELECT * FROM wf.ws_wanted x WHERE x.company = me.company AND x.state = 'open' AND NOT wf._ws_wanted_stale(x)
                   AND NOT EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = x.id) ORDER BY x.asked_at, x.id LIMIT 50) w);
END $$;

-- My own department's files, with what is known of them: to find what fits, and to choose another.
CREATE FUNCTION wf.ws_wanted_files(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN wf._ws_wanted_files(me.company, NULL, d.slug);
END $$;

CREATE FUNCTION wf.ws_wanted_send(p_token_hash text, p_wanted uuid, p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_wanted; f wf.ws_files; v_sent boolean;
BEGIN
  p := wf._ws_wanted_asked_of(me, p_wanted);
  PERFORM wf._ws_wanted_waiting(p);
  f := wf._ws_file_active(me, p_file);
  -- Of an asked department that has not said no; a request nobody is asked about takes any other department's.
  IF f.department = p.from_department OR (EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id AND t.department = f.department AND t.answer IS NULL)) THEN
    RAISE EXCEPTION 'send a file of the department that is asked' USING ERRCODE = 'WF153';
  END IF;
  PERFORM wf._ws_note_admin_view(me, f.department);
  v_sent := wf._ws_wanted_send(me, p, f, false);
  RETURN jsonb_build_object('sent', v_sent, 'from', wf._ws_department_name(me.company, p.from_department));
END $$;

-- "We do not have it" (none) or "No" with a reason, for one asked department; an admin also where nobody is asked.
CREATE FUNCTION wf.ws_wanted_answer(p_token_hash text, p_wanted uuid, p_department text, p_how text, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_wanted; v_reason text; v_placed boolean;
BEGIN
  p := wf._ws_wanted_asked_of(me, p_wanted);
  v_placed := EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id);
  IF v_placed AND NOT EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id AND t.department = p_department AND wf._ws_in_department(me, t.department))
     OR NOT v_placed AND p_department IS NOT NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  PERFORM wf._ws_wanted_waiting(p);
  IF COALESCE(p_how IN ('none', 'no'), false) IS NOT TRUE THEN RAISE EXCEPTION 'none or no' USING ERRCODE = 'WF153'; END IF;
  IF p_how = 'no' THEN
    v_reason := wf._ws_parcel_text(p_reason, 500);
    IF v_reason IS NULL THEN RAISE EXCEPTION 'say why' USING ERRCODE = 'WF153'; END IF;
  END IF;
  IF v_placed THEN
    IF EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id AND t.department = p_department AND t.answer IS NOT NULL) THEN
      RAISE EXCEPTION 'this request is not waiting any more' USING ERRCODE = 'WF315';
    END IF;
    UPDATE wf.ws_wanted_targets SET answer = p_how WHERE wanted_id = p.id AND department = p_department;
    PERFORM wf._ws_note_admin_view(me, p_department);
  END IF;
  -- The first reason given is kept; the request is closed when every asked department has answered.
  UPDATE wf.ws_wanted SET reason = COALESCE(reason, v_reason) WHERE id = p.id;
  PERFORM wf._ws_wanted_log(p, me.id, p_how, p_department);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id AND t.answer IS NULL) THEN
    UPDATE wf.ws_wanted SET state = CASE WHEN reason IS NULL THEN 'none' ELSE 'declined' END WHERE id = p.id;
    PERFORM wf._ws_wanted_tell_asker(p, CASE WHEN p.chosen IS NULL THEN 'Your request for a file was answered.'
      ELSE wf._ws_department_name(p.company, p.chosen) || ' answered your request for a file.' END || ' Open ' || wf._ws_department_name(p.company, p.from_department) || '.');
  END IF;
  PERFORM wf._ws_wanted_quiet(me.company);
END $$;

-- The sending department takes the file back while the copy is as it arrived: the copy goes to the bin,
-- the parcel is withdrawn and the request waits again.
CREATE FUNCTION wf.ws_wanted_undo(p_token_hash text, p_wanted uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_wanted; q wf.ws_parcels; f wf.ws_files; c wf.ws_parcel_changes; made wf.ws_file_changes; v_copy bigint; v_id bigint;
BEGIN
  SELECT * INTO p FROM wf.ws_wanted x WHERE x.id = p_wanted AND x.company = me.company;
  IF p.id IS NULL OR NOT (me.is_admin OR EXISTS (SELECT 1 FROM wf.ws_wanted_targets t WHERE t.wanted_id = p.id AND wf._ws_in_department(me, t.department))
       OR COALESCE(wf._ws_in_department(me, p.sent_from), false)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF p.sent_from IS NOT NULL AND NOT wf._ws_in_department(me, p.sent_from) THEN RAISE EXCEPTION 'you are not in that department' USING ERRCODE = 'WF160'; END IF;
  IF NOT wf._ws_wanted_undoable(p) THEN RAISE EXCEPTION 'this cannot be undone' USING ERRCODE = 'WF318'; END IF;
  SELECT * INTO q FROM wf.ws_parcels x WHERE x.id = p.parcel_id;
  UPDATE wf.ws_parcels SET status = 'withdrawn', decided_by = me.id, decided_at = clock_timestamp(), accepted_file = NULL WHERE id = q.id;
  IF q.status = 'accepted' THEN
    SELECT * INTO c FROM wf.ws_parcel_changes x WHERE x.parcel_id = q.id AND x.action = 'accepted' AND x.undone_by IS NULL ORDER BY x.id DESC LIMIT 1;
    SELECT * INTO f FROM wf.ws_files x WHERE x.id = q.accepted_file;
    -- Recorded as an undone acceptance, so that the copy can never be put back (0039's guard).
    v_id := wf._ws_parcel_log(me, q, 'undo_accept', NULL, f.id, c.id);
    UPDATE wf.ws_parcel_changes SET undone_by = v_id WHERE id = c.id;
    SELECT * INTO made FROM wf.ws_file_changes x WHERE x.company = me.company AND x.file_id = f.id AND x.action = 'received';
    v_copy := wf._ws_file_apply(me, f, 'undo', '{"state": "removed"}', made.id);
    UPDATE wf.ws_file_changes SET undone_by = v_copy WHERE id = made.id AND undone_by IS NULL;
  END IF;
  PERFORM wf._ws_parcel_log(me, q, 'withdrawn', NULL, NULL, NULL);
  UPDATE wf.ws_wanted SET state = 'open', parcel_id = NULL, sent_from = NULL, reason = NULL, open_since = clock_timestamp(), auto_done = true WHERE id = p.id;
  UPDATE wf.ws_wanted_targets SET answer = NULL WHERE wanted_id = p.id;
  PERFORM wf._ws_wanted_log(p, me.id, 'undone', p.sent_from);
  PERFORM wf._ws_note_admin_view(me, p.sent_from);
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE company = p.company AND user_id = p.asker AND kind = 'wanted_done' AND department = p.from_department AND dismissed_at IS NULL
    AND body LIKE 'The file you asked ' || wf._ws_department_name(p.company, p.sent_from) || ' for has arrived%';
  PERFORM wf._ws_wanted_tell_asker(p, wf._ws_department_name(p.company, p.sent_from) || ' took back the file it sent you. Open ' || wf._ws_department_name(p.company, p.from_department) || '.');
END $$;

-- ---- without asking ----
CREATE FUNCTION wf.ws_wanted_allow(p_token_hash text, p_file uuid, p_allow boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files; v_action text := CASE WHEN p_allow THEN 'wanted_open' ELSE 'wanted_closed' END; n integer;
BEGIN
  PERFORM wf._ws_admin(me);
  f := wf._ws_file_active(me, p_file);
  IF p_allow THEN
    IF wf._ws_wanted_restricted(f.department) THEN RAISE EXCEPTION 'never for this department' USING ERRCODE = 'WF317'; END IF;
    INSERT INTO wf.ws_wanted_open (file_id, company, set_by) VALUES (f.id, me.company, me.id) ON CONFLICT (file_id) DO NOTHING;
  ELSE
    DELETE FROM wf.ws_wanted_open WHERE file_id = f.id;
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, v_action, jsonb_build_object('file', f.name, 'department', f.department));
  PERFORM wf._ws_audit('workspace_wanted_mark', me.company, jsonb_build_object('by', me.id, 'file', f.id, 'kind', v_action));
END $$;

CREATE FUNCTION wf.ws_wanted_allowed(p_token_hash text, p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); f wf.ws_files;
BEGIN
  PERFORM wf._ws_admin(me);
  f := wf._ws_file(me, p_file);
  RETURN jsonb_build_object('allowed', EXISTS (SELECT 1 FROM wf.ws_wanted_open o WHERE o.file_id = f.id), 'possible', NOT wf._ws_wanted_restricted(f.department));
END $$;

-- ---- the agents' program (wf_runner) ----
-- Which departments a job's agent may ask in the asker's name. None for work that reads all files already
-- (an admin's own), for regular work, for practice, and when the asker cannot receive.
CREATE FUNCTION wf.wr_wanted_can(p_job uuid, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence); a wf.ws_asks; u wf.ws_users;
BEGIN
  IF j.kind <> 'role' OR COALESCE(j.scope, wf._wr_scope(j.ask_id)) = '*' THEN RETURN '[]'; END IF;
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = j.ask_id AND x.company = j.company;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = a.asked_by AND x.company = j.company;
  IF a.schedule_id IS NOT NULL OR COALESCE(a.practice, false) OR u.status IS DISTINCT FROM 'active' OR NOT wf._ws_in_department(u, a.department) THEN RETURN '[]'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name) ORDER BY d.position), '[]')
            FROM wf.ws_departments d WHERE d.company = j.company AND d.slug NOT IN (a.department, 'outcome'));
END $$;

-- Records what the agent wished, when its work is handed over. The answer says which department was named, nothing else.
CREATE FUNCTION wf.wr_wanted_ask(p_job uuid, p_fence bigint, p_department text, p_what text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs; a wf.ws_asks; u wf.ws_users; v_can jsonb; v_to text := NULLIF(p_department, '');
BEGIN
  -- The company's lock first, as every change does.
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_jobs x WHERE x.id = p_job) FOR NO KEY UPDATE;
  j := wf._wr_job(p_job, p_fence);
  v_can := wf.wr_wanted_can(p_job, p_fence);
  IF v_can = '[]' OR (v_to IS NOT NULL AND NOT v_can @> jsonb_build_array(jsonb_build_object('slug', v_to))) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  SELECT * INTO a FROM wf.ws_asks x WHERE x.id = j.ask_id AND x.company = j.company;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = a.asked_by;
  -- Work taken up again does not ask twice.
  IF NOT EXISTS (SELECT 1 FROM wf.ws_wanted w WHERE w.job_id = j.id AND w.chosen IS NOT DISTINCT FROM v_to AND w.what = wf._ws_parcel_text(p_what, 500)) THEN
    IF (SELECT count(*) FROM wf.ws_wanted w WHERE w.job_id = j.id) >= 3 THEN RAISE EXCEPTION 'three requests for one piece of work' USING ERRCODE = 'WF316'; END IF;
    PERFORM wf._ws_wanted_new(u, a.department, v_to, p_what, j.id);
  END IF;
  RETURN jsonb_build_object('asked', wf._ws_department_name(j.company, v_to));
END $$;

-- ---- Dash (wf_carrier) ----
-- A request that needs a department, or a look at whether something may go without asking.
CREATE FUNCTION wf.wc_wanted_next(p_skip uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_wanted;
BEGIN
  SELECT w.* INTO p FROM wf.ws_wanted w
   WHERE w.state = 'open' AND NOT wf._ws_wanted_stale(w) AND w.id <> ALL (COALESCE(p_skip, '{}'))
     AND EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = w.company AND c.disabled_at IS NULL)
     AND (w.placed_at IS NULL OR (NOT w.auto_done AND NOT wf._stopped(w.company)))
   ORDER BY w.asked_at, w.id LIMIT 1;
  IF p.id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('id', p.id, 'what', p.what, 'to', p.chosen, 'stopped', wf._stopped(p.company),
    'files', wf._ws_wanted_files(p.company, p.from_department, p.chosen));
END $$;

-- What Dash found: up to two departments for a request that named none, and perhaps one file that may go without
-- asking. The database checks both again; a file that may not go is not sent.
CREATE FUNCTION wf.wc_wanted_place(p_wanted uuid, p_departments text[], p_file uuid) RETURNS void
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
      FOR v_department IN SELECT d.slug FROM wf.ws_departments d WHERE d.company = p.company AND d.slug = ANY (p_departments[1:2]) AND d.slug NOT IN (p.from_department, 'outcome') ORDER BY d.position LOOP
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
     AND x.department = COALESCE(p.chosen, x.department) AND NOT wf._ws_wanted_restricted(x.department);
  IF f.id IS NULL THEN RETURN; END IF;
  SELECT u.* INTO marker FROM wf.ws_wanted_open o JOIN wf.ws_users u ON u.id = o.set_by WHERE o.file_id = f.id;
  IF wf._ws_wanted_send(marker, p, f, true) THEN
    PERFORM wf._ws_wanted_tell(p, f.department, 'wanted_done', wf._ws_department_name(p.company, p.from_department) || ' asked '
      || wf._ws_department_name(p.company, f.department) || ' for a file, and one that goes without asking was sent. Open '
      || wf._ws_department_name(p.company, f.department) || '.');
  END IF;
END $$;

-- What nobody answered for 14 days is closed, and the asker told. p_now is for tests of time.
CREATE FUNCTION wf.wc_wanted_close(p_now timestamptz DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE r record; p wf.ws_wanted; v_until timestamptz := LEAST(COALESCE(p_now, clock_timestamp()), clock_timestamp()) - interval '14 days'; n integer := 0;
BEGIN
  FOR r IN SELECT w.id, w.company FROM wf.ws_wanted w WHERE w.state = 'open' AND w.open_since <= v_until ORDER BY w.company, w.id LOOP
    PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = r.company FOR NO KEY UPDATE;
    SELECT * INTO p FROM wf.ws_wanted x WHERE x.id = r.id AND x.state = 'open' AND x.open_since <= v_until;
    CONTINUE WHEN p.id IS NULL;
    UPDATE wf.ws_wanted SET state = 'expired' WHERE id = p.id;
    PERFORM wf._ws_wanted_log(p, NULL, 'expired', NULL);
    PERFORM wf._ws_wanted_quiet(p.company);
    PERFORM wf._ws_wanted_tell_asker(p, 'Nobody answered your request for a file in 14 days, so it is closed. Open ' || wf._ws_department_name(p.company, p.from_department) || '.');
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON wf.ws_wanted, wf.ws_wanted_targets, wf.ws_wanted_open, wf.ws_wanted_log FROM PUBLIC;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_ws_wanted|ws_wanted|wr_wanted|wc_wanted|workspace_wanted)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    ELSIF f.proname ~ '^wr_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_runner', f.sig);
    ELSIF f.proname ~ '^wc_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_carrier', f.sig);
    END IF;
  END LOOP;
END $$;
