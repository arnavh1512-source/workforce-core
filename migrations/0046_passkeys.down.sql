-- Rollback of 0046. Every passkey, backup code and sign-in rule is dropped. Sessions stay.
DROP TRIGGER ws_reset_ends_codes ON wf.ws_invites;
DROP FUNCTION wf.ws_session_create(uuid, text, text, text);
DROP FUNCTION wf.ws_disable_user(text, uuid);
DROP FUNCTION wf.ws_set_admin(text, uuid, boolean);
DROP FUNCTION wf.ws_invite_user(text, text, text, text[], boolean, text);
DROP FUNCTION wf.ws_undo(text, bigint);
DROP FUNCTION wf.ws_stop(text, text);
DROP FUNCTION wf.ws_maker_quote_decide(text, uuid, boolean);
ALTER FUNCTION wf._ws_session_create_inner(uuid, text, text, text) RENAME TO ws_session_create;
GRANT EXECUTE ON FUNCTION wf.ws_session_create(uuid, text, text, text) TO wf_member;
ALTER FUNCTION wf._ws_disable_user_inner(text, uuid) RENAME TO ws_disable_user;
GRANT EXECUTE ON FUNCTION wf.ws_disable_user(text, uuid) TO wf_member;
ALTER FUNCTION wf._ws_set_admin_inner(text, uuid, boolean) RENAME TO ws_set_admin;
GRANT EXECUTE ON FUNCTION wf.ws_set_admin(text, uuid, boolean) TO wf_member;
ALTER FUNCTION wf._ws_invite_user_inner(text, text, text, text[], boolean, text) RENAME TO ws_invite_user;
GRANT EXECUTE ON FUNCTION wf.ws_invite_user(text, text, text, text[], boolean, text) TO wf_member;
ALTER FUNCTION wf._ws_undo_inner(text, bigint) RENAME TO ws_undo;
GRANT EXECUTE ON FUNCTION wf.ws_undo(text, bigint) TO wf_member;
ALTER FUNCTION wf._ws_stop_inner(text, text) RENAME TO ws_stop;
GRANT EXECUTE ON FUNCTION wf.ws_stop(text, text) TO wf_member;
ALTER FUNCTION wf._ws_maker_quote_decide_inner(text, uuid, boolean) RENAME TO ws_maker_quote_decide;
GRANT EXECUTE ON FUNCTION wf.ws_maker_quote_decide(text, uuid, boolean) TO wf_member;
CREATE OR REPLACE FUNCTION wf._ws_me(p_token_hash text) RETURNS wf.ws_users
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
DROP FUNCTION wf._ws_me_any(text);
DROP FUNCTION wf._ws_lock_any(text);
DROP FUNCTION wf._ws_keys(uuid);
DROP FUNCTION wf._ws_rule(text);
DROP FUNCTION wf._ws_needs_passkey(wf.ws_users);
DROP FUNCTION wf._ws_device_name(text);
DROP FUNCTION wf._ws_challenge_new(text, text, text, text, text, text);
DROP FUNCTION wf._ws_challenge_take(text, text, text, text);
DROP FUNCTION wf._ws_challenge_spend(text, text, text, text);
DROP FUNCTION wf._ws_fresh_has(text, text, text, text);
DROP FUNCTION wf._ws_fresh_use(text, text, text, text);
DROP FUNCTION wf._ws_fresh_strict(text, text, text);
DROP FUNCTION wf._ws_fresh_gate(wf.ws_users, text, text, text);
DROP FUNCTION wf._ws_first_key(wf.ws_users, text);
DROP FUNCTION wf.ws_passkey_login_start(text, text);
DROP FUNCTION wf.ws_passkey_lookup(text, text, text);
DROP FUNCTION wf._ws_counter_ok(bigint, bigint);
DROP FUNCTION wf._ws_clone_warning(wf.ws_passkeys);
DROP FUNCTION wf.ws_passkey_session_create(text, text, text, bigint, text, text, boolean);
DROP FUNCTION wf.ws_code_login(text, text, text, text, text, boolean);
DROP FUNCTION wf.ws_invite_passkeys(text);
DROP FUNCTION wf.ws_invite_accept_removing(text, text, uuid[]);
DROP FUNCTION wf._ws_reset_ends_codes();
DROP FUNCTION wf.ws_session_share(text);
DROP FUNCTION wf.ws_passkey_mine(text);
DROP FUNCTION wf.ws_passkey_may_add(text);
DROP FUNCTION wf.ws_passkey_challenge(text, text, text, text, text);
DROP FUNCTION wf.ws_passkey_take_register(text, text);
DROP FUNCTION wf.ws_passkey_add(text, text, text, bytea, bigint, text[], text);
DROP FUNCTION wf.ws_passkey_remove(text, uuid);
DROP FUNCTION wf.ws_codes_make(text, text[]);
DROP FUNCTION wf.ws_passkey_confirm_key(text, text, text);
DROP FUNCTION wf.ws_passkey_confirmed(text, text, text, bigint, text, text);
DROP FUNCTION wf.ws_password_confirmed(text, text, text, text, boolean);
DROP FUNCTION wf.ws_passkey_leave(text);
DROP FUNCTION wf.ws_passkeys_off(text);
DROP FUNCTION wf.ws_passkey_counts(text);
DROP FUNCTION wf.ws_signin_rules_get(text);
DROP FUNCTION wf.ws_signin_rules_set(text, text);
DROP FUNCTION wf.ws_owner_passkey_state(text, text);
DROP FUNCTION wf.ws_owner_passkey_handle(text);
DROP FUNCTION wf.ws_owner_challenge(text, text, text, text, text);
DROP FUNCTION wf.ws_owner_passkey_key(text, text, text, text, text);
DROP FUNCTION wf.ws_owner_passkey_used(text, text, text, text, text, bigint, text, text);
DROP FUNCTION wf.ws_owner_passkey_add(text, text, text, text, bytea, bigint, text[], text, text);
DROP FUNCTION wf.ws_owner_passkey_remove(text, text, uuid);
DROP FUNCTION wf.ws_owner_codes_make(text, text, text[]);
DROP FUNCTION wf.ws_owner_code_use(text, text, text);
DROP FUNCTION wf.ws_owner_password_confirmed(text, text, text, text, boolean, text);
DROP FUNCTION wf.ws_owner_fresh_has(text, text, text);
DROP FUNCTION wf.ws_owner_fresh_take(text, text, text, text);
DROP TABLE wf.ws_fresh, wf.ws_challenges, wf.ws_owner_codes, wf.ws_owner_passkeys, wf.ws_owner_handles,
  wf.ws_signin_rules, wf.ws_backup_codes, wf.ws_passkeys, wf.ws_passkey_handles;
ALTER TABLE wf.ws_sessions DROP COLUMN via, DROP COLUMN shared, DROP COLUMN enrol_only;
DELETE FROM wf.gate_promotion_requests WHERE gate = 'fresh_check';
ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gates WHERE id = 'fresh_check';
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
