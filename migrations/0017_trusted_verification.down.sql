-- Rollback of 0017: the batch 2 gates and anything recorded through them.
-- Gates and verdicts are append-only for every role; the schema owner lifts
-- the guards only for this rollback.
ALTER TABLE wf.verdicts DISABLE TRIGGER verdicts_append_only;
ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gate_promotion_requests WHERE gate IN ('quorum', 'real_check', 'verifier_independence');
DELETE FROM wf.verdicts WHERE gate IN ('quorum', 'real_check', 'verifier_independence');
DELETE FROM wf.gates WHERE id IN ('quorum', 'real_check', 'verifier_independence');
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
ALTER TABLE wf.verdicts ENABLE TRIGGER verdicts_append_only;
