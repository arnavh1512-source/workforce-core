-- 0068: the town on the company site (ADR-0083). One function the site asks every dozen seconds: how things
-- stand for this person now. It only reads. What each page would not show this person is not in it, and it
-- holds no question, no answer, no money and nobody's email.
-- Rollback: the matching down file.

-- What the function looks up every time, by company.
CREATE INDEX ws_asks_company_state ON wf.ws_asks (company, state, created_at DESC);
CREATE INDEX ws_results_company_new ON wf.ws_results (company, department) WHERE status = 'new' AND removed_at IS NULL;
CREATE INDEX ws_parcels_company_recent ON wf.ws_parcels (company, sent_at DESC, id DESC);

-- Where a request stands and why it waits: the words of wf._rs_line (0052), worked out so that each lookup
-- goes by an index. wf._rs_line reads every errand of the company for each request, which is fine for a page
-- and not for something asked every dozen seconds. The test compares the two.
CREATE FUNCTION wf._tw_line(a wf.ws_asks) RETURNS TABLE (state text, why text)
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT CASE WHEN j.state = 'failed' THEN 'failed' WHEN j.reason = 'nothing_new' THEN 'nothing_new'
              WHEN (a).state <> 'done' THEN (a).state
              WHEN e.state = 'delivered' THEN 'arrived' WHEN e.state = 'returned' THEN 'sent_back' WHEN e.state = 'withdrawn' THEN 'cancelled' ELSE 'being_carried' END,
         CASE WHEN j.state = 'failed' THEN j.reason
              WHEN j.id IS NULL AND (a).about_result IS NOT NULL AND (a).state = 'asked' THEN 'no_answerer'
              WHEN j.state = 'waiting' AND (a).state = 'asked' THEN CASE WHEN wf._stopped((a).company) THEN 'stopped' WHEN (a).practice THEN 'queued' ELSE COALESCE(wf._wr_missing((a).company, j.kind), 'queued') END END
    FROM (SELECT 1) one
    LEFT JOIN wf.ws_jobs j ON j.ask_id = (a).id
    LEFT JOIN LATERAL (
      SELECT x.state FROM (
        SELECT o.state, o.created_at FROM wf.ws_errands o
         WHERE (a).state = 'done' AND o.company = (a).company AND o.maker = 'ask' AND o.ref = (a).id::text || '/' || (a).returns
        UNION ALL
        SELECT o.state, o.created_at FROM wf.ws_job_made m JOIN wf.ws_errands o ON o.company = m.company AND o.maker = m.maker AND o.ref = m.ref
         WHERE (a).state = 'done' AND m.job_id = j.id AND m.company = (a).company AND m.maker <> 'ask') x
       ORDER BY (x.state = 'delivered') DESC, x.created_at DESC LIMIT 1) e ON true
$$;
REVOKE ALL ON FUNCTION wf._tw_line(wf.ws_asks) FROM PUBLIC;

CREATE FUNCTION wf.ws_town(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users; v_seen timestamptz; v_mine text[]; v_member text[]; v_practice uuid[]; v_key text;
BEGIN
  -- Reading the town is not using the site: the session ages as if nothing had asked, so a screen left open
  -- is signed out like any other. The row is held so that nothing else's use of it is undone.
  SELECT s.last_seen INTO v_seen FROM wf.ws_sessions s WHERE s.token_hash = p_token_hash FOR NO KEY UPDATE;
  me := wf._ws_me(p_token_hash);
  UPDATE wf.ws_sessions SET last_seen = v_seen WHERE token_hash = p_token_hash;

  -- Asked once, of the same helper as every page, so that whatever closes a department there closes it here.
  v_mine := ARRAY(SELECT d.slug FROM wf.ws_departments d WHERE d.company = me.company AND d.slug <> 'outcome' AND wf._ws_in_department(me, d.slug) ORDER BY d.position);
  -- File names only of departments the person is a member of: for an admin looking elsewhere the pages record
  -- the look, and this never does.
  v_member := ARRAY(SELECT m.department FROM wf.ws_memberships m WHERE m.user_id = me.id AND m.department = ANY (v_mine));
  v_practice := ARRAY(SELECT e.id FROM wf.ws_asks a JOIN wf.ws_errands e ON e.company = a.company AND e.maker = 'ask' AND e.ref = a.id::text || '/' || a.returns
                       WHERE a.company = me.company AND a.practice);
  -- How the company's AI key stands, in one word. No part of the key, nor when or by whom.
  v_key := COALESCE((SELECT CASE k.status WHEN 'untested' THEN 'set' ELSE k.status END FROM wf.ws_ai_keys k WHERE k.company = me.company), 'missing');

  -- Who sees a request is decided as on the Outcome page (wf.ws_outcome): the open ones, and the newest finished.
  RETURN (
  WITH open_asks AS (
    SELECT o.id, o.department, o.state, o.advisor, o.created_at FROM wf.ws_asks o
     WHERE o.company = me.company AND o.state IN ('asked', 'working') AND NOT o.practice AND o.department = ANY (v_mine)
       AND (NOT o.admins_only OR me.is_admin OR o.asked_by = me.id) AND (me.is_admin OR NOT (o.advisor AND o.schedule_id IS NOT NULL))
       AND (o.about_result IS NULL OR EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = o.about_result AND r.department = ANY (v_mine) AND (NOT r.admins_only OR me.is_admin)))),
  done_asks AS (
    SELECT o.id FROM wf.ws_asks o
     WHERE o.company = me.company AND o.state = 'done' AND NOT o.practice AND o.department = ANY (v_mine)
       AND (NOT o.admins_only OR me.is_admin OR o.asked_by = me.id) AND (me.is_admin OR NOT (o.advisor AND o.schedule_id IS NOT NULL))
       AND (o.about_result IS NULL OR EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = o.about_result AND r.department = ANY (v_mine) AND (NOT r.admins_only OR me.is_admin)))
     ORDER BY o.created_at DESC LIMIT 15)
  SELECT jsonb_build_object(
    'admin', me.is_admin,
    'aiKey', v_key,
    -- The first three things to do, for an admin who has not closed the list: each as things stand, not as ticked.
    'setup', CASE WHEN me.is_admin AND NOT EXISTS (SELECT 1 FROM wf.ws_tour t WHERE t.user_id = me.id AND t.checklist_dismissed) THEN jsonb_build_object(
      'key', v_key IN ('set', 'working'),
      'files', EXISTS (SELECT 1 FROM wf.ws_files f WHERE f.company = me.company AND f.state = 'active'),
      'people', EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.company = me.company AND u.id <> me.id AND u.status <> 'disabled'
                          AND (u.is_admin OR EXISTS (SELECT 1 FROM wf.ws_memberships m WHERE m.user_id = u.id)))) END,
    'stopped', wf._stopped(me.company),
    'outage', (SELECT o.body FROM wf.ws_help_outages o WHERE o.cleared_at IS NULL LIMIT 1),
    'warnings', (SELECT count(*) FROM wf.ws_notices n WHERE n.user_id = me.id AND n.security AND n.dismissed_at IS NULL),
    'waiting', jsonb_build_object(
      'suggestions', (SELECT count(*) FROM wf.ws_suggestions s WHERE s.company = me.company AND s.state = 'waiting'
                        AND (s.only_for = me.id OR (s.only_for IS NULL AND s.department = ANY (v_mine)))),
      'questions', (SELECT count(*) FROM wf.ws_questions q WHERE q.company = me.company AND q.state = 'open' AND q.released_at IS NOT NULL
                        AND (q.snoozed_until IS NULL OR q.snoozed_until <= clock_timestamp())
                        AND (q.only_for = me.id OR (q.only_for IS NULL AND q.department = ANY (v_mine))))),
    'departments', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name,
               -- Ambrose's work is the whole company's: it is at the Town Hall, not in the department it is filed under.
               'working', (SELECT count(*) FROM open_asks a WHERE a.department = d.slug AND NOT a.advisor AND a.state = 'working'),
               'waiting', (SELECT count(*) FROM open_asks a WHERE a.department = d.slug AND NOT a.advisor AND a.state = 'asked'),
               'newResults', (SELECT count(*) FROM wf.ws_results r WHERE r.company = me.company AND r.department = d.slug AND r.status = 'new' AND r.removed_at IS NULL
                                AND (NOT r.admins_only OR me.is_admin) AND r.errand_id <> ALL (v_practice)),
               'newParcels', (SELECT count(*) FROM wf.ws_parcels p WHERE p.company = me.company AND p.to_department = d.slug AND p.status = 'new'),
               'files', (SELECT count(*) FROM wf.ws_files f WHERE f.company = me.company AND f.department = d.slug AND f.state = 'active'),
               'wanted', (SELECT count(*) FROM wf.ws_wanted w JOIN wf.ws_wanted_targets t ON t.wanted_id = w.id
                           WHERE w.company = me.company AND w.state = 'open' AND t.department = d.slug AND t.answer IS NULL AND NOT wf._ws_wanted_stale(w))
             ) ORDER BY d.position), '[]')
        FROM wf.ws_departments d WHERE d.company = me.company AND d.slug = ANY (v_mine)),
    -- At most 40 open requests, what is being worked on first, and the finished ones above.
    'requests', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'department', a.department, 'advisor', a.advisor,
               'state', l.state, 'why', l.why, 'at', a.created_at) ORDER BY a.created_at DESC, a.id), '[]')
        FROM (SELECT x.* FROM wf.ws_asks x WHERE x.id IN ((SELECT o.id FROM open_asks o ORDER BY (o.state = 'working') DESC, o.created_at DESC LIMIT 40)
                                                         UNION ALL SELECT d.id FROM done_asks d)) a
        CROSS JOIN LATERAL wf._tw_line(a::wf.ws_asks) l),
    'results', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'department', r.department, 'title', r.title, 'status', r.status, 'at', r.arrived_at,
               'standIn', wf._wr_stand_in(r.errand_id)) ORDER BY r.arrived_at DESC, r.id DESC), '[]')
        FROM (SELECT * FROM wf.ws_results o WHERE o.company = me.company AND o.removed_at IS NULL AND o.department = ANY (v_mine)
                 AND (NOT o.admins_only OR me.is_admin) AND o.errand_id <> ALL (v_practice)
               ORDER BY o.arrived_at DESC, o.id DESC LIMIT 24) r),
    'parcels', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'from', p.from_department, 'to', p.to_department, 'kind', p.kind, 'status', p.status, 'at', p.sent_at,
               'title', CASE WHEN p.from_department = ANY (v_member) OR p.to_department = ANY (v_member) THEN p.title END) ORDER BY p.sent_at DESC, p.id DESC), '[]')
        FROM (SELECT * FROM wf.ws_parcels o WHERE o.company = me.company AND o.status <> 'withdrawn'
                 AND (o.from_department = ANY (v_mine) OR o.to_department = ANY (v_mine))
                 AND (o.status = 'new' OR o.sent_at > clock_timestamp() - interval '14 days')
               ORDER BY o.sent_at DESC, o.id DESC LIMIT 30) p),
    -- The newest five of each department the person is in.
    'files', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'department', f.department, 'name', f.name, 'at', f.added_at) ORDER BY f.added_at DESC, f.id DESC), '[]')
        FROM unnest(v_member) AS m(slug)
        CROSS JOIN LATERAL (SELECT * FROM wf.ws_files o WHERE o.company = me.company AND o.department = m.slug AND o.state = 'active'
                             ORDER BY o.added_at DESC, o.id DESC LIMIT 5) f)));
END $$;

REVOKE ALL ON FUNCTION wf.ws_town(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wf.ws_town(text) TO wf_member;
