-- 0022: one owner, exactly once (add-on batch A; ADR-0028).
--   * wf.ownerships: one owner per (scope, project, key) at a time: a lead, or
--     a client's lane for irreversible actions. An owner holds a lease and a
--     fence token, like a task claim (ADR-0003, ADR-0015). An owner that goes
--     silent past its lease is replaced; the fence goes up, so anything the old
--     owner tries later is refused.
--   * wf.ownership_completions: a key completes once; only the current owner can
--     complete it.
-- Rollback: 0022_ownership.down.sql.
CREATE TABLE wf.ownerships (
  scope       text NOT NULL CHECK (scope ~ '^[a-z][a-z0-9_]{0,39}$'),
  project_id  text NOT NULL CHECK (length(project_id) BETWEEN 1 AND 200),
  key         text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  owner       text,
  fence       bigint NOT NULL DEFAULT 0,
  expires_at  timestamptz,
  PRIMARY KEY (scope, project_id, key),
  CHECK ((owner IS NULL) = (expires_at IS NULL))
);

CREATE TABLE wf.ownership_completions (
  scope        text NOT NULL,
  project_id   text NOT NULL,
  key          text NOT NULL,
  owner        text NOT NULL,
  fence        bigint NOT NULL,
  result       jsonb,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (scope, project_id, key)
);

CREATE FUNCTION wf.ownership_completions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, wf AS $$
BEGIN
  RAISE EXCEPTION 'ownership completions are append-only' USING ERRCODE = 'WF107';
END $$;
CREATE TRIGGER ownership_completions_append_only BEFORE UPDATE OR DELETE ON wf.ownership_completions
  FOR EACH ROW EXECUTE FUNCTION wf.ownership_completions_guard();

-- Claim: returns the new fence, or NULL while another owner's lease is live,
-- or when the key is already complete. Taking over from an expired owner is audited.
CREATE FUNCTION wf.own_claim(p_scope text, p_project text, p_key text, p_owner text, p_ttl_seconds integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE r wf.ownerships%ROWTYPE; f bigint;
BEGIN
  IF p_owner IS NULL OR length(p_owner) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'an owner is required' USING ERRCODE = 'WF104';
  END IF;
  IF p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'ownership lease must be 1 to 3600 seconds' USING ERRCODE = 'WF104';
  END IF;
  INSERT INTO wf.ownerships (scope, project_id, key) VALUES (p_scope, p_project, p_key) ON CONFLICT DO NOTHING;
  SELECT * INTO r FROM wf.ownerships WHERE scope = p_scope AND project_id = p_project AND key = p_key FOR UPDATE;
  -- Checked only after the row lock: a claim that waited on an owner completing must see that completion.
  IF EXISTS (SELECT 1 FROM wf.ownership_completions c WHERE c.scope = p_scope AND c.project_id = p_project AND c.key = p_key) THEN
    RETURN NULL;
  END IF;
  IF r.owner IS NOT NULL AND r.expires_at > clock_timestamp() THEN
    RETURN NULL;
  END IF;
  UPDATE wf.ownerships SET owner = p_owner, fence = fence + 1, expires_at = clock_timestamp() + make_interval(secs => p_ttl_seconds)
   WHERE scope = p_scope AND project_id = p_project AND key = p_key RETURNING fence INTO f;
  IF r.owner IS NOT NULL THEN
    INSERT INTO wf.audit_log (actor, action, subject, detail)
    VALUES (wf._actor(), 'ownership_reassigned', p_scope || ':' || p_project || ':' || p_key,
            jsonb_build_object('from', r.owner, 'to', p_owner, 'old_fence', r.fence, 'new_fence', f, 'expired_at', r.expires_at));
  END IF;
  RETURN f;
END $$;

-- True only for the current owner, with the current fence, before its lease runs out.
CREATE FUNCTION wf.own_check(p_scope text, p_project text, p_key text, p_owner text, p_fence bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
  SELECT EXISTS (SELECT 1 FROM wf.ownerships WHERE scope = p_scope AND project_id = p_project AND key = p_key
                  AND owner = p_owner AND fence = p_fence AND expires_at > clock_timestamp())
$$;

CREATE FUNCTION wf.own_renew(p_scope text, p_project text, p_key text, p_owner text, p_fence bigint, p_ttl_seconds integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'ownership lease must be 1 to 3600 seconds' USING ERRCODE = 'WF104';
  END IF;
  UPDATE wf.ownerships SET expires_at = clock_timestamp() + make_interval(secs => p_ttl_seconds)
   WHERE scope = p_scope AND project_id = p_project AND key = p_key AND owner = p_owner AND fence = p_fence AND expires_at > clock_timestamp();
  RETURN FOUND;
END $$;

CREATE FUNCTION wf.own_release(p_scope text, p_project text, p_key text, p_owner text, p_fence bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  UPDATE wf.ownerships SET owner = NULL, expires_at = NULL
   WHERE scope = p_scope AND project_id = p_project AND key = p_key AND owner = p_owner AND fence = p_fence;
  RETURN FOUND;
END $$;

-- Complete once. Refused for anyone but the live current owner (WF105), and a second time (WF106).
CREATE FUNCTION wf.own_complete(p_scope text, p_project text, p_key text, p_owner text, p_fence bigint, p_result jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
BEGIN
  PERFORM 1 FROM wf.ownerships WHERE scope = p_scope AND project_id = p_project AND key = p_key
     AND owner = p_owner AND fence = p_fence AND expires_at > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not the current owner of %:%:% (fence %)', p_scope, p_project, p_key, p_fence USING ERRCODE = 'WF105';
  END IF;
  INSERT INTO wf.ownership_completions (scope, project_id, key, owner, fence, result) VALUES (p_scope, p_project, p_key, p_owner, p_fence, p_result);
  UPDATE wf.ownerships SET owner = NULL, expires_at = NULL WHERE scope = p_scope AND project_id = p_project AND key = p_key;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION '%:%:% is already complete', p_scope, p_project, p_key USING ERRCODE = 'WF106';
END $$;

REVOKE EXECUTE ON FUNCTION wf.own_claim(text, text, text, text, integer), wf.own_check(text, text, text, text, bigint),
  wf.own_renew(text, text, text, text, bigint, integer), wf.own_release(text, text, text, text, bigint),
  wf.own_complete(text, text, text, text, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.own_claim(text, text, text, text, integer), wf.own_check(text, text, text, text, bigint),
  wf.own_renew(text, text, text, text, bigint, integer), wf.own_release(text, text, text, text, bigint),
  wf.own_complete(text, text, text, text, bigint, jsonb) TO wf_worker, wf_orchestrator;
GRANT SELECT ON wf.ownerships, wf.ownership_completions TO wf_orchestrator, wf_human;
