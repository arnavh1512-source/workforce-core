-- Rollback of 0004: drops the queue functions, tables and types created in
-- 0004 and restores the dependency trigger to SECURITY INVOKER (as in 0003).
-- Data in outputs, verdicts, checkpoints, the ledger, usage and plans is lost;
-- back it up first (pg_dump -n wf).

DROP FUNCTION wf.resolve_blocked(uuid, text, text);
DROP FUNCTION wf.objective_budget(uuid);
DROP FUNCTION wf.enforce_objective_limits();
DROP FUNCTION wf.reap_expired(integer);
DROP FUNCTION wf.review_task(uuid, text, wf.verification_method, jsonb);
DROP FUNCTION wf.promote_roots(uuid);
DROP FUNCTION wf.cancel_task(uuid, text);
DROP FUNCTION wf.cancel_objective(uuid, text);
DROP FUNCTION wf.audit_event(text, text, jsonb);
DROP FUNCTION wf.record_usage(uuid, uuid, bigint, text, text, integer, integer, integer, integer, numeric, text);
DROP FUNCTION wf._cancel_objective(uuid, text);
DROP FUNCTION wf.ledger_finish(text, text, wf.op_status, jsonb, text);
DROP FUNCTION wf.ledger_begin(text, uuid, text, bigint, text, text);
DROP FUNCTION wf.block_task(uuid, text, bigint, wf.blocked_reason, text, integer);
DROP FUNCTION wf.fail_attempt(uuid, text, bigint, jsonb, boolean, integer);
DROP FUNCTION wf.submit_output(uuid, text, bigint, jsonb, text, integer);
DROP FUNCTION wf.checkpoint(uuid, text, bigint, jsonb, jsonb);
DROP FUNCTION wf.task_context(uuid, text, bigint);
DROP FUNCTION wf.heartbeat(uuid, text, bigint, numeric);
DROP FUNCTION wf.start_task(uuid, text, bigint);
DROP FUNCTION wf.claim_task(text, numeric, text[], text);
DROP FUNCTION wf._propagate_cancel(uuid, text);
DROP FUNCTION wf._propagate_failure(uuid);
DROP FUNCTION wf._promote_dependents(uuid);
DROP FUNCTION wf._refresh_objective(uuid);
DROP FUNCTION wf._fenced(uuid, text, bigint, wf.task_status[]);
DROP FUNCTION wf._lock_objective_of(uuid);

DROP TRIGGER tasks_a_cap ON wf.tasks;
DROP FUNCTION wf.task_cap_guard();
DROP TRIGGER tasks_z_stamp_actor ON wf.tasks;
DROP FUNCTION wf.task_stamp_actor();
DROP FUNCTION wf._set_actor(text, text);
DROP FUNCTION wf._actor();

DROP TABLE wf.usage_records;
DROP TABLE wf.tool_operations;
DROP FUNCTION wf.tool_operation_guard();
DROP TYPE wf.op_status;
DROP TABLE wf.task_checkpoints;
DROP TABLE wf.verdicts;
DROP TABLE wf.task_outputs;
DROP TABLE wf.plans;

ALTER FUNCTION wf.dependency_before_insert() SECURITY INVOKER;
