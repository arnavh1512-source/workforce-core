-- 0031: a heartbeat may not extend a lease beyond the limit a claim has (3600 s).
-- Rollback: 0031_heartbeat_bounds.down.sql restores the 0004 body.
CREATE OR REPLACE FUNCTION wf.heartbeat(p_task uuid, p_worker text, p_fence bigint, p_lease_seconds numeric) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf AS $$
DECLARE t wf.tasks%ROWTYPE; cancel_requested timestamptz;
BEGIN
  PERFORM wf._set_actor('heartbeat', p_worker);
  SELECT * INTO t FROM wf.tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lost'; END IF;
  SELECT o.cancel_requested_at INTO cancel_requested FROM wf.objectives o WHERE o.id = t.objective_id;
  IF t.status = 'CANCELLED' OR cancel_requested IS NOT NULL THEN RETURN 'cancelled'; END IF;
  IF t.fence_token IS DISTINCT FROM p_fence OR t.lease_owner IS DISTINCT FROM p_worker
     OR t.status NOT IN ('CLAIMED','IN_PROGRESS') OR t.lease_expires_at <= clock_timestamp() THEN
    RETURN 'lost';
  END IF;
  -- Keep lost/cancelled responses above authoritative even for a bad duration.
  -- Bound renewals like claims so a crashed worker cannot strand a task.
  IF p_lease_seconds IS NULL OR p_lease_seconds < 0.000001 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease must be between 1 microsecond and 3600 seconds' USING ERRCODE = 'WF072';
  END IF;
  UPDATE wf.tasks SET lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds) WHERE id = p_task;
  RETURN 'ok';
END $$;
