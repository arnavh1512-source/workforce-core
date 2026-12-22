-- Puts back the settings from before 0035. This reopens the hole that 0035 closed.
DO $$
DECLARE f pg_catalog.record;
BEGIN
  FOR f IN SELECT p.oid::pg_catalog.regprocedure AS sig FROM pg_catalog.pg_proc p
            WHERE p.pronamespace = 'wf'::pg_catalog.regnamespace AND p.proconfig @> ARRAY['search_path=pg_catalog, wf, pg_temp'] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s SET search_path = pg_catalog, wf', f.sig);
  END LOOP;
  EXECUTE pg_catalog.format('GRANT TEMPORARY ON DATABASE %I TO PUBLIC', pg_catalog.current_database());
END $$;
