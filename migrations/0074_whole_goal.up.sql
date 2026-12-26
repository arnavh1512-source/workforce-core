-- 0074: the whole goal for the department's agent (ADR-0092). The request made from a goal keeps its short
-- start (wf._gl_send, 0061), which is what people see. The runner reads the whole goal of the job's own
-- request and hands it to the agent as a document. A department still gets its own task only.
-- Rollback: the matching down file.

-- NULL unless the job's request is a goal's and the goal was cut. 1200 is the cut of wf._gl_send.
CREATE FUNCTION wf.wr_goal_words(p_job uuid, p_fence bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE j wf.ws_jobs := wf._wr_job(p_job, p_fence);
BEGIN
  IF j.kind <> 'role' THEN RETURN NULL; END IF;
  PERFORM wf._stop_guard(j.company);
  RETURN (SELECT g.words FROM wf.ws_asks a
      JOIN wf.ws_goal_parts p ON p.id = a.goal_part AND p.company = a.company
      JOIN wf.ws_goals g ON g.id = p.goal_id AND g.company = p.company
    WHERE a.id = j.ask_id AND a.company = j.company AND length(g.words) > 1200);
END $$;

REVOKE ALL ON FUNCTION wf.wr_goal_words(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.wr_goal_words(uuid, bigint) TO wf_runner;
