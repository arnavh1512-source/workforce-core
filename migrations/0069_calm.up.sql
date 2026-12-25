-- 0069: "Seasons and small fun", a choice each person makes, and the company's starting one (ADR-0082).
--   * 'on', 'quiet' (still pictures only) or 'off'. A person who never chose follows the company; a
--     company that never chose is 'on'.
--   * start_in is room for a later choice (start in the town or on the simple desk). Nothing reads it yet.
--   * ws_look also says which departments have an agent working now, for the lamp on the building.
-- Rollback: the matching down file.
CREATE TABLE wf.ws_look (
  user_id   uuid PRIMARY KEY,
  company   text NOT NULL,
  choice    text CHECK (choice IN ('on', 'quiet', 'off')),
  start_in  text CHECK (start_in IN ('town', 'desk')),
  FOREIGN KEY (user_id, company) REFERENCES wf.ws_users (id, company) ON DELETE CASCADE
);
CREATE TABLE wf.ws_look_company (
  company   text PRIMARY KEY REFERENCES wf.ws_companies (project_id) ON DELETE CASCADE,
  choice    text CHECK (choice IN ('on', 'quiet', 'off')),
  start_in  text CHECK (start_in IN ('town', 'desk'))
);

CREATE FUNCTION wf.ws_look(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_mine text; v_company text;
BEGIN
  SELECT l.choice INTO v_mine FROM wf.ws_look l WHERE l.user_id = me.id;
  v_company := COALESCE((SELECT c.choice FROM wf.ws_look_company c WHERE c.company = me.company), 'on');
  RETURN jsonb_build_object('choice', COALESCE(v_mine, v_company), 'company', v_company,
    -- A member is not told that an admin's own request is running.
    'working', (SELECT COALESCE(jsonb_agg(DISTINCT a.department), '[]') FROM wf.ws_asks a JOIN wf.ws_users u ON u.id = a.asked_by
                 WHERE a.company = me.company AND wf._ws_in_department(me, a.department) AND (me.is_admin OR NOT u.is_admin)
                   AND (a.state = 'working' OR EXISTS (SELECT 1 FROM wf.ws_jobs j WHERE j.ask_id = a.id AND j.state = 'working'))));
END $$;

CREATE FUNCTION wf.ws_look_set(p_token_hash text, p_choice text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  IF p_choice IS NULL OR p_choice NOT IN ('on', 'quiet', 'off') THEN RAISE EXCEPTION 'choose on, quiet or off' USING ERRCODE = 'WF153'; END IF;
  INSERT INTO wf.ws_look (user_id, company, choice) VALUES (me.id, me.company, p_choice)
  ON CONFLICT (user_id) DO UPDATE SET choice = EXCLUDED.choice;
END $$;

CREATE FUNCTION wf.ws_look_company_set(p_token_hash text, p_choice text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF p_choice IS NULL OR p_choice NOT IN ('on', 'quiet', 'off') THEN RAISE EXCEPTION 'choose on, quiet or off' USING ERRCODE = 'WF153'; END IF;
  INSERT INTO wf.ws_look_company (company, choice) VALUES (me.company, p_choice)
  ON CONFLICT (company) DO UPDATE SET choice = EXCLUDED.choice;
END $$;

REVOKE ALL ON FUNCTION wf.ws_look(text), wf.ws_look_set(text, text), wf.ws_look_company_set(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_look(text), wf.ws_look_set(text, text), wf.ws_look_company_set(text, text) TO wf_member;
