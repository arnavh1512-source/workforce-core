-- 0036: company files, per department (ADR-0043).
--   * Same rules as 0035: wf_member has no table access; every function takes the
--     session token's hash first; another company's or department's file is "not found".
--   * Content arrives already encrypted (AES-256-GCM) by the app. The database
--     holds a company's data key only wrapped by a master key it never sees.
--   * ws_blobs is content, never changed. ws_files points at it; a copy shares it.
--     A removed file stays, in the bin.
--   * ws_file_changes is the history of files, append-only, with undo. It is
--     separate from ws_changes, whose undo is for admins and about people.
--   * The company's space counts stored content, and is checked by a trigger
--     holding the company's lock, so two uploads cannot both take the last of it.
--   * New error codes (0035 lists WF150 to WF159, also used here):
--       WF160  you are not in that department
--       WF161  the company has no space left for files
--       WF162  the file is over 20 MB
--       WF163  the name must keep the ending of the file's kind
-- Rollback: the matching down file. It drops every file with its content.

CREATE TABLE wf.ws_file_keys (
  company         text NOT NULL REFERENCES wf.ws_companies (project_id),
  version         integer NOT NULL CHECK (version > 0),
  wrapped         bytea NOT NULL CHECK (octet_length(wrapped) = 60),  -- nonce, data key, tag
  master_version  integer NOT NULL CHECK (master_version > 0),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company, version)
);

CREATE TABLE wf.ws_file_quota (
  company    text PRIMARY KEY REFERENCES wf.ws_companies (project_id),
  max_bytes  bigint NOT NULL CHECK (max_bytes >= 0)  -- no row: 2 GB
);

CREATE TABLE wf.ws_blobs (
  id           uuid PRIMARY KEY,
  company      text NOT NULL,
  key_version  integer NOT NULL,
  nonce        bytea NOT NULL CHECK (octet_length(nonce) = 12),
  content      bytea NOT NULL CHECK (octet_length(content) > 16),
  size         integer GENERATED ALWAYS AS (octet_length(content) - 16) STORED,
  sha256       text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ws_blobs_20mb CHECK (octet_length(content) <= 20971520 + 16),
  UNIQUE (company, nonce),
  UNIQUE (id, company, size),
  FOREIGN KEY (company, key_version) REFERENCES wf.ws_file_keys (company, version)
);

-- 1 to 200 characters; no control characters, line breaks, path separators or
-- characters that reverse the reading order (which can disguise an ending).
CREATE FUNCTION wf._ws_file_name_ok(n text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(length(n) BETWEEN 1 AND 200 AND n = btrim(n)
     AND n !~ '[\u0001-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069/\\]', false)
$$;

CREATE FUNCTION wf._ws_file_ending_ok(n text, kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT lower(n) ~ CASE kind WHEN 'jpg' THEN '\.(jpg|jpeg)$' ELSE '\.' || kind || '$' END
$$;

CREATE TABLE wf.ws_files (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company     text NOT NULL,
  department  text NOT NULL,
  name        text NOT NULL CHECK (wf._ws_file_name_ok(name)),
  kind        text NOT NULL CHECK (kind IN ('pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'png', 'jpg')),
  size        integer NOT NULL,
  blob_id     uuid NOT NULL,
  added_by    uuid NOT NULL,
  added_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  state       text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'removed')),
  CHECK (wf._ws_file_ending_ok(name, kind)),
  -- The composite keys: never another company's department, content or person.
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug),
  FOREIGN KEY (blob_id, company, size) REFERENCES wf.ws_blobs (id, company, size),
  FOREIGN KEY (added_by, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_files_department ON wf.ws_files (company, department, state, added_at DESC, id DESC);

CREATE TABLE wf.ws_file_changes (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  file_id    uuid NOT NULL REFERENCES wf.ws_files (id),
  who        uuid NOT NULL,
  action     text NOT NULL,
  before     jsonb NOT NULL,
  after      jsonb NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  undoes     bigint REFERENCES wf.ws_file_changes (id),
  undone_by  bigint REFERENCES wf.ws_file_changes (id)
);
CREATE INDEX ws_file_changes_file ON wf.ws_file_changes (company, file_id, id);
CREATE TRIGGER ws_file_changes_append_only BEFORE UPDATE OR DELETE ON wf.ws_file_changes FOR EACH ROW EXECUTE FUNCTION wf.ws_changes_append_only();

CREATE FUNCTION wf.workspace_blobs_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_used bigint; v_max bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'stored content is never changed' USING ERRCODE = 'WF159'; END IF;
  -- The lock first: the sum below then sees every upload that went before this one.
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = NEW.company FOR NO KEY UPDATE;
  SELECT COALESCE(sum(b.size), 0) INTO v_used FROM wf.ws_blobs b WHERE b.company = NEW.company;
  v_max := COALESCE((SELECT q.max_bytes FROM wf.ws_file_quota q WHERE q.company = NEW.company), 2147483648);
  IF v_used + octet_length(NEW.content) - 16 > v_max THEN
    RAISE EXCEPTION 'the company has no space left for files' USING ERRCODE = 'WF161';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_blobs_guard BEFORE INSERT OR UPDATE OR DELETE ON wf.ws_blobs FOR EACH ROW EXECUTE FUNCTION wf.workspace_blobs_guard();

-- ---- reusable inside the database (File Sorter, Courier) ----
CREATE FUNCTION wf._ws_file_name(p_name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE n text := btrim(COALESCE(p_name, ''));
BEGIN
  IF NOT wf._ws_file_name_ok(n) THEN
    RAISE EXCEPTION 'a file name is 1 to 200 characters, without line breaks, / or \' USING ERRCODE = 'WF153';
  END IF;
  RETURN n;
END $$;

-- A file of my company, in a department I may see; anything else is "not found".
CREATE FUNCTION wf._ws_file(me wf.ws_users, p_file uuid) RETURNS wf.ws_files
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE f wf.ws_files;
BEGIN
  SELECT * INTO f FROM wf.ws_files x WHERE x.id = p_file AND x.company = me.company;
  IF f.id IS NULL OR NOT wf._ws_in_department(me, f.department) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN f;
END $$;

CREATE FUNCTION wf._ws_file_active(me wf.ws_users, p_file uuid) RETURNS wf.ws_files
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE f wf.ws_files := wf._ws_file(me, p_file);
BEGIN
  IF f.state <> 'active' THEN RAISE EXCEPTION 'the file is in the bin' USING ERRCODE = 'WF158'; END IF;
  RETURN f;
END $$;

-- An admin looking into a department they are not a member of (the owner's decision: allowed, and logged).
CREATE FUNCTION wf._ws_outsider(me wf.ws_users, p_department text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((me).is_admin, false) AND NOT EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = (me).id AND m.department = p_department)
$$;

CREATE FUNCTION wf._ws_file_json(f wf.ws_files) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT jsonb_build_object('id', (f).id, 'department', (f).department, 'name', (f).name, 'kind', (f).kind, 'size', (f).size,
    'addedBy', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = (f).added_by AND u.company = (f).company),
    'addedAt', (f).added_at, 'state', (f).state)
$$;

CREATE FUNCTION wf._ws_file_log(me wf.ws_users, p_file uuid, p_action text, p_before jsonb, p_after jsonb, p_undoes bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO wf.ws_file_changes (company, file_id, who, action, before, after, undoes)
  VALUES (me.company, p_file, me.id, p_action, p_before, p_after, p_undoes) RETURNING ws_file_changes.id INTO v_id;
  PERFORM wf._ws_audit('workspace_file_change', me.company, jsonb_build_object('change', v_id, 'kind', p_action, 'by', me.id, 'file', p_file));
  RETURN v_id;
END $$;

-- The only writer of a file that exists. p_state holds the parts to set: name, department, state.
-- The caller holds the company lock and has checked who may do this.
CREATE FUNCTION wf._ws_file_apply(me wf.ws_users, f wf.ws_files, p_action text, p_state jsonb, p_undoes bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_before jsonb;
BEGIN
  SELECT jsonb_object_agg(k.key, to_jsonb(f) -> k.key) INTO v_before FROM jsonb_object_keys(p_state) k(key);
  IF v_before = p_state THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_files x SET name = COALESCE(p_state->>'name', x.name), department = COALESCE(p_state->>'department', x.department),
      state = COALESCE(p_state->>'state', x.state)
    WHERE x.id = f.id;
  RETURN wf._ws_file_log(me, f.id, p_action, v_before, p_state, p_undoes);
END $$;

-- The only maker of a file. Undoing it puts the file in the bin.
CREATE FUNCTION wf._ws_file_new(me wf.ws_users, p_department text, p_name text, p_kind text, p_blob uuid, p_action text) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id uuid; v_state jsonb;
BEGIN
  INSERT INTO wf.ws_files (company, department, name, kind, size, blob_id, added_by)
  SELECT me.company, p_department, p_name, p_kind, b.size, b.id, me.id FROM wf.ws_blobs b WHERE b.id = p_blob AND b.company = me.company
  RETURNING ws_files.id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  v_state := jsonb_build_object('name', p_name, 'department', p_department, 'state', 'active');
  PERFORM wf._ws_file_log(me, v_id, p_action, v_state || '{"state": "removed"}', v_state, NULL);
  RETURN v_id;
END $$;

CREATE FUNCTION wf._ws_copy_name(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT btrim(left('Copy of ' || left(p_name, length(p_name) - length(e.ending)), 200 - length(e.ending))) || e.ending
    FROM (SELECT COALESCE(substring(p_name from '\.[^.]*$'), '') AS ending) e
$$;

-- One page of a department's files or bin, newest first, after the file p_before.
CREATE FUNCTION wf._ws_file_page(p_company text, p_department text, p_state text, p_query text, p_before uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  WITH page AS (
    SELECT f AS f FROM wf.ws_files f
     WHERE f.company = p_company AND f.department = p_department AND f.state = p_state
       AND (COALESCE(p_query, '') = '' OR position(lower(p_query) IN lower(f.name)) > 0)
       AND (p_before IS NULL OR (f.added_at, f.id) < (SELECT b.added_at, b.id FROM wf.ws_files b WHERE b.id = p_before AND b.company = p_company))
     ORDER BY f.added_at DESC, f.id DESC LIMIT 51)
  SELECT jsonb_build_object(
    'more', (SELECT count(*) > 50 FROM page),
    'files', (SELECT COALESCE(jsonb_agg(wf._ws_file_json(p.f) || jsonb_build_object('removeChange',
                 (SELECT max(c.id) FROM wf.ws_file_changes c WHERE c.company = p_company AND c.file_id = (p.f).id
                     AND c.after->>'state' = 'removed' AND c.undone_by IS NULL AND (p.f).state = 'removed'))
               ORDER BY (p.f).added_at DESC, (p.f).id DESC), '[]')
              FROM (SELECT * FROM page ORDER BY (f).added_at DESC, (f).id DESC LIMIT 50) p))
$$;

-- ---- member functions ----
CREATE FUNCTION wf.ws_file_list(p_token_hash text, p_department text, p_query text, p_before uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN wf._ws_file_page(me.company, d.slug, 'active', p_query, p_before) || jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name));
END $$;

CREATE FUNCTION wf.ws_file_bin(p_token_hash text, p_department text, p_before uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_department);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN wf._ws_file_page(me.company, d.slug, 'removed', NULL, p_before) || jsonb_build_object('department', jsonb_build_object('slug', d.slug, 'name', d.name));
END $$;

CREATE FUNCTION wf.ws_file_info(p_token_hash text, p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file(me, p_file);
  PERFORM wf._ws_note_admin_view(me, f.department);
  RETURN wf._ws_file_json(f);
END $$;

-- The encrypted content, with what the app needs to open it. Never for a file in the bin.
-- Every opening by an admin from outside the department is recorded.
CREATE FUNCTION wf.ws_file_content(p_token_hash text, p_file uuid)
RETURNS TABLE (company text, blob_id uuid, key_version integer, wrapped bytea, master_version integer, nonce bytea, content bytea, name text, kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file(me, p_file);
  IF f.state <> 'active' THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF wf._ws_outsider(me, f.department) THEN
    INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'viewed_file', jsonb_build_object('department', f.department, 'file', f.id));
    PERFORM wf._ws_audit('workspace_admin_viewed_file', me.company, jsonb_build_object('by', me.id, 'file', f.id));
  END IF;
  RETURN QUERY SELECT b.company, b.id, b.key_version, k.wrapped, k.master_version, b.nonce, b.content, f.name, f.kind
    FROM wf.ws_blobs b JOIN wf.ws_file_keys k ON k.company = b.company AND k.version = b.key_version
   WHERE b.id = f.blob_id AND b.company = me.company;
END $$;

-- My own company's wrapped data key, the newest; no row if it has none yet.
CREATE FUNCTION wf.ws_file_key(p_token_hash text) RETURNS TABLE (company text, version integer, wrapped bytea, master_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN QUERY SELECT k.company, k.version, k.wrapped, k.master_version FROM wf.ws_file_keys k WHERE k.company = me.company ORDER BY k.version DESC LIMIT 1;
END $$;

-- Stores the first data key of my company. If there is one already, that one is returned and this one dropped.
CREATE FUNCTION wf.ws_file_key_set(p_token_hash text, p_wrapped bytea, p_master_version integer)
RETURNS TABLE (company text, version integer, wrapped bytea, master_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
#variable_conflict use_column
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_file_keys k WHERE k.company = me.company) THEN
    INSERT INTO wf.ws_file_keys (company, version, wrapped, master_version) VALUES (me.company, 1, p_wrapped, p_master_version);
  END IF;
  RETURN QUERY SELECT * FROM wf.ws_file_key(p_token_hash);
END $$;

CREATE FUNCTION wf.ws_file_add(p_token_hash text, p_department text, p_name text, p_kind text, p_blob uuid, p_key_version integer, p_nonce bytea, p_content bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); d wf.ws_departments; v_name text;
BEGIN
  d := wf._ws_require_department(me, p_department);
  v_name := wf._ws_file_name(p_name);
  IF COALESCE(p_kind IN ('pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'png', 'jpg'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'that kind of file is not accepted' USING ERRCODE = 'WF153';
  END IF;
  IF NOT wf._ws_file_ending_ok(v_name, p_kind) THEN RAISE EXCEPTION 'the name must end like its kind' USING ERRCODE = 'WF163'; END IF;
  IF COALESCE(octet_length(p_content), 0) <= 16 THEN RAISE EXCEPTION 'the file is empty' USING ERRCODE = 'WF153'; END IF;
  IF octet_length(p_content) > 20971520 + 16 THEN RAISE EXCEPTION 'a file is 20 MB at most' USING ERRCODE = 'WF162'; END IF;
  -- Checked here so that a mistake is an error of this function and never one that repeats the bytes.
  IF p_blob IS NULL OR COALESCE(octet_length(p_nonce), 0) <> 12
     OR NOT EXISTS (SELECT 1 FROM wf.ws_file_keys k WHERE k.company = me.company AND k.version = p_key_version) THEN
    RAISE EXCEPTION 'the content is not well formed' USING ERRCODE = 'WF153';
  END IF;
  IF EXISTS (SELECT 1 FROM wf.ws_blobs b WHERE b.id = p_blob OR (b.company = me.company AND b.nonce = p_nonce)) THEN
    RAISE EXCEPTION 'that content is already stored' USING ERRCODE = 'WF154';
  END IF;
  INSERT INTO wf.ws_blobs (id, company, key_version, nonce, content) VALUES (p_blob, me.company, p_key_version, p_nonce, p_content);
  RETURN wf._ws_file_new(me, d.slug, v_name, p_kind, p_blob, 'added');
END $$;

CREATE FUNCTION wf.ws_file_rename(p_token_hash text, p_file uuid, p_name text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files; v_name text;
BEGIN
  f := wf._ws_file_active(me, p_file);
  v_name := wf._ws_file_name(p_name);
  IF NOT wf._ws_file_ending_ok(v_name, f.kind) THEN RAISE EXCEPTION 'the name must end like its kind' USING ERRCODE = 'WF163'; END IF;
  RETURN wf._ws_file_apply(me, f, 'renamed', jsonb_build_object('name', v_name), NULL);
END $$;

CREATE FUNCTION wf.ws_file_move(p_token_hash text, p_file uuid, p_department text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file_active(me, p_file);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = p_department) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF NOT wf._ws_in_department(me, p_department) THEN RAISE EXCEPTION 'you are not in that department' USING ERRCODE = 'WF160'; END IF;
  RETURN wf._ws_file_apply(me, f, 'moved', jsonb_build_object('department', p_department), NULL);
END $$;

CREATE FUNCTION wf.ws_file_duplicate(p_token_hash text, p_file uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file_active(me, p_file);
  RETURN wf._ws_file_new(me, f.department, wf._ws_copy_name(f.name), f.kind, f.blob_id, 'duplicated');
END $$;

CREATE FUNCTION wf.ws_file_remove(p_token_hash text, p_file uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file_active(me, p_file);
  RETURN wf._ws_file_apply(me, f, 'removed', '{"state": "removed"}', NULL);
END $$;

-- The newest 100 changes of one file, older than p_before if given. Works for a file in the bin too.
CREATE FUNCTION wf.ws_file_history(p_token_hash text, p_file uuid, p_before bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); f wf.ws_files;
BEGIN
  f := wf._ws_file(me, p_file);
  PERFORM wf._ws_note_admin_view(me, f.department);
  RETURN jsonb_build_object('file', wf._ws_file_json(f), 'changes', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'at', x.at, 'action', x.action,
             'by', (SELECT u.display_name FROM wf.ws_users u WHERE u.id = x.who AND u.company = me.company),
             'before', x.before, 'after', x.after, 'undoes', x.undoes, 'undoneBy', x.undone_by) ORDER BY x.id DESC), '[]')
      FROM (SELECT * FROM wf.ws_file_changes c WHERE c.company = me.company AND c.file_id = f.id AND (p_before IS NULL OR c.id < p_before)
             ORDER BY c.id DESC LIMIT 100) x));
END $$;

-- Puts back what one change altered, only if the file is still as that change left it.
CREATE FUNCTION wf.ws_file_undo(p_token_hash text, p_change bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_file_changes; f wf.ws_files; v_id bigint;
BEGIN
  SELECT * INTO c FROM wf.ws_file_changes x WHERE x.id = p_change AND x.company = me.company;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  f := wf._ws_file(me, c.file_id); -- where the file is now must be mine
  IF c.before ? 'department' AND NOT wf._ws_in_department(me, c.before->>'department') THEN
    RAISE EXCEPTION 'you are not in that department' USING ERRCODE = 'WF160'; -- and where it would go back to
  END IF;
  IF c.undone_by IS NOT NULL THEN RAISE EXCEPTION 'this change was already undone' USING ERRCODE = 'WF157'; END IF;
  IF (SELECT bool_or(to_jsonb(f) -> a.key IS DISTINCT FROM a.value) FROM jsonb_each(c.after) a)
     OR (NOT c.after ? 'state' AND f.state <> 'active') THEN
    RAISE EXCEPTION 'this file has changed since' USING ERRCODE = 'WF157';
  END IF;
  v_id := wf._ws_file_apply(me, f, 'undo', c.before, c.id);
  UPDATE wf.ws_file_changes SET undone_by = v_id WHERE id = c.id;
  RETURN v_id;
END $$;

-- ---- the operator: how much, never what ----
CREATE FUNCTION wf.ws_owner_file_totals() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('company', c.project_id,
    'files', (SELECT count(*) FROM wf.ws_files f WHERE f.company = c.project_id),
    'bytes', (SELECT COALESCE(sum(b.size), 0) FROM wf.ws_blobs b WHERE b.company = c.project_id)) ORDER BY c.project_id), '[]')
    FROM wf.ws_companies c
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND (p.proname ~ '^ws_file' OR p.proname = 'workspace_blobs_guard' OR p.proname ~ '^_ws_(file|copy_name|outsider)' OR p.proname = 'ws_owner_file_totals') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname = 'ws_owner_file_totals' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname ~ '^ws_file' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
