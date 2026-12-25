-- 0039: department dashboards and the Courier (ADR-0047).
--   * Same rules as 0036 and 0037: wf_member has no table access; every function
--     takes the session token's hash first; what is not mine is "not found".
--   * A parcel is one department's file (a fixed snapshot: the stored content, name,
--     kind and size) or a written request, sent to another department of the company.
--     The receiving side sees the parcel only; the sending side sees what became of it.
--   * Sharing content needs no new copy: a parcel and an accepted file point at the
--     same stored content.
--   * The history of a parcel is append-only. Every write takes the company's lock first.
--   * New error codes (0036 and 0037 list WF150 to WF163, also used here):
--       WF170  the parcel is not waiting any more
--       WF171  the sender withdrew the parcel
--       WF172  too many parcels are waiting for that department
--       WF173  this cannot be undone
--       WF175  that copy went back with the Courier and cannot be put back
-- Rollback: the matching down file. It drops every parcel and its history. Files
-- accepted from a parcel stay.

CREATE TABLE wf.ws_parcels (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company          text NOT NULL REFERENCES wf.ws_companies (project_id),
  from_department  text NOT NULL,
  to_department    text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('file', 'request')),
  title            text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  note             text NOT NULL CHECK (length(note) <= 2000),
  -- The snapshot of a file, fixed when it was sent. source_file is for the record only.
  source_file      uuid REFERENCES wf.ws_files (id),
  blob_id          uuid,
  file_kind        text,
  size             integer,
  sender           uuid NOT NULL,
  sent_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  status           text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'returned', 'withdrawn')),
  decided_by       uuid,
  decided_at       timestamptz,
  reason           text CHECK (length(reason) BETWEEN 1 AND 500),
  answer           text CHECK (length(answer) BETWEEN 1 AND 2000),
  accepted_file    uuid REFERENCES wf.ws_files (id),
  CHECK (from_department <> to_department),
  CHECK ((kind = 'file') = (blob_id IS NOT NULL AND file_kind IS NOT NULL AND size IS NOT NULL AND source_file IS NOT NULL)),
  CHECK (kind = 'file' OR (blob_id IS NULL AND file_kind IS NULL AND size IS NULL AND source_file IS NULL)),
  -- The composite keys: never another company's department, content or person.
  FOREIGN KEY (company, from_department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (company, to_department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (blob_id, company, size) REFERENCES wf.ws_blobs (id, company, size),
  FOREIGN KEY (sender, company) REFERENCES wf.ws_users (id, company),
  FOREIGN KEY (decided_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_parcels_to ON wf.ws_parcels (company, to_department, status, sent_at DESC, id DESC);
CREATE INDEX ws_parcels_from ON wf.ws_parcels (company, from_department, sent_at DESC, id DESC);

CREATE TABLE wf.ws_parcel_changes (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  parcel_id  uuid NOT NULL REFERENCES wf.ws_parcels (id),
  who        uuid NOT NULL,
  action     text NOT NULL CHECK (action IN ('sent', 'accepted', 'returned', 'withdrawn', 'undo_accept', 'undo_return')),
  note       text,  -- the reason or answer given with this step
  copy_file  uuid REFERENCES wf.ws_files (id),
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  undoes     bigint REFERENCES wf.ws_parcel_changes (id),
  undone_by  bigint REFERENCES wf.ws_parcel_changes (id)
);
CREATE INDEX ws_parcel_changes_parcel ON wf.ws_parcel_changes (company, parcel_id, id);
CREATE INDEX ws_parcel_changes_copy ON wf.ws_parcel_changes (copy_file) WHERE copy_file IS NOT NULL;
CREATE TRIGGER ws_parcel_changes_append_only BEFORE UPDATE OR DELETE ON wf.ws_parcel_changes FOR EACH ROW EXECUTE FUNCTION wf.ws_changes_append_only();

-- What was sent stays what was sent: only the parcel's state may change, and nothing is deleted.
CREATE FUNCTION wf.workspace_parcels_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE k text[] := ARRAY['status', 'decided_by', 'decided_at', 'reason', 'answer', 'accepted_file'];
BEGIN
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND to_jsonb(NEW) - k IS DISTINCT FROM to_jsonb(OLD) - k) THEN
    RAISE EXCEPTION 'what was sent is never changed' USING ERRCODE = 'WF159';
  END IF;
  -- At most 500 waiting per receiving department, also when an undo makes one wait again.
  -- Writers hold the company's lock, so the count cannot be passed by two at once.
  IF NEW.status = 'new' AND (SELECT count(*) FROM wf.ws_parcels p WHERE p.company = NEW.company AND p.to_department = NEW.to_department AND p.status = 'new' AND p.id <> NEW.id) >= 500 THEN
    RAISE EXCEPTION 'too many parcels are waiting for that department' USING ERRCODE = 'WF172';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_parcels_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.ws_parcels FOR EACH ROW EXECUTE FUNCTION wf.workspace_parcels_guard();

-- A copy that went to the bin because its acceptance was undone stays there: the parcel
-- is not accepted, so the department keeps no copy. Accepting again makes a new one.
CREATE FUNCTION wf.workspace_returned_copy_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM wf.ws_parcel_changes c WHERE c.copy_file = OLD.id AND c.action = 'undo_accept') THEN
    RAISE EXCEPTION 'that copy went back with the Courier' USING ERRCODE = 'WF175';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_returned_copy_guard BEFORE UPDATE OF state ON wf.ws_files FOR EACH ROW
  WHEN (OLD.state = 'removed' AND NEW.state = 'active') EXECUTE FUNCTION wf.workspace_returned_copy_guard();

-- ---- helpers ----
-- One line: no control characters, line breaks or characters that reverse the reading order.
CREATE FUNCTION wf._ws_parcel_title(p_title text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t text := btrim(COALESCE(p_title, ''));
BEGIN
  IF length(t) NOT BETWEEN 1 AND 200 OR t ~ '[\u0001-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]' THEN
    RAISE EXCEPTION 'a title is one line of 1 to 200 characters' USING ERRCODE = 'WF153';
  END IF;
  RETURN t;
END $$;

-- Several lines: trimmed, line ends made plain, at most p_max; NULL when empty.
CREATE FUNCTION wf._ws_parcel_text(p_text text, p_max integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE t text := btrim(replace(COALESCE(p_text, ''), E'\r', ''), E' \t\n');
BEGIN
  IF length(t) > p_max OR t ~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]' THEN
    RAISE EXCEPTION 'the text is too long or holds characters that are not allowed' USING ERRCODE = 'WF153';
  END IF;
  RETURN NULLIF(t, '');
END $$;

CREATE FUNCTION wf._ws_parcel_log(me wf.ws_users, p wf.ws_parcels, p_action text, p_note text, p_copy uuid, p_undoes bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO wf.ws_parcel_changes (company, parcel_id, who, action, note, copy_file, undoes)
  VALUES (me.company, p.id, me.id, p_action, p_note, p_copy, p_undoes) RETURNING ws_parcel_changes.id INTO v_id;
  PERFORM wf._ws_audit('workspace_parcel_change', me.company, jsonb_build_object('change', v_id, 'kind', p_action, 'by', me.id, 'parcel', p.id));
  RETURN v_id;
END $$;

CREATE FUNCTION wf._ws_department_name(p_company text, p_slug text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT d.name FROM wf.ws_departments d WHERE d.company = p_company AND d.slug = p_slug
$$;

-- One waiting notice says it: a second of the same words is not added, so that a
-- stream of parcels cannot push other notices (a password reset) out of sight.
CREATE FUNCTION wf._ws_parcel_notice(p_user uuid, p_kind text, p_body text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_notices n WHERE n.user_id = p_user AND n.kind = p_kind AND n.body = p_body AND n.dismissed_at IS NULL) THEN
    PERFORM wf._ws_notify(p_user, p_kind, p_body);
  END IF;
END $$;

-- To the person who sent it, while they can still see the sending department.
CREATE FUNCTION wf._ws_parcel_tell_sender(me wf.ws_users, p wf.ws_parcels, p_kind text, p_what text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p.sender;
  IF u.id <> me.id AND u.status <> 'disabled' AND wf._ws_in_department(u, p.from_department) THEN
    PERFORM wf._ws_parcel_notice(u.id, p_kind, wf._ws_department_name(p.company, p.to_department) || ' ' || p_what
      || ' a parcel that you sent from ' || wf._ws_department_name(p.company, p.from_department) || '.');
  END IF;
END $$;

-- Makes a parcel: the one place that checks a send. The caller holds the company lock and is
-- acting for the person me, who has confirmed it. A later agent (the File Sorter) may propose
-- a send; only a person's own call reaches this.
CREATE FUNCTION wf._ws_parcel_send(me wf.ws_users, p_from text, p_to text, p_file wf.ws_files, p_title text, p_note text) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_parcels; v_note text; u record;
BEGIN
  PERFORM wf._ws_require_department(me, p_from);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = p_to) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF p_to = p_from THEN RAISE EXCEPTION 'send it to another department' USING ERRCODE = 'WF153'; END IF;
  v_note := COALESCE(wf._ws_parcel_text(p_note, 2000), '');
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

-- A parcel I may see: I can see the receiving department, or the sending one.
-- The receiving side does not see a parcel that was withdrawn.
CREATE FUNCTION wf._ws_parcel(me wf.ws_users, p_parcel uuid) RETURNS wf.ws_parcels
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_parcels;
BEGIN
  SELECT * INTO p FROM wf.ws_parcels x WHERE x.id = p_parcel AND x.company = me.company;
  IF p.id IS NULL OR NOT (wf._ws_in_department(me, p.from_department) OR (p.status <> 'withdrawn' AND wf._ws_in_department(me, p.to_department))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  RETURN p;
END $$;

-- The same, for something only the receiving side ('to') or the sending side ('from') may do.
CREATE FUNCTION wf._ws_parcel_side(me wf.ws_users, p_parcel uuid, p_side text) RETURNS wf.ws_parcels
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE p wf.ws_parcels; v_mine text;
BEGIN
  SELECT * INTO p FROM wf.ws_parcels x WHERE x.id = p_parcel AND x.company = me.company;
  v_mine := CASE p_side WHEN 'to' THEN p.to_department ELSE p.from_department END;
  IF p.id IS NULL OR NOT (wf._ws_in_department(me, p.from_department) OR wf._ws_in_department(me, p.to_department)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF NOT wf._ws_in_department(me, v_mine) THEN RAISE EXCEPTION 'you are not in that department' USING ERRCODE = 'WF160'; END IF;
  RETURN p;
END $$;

CREATE FUNCTION wf._ws_parcel_waiting(p wf.ws_parcels) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p.status = 'withdrawn' THEN RAISE EXCEPTION 'the sender withdrew this parcel' USING ERRCODE = 'WF171'; END IF;
  IF p.status <> 'new' THEN RAISE EXCEPTION 'this parcel is not waiting any more' USING ERRCODE = 'WF170'; END IF;
END $$;

-- What a list and a parcel page both show.
CREATE FUNCTION wf._ws_parcel_json(p wf.ws_parcels) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (p).id, 'kind', (p).kind, 'title', (p).title, 'note', (p).note,
    'from', wf._ws_department_name((p).company, (p).from_department), 'to', wf._ws_department_name((p).company, (p).to_department),
    'sender', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = (p).sender AND u.company = (p).company), 'sentAt', (p).sent_at,
    'status', (p).status, 'decidedBy', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = (p).decided_by AND u.company = (p).company),
    'decidedAt', (p).decided_at, 'reason', (p).reason, 'answer', (p).answer)
$$;

-- ---- member functions ----
CREATE FUNCTION wf.ws_parcel_send_file(p_token_hash text, p_file uuid, p_to text, p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file_active(me, p_file);
  RETURN wf._ws_parcel_send(me, f.department, p_to, f, NULL, p_note);
END $$;

CREATE FUNCTION wf.ws_parcel_send_request(p_token_hash text, p_from text, p_to text, p_title text, p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  RETURN wf._ws_parcel_send(me, p_from, p_to, NULL, p_title, p_note);
END $$;

-- Where a department of mine can send: every other department of the company, by name only.
CREATE FUNCTION wf.ws_parcel_targets(p_token_hash text, p_from text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_from);
  RETURN jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name),
    'targets', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', x.slug, 'name', x.name) ORDER BY x.position), '[]')
                  FROM wf.ws_departments x WHERE x.company = me.company AND x.slug <> d.slug));
END $$;

-- A department's Courier: what others sent it (waiting first), or what it sent. 50 at a time, after p_before.
CREATE FUNCTION wf.ws_courier(p_token_hash text, p_department text, p_box text, p_before uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  IF COALESCE(p_box IN ('inbox', 'sent'), false) IS NOT TRUE THEN RAISE EXCEPTION 'inbox or sent' USING ERRCODE = 'WF153'; END IF;
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN (
    WITH page AS (
      SELECT p AS p, (p_box = 'inbox' AND p.status = 'new') AS first FROM wf.ws_parcels p
       WHERE p.company = me.company
         AND CASE p_box WHEN 'inbox' THEN p.to_department = d.slug AND p.status <> 'withdrawn' ELSE p.from_department = d.slug END
         AND (p_before IS NULL OR ((p_box = 'inbox' AND p.status = 'new'), p.sent_at, p.id)
               < (SELECT (p_box = 'inbox' AND b.status = 'new'), b.sent_at, b.id FROM wf.ws_parcels b WHERE b.id = p_before AND b.company = me.company))
       ORDER BY 2 DESC, p.sent_at DESC, p.id DESC LIMIT 51)
    SELECT jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name),
      'more', (SELECT count(*) > 50 FROM page),
      'parcels', (SELECT COALESCE(jsonb_agg(wf._ws_parcel_json(x.p) ORDER BY x.first DESC, (x.p).sent_at DESC, (x.p).id DESC), '[]')
                    FROM (SELECT * FROM page ORDER BY first DESC, (p).sent_at DESC, (p).id DESC LIMIT 50) x)));
END $$;

CREATE FUNCTION wf.ws_parcel(p_token_hash text, p_parcel uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); p wf.ws_parcels; v_receiver boolean;
BEGIN
  p := wf._ws_parcel(me, p_parcel);
  v_receiver := p.status <> 'withdrawn' AND wf._ws_in_department(me, p.to_department);
  -- An admin who is in neither department looks into both.
  IF NOT EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = me.id AND m.department IN (p.from_department, p.to_department)) THEN
    PERFORM wf._ws_note_admin_view(me, p.from_department);
    PERFORM wf._ws_note_admin_view(me, p.to_department);
  END IF;
  RETURN wf._ws_parcel_json(p) || jsonb_build_object(
    'from', jsonb_build_object('slug', p.from_department, 'name', wf._ws_department_name(me.company, p.from_department)),
    'to', jsonb_build_object('slug', p.to_department, 'name', wf._ws_department_name(me.company, p.to_department)),
    'file', CASE WHEN p.kind = 'file' THEN jsonb_build_object('name', p.title, 'kind', p.file_kind, 'size', p.size) END,
    'receiver', v_receiver, 'isSender', wf._ws_in_department(me, p.from_department),
    'copy', CASE WHEN v_receiver THEN p.accepted_file END,
    'history', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'at', c.at, 'action', c.action, 'note', c.note,
                  'by', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = c.who AND u.company = me.company),
                  'undoes', c.undoes, 'undoneBy', c.undone_by) ORDER BY c.id DESC), '[]')
                  FROM wf.ws_parcel_changes c WHERE c.company = me.company AND c.parcel_id = p.id));
END $$;

-- The encrypted snapshot, for the receiving side only, while the parcel is waiting or accepted.
-- Every opening by an admin from outside that department is recorded.
CREATE FUNCTION wf.ws_parcel_content(p_token_hash text, p_parcel uuid)
RETURNS TABLE (company text, blob_id uuid, key_version integer, wrapped bytea, master_version integer, nonce bytea, content bytea, name text, kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); p wf.ws_parcels;
BEGIN
  p := wf._ws_parcel_side(me, p_parcel, 'to');
  IF p.kind <> 'file' OR p.status NOT IN ('new', 'accepted') THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF wf._ws_outsider(me, p.to_department) THEN
    INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'viewed_parcel', jsonb_build_object('department', p.to_department, 'parcel', p.id));
    PERFORM wf._ws_audit('workspace_admin_viewed_parcel', me.company, jsonb_build_object('by', me.id, 'parcel', p.id));
  END IF;
  RETURN QUERY SELECT b.company, b.id, b.key_version, k.wrapped, k.master_version, b.nonce, b.content, p.title, p.file_kind
    FROM wf.ws_blobs b JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
   WHERE b.id = p.blob_id AND b.company = me.company;
END $$;

-- A file becomes a new file of the receiving department, sharing the content. A request is marked, with an answer if given.
CREATE FUNCTION wf.ws_parcel_accept(p_token_hash text, p_parcel uuid, p_answer text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_parcels; v_answer text; v_file uuid;
BEGIN
  p := wf._ws_parcel_side(me, p_parcel, 'to');
  PERFORM wf._ws_parcel_waiting(p);
  v_answer := wf._ws_parcel_text(p_answer, 2000);
  IF p.kind = 'file' THEN
    IF v_answer IS NOT NULL THEN RAISE EXCEPTION 'only a request takes an answer' USING ERRCODE = 'WF153'; END IF;
    v_file := wf._ws_file_new(me, p.to_department, p.title, p.file_kind, p.blob_id, 'received');
  END IF;
  UPDATE wf.ws_parcels SET status = 'accepted', decided_by = me.id, decided_at = clock_timestamp(), answer = v_answer, accepted_file = v_file WHERE id = p.id;
  PERFORM wf._ws_note_admin_view(me, p.to_department);
  PERFORM wf._ws_parcel_log(me, p, 'accepted', v_answer, v_file, NULL);
  PERFORM wf._ws_parcel_tell_sender(me, p, 'parcel_accepted', 'accepted');
  RETURN jsonb_build_object('file', v_file);
END $$;

CREATE FUNCTION wf.ws_parcel_return(p_token_hash text, p_parcel uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_parcels; v_reason text;
BEGIN
  p := wf._ws_parcel_side(me, p_parcel, 'to');
  PERFORM wf._ws_parcel_waiting(p);
  v_reason := wf._ws_parcel_text(p_reason, 500);
  IF v_reason IS NULL THEN RAISE EXCEPTION 'say why it goes back' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_parcels SET status = 'returned', decided_by = me.id, decided_at = clock_timestamp(), reason = v_reason WHERE id = p.id;
  PERFORM wf._ws_note_admin_view(me, p.to_department);
  PERFORM wf._ws_parcel_log(me, p, 'returned', v_reason, NULL, NULL);
  PERFORM wf._ws_parcel_tell_sender(me, p, 'parcel_returned', 'returned');
END $$;

CREATE FUNCTION wf.ws_parcel_withdraw(p_token_hash text, p_parcel uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); p wf.ws_parcels;
BEGIN
  p := wf._ws_parcel_side(me, p_parcel, 'from');
  IF p.status <> 'new' THEN RAISE EXCEPTION 'this parcel is not waiting any more' USING ERRCODE = 'WF170'; END IF;
  UPDATE wf.ws_parcels SET status = 'withdrawn', decided_by = me.id, decided_at = clock_timestamp() WHERE id = p.id;
  PERFORM wf._ws_note_admin_view(me, p.from_department);
  PERFORM wf._ws_parcel_log(me, p, 'withdrawn', NULL, NULL, NULL);
END $$;

-- Undoes an acceptance (while the copy is unchanged) or a return (while the sender has not sent
-- it again). The parcel waits again. Sending is undone by withdrawing; nothing else has an undo.
CREATE FUNCTION wf.ws_parcel_undo(p_token_hash text, p_change bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_parcel_changes; p wf.ws_parcels; f wf.ws_files; made wf.ws_file_changes; v_copy bigint; v_id bigint;
BEGIN
  SELECT * INTO c FROM wf.ws_parcel_changes x WHERE x.id = p_change AND x.company = me.company;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  p := wf._ws_parcel_side(me, c.parcel_id, 'to');
  IF c.action NOT IN ('accepted', 'returned') THEN RAISE EXCEPTION 'this step has no undo' USING ERRCODE = 'WF173'; END IF;
  IF c.undone_by IS NOT NULL OR p.status <> c.action THEN RAISE EXCEPTION 'this was already undone' USING ERRCODE = 'WF173'; END IF;
  IF c.action = 'returned' AND EXISTS (SELECT 1 FROM wf.ws_parcels n WHERE n.company = p.company AND n.id <> p.id
       AND n.from_department = p.from_department AND n.to_department = p.to_department AND n.sent_at > c.at AND n.kind = p.kind
       AND CASE p.kind WHEN 'file' THEN n.source_file = p.source_file ELSE n.title = p.title END) THEN
    RAISE EXCEPTION 'the sender has sent it again' USING ERRCODE = 'WF173';
  END IF;
  IF c.copy_file IS NOT NULL THEN
    SELECT * INTO f FROM wf.ws_files x WHERE x.id = c.copy_file AND x.company = me.company;
    IF f.state <> 'active' OR f.department <> p.to_department OR f.name <> p.title THEN
      RAISE EXCEPTION 'the file has changed since' USING ERRCODE = 'WF173';
    END IF;
  END IF;
  UPDATE wf.ws_parcels SET status = 'new', decided_by = NULL, decided_at = NULL, reason = NULL, answer = NULL, accepted_file = NULL WHERE id = p.id;
  v_id := wf._ws_parcel_log(me, p, CASE c.action WHEN 'accepted' THEN 'undo_accept' ELSE 'undo_return' END, NULL, c.copy_file, c.id);
  UPDATE wf.ws_parcel_changes SET undone_by = v_id WHERE id = c.id;
  IF c.copy_file IS NOT NULL THEN
    -- The copy goes to the bin, as the undo of its arrival in the file's own history.
    SELECT * INTO made FROM wf.ws_file_changes x WHERE x.company = me.company AND x.file_id = f.id AND x.action = 'received';
    v_copy := wf._ws_file_apply(me, f, 'undo', '{"state": "removed"}', made.id);
    UPDATE wf.ws_file_changes SET undone_by = v_copy WHERE id = made.id AND undone_by IS NULL;
  END IF;
  PERFORM wf._ws_note_admin_view(me, p.to_department);
  PERFORM wf._ws_parcel_tell_sender(me, p, 'parcel_reopened', 'reopened');
  RETURN v_id;
END $$;

-- How many parcels wait in each of my departments (the home page).
CREATE FUNCTION wf.ws_parcel_counts(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_object_agg(x.d, x.n), '{}') FROM (
    SELECT p.to_department AS d, count(*) AS n FROM wf.ws_parcels p
     WHERE p.company = me.company AND p.status = 'new' AND wf._ws_in_department(me, p.to_department)
     GROUP BY p.to_department) x);
END $$;

-- The top of a department's page: counts and its newest ten steps. A file's steps count only
-- from its latest arrival here, and a file now in the bin is not named; a withdrawn parcel is
-- not the receiving department's news.
CREATE FUNCTION wf.ws_dashboard(p_token_hash text, p_department text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name),
    'files', (SELECT count(*) FROM wf.ws_files f WHERE f.company = me.company AND f.department = d.slug AND f.state = 'active'),
    'waiting', (SELECT count(*) FROM wf.ws_parcels p WHERE p.company = me.company AND p.to_department = d.slug AND p.status = 'new'),
    'sentWaiting', (SELECT count(*) FROM wf.ws_parcels p WHERE p.company = me.company AND p.from_department = d.slug AND p.status = 'new'),
    'activity', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', a.at, 'action', a.action, 'title', a.title, 'file', a.file, 'parcel', a.parcel,
                   'by', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = a.who AND u.company = me.company)) ORDER BY a.at DESC), '[]')
      FROM (SELECT * FROM (
          (SELECT c.at, c.action, CASE WHEN f.state = 'active' THEN f.name END AS title, f.id AS file, NULL::uuid AS parcel, c.who
             FROM wf.ws_files f JOIN wf.ws_file_changes c ON c.company = f.company AND c.file_id = f.id
            WHERE f.company = me.company AND f.department = d.slug
              AND c.id >= (SELECT max(m.id) FROM wf.ws_file_changes m WHERE m.file_id = f.id AND m.after->>'department' = d.slug)
            ORDER BY c.id DESC LIMIT 10)
          UNION ALL
          (SELECT c.at, 'parcel_' || c.action, p.title, NULL::uuid, p.id, c.who
             FROM wf.ws_parcels p JOIN wf.ws_parcel_changes c ON c.company = p.company AND c.parcel_id = p.id
            WHERE p.company = me.company AND (p.from_department = d.slug OR (p.to_department = d.slug AND p.status <> 'withdrawn'))
            ORDER BY c.id DESC LIMIT 10)) u
        ORDER BY u.at DESC LIMIT 10) a));
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_?ws_parcel|_ws_department_name$|ws_courier$|ws_dashboard$|workspace_parcels_guard$|workspace_returned_copy_guard$)' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig); END IF;
  END LOOP;
END $$;
