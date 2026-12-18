-- Rollback of 0021.
DROP FUNCTION wf.rule_lock(text);
DROP FUNCTION wf.lock_rules(text, text, text);
DROP TABLE wf.rule_locks;
DROP FUNCTION wf.rule_locks_guard();
ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gates WHERE id IN ('sandbox_required', 'locked_rules');
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
