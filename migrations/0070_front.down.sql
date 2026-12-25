-- Takes 0070 off: the requests for access are deleted, and every session is held to the ordinary limits again.
UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE kept AND revoked_at IS NULL;

-- As 0046 made it.
CREATE OR REPLACE FUNCTION wf._ws_me_any(p_token_hash text) RETURNS wf.ws_users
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

DROP FUNCTION wf.ws_keep_rule_set(text, boolean);
DROP FUNCTION wf.ws_keep_rule(text);
DROP FUNCTION wf.ws_kept_end(text, uuid);
DROP FUNCTION wf.ws_kept_list(text);
DROP FUNCTION wf.ws_session_keep(text, text);
DROP FUNCTION wf._ws_keep_allowed(text);
DROP FUNCTION wf.ws_owner_access_sweep(text);
DROP FUNCTION wf.ws_owner_access_delete(text, uuid);
DROP FUNCTION wf.ws_owner_access_answer(text, uuid, text);
DROP FUNCTION wf.ws_owner_access_list();
DROP FUNCTION wf.ws_access_ask(text, text, text, text[], text);
DROP FUNCTION wf._ws_stranger(text, boolean);
DROP TABLE wf.ws_access_requests;
ALTER TABLE wf.ws_signin_rules DROP COLUMN keep_allowed;
ALTER TABLE wf.ws_sessions DROP COLUMN kept, DROP COLUMN kept_id, DROP COLUMN device;
