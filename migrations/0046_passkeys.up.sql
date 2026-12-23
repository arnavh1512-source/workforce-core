-- 0046: passkeys (WebAuthn), backup codes, shared computers, sign-in rules and
-- the "confirm it is you" check before big actions (ADR-0054).
--   * The database cannot check a signature. The site does that with the public
--     key it gets from here; the database holds everything around it: one-time
--     challenges bound to a purpose and a browser or session, which passkeys are
--     live, the signature counter, who may add or remove, and the fresh check.
--     This is the same trust as for passwords: ws_session_create also believes
--     the site that it checked the password.
--   * Credential ids, public keys and challenge hashes are in tables no role can
--     read. Challenges and backup codes arrive as SHA-256 only.
--   * Seven existing member functions are renamed to _..._inner (their grant taken
--     away) and wrapped, so the fresh check and the sign-in rules hold in the
--     database for every caller. A later migration that replaces one of them
--     must replace the _inner function, not the wrapper.
--   * Gate fresh_check starts in OBSERVE: a missing confirmation on an existing
--     action is written to the audit log and the action happens. Adding and
--     removing a passkey, and making backup codes, are always enforced.
--   * Error codes:
--       WF240  the challenge is unknown, used, expired or was made for something else
--       WF241  that passkey or code is not accepted
--       WF242  that passkey is already registered, or there are too many
--       WF243  add a passkey before doing anything else
--       WF244  the sign-in rule cannot be tightened while an admin has no passkey
--       WF245  confirm it is you first
--       WF246  this account signs in with a passkey
--       WF247  not on a shared computer
--       WF248  the last way in cannot be removed
--       WF249  too many sign-ins are open at once
-- Rollback: the matching down file. It drops every passkey, code and rule.

ALTER TABLE wf.ws_sessions
  ADD COLUMN via        text NOT NULL DEFAULT 'password' CHECK (via IN ('password', 'passkey', 'code')),
  ADD COLUMN shared     boolean NOT NULL DEFAULT false,
  ADD COLUMN enrol_only boolean NOT NULL DEFAULT false;

-- The user handle a device stores: random, no name or email in it.
CREATE TABLE wf.ws_passkey_handles (
  user_id  uuid PRIMARY KEY REFERENCES wf.ws_users (id),
  handle   text NOT NULL UNIQUE CHECK (handle ~ '^[A-Za-z0-9_-]{43}$')
);
CREATE TABLE wf.ws_passkeys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL,
  company       text NOT NULL,
  credential_id text NOT NULL UNIQUE CHECK (credential_id ~ '^[A-Za-z0-9_-]+$' AND length(credential_id) BETWEEN 16 AND 1400), -- across all companies, removed ones too
  public_key    bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 30 AND 2000),
  counter       bigint NOT NULL CHECK (counter >= 0),
  transports    text[] NOT NULL DEFAULT '{}',
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at  timestamptz,
  removed_at    timestamptz,
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company)
);
CREATE INDEX ws_passkeys_user ON wf.ws_passkeys (user_id);
CREATE TABLE wf.ws_backup_codes (
  user_id    uuid NOT NULL REFERENCES wf.ws_users (id),
  code_hash  text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  made_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  used_at    timestamptz,
  ended_at   timestamptz,
  PRIMARY KEY (user_id, code_hash)
);
CREATE TABLE wf.ws_signin_rules (
  company     text PRIMARY KEY REFERENCES wf.ws_companies (project_id),
  rule        text NOT NULL CHECK (rule IN ('either', 'admin_passkey', 'passkey_only')),
  changed_by  uuid NOT NULL REFERENCES wf.ws_users (id),
  changed_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- The owner of the app. The username is the one in the operator file.
CREATE TABLE wf.ws_owner_handles (
  operator  text PRIMARY KEY CHECK (length(operator) BETWEEN 1 AND 200),
  handle    text NOT NULL UNIQUE CHECK (handle ~ '^[A-Za-z0-9_-]{43}$')
);
CREATE TABLE wf.ws_owner_passkeys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator      text NOT NULL,
  credential_id text NOT NULL UNIQUE CHECK (credential_id ~ '^[A-Za-z0-9_-]+$' AND length(credential_id) BETWEEN 16 AND 1400),
  public_key    bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 30 AND 2000),
  counter       bigint NOT NULL CHECK (counter >= 0),
  transports    text[] NOT NULL DEFAULT '{}',
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  -- SHA-256 of the operator file's password hash when this was added: after
  -- `pnpm console:passwd` on the server no passkey carries the new one, and the password works again.
  password_mark text NOT NULL CHECK (password_mark ~ '^[0-9a-f]{64}$'),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at  timestamptz,
  removed_at    timestamptz
);
CREATE TABLE wf.ws_owner_codes (
  operator   text NOT NULL,
  code_hash  text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  made_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  used_at    timestamptz,
  ended_at   timestamptz,
  PRIMARY KEY (operator, code_hash)
);

-- One-time challenges of both sites. `binding`: the hash of the browser's cookie
-- (sign-in) or of the session (everything else). The owner's name is never the binding.
CREATE TABLE wf.ws_challenges (
  challenge_hash text PRIMARY KEY CHECK (challenge_hash ~ '^[0-9a-f]{64}$'),
  site           text NOT NULL CHECK (site IN ('company', 'owner')),
  purpose        text NOT NULL CHECK (purpose IN ('login', 'register', 'fresh')),
  binding        text NOT NULL CHECK (binding ~ '^[0-9a-f]{64}$'),
  action         text NOT NULL DEFAULT '' CHECK (action ~ '^[a-z_]{0,30}$'),
  target         text NOT NULL DEFAULT '' CHECK (length(target) <= 100),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at     timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes',
  used_at        timestamptz, -- an answer arrived
  spent_at       timestamptz  -- the answer did something (once)
);
-- A confirmation a person just gave, for one action on one thing. '*': any thing (a backup-code sign-in).
CREATE TABLE wf.ws_fresh (
  id       bigserial PRIMARY KEY,
  site     text NOT NULL CHECK (site IN ('company', 'owner')),
  binding  text NOT NULL CHECK (binding ~ '^[0-9a-f]{64}$'),
  action   text NOT NULL CHECK (action ~ '^[a-z_]{1,30}$'),
  target   text NOT NULL DEFAULT '' CHECK (length(target) <= 100),
  made_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  used_at  timestamptz
);
CREATE INDEX ws_fresh_binding ON wf.ws_fresh (binding, action);

INSERT INTO wf.gates (id, method, mode, created_by) VALUES ('fresh_check', 'none', 'observe', 'migration 0046');

-- ---- sessions: a shared computer, and a session that may only add a passkey ----
-- As _ws_me of 0036, with 15 quiet minutes on a shared computer.
CREATE FUNCTION wf._ws_me_any(p_token_hash text) RETURNS wf.ws_users
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users;
BEGIN
  UPDATE wf.ws_sessions s SET last_seen = clock_timestamp()
    FROM wf.ws_users u, wf.ws_companies c
   WHERE s.token_hash = p_token_hash AND u.id = s.user_id AND c.project_id = u.company
     AND s.revoked_at IS NULL AND u.status = 'active' AND c.disabled_at IS NULL
     AND s.last_seen > clock_timestamp() - CASE WHEN s.shared THEN interval '15 minutes' ELSE interval '30 minutes' END
     AND s.created_at > clock_timestamp() - interval '8 hours'
  RETURNING u.* INTO me;
  IF me.id IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'WF150'; END IF;
  RETURN me;
END $$;

CREATE OR REPLACE FUNCTION wf._ws_me(p_token_hash text) RETURNS wf.ws_users
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me_any(p_token_hash);
BEGIN
  IF (SELECT s.enrol_only FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash) THEN
    RAISE EXCEPTION 'add a passkey first' USING ERRCODE = 'WF243';
  END IF;
  RETURN me;
END $$;

CREATE FUNCTION wf._ws_lock_any(p_token_hash text) RETURNS wf.ws_users
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM 1 FROM wf.ws_companies c
    WHERE c.project_id = (SELECT u.company FROM wf.ws_sessions s JOIN wf.ws_users u ON u.id = s.user_id WHERE s.token_hash = p_token_hash)
    FOR NO KEY UPDATE;
  RETURN wf._ws_me_any(p_token_hash);
END $$;

-- ---- small helpers ----
CREATE FUNCTION wf._ws_keys(p_user uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT count(*)::integer FROM wf.ws_passkeys WHERE user_id = p_user AND removed_at IS NULL
$$;

CREATE FUNCTION wf._ws_rule(p_company text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT r.rule FROM wf.ws_signin_rules r WHERE r.company = p_company), 'either')
$$;

CREATE FUNCTION wf._ws_needs_passkey(u wf.ws_users) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT wf._ws_rule((u).company) = 'passkey_only' OR (wf._ws_rule((u).company) = 'admin_passkey' AND (u).is_admin)
$$;

CREATE FUNCTION wf._ws_device_name(p_name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE n text := btrim(regexp_replace(COALESCE(p_name, ''), '[\u200B-\u200F\u202A-\u202E\u2066-\u2069]', '', 'g'));
BEGIN
  IF length(n) NOT BETWEEN 1 AND 60 OR n ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'a device name is 1 to 60 characters' USING ERRCODE = 'WF153';
  END IF;
  RETURN n;
END $$;

CREATE FUNCTION wf._ws_challenge_new(p_site text, p_purpose text, p_hash text, p_binding text, p_action text, p_target text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_token(p_hash);
  PERFORM wf._ws_token(p_binding);
  DELETE FROM wf.ws_challenges c WHERE c.expires_at < clock_timestamp() - interval '1 hour';
  DELETE FROM wf.ws_fresh f WHERE f.made_at < clock_timestamp() - interval '1 hour';
  IF p_purpose = 'login' AND (SELECT count(*) FROM wf.ws_challenges c WHERE c.purpose = 'login' AND c.site = p_site AND c.used_at IS NULL AND c.expires_at > clock_timestamp()) >= 5000 THEN
    RAISE EXCEPTION 'too many sign-ins are open' USING ERRCODE = 'WF249';
  END IF;
  INSERT INTO wf.ws_challenges (challenge_hash, site, purpose, binding, action, target)
  VALUES (p_hash, p_site, p_purpose, p_binding, COALESCE(p_action, ''), COALESCE(p_target, ''));
END $$;

-- The first answer to a challenge takes it, whether or not the signature then checks out.
CREATE FUNCTION wf._ws_challenge_take(p_site text, p_purpose text, p_hash text, p_binding text) RETURNS wf.ws_challenges
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_challenges;
BEGIN
  UPDATE wf.ws_challenges x SET used_at = clock_timestamp()
   WHERE x.challenge_hash = p_hash AND x.site = p_site AND x.purpose = p_purpose AND x.binding = p_binding
     AND x.used_at IS NULL AND x.expires_at > clock_timestamp()
  RETURNING x.* INTO c;
  IF c.challenge_hash IS NULL THEN RAISE EXCEPTION 'that request is no longer valid' USING ERRCODE = 'WF240'; END IF;
  RETURN c;
END $$;

-- A taken challenge does its one thing.
CREATE FUNCTION wf._ws_challenge_spend(p_site text, p_purpose text, p_hash text, p_binding text) RETURNS wf.ws_challenges
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_challenges;
BEGIN
  UPDATE wf.ws_challenges x SET spent_at = clock_timestamp()
   WHERE x.challenge_hash = p_hash AND x.site = p_site AND x.purpose = p_purpose AND x.binding = p_binding
     AND x.used_at IS NOT NULL AND x.spent_at IS NULL AND x.expires_at > clock_timestamp()
  RETURNING x.* INTO c;
  IF c.challenge_hash IS NULL THEN RAISE EXCEPTION 'that request is no longer valid' USING ERRCODE = 'WF240'; END IF;
  RETURN c;
END $$;

-- ---- the fresh check ----
CREATE FUNCTION wf._ws_fresh_has(p_site text, p_binding text, p_action text, p_target text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ws_fresh f WHERE f.site = p_site AND f.binding = p_binding AND f.action = p_action
                   AND f.target IN (p_target, '*') AND f.used_at IS NULL AND f.made_at > clock_timestamp() - interval '5 minutes')
$$;

CREATE FUNCTION wf._ws_fresh_use(p_site text, p_binding text, p_action text, p_target text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  UPDATE wf.ws_fresh SET used_at = clock_timestamp() WHERE id = (
    SELECT f.id FROM wf.ws_fresh f WHERE f.site = p_site AND f.binding = p_binding AND f.action = p_action AND f.target IN (p_target, '*')
       AND f.used_at IS NULL AND f.made_at > clock_timestamp() - interval '5 minutes' ORDER BY f.id LIMIT 1 FOR UPDATE);
  RETURN FOUND;
END $$;

CREATE FUNCTION wf._ws_fresh_strict(p_binding text, p_action text, p_target text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NOT wf._ws_fresh_use('company', p_binding, p_action, p_target) THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = p_action || ' ' || p_target;
  END IF;
END $$;

-- For actions that existed before: observed first, as other gates are.
CREATE FUNCTION wf._ws_fresh_gate(me wf.ws_users, p_binding text, p_action text, p_target text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF wf._ws_fresh_use('company', p_binding, p_action, p_target) THEN RETURN; END IF;
  IF COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'fresh_check'), 'enforce') = 'enforce' THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = p_action || ' ' || p_target;
  END IF;
  PERFORM wf._ws_audit('fresh_check_missing', me.company, jsonb_build_object('action', p_action, 'by', me.id));
END $$;

-- The first passkey straight after signing in needs no second proof: the sign-in was one.
CREATE FUNCTION wf._ws_first_key(me wf.ws_users, p_token_hash text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT wf._ws_keys((me).id) = 0 AND EXISTS (SELECT 1 FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash
           AND (s.enrol_only OR s.created_at > clock_timestamp() - interval '5 minutes'))
$$;

-- ---- before there is a session ----
CREATE FUNCTION wf.ws_passkey_login_start(p_challenge_hash text, p_binding text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_challenge_new('company', 'login', p_challenge_hash, p_binding, '', '');
END $$;

-- Takes the challenge. NULL for an unknown or removed passkey and a disabled person or company alike.
CREATE FUNCTION wf.ws_passkey_lookup(p_challenge_hash text, p_binding text, p_credential_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_challenge_take('company', 'login', p_challenge_hash, p_binding);
  RETURN (SELECT jsonb_build_object('publicKey', translate(encode(k.public_key, 'base64'), E'\n', ''), 'handle', h.handle)
            FROM wf.ws_passkeys k JOIN wf.ws_users u ON u.id = k.user_id JOIN wf.ws_companies c ON c.project_id = u.company
            JOIN wf.ws_passkey_handles h ON h.user_id = u.id
           WHERE k.credential_id = p_credential_id AND k.removed_at IS NULL AND u.status = 'active' AND c.disabled_at IS NULL);
END $$;

-- A counter that does not move forward means a second copy of the key may exist.
-- 0 and 0 is a device that keeps no counter.
CREATE FUNCTION wf._ws_counter_ok(p_stored bigint, p_new bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT p_new IS NOT NULL AND p_new >= 0 AND (p_new > p_stored OR (p_new = 0 AND p_stored = 0))
$$;

CREATE FUNCTION wf._ws_clone_warning(k wf.ws_passkeys) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_notify((k).user_id, 'passkey_clone', 'A sign-in with your passkey "' || (k).name || '" was refused on ' || wf._ws_time(clock_timestamp())
    || ': it looked like a copy of the key. If it was not you, remove that device under My devices and tell a company admin.', true);
  PERFORM wf._ws_event((k).company, (k).user_id, NULL, 'passkey_clone_warning', (k).user_id);
  PERFORM wf._ws_audit('workspace_passkey_counter_back', (k).company, jsonb_build_object('user', (k).user_id));
END $$;

-- Call only after the signature was checked against ws_passkey_lookup's key. 'clone': refused, and the person is told.
CREATE FUNCTION wf.ws_passkey_session_create(p_challenge_hash text, p_binding text, p_credential_id text, p_counter bigint, p_token_hash text, p_csrf text, p_shared boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE k wf.ws_passkeys; u wf.ws_users;
BEGIN
  PERFORM wf._ws_token(p_token_hash);
  PERFORM wf._ws_challenge_spend('company', 'login', p_challenge_hash, p_binding);
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = (SELECT x.company FROM wf.ws_passkeys x WHERE x.credential_id = p_credential_id) FOR NO KEY UPDATE;
  SELECT * INTO k FROM wf.ws_passkeys x WHERE x.credential_id = p_credential_id AND x.removed_at IS NULL FOR UPDATE;
  SELECT x.* INTO u FROM wf.ws_users x JOIN wf.ws_companies c ON c.project_id = x.company
   WHERE x.id = k.user_id AND x.status = 'active' AND c.disabled_at IS NULL;
  IF u.id IS NULL THEN RAISE EXCEPTION 'not accepted' USING ERRCODE = 'WF241'; END IF;
  IF NOT wf._ws_counter_ok(k.counter, p_counter) THEN
    PERFORM wf._ws_clone_warning(k);
    RETURN 'clone';
  END IF;
  UPDATE wf.ws_passkeys SET counter = p_counter, last_used_at = clock_timestamp() WHERE id = k.id;
  INSERT INTO wf.ws_sessions (token_hash, user_id, csrf, via, shared) VALUES (p_token_hash, u.id, p_csrf, 'passkey', COALESCE(p_shared, false));
  PERFORM wf._ws_event(u.company, u.id, NULL, 'signed_in_passkey', u.id);
  PERFORM wf._ws_audit('workspace_login', u.company, jsonb_build_object('user', u.id, 'with', 'passkey'));
  RETURN 'ok';
END $$;

-- A backup code, used once. One answer for every kind of wrong.
CREATE FUNCTION wf.ws_code_login(p_company text, p_email text, p_code_hash text, p_token_hash text, p_csrf text, p_shared boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  PERFORM wf._ws_token(p_token_hash);
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id = p_company FOR NO KEY UPDATE;
  SELECT x.* INTO u FROM wf.ws_users x JOIN wf.ws_companies c ON c.project_id = x.company
   WHERE x.company = p_company AND x.email = lower(btrim(p_email)) AND x.status = 'active' AND c.disabled_at IS NULL;
  UPDATE wf.ws_backup_codes b SET used_at = clock_timestamp() WHERE b.user_id = u.id AND b.code_hash = p_code_hash AND b.used_at IS NULL AND b.ended_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO wf.ws_sessions (token_hash, user_id, csrf, via, shared) VALUES (p_token_hash, u.id, p_csrf, 'code', COALESCE(p_shared, false));
  -- The code is the proof for replacing a lost device, within 5 minutes.
  INSERT INTO wf.ws_fresh (site, binding, action, target) VALUES ('company', p_token_hash, 'device_add', '*'), ('company', p_token_hash, 'device_remove', '*');
  PERFORM wf._ws_notify(u.id, 'code_used', 'One of your backup codes was used to sign in on ' || wf._ws_time(clock_timestamp())
    || '. Add a new device under My devices. If it was not you, tell a company admin now.', true);
  PERFORM wf._ws_event(u.company, u.id, NULL, 'signed_in_code', u.id);
  PERFORM wf._ws_audit('workspace_login', u.company, jsonb_build_object('user', u.id, 'with', 'backup_code'));
  RETURN true;
END $$;

-- The devices a reset link's holder may remove while choosing a new password. Nothing for an invite.
CREATE FUNCTION wf.ws_invite_passkeys(p_invite_hash text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_invites := wf._ws_live_invite(p_invite_hash); u wf.ws_users;
BEGIN
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = i.user_id;
  RETURN jsonb_build_object('required', wf._ws_needs_passkey(u), 'devices',
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'added', wf._ws_time(k.created_at), 'lastUsed', wf._ws_time(k.last_used_at)) ORDER BY k.created_at), '[]')
       FROM wf.ws_passkeys k WHERE k.user_id = i.user_id AND k.removed_at IS NULL AND i.purpose = 'reset'));
END $$;

CREATE FUNCTION wf.ws_invite_accept_removing(p_invite_hash text, p_password_hash text, p_remove uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE i wf.ws_invites; u wf.ws_users; k wf.ws_passkeys;
BEGIN
  PERFORM 1 FROM wf.ws_companies c WHERE c.project_id =
    (SELECT x.company FROM wf.ws_invites y JOIN wf.ws_users x ON x.id = y.user_id WHERE y.token_hash = p_invite_hash) FOR NO KEY UPDATE;
  i := wf._ws_live_invite(p_invite_hash);
  IF i.purpose = 'reset' THEN
    SELECT * INTO u FROM wf.ws_users x WHERE x.id = i.user_id;
    FOR k IN UPDATE wf.ws_passkeys x SET removed_at = clock_timestamp()
              WHERE x.user_id = i.user_id AND x.removed_at IS NULL AND x.id = ANY (COALESCE(p_remove, '{}')) RETURNING x.* LOOP
      PERFORM wf._ws_notify(u.id, 'passkey_removed', 'The device "' || k.name || '" was removed with a password reset link on ' || wf._ws_time(clock_timestamp()) || '.', true);
      PERFORM wf._ws_event(u.company, u.id, NULL, 'passkey_removed', u.id);
    END LOOP;
  END IF;
  PERFORM wf.ws_invite_accept(p_invite_hash, p_password_hash);
END $$;

-- A used reset link ends the backup codes too: whoever lost everything may have lost those.
CREATE FUNCTION wf._ws_reset_ends_codes() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF NEW.purpose = 'reset' AND OLD.used_at IS NULL AND NEW.used_at IS NOT NULL THEN
    UPDATE wf.ws_backup_codes SET ended_at = clock_timestamp() WHERE user_id = NEW.user_id AND used_at IS NULL AND ended_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ws_reset_ends_codes AFTER UPDATE ON wf.ws_invites FOR EACH ROW EXECUTE FUNCTION wf._ws_reset_ends_codes();

-- ---- signed in ----
-- "This is a shared computer": can be switched on for a session, never off.
CREATE FUNCTION wf.ws_session_share(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_me_any(p_token_hash);
  UPDATE wf.ws_sessions SET shared = true WHERE token_hash = p_token_hash;
END $$;

-- What "My devices" and the add-a-passkey pages need. `exclude` and `handle` go into the
-- browser's request and are never shown. Also works for a session that may only add a passkey.
CREATE FUNCTION wf.ws_passkey_mine(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me_any(p_token_hash); s wf.ws_sessions; v_handle text;
BEGIN
  SELECT * INTO s FROM wf.ws_sessions x WHERE x.token_hash = p_token_hash;
  INSERT INTO wf.ws_passkey_handles (user_id, handle)
  VALUES (me.id, rtrim(translate(encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'), '+/', '-_'), '='))
  ON CONFLICT (user_id) DO NOTHING;
  SELECT h.handle INTO v_handle FROM wf.ws_passkey_handles h WHERE h.user_id = me.id;
  RETURN jsonb_build_object('email', me.email, 'name', me.display_name, 'handle', v_handle, 'csrf', s.csrf,
    'shared', s.shared, 'enrolOnly', s.enrol_only, 'via', s.via, 'required', wf._ws_needs_passkey(me),
    'codesLeft', (SELECT count(*) FROM wf.ws_backup_codes b WHERE b.user_id = me.id AND b.used_at IS NULL AND b.ended_at IS NULL),
    'exclude', (SELECT COALESCE(jsonb_agg(k.credential_id), '[]') FROM wf.ws_passkeys k WHERE k.user_id = me.id AND k.removed_at IS NULL),
    'devices', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'added', wf._ws_time(k.created_at), 'lastUsed', wf._ws_time(k.last_used_at)) ORDER BY k.created_at), '[]')
                  FROM wf.ws_passkeys k WHERE k.user_id = me.id AND k.removed_at IS NULL));
END $$;

-- May I add a passkey now? Refuses with the reason; takes nothing.
CREATE FUNCTION wf.ws_passkey_may_add(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me_any(p_token_hash);
BEGIN
  IF (SELECT s.shared FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash) THEN
    RAISE EXCEPTION 'not on a shared computer' USING ERRCODE = 'WF247';
  END IF;
  IF NOT wf._ws_first_key(me, p_token_hash) AND NOT wf._ws_fresh_has('company', p_token_hash, 'device_add', '') THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = 'device_add ';
  END IF;
END $$;

-- A challenge for this session: to add a passkey ('register') or to confirm one action ('fresh').
CREATE FUNCTION wf.ws_passkey_challenge(p_token_hash text, p_purpose text, p_challenge_hash text, p_action text, p_target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_me_any(p_token_hash);
  IF p_purpose = 'register' THEN
    PERFORM wf.ws_passkey_may_add(p_token_hash);
  ELSIF p_purpose <> 'fresh' OR COALESCE(p_action, '') = '' THEN
    RAISE EXCEPTION 'say what is being confirmed' USING ERRCODE = 'WF153';
  END IF;
  PERFORM wf._ws_challenge_new('company', p_purpose, p_challenge_hash, p_token_hash, p_action, p_target);
END $$;

CREATE FUNCTION wf.ws_passkey_take_register(p_token_hash text, p_challenge_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_me_any(p_token_hash);
  PERFORM wf._ws_challenge_take('company', 'register', p_challenge_hash, p_token_hash);
END $$;

-- Call only after the registration was checked. Ends a session's "add a passkey first".
CREATE FUNCTION wf.ws_passkey_add(p_token_hash text, p_challenge_hash text, p_credential_id text, p_public_key bytea, p_counter bigint, p_transports text[], p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock_any(p_token_hash); v_name text; v_id uuid;
BEGIN
  IF (SELECT s.shared FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash) THEN
    RAISE EXCEPTION 'not on a shared computer' USING ERRCODE = 'WF247';
  END IF;
  PERFORM wf._ws_challenge_spend('company', 'register', p_challenge_hash, p_token_hash);
  IF NOT wf._ws_first_key(me, p_token_hash) THEN PERFORM wf._ws_fresh_strict(p_token_hash, 'device_add', ''); END IF;
  v_name := wf._ws_device_name(p_name);
  IF wf._ws_keys(me.id) >= 10 THEN RAISE EXCEPTION 'too many devices' USING ERRCODE = 'WF242'; END IF;
  INSERT INTO wf.ws_passkeys (user_id, company, credential_id, public_key, counter, transports, name)
  VALUES (me.id, me.company, p_credential_id, p_public_key, p_counter, COALESCE(p_transports, '{}'), v_name)
  ON CONFLICT (credential_id) DO NOTHING RETURNING ws_passkeys.id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'already registered' USING ERRCODE = 'WF242'; END IF;
  UPDATE wf.ws_sessions SET enrol_only = false WHERE token_hash = p_token_hash;
  PERFORM wf._ws_notify(me.id, 'passkey_added', 'The device "' || v_name || '" was added to your account on ' || wf._ws_time(clock_timestamp())
    || '. If it was not you, remove it under My devices and tell a company admin.', true);
  PERFORM wf._ws_event(me.company, me.id, NULL, 'passkey_added', me.id);
  PERFORM wf._ws_audit('workspace_passkey_added', me.company, jsonb_build_object('user', me.id));
  RETURN v_id;
END $$;

CREATE FUNCTION wf.ws_passkey_remove(p_token_hash text, p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); k wf.ws_passkeys;
BEGIN
  SELECT * INTO k FROM wf.ws_passkeys x WHERE x.id = p_id AND x.user_id = me.id AND x.removed_at IS NULL;
  IF k.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  -- The password is a way in unless the company's rule says passkey.
  IF wf._ws_needs_passkey(me) AND wf._ws_keys(me.id) <= 1 THEN
    RAISE EXCEPTION 'the last way in cannot be removed' USING ERRCODE = 'WF248';
  END IF;
  PERFORM wf._ws_fresh_strict(p_token_hash, 'device_remove', p_id::text);
  UPDATE wf.ws_passkeys SET removed_at = clock_timestamp() WHERE id = k.id;
  -- The device may be in someone else's hands and still signed in: everywhere but here is signed out.
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE user_id = me.id AND token_hash <> p_token_hash AND revoked_at IS NULL;
  PERFORM wf._ws_notify(me.id, 'passkey_removed', 'The device "' || k.name || '" was removed from your account on ' || wf._ws_time(clock_timestamp()) || '.', true);
  PERFORM wf._ws_event(me.company, me.id, NULL, 'passkey_removed', me.id);
  PERFORM wf._ws_audit('workspace_passkey_removed', me.company, jsonb_build_object('user', me.id));
END $$;

-- Ten codes, hashed. Making new ones ends the old ones.
CREATE FUNCTION wf.ws_codes_make(p_token_hash text, p_hashes text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  IF (SELECT count(DISTINCT h) FROM unnest(p_hashes) h WHERE h ~ '^[0-9a-f]{64}$') IS DISTINCT FROM 10 OR cardinality(p_hashes) <> 10 THEN
    RAISE EXCEPTION 'ten code hashes are expected' USING ERRCODE = 'WF153';
  END IF;
  PERFORM wf._ws_fresh_strict(p_token_hash, 'codes', '');
  UPDATE wf.ws_backup_codes SET ended_at = clock_timestamp() WHERE user_id = me.id AND used_at IS NULL AND ended_at IS NULL;
  INSERT INTO wf.ws_backup_codes (user_id, code_hash) SELECT me.id, h FROM unnest(p_hashes) h;
  PERFORM wf._ws_notify(me.id, 'codes_made', 'New backup codes were made for your account on ' || wf._ws_time(clock_timestamp()) || '. Earlier ones no longer work.', true);
  PERFORM wf._ws_event(me.company, me.id, NULL, 'backup_codes_made', me.id);
  PERFORM wf._ws_audit('workspace_codes_made', me.company, jsonb_build_object('user', me.id));
END $$;

-- ---- confirming it is me ----
-- With a passkey, step 1: takes the challenge and gives my key to check the answer against.
CREATE FUNCTION wf.ws_passkey_confirm_key(p_token_hash text, p_challenge_hash text, p_credential_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); c wf.ws_challenges;
BEGIN
  c := wf._ws_challenge_take('company', 'fresh', p_challenge_hash, p_token_hash);
  RETURN (SELECT jsonb_build_object('publicKey', translate(encode(k.public_key, 'base64'), E'\n', ''), 'handle', h.handle)
            FROM wf.ws_passkeys k JOIN wf.ws_passkey_handles h ON h.user_id = k.user_id
           WHERE k.credential_id = p_credential_id AND k.user_id = me.id AND k.removed_at IS NULL);
END $$;

-- Step 2, after the signature was checked. The action and thing are the ones the
-- challenge was made for; the caller says which it is about to do, and they must match.
CREATE FUNCTION wf.ws_passkey_confirmed(p_token_hash text, p_challenge_hash text, p_credential_id text, p_counter bigint, p_action text, p_target text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_challenges; k wf.ws_passkeys;
BEGIN
  c := wf._ws_challenge_spend('company', 'fresh', p_challenge_hash, p_token_hash);
  IF c.action IS DISTINCT FROM p_action OR c.target IS DISTINCT FROM p_target THEN
    RAISE EXCEPTION 'that confirmation was for something else' USING ERRCODE = 'WF240';
  END IF;
  SELECT * INTO k FROM wf.ws_passkeys x WHERE x.credential_id = p_credential_id AND x.user_id = me.id AND x.removed_at IS NULL FOR UPDATE;
  IF k.id IS NULL THEN RAISE EXCEPTION 'not accepted' USING ERRCODE = 'WF241'; END IF;
  IF NOT wf._ws_counter_ok(k.counter, p_counter) THEN
    PERFORM wf._ws_clone_warning(k);
    RETURN 'clone';
  END IF;
  UPDATE wf.ws_passkeys SET counter = p_counter, last_used_at = clock_timestamp() WHERE id = k.id;
  INSERT INTO wf.ws_fresh (site, binding, action, target) VALUES ('company', p_token_hash, c.action, c.target);
  RETURN 'ok';
END $$;

-- With the password: only for someone who has no passkey (p_passkeys_off: this site cannot use them).
CREATE FUNCTION wf.ws_password_confirmed(p_token_hash text, p_password_hash text, p_action text, p_target text, p_passkeys_off boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  IF me.password_hash IS DISTINCT FROM p_password_hash THEN RAISE EXCEPTION 'not accepted' USING ERRCODE = 'WF241'; END IF;
  IF p_passkeys_off IS NOT TRUE AND wf._ws_keys(me.id) > 0 THEN RAISE EXCEPTION 'confirm with your passkey' USING ERRCODE = 'WF246'; END IF;
  INSERT INTO wf.ws_fresh (site, binding, action, target) VALUES ('company', p_token_hash, p_action, COALESCE(p_target, ''));
END $$;

-- A session that may only add a passkey can still be left.
CREATE FUNCTION wf.ws_passkey_leave(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock_any(p_token_hash);
BEGIN
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE token_hash = p_token_hash;
  PERFORM wf._ws_event(me.company, me.id, NULL, 'signed_out', me.id);
END $$;

-- A site whose address no longer allows passkeys (it changed) cannot ask for one: someone who
-- has none would be left with a session that can do nothing.
CREATE FUNCTION wf.ws_passkeys_off(p_token_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock_any(p_token_hash);
BEGIN
  UPDATE wf.ws_sessions SET enrol_only = false WHERE token_hash = p_token_hash AND enrol_only AND wf._ws_keys(me.id) = 0;
  IF FOUND THEN PERFORM wf._ws_audit('workspace_passkey_rule_skipped', me.company, jsonb_build_object('user', me.id)); END IF;
END $$;

-- ---- company admins ----
-- How many devices each person has; never their names.
CREATE FUNCTION wf.ws_passkey_counts(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN (SELECT COALESCE(jsonb_object_agg(u.id, wf._ws_keys(u.id)), '{}') FROM wf.ws_users u WHERE u.company = me.company);
END $$;

CREATE FUNCTION wf.ws_signin_rules_get(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN jsonb_build_object('rule', wf._ws_rule(me.company), 'adminsWithout',
    (SELECT COALESCE(jsonb_agg(u.email ORDER BY u.email), '[]') FROM wf.ws_users u
      WHERE u.company = me.company AND u.is_admin AND u.status = 'active' AND wf._ws_keys(u.id) = 0));
END $$;

CREATE FUNCTION wf.ws_signin_rules_set(p_token_hash text, p_rule text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_old text; v_rank text[] := ARRAY['either', 'admin_passkey', 'passkey_only'];
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_rule IS NULL OR NOT p_rule = ANY (v_rank) THEN RAISE EXCEPTION 'unknown rule' USING ERRCODE = 'WF153'; END IF;
  v_old := wf._ws_rule(me.company);
  IF p_rule = v_old THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  IF array_position(v_rank, p_rule) > array_position(v_rank, v_old)
     AND EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = me.company AND u.is_admin AND u.status = 'active' AND wf._ws_keys(u.id) = 0) THEN
    RAISE EXCEPTION 'an admin has no passkey yet' USING ERRCODE = 'WF244';
  END IF;
  PERFORM wf._ws_fresh_gate(me, p_token_hash, 'signin_rules', p_rule);
  INSERT INTO wf.ws_signin_rules (company, rule, changed_by) VALUES (me.company, p_rule, me.id)
  ON CONFLICT (company) DO UPDATE SET rule = EXCLUDED.rule, changed_by = EXCLUDED.changed_by, changed_at = clock_timestamp();
  -- Password and code sessions of people who now need a passkey end; this one stays.
  UPDATE wf.ws_sessions s SET revoked_at = clock_timestamp() FROM wf.ws_users u
   WHERE u.id = s.user_id AND u.company = me.company AND s.via <> 'passkey' AND s.token_hash <> p_token_hash AND s.revoked_at IS NULL
     AND wf._ws_needs_passkey(u);
  INSERT INTO wf.ws_changes (company, who, action, before, after)
  VALUES (me.company, me.id, 'signin_rules', jsonb_build_object('rule', v_old), jsonb_build_object('rule', p_rule));
  PERFORM wf._ws_audit('workspace_signin_rules', me.company, jsonb_build_object('by', me.id, 'rule', p_rule));
END $$;

-- ---- existing functions, now behind the sign-in rule and the fresh check ----
ALTER FUNCTION wf.ws_session_create(uuid, text, text, text) RENAME TO _ws_session_create_inner;
ALTER FUNCTION wf.ws_disable_user(text, uuid) RENAME TO _ws_disable_user_inner;
ALTER FUNCTION wf.ws_set_admin(text, uuid, boolean) RENAME TO _ws_set_admin_inner;
ALTER FUNCTION wf.ws_invite_user(text, text, text, text[], boolean, text) RENAME TO _ws_invite_user_inner;
ALTER FUNCTION wf.ws_undo(text, bigint) RENAME TO _ws_undo_inner;
ALTER FUNCTION wf.ws_stop(text, text) RENAME TO _ws_stop_inner;
ALTER FUNCTION wf.ws_maker_quote_decide(text, uuid, boolean) RENAME TO _ws_maker_quote_decide_inner;

-- A password alone is not enough for someone the rule covers. Someone covered who has
-- no passkey yet (newly invited, or reset) gets a session that can only add one.
CREATE FUNCTION wf.ws_session_create(p_user uuid, p_password_hash text, p_token_hash text, p_csrf text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE u wf.ws_users;
BEGIN
  PERFORM wf._ws_session_create_inner(p_user, p_password_hash, p_token_hash, p_csrf);
  SELECT * INTO u FROM wf.ws_users x WHERE x.id = p_user;
  IF NOT wf._ws_needs_passkey(u) THEN RETURN; END IF;
  IF wf._ws_keys(u.id) > 0 THEN RAISE EXCEPTION 'this account signs in with a passkey' USING ERRCODE = 'WF246'; END IF;
  UPDATE wf.ws_sessions SET enrol_only = true WHERE token_hash = p_token_hash;
END $$;

CREATE FUNCTION wf.ws_disable_user(p_token_hash text, p_user uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_user(me, p_user);
  PERFORM wf._ws_fresh_gate(me, p_token_hash, 'user_disable', p_user::text);
  RETURN wf._ws_disable_user_inner(p_token_hash, p_user);
END $$;

CREATE FUNCTION wf.ws_set_admin(p_token_hash text, p_user uuid, p_admin boolean) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_user(me, p_user);
  IF p_admin THEN PERFORM wf._ws_fresh_gate(me, p_token_hash, 'make_admin', p_user::text); END IF;
  RETURN wf._ws_set_admin_inner(p_token_hash, p_user, p_admin);
END $$;

CREATE FUNCTION wf.ws_invite_user(p_token_hash text, p_email text, p_name text, p_departments text[], p_admin boolean, p_invite_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_admin THEN PERFORM wf._ws_fresh_gate(me, p_token_hash, 'make_admin', lower(btrim(COALESCE(p_email, '')))); END IF;
  RETURN wf._ws_invite_user_inner(p_token_hash, p_email, p_name, p_departments, p_admin, p_invite_hash);
END $$;

-- An undo that disables someone or makes someone an admin is that action too.
CREATE FUNCTION wf.ws_undo(p_token_hash text, p_change bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); c wf.ws_changes;
BEGIN
  PERFORM wf._ws_admin(me);
  SELECT * INTO c FROM wf.ws_changes x WHERE x.id = p_change AND x.company = me.company AND x.undoable AND x.undone_by IS NULL;
  IF c.before->>'status' = 'disabled' AND c.after->>'status' <> 'disabled' THEN
    PERFORM wf._ws_fresh_gate(me, p_token_hash, 'user_disable', c.target::text);
  END IF;
  IF c.before->>'isAdmin' = 'true' AND c.after->>'isAdmin' = 'false' THEN
    PERFORM wf._ws_fresh_gate(me, p_token_hash, 'make_admin', c.target::text);
  END IF;
  RETURN wf._ws_undo_inner(p_token_hash, p_change);
END $$;

CREATE FUNCTION wf.ws_stop(p_token_hash text, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  PERFORM wf._ws_fresh_gate(me, p_token_hash, 'stop', '');
  PERFORM wf._ws_stop_inner(p_token_hash, p_reason);
END $$;

CREATE FUNCTION wf.ws_maker_quote_decide(p_token_hash text, p_quote uuid, p_accept boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_accept THEN
    PERFORM wf._wm_quote_of_mine(me, p_quote);
    PERFORM wf._ws_fresh_gate(me, p_token_hash, 'quote_accept', p_quote::text);
  END IF;
  PERFORM wf._ws_maker_quote_decide_inner(p_token_hash, p_quote, p_accept);
END $$;

-- ---- the owner of the app (wf_human) ----
CREATE FUNCTION wf.ws_owner_passkey_state(p_operator text, p_password_mark text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_handle text;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  -- Read-only callers (the sign-in page) get no handle until one exists.
  SELECT h.handle INTO v_handle FROM wf.ws_owner_handles h WHERE h.operator = p_operator;
  RETURN jsonb_build_object('handle', v_handle,
    -- Two passkeys, at least one added under today's password: from then on the password is not enough.
    'required', (SELECT count(*) >= 2 AND bool_or(k.password_mark = p_password_mark) FROM wf.ws_owner_passkeys k WHERE k.operator = p_operator AND k.removed_at IS NULL) IS TRUE,
    'codesLeft', (SELECT count(*) FROM wf.ws_owner_codes b WHERE b.operator = p_operator AND b.used_at IS NULL AND b.ended_at IS NULL),
    'exclude', (SELECT COALESCE(jsonb_agg(k.credential_id), '[]') FROM wf.ws_owner_passkeys k WHERE k.operator = p_operator AND k.removed_at IS NULL),
    'devices', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'added', wf._ws_time(k.created_at), 'lastUsed', wf._ws_time(k.last_used_at)) ORDER BY k.created_at), '[]')
                  FROM wf.ws_owner_passkeys k WHERE k.operator = p_operator AND k.removed_at IS NULL),
    -- What the owner is told: devices added or removed and codes used, newest first.
    'recent', (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', wf._ws_time(a.at), 'what', a.action) ORDER BY a.id DESC), '[]')
                 FROM (SELECT x.id, x.at, x.action FROM wf.audit_log x WHERE x.subject = '-' AND x.detail->>'operator' = p_operator
                        AND x.action IN ('owner_passkey_added', 'owner_passkey_removed', 'owner_code_used', 'owner_codes_made') ORDER BY x.id DESC LIMIT 10) a));
END $$;

CREATE FUNCTION wf.ws_owner_passkey_handle(p_operator text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  INSERT INTO wf.ws_owner_handles (operator, handle)
  VALUES (p_operator, rtrim(translate(encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'), '+/', '-_'), '='))
  ON CONFLICT (operator) DO NOTHING;
  RETURN (SELECT h.handle FROM wf.ws_owner_handles h WHERE h.operator = p_operator);
END $$;

CREATE FUNCTION wf.ws_owner_challenge(p_purpose text, p_challenge_hash text, p_binding text, p_action text, p_target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_challenge_new('owner', p_purpose, p_challenge_hash, p_binding, p_action, p_target);
END $$;

-- Takes the challenge; the key of a live passkey of this operator, or NULL.
CREATE FUNCTION wf.ws_owner_passkey_key(p_operator text, p_purpose text, p_challenge_hash text, p_binding text, p_credential_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_challenge_take('owner', p_purpose, p_challenge_hash, p_binding);
  RETURN (SELECT jsonb_build_object('publicKey', translate(encode(k.public_key, 'base64'), E'\n', ''), 'handle', h.handle)
            FROM wf.ws_owner_passkeys k JOIN wf.ws_owner_handles h ON h.operator = k.operator
           WHERE k.credential_id = p_credential_id AND k.operator = p_operator AND k.removed_at IS NULL);
END $$;

-- After the signature was checked: moves the counter, and for 'fresh' records the confirmation.
CREATE FUNCTION wf.ws_owner_passkey_used(p_operator text, p_purpose text, p_challenge_hash text, p_binding text, p_credential_id text, p_counter bigint, p_action text, p_target text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE c wf.ws_challenges; k wf.ws_owner_passkeys;
BEGIN
  IF p_purpose NOT IN ('login', 'fresh') THEN RAISE EXCEPTION 'unknown purpose' USING ERRCODE = 'WF153'; END IF;
  c := wf._ws_challenge_spend('owner', p_purpose, p_challenge_hash, p_binding);
  IF p_purpose = 'fresh' AND (c.action IS DISTINCT FROM p_action OR c.target IS DISTINCT FROM p_target) THEN
    RAISE EXCEPTION 'that confirmation was for something else' USING ERRCODE = 'WF240';
  END IF;
  SELECT * INTO k FROM wf.ws_owner_passkeys x WHERE x.credential_id = p_credential_id AND x.operator = p_operator AND x.removed_at IS NULL FOR UPDATE;
  IF k.id IS NULL THEN RAISE EXCEPTION 'not accepted' USING ERRCODE = 'WF241'; END IF;
  IF NOT wf._ws_counter_ok(k.counter, p_counter) THEN
    PERFORM wf._ws_audit('owner_passkey_counter_back', '-', jsonb_build_object('operator', p_operator, 'device', k.id));
    RETURN 'clone';
  END IF;
  UPDATE wf.ws_owner_passkeys SET counter = p_counter, last_used_at = clock_timestamp() WHERE id = k.id;
  IF p_purpose = 'fresh' THEN
    INSERT INTO wf.ws_fresh (site, binding, action, target) VALUES ('owner', p_binding, c.action, c.target);
  END IF;
  RETURN 'ok';
END $$;

CREATE FUNCTION wf.ws_owner_passkey_add(p_operator text, p_challenge_hash text, p_binding text, p_credential_id text, p_public_key bytea, p_counter bigint, p_transports text[], p_name text, p_password_mark text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_owner_passkeys'), 0);
  PERFORM wf._ws_challenge_spend('owner', 'register', p_challenge_hash, p_binding);
  IF EXISTS (SELECT 1 FROM wf.ws_owner_passkeys k WHERE k.operator = p_operator AND k.removed_at IS NULL)
     AND NOT wf._ws_fresh_use('owner', p_binding, 'device_add', '') THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = 'device_add ';
  END IF;
  IF (SELECT count(*) FROM wf.ws_owner_passkeys k WHERE k.operator = p_operator AND k.removed_at IS NULL) >= 10 THEN
    RAISE EXCEPTION 'too many devices' USING ERRCODE = 'WF242';
  END IF;
  INSERT INTO wf.ws_owner_passkeys (operator, credential_id, public_key, counter, transports, name, password_mark)
  VALUES (p_operator, p_credential_id, p_public_key, p_counter, COALESCE(p_transports, '{}'), wf._ws_device_name(p_name), p_password_mark)
  ON CONFLICT (credential_id) DO NOTHING RETURNING ws_owner_passkeys.id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'already registered' USING ERRCODE = 'WF242'; END IF;
  PERFORM wf._ws_audit('owner_passkey_added', '-', jsonb_build_object('operator', p_operator, 'device', v_id));
END $$;

CREATE FUNCTION wf.ws_owner_passkey_remove(p_operator text, p_binding text, p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF NOT EXISTS (SELECT 1 FROM wf.ws_owner_passkeys k WHERE k.id = p_id AND k.operator = p_operator AND k.removed_at IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151';
  END IF;
  IF NOT wf._ws_fresh_use('owner', p_binding, 'device_remove', p_id::text) THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = 'device_remove ' || p_id;
  END IF;
  UPDATE wf.ws_owner_passkeys SET removed_at = clock_timestamp() WHERE id = p_id;
  PERFORM wf._ws_audit('owner_passkey_removed', '-', jsonb_build_object('operator', p_operator, 'device', p_id));
END $$;

CREATE FUNCTION wf.ws_owner_codes_make(p_operator text, p_binding text, p_hashes text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF (SELECT count(DISTINCT h) FROM unnest(p_hashes) h WHERE h ~ '^[0-9a-f]{64}$') IS DISTINCT FROM 10 OR cardinality(p_hashes) <> 10 THEN
    RAISE EXCEPTION 'ten code hashes are expected' USING ERRCODE = 'WF153';
  END IF;
  IF NOT wf._ws_fresh_use('owner', p_binding, 'codes', '') THEN
    RAISE EXCEPTION 'confirm it is you first' USING ERRCODE = 'WF245', DETAIL = 'codes ';
  END IF;
  UPDATE wf.ws_owner_codes SET ended_at = clock_timestamp() WHERE operator = p_operator AND used_at IS NULL AND ended_at IS NULL;
  INSERT INTO wf.ws_owner_codes (operator, code_hash) SELECT p_operator, h FROM unnest(p_hashes) h;
  PERFORM wf._ws_audit('owner_codes_made', '-', jsonb_build_object('operator', p_operator));
END $$;

CREATE FUNCTION wf.ws_owner_code_use(p_operator text, p_code_hash text, p_binding text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM wf._ws_token(p_binding);
  UPDATE wf.ws_owner_codes b SET used_at = clock_timestamp() WHERE b.operator = p_operator AND b.code_hash = p_code_hash AND b.used_at IS NULL AND b.ended_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO wf.ws_fresh (site, binding, action, target) VALUES ('owner', p_binding, 'device_add', '*'), ('owner', p_binding, 'device_remove', '*');
  PERFORM wf._ws_audit('owner_code_used', '-', jsonb_build_object('operator', p_operator));
  RETURN true;
END $$;

-- The console checked the operator file's password. Not enough while a passkey added under that
-- password is live; after `pnpm console:passwd` on the server there is none, so the owner can recover.
CREATE FUNCTION wf.ws_owner_password_confirmed(p_operator text, p_binding text, p_action text, p_target text, p_passkeys_off boolean, p_password_mark text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  PERFORM wf._ws_token(p_binding);
  IF p_passkeys_off IS NOT TRUE AND EXISTS (SELECT 1 FROM wf.ws_owner_passkeys k WHERE k.operator = p_operator AND k.removed_at IS NULL AND k.password_mark = p_password_mark) THEN
    RAISE EXCEPTION 'confirm with your passkey' USING ERRCODE = 'WF246';
  END IF;
  INSERT INTO wf.ws_fresh (site, binding, action, target) VALUES ('owner', p_binding, p_action, COALESCE(p_target, ''));
END $$;

-- Is there a confirmation for this waiting? Takes nothing.
CREATE FUNCTION wf.ws_owner_fresh_has(p_operator text, p_binding text, p_action text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  RETURN wf._ws_fresh_has('owner', p_binding, p_action, '');
END $$;

-- The fresh check of the owner's big actions: the console asks here before it does one.
-- false: confirm first. In observe mode always true, and a missing one is written down.
CREATE FUNCTION wf.ws_owner_fresh_take(p_operator text, p_binding text, p_action text, p_target text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF wf._ws_fresh_use('owner', p_binding, p_action, p_target) THEN RETURN true; END IF;
  IF COALESCE((SELECT g.mode FROM wf.gates g WHERE g.id = 'fresh_check'), 'enforce') = 'enforce' THEN RETURN false; END IF;
  PERFORM wf._ws_audit('fresh_check_missing', '-', jsonb_build_object('action', p_action, 'operator', p_operator));
  RETURN true;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname IN (
    '_ws_me_any', '_ws_lock_any', '_ws_keys', '_ws_rule', '_ws_needs_passkey', '_ws_device_name', '_ws_challenge_new', '_ws_challenge_take', '_ws_challenge_spend',
    '_ws_fresh_has', '_ws_fresh_use', '_ws_fresh_strict', '_ws_fresh_gate', '_ws_first_key', '_ws_counter_ok', '_ws_clone_warning', '_ws_reset_ends_codes',
    '_ws_session_create_inner', '_ws_disable_user_inner', '_ws_set_admin_inner', '_ws_invite_user_inner', '_ws_undo_inner', '_ws_stop_inner', '_ws_maker_quote_decide_inner',
    'ws_passkey_login_start', 'ws_passkey_lookup', 'ws_passkey_session_create', 'ws_code_login', 'ws_invite_passkeys', 'ws_invite_accept_removing',
    'ws_session_share', 'ws_passkey_mine', 'ws_passkey_may_add', 'ws_passkey_challenge', 'ws_passkey_take_register', 'ws_passkey_add', 'ws_passkey_remove', 'ws_codes_make',
    'ws_passkey_confirm_key', 'ws_passkey_confirmed', 'ws_password_confirmed', 'ws_passkey_leave', 'ws_passkeys_off', 'ws_passkey_counts', 'ws_signin_rules_get', 'ws_signin_rules_set',
    'ws_session_create', 'ws_disable_user', 'ws_set_admin', 'ws_invite_user', 'ws_undo', 'ws_stop', 'ws_maker_quote_decide',
    'ws_owner_passkey_state', 'ws_owner_passkey_handle', 'ws_owner_challenge', 'ws_owner_passkey_key', 'ws_owner_passkey_used', 'ws_owner_passkey_add',
    'ws_owner_passkey_remove', 'ws_owner_codes_make', 'ws_owner_code_use', 'ws_owner_password_confirmed', 'ws_owner_fresh_has', 'ws_owner_fresh_take') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, wf_member, wf_human', f.sig);
    IF f.proname LIKE 'ws\_owner\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname LIKE 'ws\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig);
    END IF;
  END LOOP;
END $$;
