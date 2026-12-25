-- 0070: asking for access on the public site, and staying signed in on one's own device (ADR-0085).
--   * A visitor's request is a row of words from a stranger. It looks at no company and no person. The site
--     may only add one; the owner reads, answers and deletes. Gone after 90 days. At most 40 a day.
--   * A kept session is an ordinary session with longer limits: 30 days, 7 days without use, only while the
--     company allows it. It is never a confirmation: wf.ws_fresh is not touched.
--   * One function is replaced: wf._ws_me_any, from 0046 (its last version). Sessions that are not kept
--     get exactly its old limits.
--   * WF340: too many requests for access today.
-- Rollback: the matching down file.

-- ---- asking for access ----
CREATE TABLE wf.ws_access_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name  text NOT NULL CHECK (length(company_name) BETWEEN 1 AND 100),
  person_name   text NOT NULL CHECK (length(person_name) BETWEEN 1 AND 100),
  email         text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  departments   text[] NOT NULL CHECK (cardinality(departments) <= 13),
  message       text NOT NULL CHECK (length(message) <= 1000),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  state         text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'not_now', 'added')),
  answered_at   timestamptz,
  answered_by   text
);
CREATE INDEX ws_access_requests_created ON wf.ws_access_requests (created_at);

-- A stranger's words as plain text: nothing invisible, nothing that turns the reading order. `p_lines` keeps line breaks.
CREATE FUNCTION wf._ws_stranger(p_text text, p_lines boolean) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT btrim(regexp_replace(
    regexp_replace(
      CASE WHEN p_lines THEN regexp_replace(COALESCE(p_text, ''), '\r\n?', E'\n', 'g')
           ELSE regexp_replace(COALESCE(p_text, ''), '\s+', ' ', 'g') END,
      '[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]', '', 'g'),
    '[\u0001-\u0009\u000B-\u001F\u007F-\u009F]', '', 'g'), E' \n')
$$;

CREATE FUNCTION wf.ws_access_ask(p_company text, p_name text, p_email text, p_departments text[], p_message text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE
  v_company text := wf._ws_name(wf._ws_stranger(p_company, false));
  v_name text := wf._ws_name(wf._ws_stranger(p_name, false));
  v_email text := wf._ws_email(p_email);
  v_message text := wf._ws_stranger(p_message, true);
BEGIN
  IF p_departments IS NULL OR cardinality(p_departments) > 13 OR NOT COALESCE(p_departments <@ ARRAY['hr', 'finance', 'sales', 'customer_support', 'legal', 'it',
       'procurement', 'marketing', 'invoices', 'reports', 'front_desk', 'inventory', 'operations'], false) OR length(v_message) > 1000 THEN
    RAISE EXCEPTION 'that request is not well formed' USING ERRCODE = 'WF153';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wf.ws_access'));
  DELETE FROM wf.ws_access_requests r WHERE r.created_at < clock_timestamp() - interval '90 days';
  IF (SELECT count(*) FROM wf.ws_access_requests r WHERE r.created_at > clock_timestamp() - interval '24 hours') >= 40 THEN
    RAISE EXCEPTION 'too many requests today' USING ERRCODE = 'WF340';
  END IF;
  INSERT INTO wf.ws_access_requests (company_name, person_name, email, departments, message)
  VALUES (v_company, v_name, v_email, ARRAY(SELECT DISTINCT d FROM unnest(p_departments) d ORDER BY d), v_message);
END $$;

CREATE FUNCTION wf.ws_owner_access_list() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'company', r.company_name, 'name', r.person_name, 'email', r.email,
           'departments', to_jsonb(r.departments), 'message', r.message, 'at', wf._ws_time(r.created_at), 'state', r.state)
           ORDER BY (r.state = 'waiting') DESC, r.created_at DESC, r.id), '[]')
    FROM wf.ws_access_requests r WHERE r.created_at > clock_timestamp() - interval '90 days'
$$;

CREATE FUNCTION wf.ws_owner_access_answer(p_operator text, p_id uuid, p_answer text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  IF p_answer IS NULL OR p_answer NOT IN ('not_now', 'added') THEN RAISE EXCEPTION 'unknown answer' USING ERRCODE = 'WF153'; END IF;
  UPDATE wf.ws_access_requests SET state = p_answer, answered_at = clock_timestamp(), answered_by = p_operator WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
END $$;

CREATE FUNCTION wf.ws_owner_access_delete(p_operator text, p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  PERFORM wf._ws_operator(p_operator);
  DELETE FROM wf.ws_access_requests WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
END $$;

CREATE FUNCTION wf.ws_owner_access_sweep(p_operator text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE n integer;
BEGIN
  PERFORM wf._ws_operator(p_operator);
  DELETE FROM wf.ws_access_requests WHERE created_at < clock_timestamp() - interval '90 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- ---- staying signed in ----
ALTER TABLE wf.ws_sessions
  ADD COLUMN kept     boolean NOT NULL DEFAULT false,
  ADD COLUMN kept_id  uuid UNIQUE,
  ADD COLUMN device   text CHECK (length(device) BETWEEN 1 AND 60);
ALTER TABLE wf.ws_signin_rules ADD COLUMN keep_allowed boolean NOT NULL DEFAULT true;

CREATE FUNCTION wf._ws_keep_allowed(p_company text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE((SELECT r.keep_allowed FROM wf.ws_signin_rules r WHERE r.company = p_company), true)
$$;

-- From 0046. Changed: a kept session (never a shared one, and only while the company allows it) has 7 days and 30 days.
CREATE OR REPLACE FUNCTION wf._ws_me_any(p_token_hash text) RETURNS wf.ws_users
LANGUAGE plpgsql SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users;
BEGIN
  UPDATE wf.ws_sessions s SET last_seen = clock_timestamp()
    FROM wf.ws_users u, wf.ws_companies c
   WHERE s.token_hash = p_token_hash AND u.id = s.user_id AND c.project_id = u.company
     AND s.revoked_at IS NULL AND u.status = 'active' AND c.disabled_at IS NULL
     AND s.last_seen > clock_timestamp() - CASE WHEN s.shared THEN interval '15 minutes'
                                                WHEN s.kept AND wf._ws_keep_allowed(u.company) THEN interval '7 days' ELSE interval '30 minutes' END
     AND s.created_at > clock_timestamp() - CASE WHEN s.kept AND NOT s.shared AND wf._ws_keep_allowed(u.company) THEN interval '30 days' ELSE interval '8 hours' END
  RETURNING u.* INTO me;
  IF me.id IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'WF150'; END IF;
  RETURN me;
END $$;

-- Said by the site straight after a sign-in with a password or a passkey, when the person ticked the box.
-- false: not kept (shared computer, the company forbids it, or not a sign-in just made); the session stays ordinary.
CREATE FUNCTION wf.ws_session_keep(p_token_hash text, p_device text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock_any(p_token_hash);
BEGIN
  IF NOT wf._ws_keep_allowed(me.company) THEN RETURN false; END IF;
  UPDATE wf.ws_sessions SET kept = true, kept_id = gen_random_uuid(),
         device = COALESCE(NULLIF(btrim(left(wf._ws_stranger(p_device, false), 60)), ''), 'A browser')
   WHERE token_hash = p_token_hash AND NOT kept AND NOT shared AND NOT enrol_only AND via IN ('password', 'passkey')
     AND created_at > clock_timestamp() - interval '1 minute';
  IF NOT FOUND THEN RETURN false; END IF;
  -- Ten devices at most; the one unused longest goes.
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE token_hash IN (
    SELECT s.token_hash FROM wf.ws_sessions s WHERE s.user_id = me.id AND s.kept AND s.revoked_at IS NULL
     ORDER BY (s.token_hash = p_token_hash) DESC, s.last_seen DESC, s.created_at DESC OFFSET 10);
  PERFORM wf._ws_event(me.company, me.id, NULL, 'kept_signed_in', me.id);
  RETURN true;
END $$;

CREATE FUNCTION wf.ws_kept_list(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  RETURN jsonb_build_object('allowed', wf._ws_keep_allowed(me.company), 'devices',
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.kept_id, 'device', s.device, 'since', wf._ws_time(s.created_at), 'lastUsed', wf._ws_time(s.last_seen),
              'until', wf._ws_time(LEAST(s.created_at + interval '30 days', s.last_seen + interval '7 days')), 'current', s.token_hash = p_token_hash)
              ORDER BY s.last_seen DESC, s.created_at DESC), '[]')
       FROM wf.ws_sessions s WHERE s.user_id = me.id AND s.kept AND NOT s.shared AND s.revoked_at IS NULL AND wf._ws_keep_allowed(me.company)
        AND s.last_seen > clock_timestamp() - interval '7 days' AND s.created_at > clock_timestamp() - interval '30 days'));
END $$;

-- true: it was the device asking.
CREATE FUNCTION wf.ws_kept_end(p_token_hash text, p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash); v_token text;
BEGIN
  UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE kept_id = p_id AND user_id = me.id AND revoked_at IS NULL RETURNING token_hash INTO v_token;
  IF v_token IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'WF151'; END IF;
  PERFORM wf._ws_event(me.company, me.id, NULL, 'kept_ended', me.id);
  RETURN v_token = p_token_hash;
END $$;

CREATE FUNCTION wf.ws_keep_rule(p_token_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  RETURN wf._ws_keep_allowed(me.company);
END $$;

CREATE FUNCTION wf.ws_keep_rule_set(p_token_hash text, p_allow boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_allow IS NULL THEN RAISE EXCEPTION 'say yes or no' USING ERRCODE = 'WF153'; END IF;
  IF p_allow = wf._ws_keep_allowed(me.company) THEN RAISE EXCEPTION 'nothing would change' USING ERRCODE = 'WF158'; END IF;
  PERFORM wf._ws_fresh_gate(me, p_token_hash, 'signin_rules', CASE WHEN p_allow THEN 'keep_yes' ELSE 'keep_no' END);
  INSERT INTO wf.ws_signin_rules (company, rule, changed_by, keep_allowed) VALUES (me.company, wf._ws_rule(me.company), me.id, p_allow)
  ON CONFLICT (company) DO UPDATE SET keep_allowed = EXCLUDED.keep_allowed, changed_by = EXCLUDED.changed_by, changed_at = clock_timestamp();
  -- Whichever way it changes, the kept devices of others end: allowing again does not bring an old one back.
  UPDATE wf.ws_sessions s SET revoked_at = clock_timestamp() FROM wf.ws_users u
   WHERE u.id = s.user_id AND u.company = me.company AND s.kept AND s.token_hash <> p_token_hash AND s.revoked_at IS NULL;
  INSERT INTO wf.ws_changes (company, who, action, before, after)
  VALUES (me.company, me.id, 'signin_rules',
    jsonb_build_object('rule', CASE WHEN p_allow THEN 'Staying signed in: not allowed' ELSE 'Staying signed in: allowed' END),
    jsonb_build_object('rule', CASE WHEN p_allow THEN 'Staying signed in: allowed' ELSE 'Staying signed in: not allowed' END));
  PERFORM wf._ws_audit('workspace_keep_rule', me.company, jsonb_build_object('by', me.id, 'allow', p_allow));
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname IN ('_ws_stranger', '_ws_keep_allowed', 'ws_access_ask', 'ws_owner_access_list', 'ws_owner_access_answer', 'ws_owner_access_delete',
                               'ws_owner_access_sweep', 'ws_session_keep', 'ws_kept_list', 'ws_kept_end', 'ws_keep_rule', 'ws_keep_rule_set') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    IF f.proname ~ '^ws_owner_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_human', f.sig);
    ELSIF f.proname ~ '^ws_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wf_member', f.sig); END IF;
  END LOOP;
END $$;
