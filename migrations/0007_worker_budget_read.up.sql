-- 0007: workers may read their objective's remaining budget.
-- Found by the M3 chaos tests running workers as a real wf_worker login: the
-- runtime's spend guard calls objective_budget before every model call, and
-- without this grant it could not, so every call was refused (fail-safe) as
-- budget_exhausted. The function is read-only.
-- Rollback: 0007_worker_budget_read.down.sql revokes the grant.
GRANT EXECUTE ON FUNCTION wf.objective_budget(uuid) TO wf_worker;
