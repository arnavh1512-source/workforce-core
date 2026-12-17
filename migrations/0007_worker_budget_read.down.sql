-- Rollback of 0007.
REVOKE EXECUTE ON FUNCTION wf.objective_budget(uuid) FROM wf_worker;
