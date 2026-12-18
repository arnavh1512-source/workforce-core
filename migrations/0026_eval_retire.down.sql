-- Rollback of 0026.
DROP FUNCTION wf.retire_eval_case(bigint, text, text);
ALTER TABLE wf.eval_cases DROP COLUMN retire_reason, DROP COLUMN retired_by, DROP COLUMN retired_at;
