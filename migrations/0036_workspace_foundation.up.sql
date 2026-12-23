-- 0036: companies, users and departments for the workspace site (ADR-0042).
--   * A company is today's client: ws_companies.project_id IS the project_id.
--   * wf_member is the only role the workspace site connects as. It has no table
--     privilege at all: everything goes through the wf.ws_* functions.
--   * Every member function that acts for a signed-in person takes the hash of
--     their session token first and works out user, company, admin flag and
--     departments here. No company or user id is ever proof of who is asking.
--     Five functions run before there is a session: ws_login_lookup,
--     ws_login_failed, ws_session_create (needs the stored password hash),
--     ws_invite_peek and ws_invite_accept (need the invite token's hash).
--   * wf.ws_owner_* are for the operator (wf_human): companies, the first
--     admin's invite and a reset link for a locked-out admin. They return
--     counts; only ws_owner_list_admins names people, and only the active admins.
--   * Raw tokens and passwords never arrive: only SHA-256 of tokens and the
--     scrypt hash, checked by shape.
--   * Error codes:
--       WF150  not signed in (unknown, expired, revoked or disabled session)
--       WF151  not found (also: it belongs to another company or department)
--       WF152  only a company admin may do this
--       WF153  missing or badly formed input
--       WF154  it already exists
--       WF155  the company would be left without an active admin
--       WF156  the invite or reset link is unknown, used, expired or cancelled
--       WF157  this change cannot be undone (changed since, already undone, or an event)
--       WF158  not possible in the current state, or nothing would change
--       WF159  the change history is append-only
-- Rollback: the matching down file. It drops every workspace table with its
-- data. The role wf_member is cluster-wide and is not dropped.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wf_member') THEN
    BEGIN
      CREATE ROLE wf_member NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; -- another database made it just now
    END;
  END IF;
END $$;
GRANT USAGE ON SCHEMA wf TO wf_member;

CREATE TABLE wf.ws_companies (
  project_id   text PRIMARY KEY CHECK (project_id ~ '^[a-z][a-z0-9-]{1,40}$'),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_by   text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  disabled_at  timestamptz
);

CREATE TABLE wf.ws_departments (
  company   text NOT NULL REFERENCES wf.ws_companies (project_id),
  slug      text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9_]{1,30}$'),
  name      text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  position  integer NOT NULL,
  PRIMARY KEY (company, slug)
);

CREATE TABLE wf.ws_users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company          text NOT NULL REFERENCES wf.ws_companies (project_id),
  email            text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  display_name     text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  password_hash    text CHECK (password_hash LIKE 'scrypt$%' AND length(password_hash) <= 300),
  is_admin         boolean NOT NULL DEFAULT false,
  status           text NOT NULL CHECK (status IN ('invited', 'active', 'disabled')),
  invited_by_owner boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company, email),
  UNIQUE (id, company),
  CHECK (status <> 'active' OR password_hash IS NOT NULL),
  CHECK (status <> 'invited' OR password_hash IS NULL)
);

-- The composite keys make it impossible to join another company's department.
CREATE TABLE wf.ws_memberships (
  user_id     uuid NOT NULL,
  company     text NOT NULL,
  department  text NOT NULL,
  PRIMARY KEY (user_id, department),
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company),
  FOREIGN KEY (company, department) REFERENCES wf.ws_departments (company, slug)
);

CREATE TABLE wf.ws_invites (
  token_hash  text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id     uuid NOT NULL REFERENCES wf.ws_users (id),
  purpose     text NOT NULL CHECK (purpose IN ('invite', 'reset')),
  created_by  uuid REFERENCES wf.ws_users (id), -- NULL: the operator
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz
);
CREATE INDEX ws_invites_user ON wf.ws_invites (user_id);

CREATE TABLE wf.ws_sessions (
  token_hash  text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id     uuid NOT NULL REFERENCES wf.ws_users (id),
  csrf        text NOT NULL CHECK (length(csrf) BETWEEN 32 AND 100),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen   timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at  timestamptz
);
CREATE INDEX ws_sessions_user ON wf.ws_sessions (user_id);

CREATE TABLE wf.ws_changes (
  id         bigserial PRIMARY KEY,
  company    text NOT NULL REFERENCES wf.ws_companies (project_id),
  who        uuid,  -- NULL: the operator
  operator   text,
  action     text NOT NULL,
  target     uuid,  -- the person changed; NULL: the company
  before     jsonb,
  after      jsonb,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  undoable   boolean NOT NULL DEFAULT false,
  undoes     bigint REFERENCES wf.ws_changes (id),
  undone_by  bigint REFERENCES wf.ws_changes (id)
);
CREATE INDEX ws_changes_company ON wf.ws_changes (company, id);

-- Append-only. The one thing that may happen to a row is being marked as undone, once.
CREATE FUNCTION wf.ws_changes_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.undone_by IS NULL AND NEW.undone_by IS NOT NULL
     AND to_jsonb(NEW) - 'undone_by' = to_jsonb(OLD) - 'undone_by' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the change history is append-only' USING ERRCODE = 'WF159';
END $$;
CREATE TRIGGER ws_changes_append_only BEFORE UPDATE OR DELETE ON wf.ws_changes FOR EACH ROW EXECUTE FUNCTION wf.ws_changes_append_only();

-- A message to one person, shown on every page until they dismiss it. Only database functions
-- write one (wf._ws_notify). "security": a password set by a reset link shows it again.
CREATE TABLE wf.ws_notices (
  id            bigserial PRIMARY KEY,
  company       text NOT NULL,
  user_id       uuid NOT NULL,
  kind          text NOT NULL CHECK (kind ~ '^[a-z][a-z_]{1,40}$'),
  body          text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  security      boolean NOT NULL DEFAULT false,
  link          text REFERENCES wf.ws_invites (token_hash), -- the reset link it is about
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  dismissed_at  timestamptz,
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_notices_user ON wf.ws_notices (user_id, id);

-- ---- identity: every later step reuses these ----
-- Who holds this session. One refusal for unknown, expired, revoked and disabled. Refreshes last_seen.
CREATE FUNCTION wf._ws_me(p_token_hash text) RETURNS wf.ws_users
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users;
BEGIN
  UPDATE wf.ws_sessions s SET last_seen = clock_timestamp()
    FROM wf.ws_users u, wf.ws_companies c
   WHERE s.token_hash = p_token_hash AND u.id = s.user_id AND c.project_id = u.company
     AND s.revoked_at IS NULL AND u.status = 'active' AND c.disabled_at IS NULL
     AND s.last_seen > clock_timestamp() - interval '30 minutes'
     AND s.created_at > clock_timestamp() - interval '8 hours'
  RETURNING u.* INTO me;
  IF me.id IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'WF150'; END IF;
  RETURN me;
END $$;

-- Member of the department, or admin of the company. A department of another company is never one.
CREATE FUNCTION wf._ws_in_department(me wf.ws_users, p_slug text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = (me).company AND d.slug = p_slug
    AND ((me).is_admin OR EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = (me).id AND m.department = d.slug)))
$$;

-- The same, as a guard: a department that is not mine is "not found".
CREATE FUNCTION wf._ws_require_department(me wf.ws_users, p_slug text) RETURNS wf.ws_departments
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE d wf.ws_departments;
BEGIN
  IF wf._ws_in_department(me, p_slug) THEN
    SELECT * INTO d FROM wf.ws_departments x WHERE x.company = me.company AND x.slug = p_slug;
  END IF;
  IF d.slug IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN d;
END $$;

-- A company admin may see every department; opening one they are not a member of is written
-- into the history, at most once per admin, department and hour. Every step that shows a
-- department's content calls this after its department check. Takes only its own lock, so it
-- is safe to call from any function.
CREATE FUNCTION wf._ws_note_admin_view(me wf.ws_users, p_slug text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF me.is_admin IS NOT TRUE
     OR NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = p_slug)
     OR EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = me.id AND m.department = p_slug) THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_admin_view'), hashtext(me.id::text || ' ' || p_slug));
  IF NOT EXISTS (SELECT 1 FROM wf.ws_changes c WHERE c.company = me.company AND c.who = me.id AND c.action = 'viewed_department'
                   AND c.after->>'department' = p_slug AND c.at > clock_timestamp() - interval '1 hour') THEN
    INSERT INTO wf.ws_changes (company, who, action, after) VALUES (me.company, me.id, 'viewed_department', jsonb_build_object('department', p_slug));
  END IF;
END $$;

-- Every function that writes takes the company's row lock first (one lock order, so no
-- deadlocks and no races), then asks who is calling, so it sees what the lock waited for.
-- NO KEY UPDATE: these serialise with each other without blocking inserts that only refer to the company.
CREATE FUNCTION wf._ws_lock(p_token_hash text) RETURNS wf.ws_users
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM 1 FROM wf.ws_companies c
    WHERE c.project_id = (SELECT u.company FROM wf.ws_sessions s JOIN wf.ws_users u ON u.id = s.user_id WHERE s.token_hash = p_token_hash)
    FOR NO KEY UPDATE;
  RETURN wf._ws_me(p_token_hash);
END $$;

CREATE FUNCTION wf._ws_admin(me wf.ws_users) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF me.is_admin IS NOT TRUE THEN RAISE EXCEPTION 'only a company admin may do this' USING ERRCODE = 'WF152'; END IF;
END $$;

-- A person of my company; anyone else is "not found".
CREATE FUNCTION wf._ws_user(me wf.ws_users, p_user uuid) RETURNS wf.ws_users
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p_user AND x.company = me.company;
  IF u.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN u;
END $$;

-- ---- small helpers ----
CREATE FUNCTION wf._ws_email(p_email text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE e text := lower(btrim(COALESCE(p_email, '')));
BEGIN
  IF length(e) > 254 OR e !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+\.[^@[:space:][:cntrl:]]+$' THEN
    RAISE EXCEPTION 'that is not an email address' USING ERRCODE = 'WF153';
  END IF;
  RETURN e;
END $$;

CREATE FUNCTION wf._ws_name(p_name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE n text := btrim(COALESCE(p_name, ''));
BEGIN
  IF length(n) NOT BETWEEN 1 AND 100 OR n ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'a name is 1 to 100 characters' USING ERRCODE = 'WF153';
  END IF;
  RETURN n;
END $$;

-- Shape checks, so that a raw token or password can never be stored (and never appears in an error).
CREATE FUNCTION wf._ws_token(p_hash text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF COALESCE(p_hash ~ '^[0-9a-f]{64}$', false) IS NOT TRUE THEN RAISE EXCEPTION 'a token hash is expected' USING ERRCODE = 'WF153'; END IF;
END $$;
CREATE FUNCTION wf._ws_password(p_hash text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF COALESCE(p_hash LIKE 'scrypt$%' AND length(p_hash) <= 300, false) IS NOT TRUE THEN RAISE EXCEPTION 'a password hash is expected' USING ERRCODE = 'WF153'; END IF;
END $$;

-- Ids only: no names, no email addresses, no departments go into the audit log.
CREATE FUNCTION wf._ws_audit(p_action text, p_company text, p_detail jsonb) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (session_user, p_action, p_company, p_detail)
$$;

-- A line in the history that has no undo (sign-ins, passwords, links, the operator's acts).
CREATE FUNCTION wf._ws_event(p_company text, p_who uuid, p_operator text, p_action text, p_target uuid) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO wf.ws_changes (company, who, operator, action, target) VALUES (p_company, p_who, p_operator, p_action, p_target) RETURNING ws_changes.id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION wf._ws_departments_of(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(m.department ORDER BY m.department), '[]') FROM wf.ws_memberships m WHERE m.user_id = p_user
$$;

-- The named parts of a person's state, as the history keeps them.
CREATE FUNCTION wf._ws_state(p_user uuid, p_keys text[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_object_agg(k.key, k.value), '{}')
    FROM wf.ws_users u,
         jsonb_each(jsonb_build_object('status', u.status, 'isAdmin', u.is_admin, 'name', u.display_name, 'departments', wf._ws_departments_of(u.id))) k
   WHERE u.id = p_user AND k.key = ANY (p_keys)
$$;

CREATE FUNCTION wf._ws_cut_off(p_user uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE user_id = p_user AND revoked_at IS NULL;
  UPDATE wf.ws_invites SET revoked_at = clock_timestamp() WHERE (user_id = p_user OR created_by = p_user) AND used_at IS NULL AND revoked_at IS NULL
$$;

CREATE FUNCTION wf._ws_admins(p_company text) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT count(*)::integer FROM wf.ws_users WHERE company = p_company AND is_admin AND status = 'active'
$$;

-- The only writer of a person's state after they exist: admins' changes and undo both come here.
-- The caller holds the company lock.
CREATE FUNCTION wf._ws_change(me wf.ws_users, p_action text, p_target uuid, p_state jsonb, p_undoes bigint) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE
  keys text[] := ARRAY(SELECT jsonb_object_keys(p_state));
  v_before jsonb := wf._ws_state(p_target, keys);
  v_admins integer := wf._ws_admins(me.company);
  u wf.ws_users;
  v_id bigint;
BEGIN
  IF v_before = p_state THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p_target;
  IF (p_state->>'status' = 'active' AND u.password_hash IS NULL) OR (p_state->>'status' = 'invited' AND u.password_hash IS NOT NULL) THEN
    RAISE EXCEPTION 'this person has changed since' USING ERRCODE = 'WF157';
  END IF;
  UPDATE wf.ws_users x SET
      status = COALESCE(p_state->>'status', x.status),
      is_admin = COALESCE((p_state->>'isAdmin')::boolean, x.is_admin),
      display_name = COALESCE(p_state->>'name', x.display_name)
    WHERE x.id = p_target;
  IF p_state ? 'departments' THEN
    DELETE FROM wf.ws_memberships m WHERE m.user_id = p_target;
    INSERT INTO wf.ws_memberships (user_id, company, department)
      SELECT p_target, me.company, d.value FROM jsonb_array_elements_text(p_state->'departments') d;
  END IF;
  -- A disabled person's sessions and links die at once; so do the links made by someone who stops being admin.
  IF p_state->>'status' = 'disabled' THEN PERFORM wf._ws_cut_off(p_target);
  ELSIF p_state->>'isAdmin' = 'false' THEN
    -- Also a reset link the operator made for them: it was for an admin.
    UPDATE wf.ws_invites SET revoked_at = clock_timestamp()
      WHERE (created_by = p_target OR (user_id = p_target AND created_by IS NULL AND purpose = 'reset')) AND used_at IS NULL AND revoked_at IS NULL;
  END IF;
  IF v_admins > 0 AND wf._ws_admins(me.company) = 0 THEN
    RAISE EXCEPTION 'the company must keep at least one active admin' USING ERRCODE = 'WF155';
  END IF;
  INSERT INTO wf.ws_changes (company, who, action, target, before, after, undoable, undoes)
  VALUES (me.company, me.id, p_action, p_target, v_before, wf._ws_state(p_target, keys), true, p_undoes) RETURNING ws_changes.id INTO v_id;
  PERFORM wf._ws_audit('workspace_admin_change', me.company, jsonb_build_object('change', v_id, 'kind', p_action, 'by', me.id, 'user', p_target));
  RETURN v_id;
END $$;

CREATE FUNCTION wf._ws_time(p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"')
$$;

-- A person as a notice names them: email first (a name can say anything), without characters that reorder or hide text.
CREATE FUNCTION wf._ws_label(p_user uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT regexp_replace(u.email || ', ' || u.display_name, '[\u200B-\u200F\u202A-\u202E\u2066-\u2069]', '', 'g') FROM wf.ws_users u WHERE u.id = p_user
$$;

-- The only writer of notices. Later steps call it for their own kinds.
CREATE FUNCTION wf._ws_notify(p_user uuid, p_kind text, p_body text, p_security boolean DEFAULT false, p_link text DEFAULT NULL) RETURNS bigint
LANGUAGE sql SET search_path = pg_catalog, wf, pg_temp AS $$
  INSERT INTO wf.ws_notices (company, user_id, kind, body, security, link)
  VALUES ((SELECT u.company FROM wf.ws_users u WHERE u.id = p_user), p_user, p_kind, p_body, p_security, p_link) RETURNING id
$$;

CREATE FUNCTION wf._ws_link(p_user uuid, p_purpose text, p_hash text, p_by uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_token(p_hash);
  -- One live link per person.
  UPDATE wf.ws_invites SET revoked_at = clock_timestamp() WHERE user_id = p_user AND used_at IS NULL AND revoked_at IS NULL;
  INSERT INTO wf.ws_invites (token_hash, user_id, purpose, created_by, expires_at)
  VALUES (p_hash, p_user, p_purpose, p_by, clock_timestamp() + CASE p_purpose WHEN 'invite' THEN interval '7 days' ELSE interval '1 day' END);
  -- The person is told of every reset link, whoever made it (NULL: the operator).
  IF p_purpose = 'reset' THEN
    PERFORM wf._ws_notify(p_user, 'password_reset',
      CASE WHEN p_by IS NULL THEN 'The app''s owner' ELSE 'A company admin (' || wf._ws_label(p_by) || ')' END
        || ' made a password reset link for your account on ' || wf._ws_time(clock_timestamp()) || '.', true, p_hash);
  END IF;
END $$;

CREATE FUNCTION wf._ws_live_invite(p_hash text) RETURNS wf.ws_invites
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_invites;
BEGIN
  SELECT x.* INTO i FROM wf.ws_invites x JOIN wf.ws_users u ON u.id = x.user_id JOIN wf.ws_companies c ON c.project_id = u.company
   WHERE x.token_hash = p_hash AND x.used_at IS NULL AND x.revoked_at IS NULL AND x.expires_at > clock_timestamp()
     AND c.disabled_at IS NULL AND u.status = CASE x.purpose WHEN 'invite' THEN 'invited' ELSE 'active' END;
  IF i.token_hash IS NULL THEN RAISE EXCEPTION 'that link is not valid' USING ERRCODE = 'WF156'; END IF;
  RETURN i;
END $$;

-- ---- before there is a session ----
-- Always exactly one row; NULLs for an unknown company or email, a disabled or not yet active person.
CREATE FUNCTION wf.ws_login_lookup(p_company text, p_email text) RETURNS TABLE (user_id uuid, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT f.id, f.password_hash FROM (SELECT 1) one LEFT JOIN LATERAL (
    SELECT u.id, u.password_hash FROM wf.ws_users u JOIN wf.ws_companies c ON c.project_id = u.company
     WHERE u.company = p_company AND u.email = lower(btrim(p_email)) AND u.status = 'active' AND c.disabled_at IS NULL) f ON true
$$;

-- The typed company is recorded only if it exists; the typed email never.
CREATE FUNCTION wf.ws_login_failed(p_company text, p_why text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p_why NOT IN ('wrong', 'rate_limited') THEN RAISE EXCEPTION 'unknown reason' USING ERRCODE = 'WF153'; END IF;
  PERFORM wf._ws_audit('workspace_login_failed',
    COALESCE((SELECT c.project_id FROM wf.ws_companies c WHERE c.project_id = p_company), '-'), jsonb_build_object('why', p_why));
END $$;

-- Call only after the password was checked against what ws_login_lookup returned.
-- The hash must still be the current one, so a password changed meanwhile refuses.
CREATE FUNCTION wf.ws_session_create(p_user uuid, p_password_hash text, p_token_hash text, p_csrf text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  PERFORM wf._ws_token(p_token_hash);
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_users x WHERE x.id = p_user) FOR NO KEY UPDATE;
  SELECT x.* INTO u FROM wf.ws_users x JOIN wf.ws_companies c ON c.project_id = x.company
   WHERE x.id = p_user AND x.status = 'active' AND x.password_hash = p_password_hash AND c.disabled_at IS NULL;
  IF u.id IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'WF150'; END IF;
  INSERT INTO wf.ws_sessions (token_hash, user_id, csrf) VALUES (p_token_hash, u.id, p_csrf);
  PERFORM wf._ws_event(u.company, u.id, NULL, 'signed_in', u.id);
  PERFORM wf._ws_audit('workspace_login', u.company, jsonb_build_object('user', u.id));
END $$;

CREATE FUNCTION wf.ws_invite_peek(p_invite_hash text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_invites := wf._ws_live_invite(p_invite_hash);
BEGIN
  RETURN (SELECT jsonb_build_object('company', u.company, 'companyName', c.name, 'email', u.email, 'purpose', i.purpose)
            FROM wf.ws_users u JOIN wf.ws_companies c ON c.project_id = u.company WHERE u.id = i.user_id);
END $$;

CREATE FUNCTION wf.ws_invite_accept(p_invite_hash text, p_password_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_invites; u wf.ws_users;
BEGIN
  PERFORM wf._ws_password(p_password_hash);
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id =
    (SELECT x.company FROM wf.ws_invites y JOIN wf.ws_users x ON x.id = y.user_id WHERE y.token_hash = p_invite_hash) FOR NO KEY UPDATE;
  i := wf._ws_live_invite(p_invite_hash); -- after the lock: a second use waits, then is refused
  UPDATE wf.ws_invites SET used_at = clock_timestamp() WHERE token_hash = i.token_hash;
  UPDATE wf.ws_users SET password_hash = p_password_hash, status = 'active' WHERE id = i.user_id RETURNING * INTO u;
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE user_id = u.id AND revoked_at IS NULL;
  -- Whoever used an earlier link may have signed in and dismissed the notice about it. The person can
  -- only get back in through another reset, so that shows the security notices again.
  IF i.purpose = 'reset' THEN
    UPDATE wf.ws_notices SET dismissed_at = NULL WHERE user_id = u.id AND security;
  END IF;
  PERFORM wf._ws_event(u.company, u.id, NULL, CASE i.purpose WHEN 'invite' THEN 'invite_accepted' ELSE 'password_reset' END, u.id);
  PERFORM wf._ws_audit('workspace_invite_accepted', u.company, jsonb_build_object('user', u.id, 'purpose', i.purpose));
END $$;

-- ---- signed in ----
CREATE FUNCTION wf.ws_me(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN jsonb_build_object('userId', me.id, 'company', me.company, 'email', me.email, 'name', me.display_name, 'isAdmin', me.is_admin,
    'companyName', (SELECT c.name FROM wf.ws_companies c WHERE c.project_id = me.company),
    'csrf', (SELECT s.csrf FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash),
    'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name) ORDER BY d.position), '[]')
                      FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug)));
END $$;

CREATE FUNCTION wf.ws_department(p_token_hash text, p_slug text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); d wf.ws_departments;
BEGIN
  d := wf._ws_require_department(me, p_slug);
  PERFORM wf._ws_note_admin_view(me, d.slug);
  RETURN jsonb_build_object('slug', d.slug, 'name', d.name);
END $$;

CREATE FUNCTION wf.ws_session_end(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE token_hash = p_token_hash;
  PERFORM wf._ws_event(me.company, me.id, NULL, 'signed_out', me.id);
END $$;

CREATE FUNCTION wf.ws_session_end_all(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE user_id = me.id AND revoked_at IS NULL;
  PERFORM wf._ws_event(me.company, me.id, NULL, 'signed_out_everywhere', me.id);
END $$;

-- My own hash only, so the app can check the old password before changing it.
CREATE FUNCTION wf.ws_my_password_hash(p_token_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN me.password_hash;
END $$;

CREATE FUNCTION wf.ws_change_password(p_token_hash text, p_old_hash text, p_new_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_password(p_new_hash);
  IF me.password_hash IS DISTINCT FROM p_old_hash THEN RAISE EXCEPTION 'the password has changed meanwhile' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_users SET password_hash = p_new_hash WHERE id = me.id;
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE user_id = me.id AND token_hash <> p_token_hash AND revoked_at IS NULL;
  UPDATE wf.ws_invites SET revoked_at = clock_timestamp() WHERE user_id = me.id AND used_at IS NULL AND revoked_at IS NULL;
  PERFORM wf._ws_event(me.company, me.id, NULL, 'password_changed', me.id);
  PERFORM wf._ws_audit('workspace_password_changed', me.company, jsonb_build_object('user', me.id));
END $$;

-- ---- notices ----
-- Mine that are not dismissed, oldest first. What became of a reset link is said as of now.
CREATE FUNCTION wf.ws_my_notices(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.id, 'at', n.created_at, 'kind', n.kind, 'text', n.body || CASE
            WHEN n.link IS NULL THEN ''
            WHEN i.used_at IS NOT NULL THEN ' The link was used on ' || wf._ws_time(i.used_at) || ' to set a new password.'
            WHEN i.revoked_at IS NOT NULL THEN ' The link was cancelled before anyone used it.'
            WHEN i.expires_at <= clock_timestamp() THEN ' The link expired without being used.'
            ELSE ' The link has not been used. It works until ' || wf._ws_time(i.expires_at) || '.' END) ORDER BY n.id), '[]')
            FROM (SELECT * FROM wf.ws_notices x WHERE x.user_id = me.id AND x.dismissed_at IS NULL ORDER BY x.id LIMIT 100) n
            LEFT JOIN wf.ws_invites i ON i.token_hash = n.link);
END $$;

-- Only the person themselves. Dismissing a security notice is written in the company's history.
CREATE FUNCTION wf.ws_dismiss_notice(p_token_hash text, p_notice bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); n wf.ws_notices;
BEGIN
  SELECT * INTO n FROM wf.ws_notices x WHERE x.id = p_notice AND x.user_id = me.id;
  IF n.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF n.dismissed_at IS NOT NULL THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE id = n.id;
  IF n.security THEN
    INSERT INTO wf.ws_changes (company, who, action, target, after)
    VALUES (me.company, me.id, 'notice_dismissed', me.id, jsonb_build_object('notice', n.id, 'kind', n.kind));
  END IF;
END $$;

-- ---- company admins ----
CREATE FUNCTION wf.ws_list_users(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email, 'name', u.display_name, 'isAdmin', u.is_admin,
            'status', u.status, 'departments', wf._ws_departments_of(u.id)) ORDER BY u.email), '[]')
            FROM wf.ws_users u WHERE u.company = me.company);
END $$;

CREATE FUNCTION wf._ws_slugs(p_company text, p_departments text[]) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF p_departments IS NULL THEN RAISE EXCEPTION 'say which departments (it may be none)' USING ERRCODE = 'WF153'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_departments) x(slug)
              WHERE NOT EXISTS (SELECT 1 FROM wf.ws_departments d WHERE d.company = p_company AND d.slug = x.slug)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  RETURN ARRAY(SELECT DISTINCT x.slug FROM unnest(p_departments) x(slug) ORDER BY 1);
END $$;

CREATE FUNCTION wf.ws_invite_user(p_token_hash text, p_email text, p_name text, p_departments text[], p_admin boolean, p_invite_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_slugs text[]; v_email text; v_id uuid; v_change bigint;
BEGIN
  PERFORM wf._ws_admin(me);
  v_email := wf._ws_email(p_email);
  v_slugs := wf._ws_slugs(me.company, p_departments);
  IF EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = me.company AND u.email = v_email) THEN
    RAISE EXCEPTION 'someone with that email is already listed; enable them or make a new link' USING ERRCODE = 'WF154';
  END IF;
  INSERT INTO wf.ws_users (company, email, display_name, is_admin, status)
  VALUES (me.company, v_email, wf._ws_name(p_name), COALESCE(p_admin, false), 'invited') RETURNING ws_users.id INTO v_id;
  INSERT INTO wf.ws_memberships (user_id, company, department) SELECT v_id, me.company, s FROM unnest(v_slugs) s;
  PERFORM wf._ws_link(v_id, 'invite', p_invite_hash, me.id);
  -- Undoing an invite cancels it: the same person, disabled, with no live link.
  INSERT INTO wf.ws_changes (company, who, action, target, before, after, undoable)
  VALUES (me.company, me.id, 'invited', v_id,
          wf._ws_state(v_id, ARRAY['status', 'isAdmin', 'name', 'departments']) || '{"status": "disabled"}',
          wf._ws_state(v_id, ARRAY['status', 'isAdmin', 'name', 'departments']), true)
  RETURNING ws_changes.id INTO v_change;
  PERFORM wf._ws_audit('workspace_invite', me.company, jsonb_build_object('change', v_change, 'by', me.id, 'user', v_id));
  RETURN v_id;
END $$;

-- A new invite for someone not yet in, or a password reset for someone who is.
CREATE FUNCTION wf.ws_new_link(p_token_hash text, p_user uuid, p_invite_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users; v_purpose text;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  IF u.status = 'disabled' THEN RAISE EXCEPTION 'this person is disabled; enable them first' USING ERRCODE = 'WF158'; END IF;
  v_purpose := CASE u.status WHEN 'invited' THEN 'invite' ELSE 'reset' END;
  PERFORM wf._ws_link(u.id, v_purpose, p_invite_hash, me.id);
  PERFORM wf._ws_event(me.company, me.id, NULL, v_purpose || '_link_made', u.id);
  PERFORM wf._ws_audit('workspace_link_made', me.company, jsonb_build_object('by', me.id, 'user', u.id, 'purpose', v_purpose));
  RETURN v_purpose;
END $$;

CREATE FUNCTION wf.ws_set_departments(p_token_hash text, p_user uuid, p_departments text[]) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  RETURN wf._ws_change(me, 'departments', u.id, jsonb_build_object('departments', to_jsonb(wf._ws_slugs(me.company, p_departments))), NULL);
END $$;

CREATE FUNCTION wf.ws_set_admin(p_token_hash text, p_user uuid, p_admin boolean) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  IF p_admin IS NULL THEN RAISE EXCEPTION 'say admin or not' USING ERRCODE = 'WF153'; END IF;
  RETURN wf._ws_change(me, 'admin', u.id, jsonb_build_object('isAdmin', p_admin), NULL);
END $$;

CREATE FUNCTION wf.ws_rename_user(p_token_hash text, p_user uuid, p_name text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  RETURN wf._ws_change(me, 'renamed', u.id, jsonb_build_object('name', wf._ws_name(p_name)), NULL);
END $$;

CREATE FUNCTION wf.ws_disable_user(p_token_hash text, p_user uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  RETURN wf._ws_change(me, 'disabled', u.id, '{"status": "disabled"}', NULL);
END $$;

CREATE FUNCTION wf.ws_enable_user(p_token_hash text, p_user uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); u wf.ws_users;
BEGIN
  PERFORM wf._ws_admin(me);
  u := wf._ws_user(me, p_user);
  IF u.status <> 'disabled' THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  RETURN wf._ws_change(me, 'enabled', u.id, jsonb_build_object('status', CASE WHEN u.password_hash IS NULL THEN 'invited' ELSE 'active' END), NULL);
END $$;

-- The newest 100 lines of this company's history, older than p_before if given.
CREATE FUNCTION wf.ws_list_changes(p_token_hash text, p_before bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'at', x.at, 'action', x.action,
            'by', CASE WHEN x.who IS NULL THEN NULL ELSE (SELECT u.display_name || ' (' || u.email || ')' FROM wf.ws_users u WHERE u.id = x.who AND u.company = me.company) END,
            'target', (SELECT u.display_name || ' (' || u.email || ')' FROM wf.ws_users u WHERE u.id = x.target AND u.company = me.company),
            'before', x.before, 'after', x.after, 'undoes', x.undoes, 'undoneBy', x.undone_by,
            'undoable', x.undoable AND x.undone_by IS NULL) ORDER BY x.id DESC), '[]')
            FROM (SELECT * FROM wf.ws_changes c WHERE c.company = me.company AND (p_before IS NULL OR c.id < p_before) ORDER BY c.id DESC LIMIT 100) x);
END $$;

-- Puts back the exact earlier state, only if the person is still as that change left them.
CREATE FUNCTION wf.ws_undo(p_token_hash text, p_change bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_changes; v_id bigint;
BEGIN
  PERFORM wf._ws_admin(me);
  SELECT * INTO c FROM wf.ws_changes x WHERE x.id = p_change AND x.company = me.company;
  IF c.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF NOT c.undoable THEN RAISE EXCEPTION 'this is a record of something that happened; it has no undo' USING ERRCODE = 'WF157'; END IF;
  IF c.undone_by IS NOT NULL THEN RAISE EXCEPTION 'this change was already undone' USING ERRCODE = 'WF157'; END IF;
  IF wf._ws_state(c.target, ARRAY(SELECT jsonb_object_keys(c.after))) <> c.after THEN
    RAISE EXCEPTION 'this person has changed since' USING ERRCODE = 'WF157';
  END IF;
  v_id := wf._ws_change(me, 'undo', c.target, c.before, c.id);
  UPDATE wf.ws_changes SET undone_by = v_id WHERE id = c.id;
  RETURN v_id;
END $$;

-- ---- the operator (wf_human) ----
CREATE FUNCTION wf._ws_operator(p_operator text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF COALESCE(length(btrim(p_operator)), 0) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'who does this is required' USING ERRCODE = 'WF153'; END IF;
END $$;

CREATE FUNCTION wf._ws_company(p_company text) RETURNS wf.ws_companies
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_companies;
BEGIN
  SELECT * INTO c FROM wf.ws_companies x WHERE x.project_id = p_company FOR NO KEY UPDATE;
  IF c.project_id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN c;
END $$;

CREATE FUNCTION wf.ws_owner_create_company(p_operator text, p_company text, p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF COALESCE(p_company ~ '^[a-z][a-z0-9-]{1,40}$', false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a company id is 2 to 41 characters: a lower-case letter, then letters, digits or hyphens' USING ERRCODE = 'WF153';
  END IF;
  INSERT INTO wf.ws_companies (project_id, name, created_by) VALUES (p_company, wf._ws_name(p_name), p_operator) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'that company already exists' USING ERRCODE = 'WF154'; END IF;
  INSERT INTO wf.ws_departments (company, slug, name, position)
  SELECT p_company, d.slug, d.name, d.position FROM (VALUES
    ('hr', 'HR', 1), ('finance', 'Finance', 2), ('sales', 'Sales', 3), ('customer_support', 'Customer support', 4), ('legal', 'Legal/Compliance', 5),
    ('it', 'IT', 6), ('procurement', 'Procurement', 7), ('marketing', 'Marketing', 8), ('invoices', 'Invoices', 9), ('reports', 'Reports', 10),
    ('front_desk', 'Front desk', 11), ('inventory', 'Inventory', 12), ('operations', 'Operations', 13)) AS d(slug, name, position);
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'company_created', NULL);
  PERFORM wf._ws_audit('workspace_company_created', p_company, jsonb_build_object('operator', p_operator));
END $$;

-- Only while the company has no active admin, so the operator cannot later let themselves in.
CREATE FUNCTION wf.ws_owner_invite_admin(p_operator text, p_company text, p_email text, p_name text, p_invite_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_companies; v_email text; v_name text; u wf.ws_users;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  c := wf._ws_company(p_company);
  v_email := wf._ws_email(p_email);
  v_name := wf._ws_name(p_name);
  IF c.disabled_at IS NOT NULL THEN RAISE EXCEPTION 'the company is disabled' USING ERRCODE = 'WF158'; END IF;
  IF wf._ws_admins(p_company) > 0 THEN RAISE EXCEPTION 'the company has an active admin, who invites everyone else' USING ERRCODE = 'WF158'; END IF;
  -- One pending operator invite at a time: an earlier one cannot be kept as a spare way in.
  FOR u IN SELECT * FROM wf.ws_users x WHERE x.company = p_company AND x.status = 'invited' AND x.email <> v_email LOOP
    UPDATE wf.ws_users SET status = 'disabled' WHERE id = u.id;
    PERFORM wf._ws_cut_off(u.id);
    PERFORM wf._ws_event(p_company, NULL, p_operator, 'invite_cancelled', u.id);
  END LOOP;
  SELECT * INTO u FROM wf.ws_users x WHERE x.company = p_company AND x.email = v_email;
  IF u.id IS NULL THEN
    INSERT INTO wf.ws_users (company, email, display_name, is_admin, status, invited_by_owner)
    VALUES (p_company, v_email, v_name, true, 'invited', true) RETURNING * INTO u;
  ELSIF u.password_hash IS NOT NULL THEN
    RAISE EXCEPTION 'that person already has a password here' USING ERRCODE = 'WF158';
  ELSE
    UPDATE wf.ws_users SET display_name = v_name, is_admin = true, status = 'invited', invited_by_owner = true WHERE id = u.id;
  END IF;
  PERFORM wf._ws_link(u.id, 'invite', p_invite_hash, NULL);
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'first_admin_invited', u.id);
  PERFORM wf._ws_audit('workspace_admin_invited', p_company, jsonb_build_object('operator', p_operator, 'user', u.id));
END $$;

-- The undo of the invite above. Only for an invite the operator made that was not accepted.
CREATE FUNCTION wf.ws_owner_cancel_invite(p_operator text, p_company text, p_email text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM wf._ws_company(p_company);
  SELECT * INTO u FROM wf.ws_users x WHERE x.company = p_company AND x.email = lower(btrim(p_email)) AND x.invited_by_owner AND x.status = 'invited';
  IF u.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  UPDATE wf.ws_users SET status = 'disabled' WHERE id = u.id;
  PERFORM wf._ws_cut_off(u.id);
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'invite_cancelled', u.id);
  PERFORM wf._ws_audit('workspace_admin_invite_cancelled', p_company, jsonb_build_object('operator', p_operator, 'user', u.id));
END $$;

-- Disabling ends every session and link of the company. Enabling brings back neither.
CREATE FUNCTION wf.ws_owner_disable_company(p_operator text, p_company text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_companies;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  c := wf._ws_company(p_company);
  IF c.disabled_at IS NOT NULL THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_companies SET disabled_at = clock_timestamp() WHERE project_id = p_company;
  PERFORM wf._ws_cut_off(u.id) FROM wf.ws_users u WHERE u.company = p_company;
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'company_disabled', NULL);
  PERFORM wf._ws_audit('workspace_company_disabled', p_company, jsonb_build_object('operator', p_operator));
END $$;

CREATE FUNCTION wf.ws_owner_enable_company(p_operator text, p_company text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_companies;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  c := wf._ws_company(p_company);
  IF c.disabled_at IS NULL THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  UPDATE wf.ws_companies SET disabled_at = NULL WHERE project_id = p_company;
  PERFORM wf._ws_event(p_company, NULL, p_operator, 'company_enabled', NULL);
  PERFORM wf._ws_audit('workspace_company_enabled', p_company, jsonb_build_object('operator', p_operator));
END $$;

-- For a locked-out admin: the only place the operator sees who a company's admins are.
CREATE FUNCTION wf.ws_owner_list_admins(p_company text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf.ws_companies c WHERE c.project_id = p_company) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email, 'name', u.display_name) ORDER BY u.email), '[]')
            FROM wf.ws_users u WHERE u.company = p_company AND u.is_admin AND u.status = 'active');
END $$;

-- A one-day, one-use reset link for an active admin. It is also a way in for the operator, so the
-- company always sees it: a line in Changes with the reason, and a notice to every active admin.
CREATE FUNCTION wf.ws_owner_reset_link(p_operator text, p_company text, p_user uuid, p_reason text, p_invite_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_companies; u wf.ws_users; v_reason text := btrim(COALESCE(p_reason, '')); v_change bigint; v_text text;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  c := wf._ws_company(p_company);
  IF c.disabled_at IS NOT NULL THEN RAISE EXCEPTION 'the company is disabled' USING ERRCODE = 'WF158'; END IF;
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p_user AND x.company = p_company AND x.is_admin AND x.status = 'active';
  IF u.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  IF length(v_reason) NOT BETWEEN 1 AND 500 OR v_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'a reason of 1 to 500 characters is required' USING ERRCODE = 'WF153';
  END IF;
  PERFORM wf._ws_link(u.id, 'reset', p_invite_hash, NULL);
  INSERT INTO wf.ws_changes (company, operator, action, target, after)
  VALUES (p_company, p_operator, 'owner_reset_link_made', u.id, jsonb_build_object('reason', v_reason)) RETURNING ws_changes.id INTO v_change;
  v_text := 'The app''s owner made a password reset link for the admin ' || wf._ws_label(u.id) || ' on ' || wf._ws_time(clock_timestamp())
            || '. Reason given: "' || v_reason || '".';
  PERFORM wf._ws_notify(a.id, 'owner_reset', v_text, true, p_invite_hash)
     FROM wf.ws_users a WHERE a.company = p_company AND a.is_admin AND a.status = 'active';
  -- The reason is free text and may name a person: it stays in the company's history, not in the audit log.
  PERFORM wf._ws_audit('workspace_owner_reset_link', p_company, jsonb_build_object('operator', p_operator, 'user', u.id, 'change', v_change));
END $$;

-- Counts, and only the admins the operator invited.
CREATE FUNCTION wf.ws_owner_companies() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.project_id, 'name', c.name, 'createdAt', c.created_at, 'disabled', c.disabled_at IS NOT NULL,
    'departments', (SELECT count(*) FROM wf.ws_departments d WHERE d.company = c.project_id),
    'active', (SELECT count(*) FROM wf.ws_users u WHERE u.company = c.project_id AND u.status = 'active'),
    'invited', (SELECT count(*) FROM wf.ws_users u WHERE u.company = c.project_id AND u.status = 'invited'),
    'switchedOff', (SELECT count(*) FROM wf.ws_users u WHERE u.company = c.project_id AND u.status = 'disabled'),
    'admins', wf._ws_admins(c.project_id),
    'invitedAdmins', (SELECT COALESCE(jsonb_agg(jsonb_build_object('email', u.email, 'name', u.display_name, 'status', u.status) ORDER BY u.created_at), '[]')
                        FROM wf.ws_users u WHERE u.company = c.project_id AND u.invited_by_owner)
    ) ORDER BY c.project_id), '[]')
    FROM wf.ws_companies c
$$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^_?ws_' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname LIKE 'ws\_owner\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname LIKE 'ws\_%' AND f.proname <> 'ws_changes_append_only' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
