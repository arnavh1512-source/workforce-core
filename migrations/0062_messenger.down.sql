-- Rollback of 0062: every request and mark is gone. Parcels, files that arrived and the history of changes stay.
DROP TRIGGER workspace_wanted_moved ON wf.ws_files;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
             AND p.proname ~ '^(_ws_wanted|ws_wanted|wr_wanted|wc_wanted|workspace_wanted)' AND p.proname <> 'workspace_wanted_log_kept' LOOP
    EXECUTE format('DROP FUNCTION %s', f.sig);
  END LOOP;
END $$;
DROP TABLE wf.ws_wanted_log, wf.ws_wanted_open, wf.ws_wanted_targets, wf.ws_wanted;
DROP FUNCTION wf.workspace_wanted_log_kept();

DELETE FROM wf.ws_notices WHERE kind IN ('file_wanted', 'wanted_done');
ALTER TABLE wf.ws_notices DROP CONSTRAINT ws_notices_files,
  ADD CONSTRAINT ws_notices_files CHECK (
    CASE WHEN kind = 'files_new' THEN department IS NOT NULL AND from_change IS NOT NULL
         WHEN kind LIKE 'result\_%' THEN department IS NOT NULL AND from_change IS NULL
         ELSE department IS NULL AND from_change IS NULL END);
