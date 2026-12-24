-- 0049: backups (ADR-0058). One thing only: a small list of removals, so that
-- what was deleted for good does not come back when an older backup is restored.
-- The backup tools copy it to a file outside the backup. It holds ids and hashes,
-- never a person's name, number or email (a "no" to a whole web domain keeps the domain).
--   lead            a Sales lead that was deleted (ref: its id)
--   dnc             a do-not-contact entry (ref: kind:value, the value as stored)
--   diag_client     all Diagnosis data of a client erased
--   diag_retention  a Diagnosis retention run (restore says to run it again)
-- There is no "delete a company for good" yet: whoever builds it must add its
-- kind here and in src/backup/removals.ts, or the company comes back.

CREATE TABLE wf.removals (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  kind        text NOT NULL CHECK (kind IN ('lead', 'dnc', 'diag_client', 'diag_retention')),
  project_id  text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  ref         text NOT NULL DEFAULT '' CHECK (length(ref) <= 300)
);
CREATE TRIGGER removals_append_only BEFORE UPDATE OR DELETE ON wf.removals FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();
REVOKE ALL ON wf.removals FROM PUBLIC;
REVOKE ALL ON SEQUENCE wf.removals_id_seq FROM PUBLIC;

CREATE FUNCTION wf.backup_note_removal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'sales_leads' THEN
    INSERT INTO wf.removals (kind, project_id, ref) VALUES ('lead', OLD.project_id, OLD.id::text);
  ELSIF TG_TABLE_NAME = 'sales_do_not_contact' THEN
    INSERT INTO wf.removals (kind, project_id, ref) VALUES ('dnc', NEW.project_id, NEW.kind || ':' || NEW.value_norm);
  ELSE
    INSERT INTO wf.removals (kind, project_id) VALUES (CASE NEW.kind WHEN 'erase' THEN 'diag_client' ELSE 'diag_retention' END, NEW.project_id);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION wf.backup_note_removal() FROM PUBLIC;

CREATE TRIGGER backup_removal AFTER DELETE ON wf.sales_leads FOR EACH ROW EXECUTE FUNCTION wf.backup_note_removal();
CREATE TRIGGER backup_removal AFTER INSERT ON wf.sales_do_not_contact FOR EACH ROW EXECUTE FUNCTION wf.backup_note_removal();
CREATE TRIGGER backup_removal AFTER INSERT ON wf.diag_deletions FOR EACH ROW EXECUTE FUNCTION wf.backup_note_removal();

-- What is there already.
INSERT INTO wf.removals (at, kind, project_id, ref) SELECT at, 'dnc', project_id, kind || ':' || value_norm FROM wf.sales_do_not_contact;
INSERT INTO wf.removals (at, kind, project_id) SELECT deleted_at, CASE kind WHEN 'erase' THEN 'diag_client' ELSE 'diag_retention' END, project_id FROM wf.diag_deletions;
