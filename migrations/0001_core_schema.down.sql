-- Rollback of 0001. Destroys all workforce data in this database.
-- Before running in any environment with data, take a backup (pg_dump -n wf).
DROP SCHEMA wf CASCADE;
