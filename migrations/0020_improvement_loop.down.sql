-- Rollback of 0020.
DROP FUNCTION wf.objective_run_versions(uuid, text, bigint);
DROP FUNCTION wf.resample_heldout(text, integer);
DROP FUNCTION wf.active_improvements(text);
DROP FUNCTION wf.record_run_versions(uuid, text, bigint, jsonb);
DROP FUNCTION wf.improvement_apply_by_operator(bigint, text, text);
DROP FUNCTION wf.improvement_decide(bigint, text, text, text);
DROP FUNCTION wf.heldout_counts();
DROP TABLE wf.task_run_versions;
DROP TABLE wf.improvement_changes;
DROP FUNCTION wf.improvement_change_guard();
DROP TABLE wf.improvement_artifacts;
DROP FUNCTION wf.improvement_artifact_guard();
DROP TABLE wf.eval_heldout;
DROP TABLE wf.eval_cases;
DROP TABLE wf.improvement_failures;
