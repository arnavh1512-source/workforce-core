-- 0035: functions no longer look in the caller's temporary schema first (ADR-0044).
-- With "search_path = pg_catalog, wf", PostgreSQL still searches pg_temp BEFORE
-- the listed schemas for types and tables. A worker's login could create a
-- temporary type called "text", call any SECURITY DEFINER function, and have
-- its own code run as the database owner. Two independent fixes:
--   1. every wf function that sets its path now lists pg_temp last;
--   2. nobody but the owner may create temporary objects in this database
--      (nothing in this project uses them).
-- Every later migration must write "SET search_path = pg_catalog, wf, pg_temp":
-- test/db/search-path.test.ts fails otherwise.
DO $$
DECLARE f pg_catalog.record;
BEGIN
  FOR f IN SELECT p.oid::pg_catalog.regprocedure AS sig FROM pg_catalog.pg_proc p
            WHERE p.pronamespace = 'wf'::pg_catalog.regnamespace AND p.proconfig @> ARRAY['search_path=pg_catalog, wf'] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s SET search_path = pg_catalog, wf, pg_temp', f.sig);
  END LOOP;
  EXECUTE pg_catalog.format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', pg_catalog.current_database());
END $$;
