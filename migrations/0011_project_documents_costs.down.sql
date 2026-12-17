-- Rollback of 0011: drop everything it created.
DROP FUNCTION wf.objective_verdicts(uuid, text, bigint);
DROP FUNCTION wf.objective_spend(uuid, text, bigint);
DROP FUNCTION wf.record_tool_cost(uuid, text, bigint, text, numeric, jsonb);
DROP FUNCTION wf.document_list(uuid, text, bigint, text, text);
DROP FUNCTION wf.document_get(uuid, text, bigint, text, text, integer);
DROP FUNCTION wf.document_put(uuid, text, bigint, text, text, integer, jsonb, text);
DROP TABLE wf.tool_costs;
DROP TABLE wf.project_documents;
