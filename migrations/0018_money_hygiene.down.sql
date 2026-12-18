-- Rollback of 0018.
DROP VIEW wf.spend_cap_alerts;
DROP FUNCTION wf.spend_totals(uuid);
ALTER TABLE wf.verdicts DISABLE TRIGGER verdicts_append_only;
ALTER TABLE wf.gates DISABLE TRIGGER gates_guard;
DELETE FROM wf.gate_promotion_requests WHERE gate = 'spend_caps';
DELETE FROM wf.verdicts WHERE gate = 'spend_caps';
DELETE FROM wf.gates WHERE id = 'spend_caps';
ALTER TABLE wf.gates ENABLE TRIGGER gates_guard;
ALTER TABLE wf.verdicts ENABLE TRIGGER verdicts_append_only;
