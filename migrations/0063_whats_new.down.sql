-- Back to 0062. The notices of finished work go; Changes keeps its lines.
DROP TRIGGER workspace_work_ended ON wf.ws_jobs;
DROP TRIGGER workspace_work_arrived ON wf.ws_receipts;
CREATE OR REPLACE FUNCTION wf.ws_undo(p_token_hash text, p_change bigint) RETURNS bigint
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
DROP FUNCTION wf.workspace_work_ended(), wf.workspace_work_arrived(), wf._nw_ready(uuid, text),
  wf.ws_news(text), wf.ws_news_read(text, bigint), wf.ws_news_read_all(text), wf.ws_news_prefs(text), wf.ws_news_prefs_set(text, boolean, boolean, boolean),
  wf.ws_business(text), wf.ws_business_set(text, text), wf.ws_business_hide(text), wf._nw_business_put(wf.ws_users, text, bigint),
  wf._nw_place(wf.ws_users, text, text), wf._nw_said_already(uuid, text, text, timestamptz), wf._nw_wanted(wf.ws_news_prefs, text);
DROP INDEX wf.ws_notices_work_ready;
DELETE FROM wf.ws_notices WHERE kind = 'work_ready' OR (kind IN ('goal_task', 'file_wanted') AND department IS NOT NULL);
ALTER TABLE wf.ws_notices DROP CONSTRAINT ws_notices_files,
  ADD CONSTRAINT ws_notices_files CHECK (
    CASE WHEN kind = 'files_new' THEN department IS NOT NULL AND from_change IS NOT NULL
         WHEN kind LIKE 'result\_%' THEN department IS NOT NULL AND from_change IS NULL
         WHEN kind IN ('file_wanted', 'wanted_done') THEN from_change IS NULL
         ELSE department IS NULL AND from_change IS NULL END);
DROP TABLE wf.ws_news_prefs, wf.ws_business_kinds;
