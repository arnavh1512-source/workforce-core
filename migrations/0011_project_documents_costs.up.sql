-- 0011: project-scoped documents, tool costs, and fenced reads of an
-- objective's spend and verdicts. See ADR-0024.
--   * project_documents: versioned, immutable documents per project (for the
--     BI domain, a project is a client: reports, rendered pages, cost and
--     quality logs). The project is never a parameter: every function derives
--     it from the task the caller holds, so a task can only reach its own
--     project's documents. Writes name the version they read (WF098 on
--     conflict, never a silent overwrite).
--   * tool_costs: append-only cost of outside calls made by tools, per task.
--   * objective_spend / objective_verdicts: what a worker may read about its
--     own objective (model spend, tool spend, verdicts), fenced.
-- Rollback: 0011_project_documents_costs.down.sql.

CREATE TABLE wf.project_documents (
  project_id   text NOT NULL,
  kind         text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,40}$'),
  key          text NOT NULL CHECK (key ~ '^[A-Za-z0-9._:/-]{1,200}$'),
  version      integer NOT NULL CHECK (version >= 1),
  content      jsonb NOT NULL CHECK (pg_column_size(content) <= 2097152),
  checksum     text NOT NULL,
  trust        text NOT NULL CHECK (trust IN ('trusted','untrusted')),
  objective_id uuid NOT NULL REFERENCES wf.objectives(id),
  source_task  uuid NOT NULL REFERENCES wf.tasks(id),
  fence_token  bigint NOT NULL,
  worker       text NOT NULL,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, kind, key, version)
);
CREATE TRIGGER project_documents_immutable BEFORE UPDATE OR DELETE ON wf.project_documents FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

CREATE TABLE wf.tool_costs (
  id           bigserial PRIMARY KEY,
  objective_id uuid NOT NULL REFERENCES wf.objectives(id),
  task_id      uuid NOT NULL REFERENCES wf.tasks(id),
  project_id   text NOT NULL,
  tool         text NOT NULL CHECK (tool ~ '^[a-z][a-z0-9_]{0,63}$'),
  cost_usd     numeric(14,8) NOT NULL CHECK (cost_usd >= 0),
  detail       jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(detail) <= 8192),
  fence_token  bigint NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX tool_costs_objective_idx ON wf.tool_costs (objective_id);
CREATE TRIGGER tool_costs_append_only BEFORE UPDATE OR DELETE ON wf.tool_costs FOR EACH ROW EXECUTE FUNCTION wf.reject_mutation();

CREATE FUNCTION wf.document_put(p_task uuid, p_worker text, p_fence bigint, p_kind text, p_key text,
                                p_expected_version integer, p_content jsonb, p_trust text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; head integer;
BEGIN
  PERFORM wf._set_actor('document_put', p_worker);
  PERFORM wf._lock_objective_of(p_task);
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  -- Serialise writers of one document key within the project.
  PERFORM pg_advisory_xact_lock(hashtextextended('wf.doc:' || t.project_id || ':' || p_kind || ':' || p_key, 0));
  SELECT COALESCE(max(version), 0) INTO head FROM wf.project_documents
   WHERE project_id = t.project_id AND kind = p_kind AND key = p_key;
  IF head <> p_expected_version THEN
    RAISE EXCEPTION 'write conflict on document %/%: expected version %, current version %', p_kind, p_key, p_expected_version, head
      USING ERRCODE = 'WF098', DETAIL = json_build_object('current_version', head)::text;
  END IF;
  INSERT INTO wf.project_documents (project_id, kind, key, version, content, checksum, trust, objective_id, source_task, fence_token, worker, created_by)
  VALUES (t.project_id, p_kind, p_key, head + 1, p_content, md5(p_content::text), p_trust, t.objective_id, p_task, p_fence, p_worker, wf._actor());
  RETURN head + 1;
END $$;

-- Read a document of the caller's own project (default: latest version).
CREATE FUNCTION wf.document_get(p_task uuid, p_worker text, p_fence bigint, p_kind text, p_key text, p_version integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; d wf.project_documents%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  SELECT * INTO d FROM wf.project_documents
   WHERE project_id = t.project_id AND kind = p_kind AND key = p_key AND (p_version IS NULL OR version = p_version)
   ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('kind', d.kind, 'key', d.key, 'version', d.version, 'content', d.content, 'checksum', d.checksum,
                            'trust', d.trust, 'objectiveId', d.objective_id, 'sourceTask', d.source_task, 'createdAt', d.created_at);
END $$;

CREATE FUNCTION wf.document_list(p_task uuid, p_worker text, p_fence bigint, p_kind text, p_key_prefix text DEFAULT '')
RETURNS TABLE (key text, version integer, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  RETURN QUERY SELECT DISTINCT ON (d.key) d.key, d.version, d.created_at FROM wf.project_documents d
                WHERE d.project_id = t.project_id AND d.kind = p_kind AND starts_with(d.key, COALESCE(p_key_prefix, ''))
                ORDER BY d.key, d.version DESC LIMIT 500;
END $$;

CREATE FUNCTION wf.record_tool_cost(p_task uuid, p_worker text, p_fence bigint, p_tool text, p_cost_usd numeric, p_detail jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; id_ bigint;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['IN_PROGRESS']::wf.task_status[]);
  INSERT INTO wf.tool_costs (objective_id, task_id, project_id, tool, cost_usd, detail, fence_token)
  VALUES (t.objective_id, p_task, t.project_id, p_tool, p_cost_usd, COALESCE(p_detail, '{}'), p_fence)
  RETURNING id INTO id_;
  RETURN id_;
END $$;

-- Model and tool spend of the caller's own objective, with the record ids.
CREATE FUNCTION wf.objective_spend(p_task uuid, p_worker text, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  RETURN jsonb_build_object(
    'objectiveId', t.objective_id,
    'usage', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'agent', u.agent, 'model', u.model, 'costUsd', u.cost_usd::text) ORDER BY u.id)
                         FROM wf.usage_records u WHERE u.objective_id = t.objective_id), '[]'),
    'toolCosts', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'tool', c.tool, 'costUsd', c.cost_usd::text) ORDER BY c.id)
                             FROM wf.tool_costs c WHERE c.objective_id = t.objective_id), '[]'));
END $$;

-- Verdicts on the caller's own objective's tasks (for the quality log).
CREATE FUNCTION wf.objective_verdicts(p_task uuid, p_worker text, p_fence bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE;
BEGIN
  t := wf._fenced(p_task, p_worker, p_fence, ARRAY['CLAIMED','IN_PROGRESS']::wf.task_status[]);
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', v.id, 'taskId', v.task_id, 'outputVersion', v.output_version, 'gate', v.gate,
                                                       'enforced', v.enforced, 'decision', v.decision, 'failedCriteria', to_jsonb(v.failed_criteria),
                                                       'reasons', v.reasons, 'createdAt', v.created_at) ORDER BY v.id)
                     FROM wf.verdicts v JOIN wf.tasks x ON x.id = v.task_id WHERE x.objective_id = t.objective_id), '[]');
END $$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA wf FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  wf.document_put(uuid, text, bigint, text, text, integer, jsonb, text),
  wf.document_get(uuid, text, bigint, text, text, integer),
  wf.document_list(uuid, text, bigint, text, text),
  wf.record_tool_cost(uuid, text, bigint, text, numeric, jsonb),
  wf.objective_spend(uuid, text, bigint),
  wf.objective_verdicts(uuid, text, bigint)
TO wf_worker;
GRANT SELECT ON wf.project_documents, wf.tool_costs TO wf_orchestrator, wf_human;
