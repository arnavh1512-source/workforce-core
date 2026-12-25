-- Rollback of 0040. Notices about new files are dropped; every other notice stays.
DROP TRIGGER workspace_file_notice ON wf.ws_file_changes;
DROP FUNCTION wf.ws_files_seen(text, text);
CREATE OR REPLACE FUNCTION wf.ws_my_notices(p_token_hash text) RETURNS jsonb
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
DROP FUNCTION wf._ws_new_files(wf.ws_notices);
DROP FUNCTION wf.workspace_file_notice();
DROP FUNCTION wf._ws_file_arrived(wf.ws_file_changes);
DROP INDEX wf.ws_file_changes_newest;
DELETE FROM wf.ws_notices WHERE kind = 'files_new';
DROP INDEX wf.ws_notices_files_waiting;
ALTER TABLE wf.ws_notices DROP COLUMN department, DROP COLUMN from_change;
