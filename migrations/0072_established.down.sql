-- Back to 0063's kinds. A company that chose one of the newer ones is moved to "other".
UPDATE wf.ws_business_kinds SET kind = 'other'
 WHERE kind IN ('manufacturing', 'distribution', 'consumer_brand', 'export_import', 'it_services', 'construction', 'logistics', 'pharma_supply', 'education');
ALTER TABLE wf.ws_business_kinds DROP CONSTRAINT ws_business_kinds_kind_check;
ALTER TABLE wf.ws_business_kinds ADD CONSTRAINT ws_business_kinds_kind_check CHECK (kind IN (
  'online_shop', 'counter_shop', 'clinic', 'restaurant', 'workshop', 'wholesaler', 'services', 'coaching', 'real_estate', 'other'));

CREATE OR REPLACE FUNCTION wf.ws_business_set(p_token_hash text, p_kind text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF COALESCE(p_kind IN ('online_shop', 'counter_shop', 'clinic', 'restaurant', 'workshop', 'wholesaler', 'services', 'coaching', 'real_estate', 'other'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'that is not a kind of business' USING ERRCODE = 'WF153';
  END IF;
  RETURN wf._nw_business_put(me, p_kind, NULL);
END $$;

-- ws_outcome as 0064 had it.
DROP INDEX wf.ws_asks_company_newest;
CREATE OR REPLACE FUNCTION wf.ws_outcome(p_token_hash text, p_department text, p_kind text, p_query text, p_from date, p_to date, p_before uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_q text := lower(btrim(COALESCE(p_query, '')));
BEGIN
  IF p_department IS NOT NULL THEN
    PERFORM wf._ws_require_department(me, p_department);
    PERFORM wf._ws_note_admin_view(me, p_department);
  END IF;
  IF length(v_q) > 200 THEN RAISE EXCEPTION 'a search is 200 characters at most' USING ERRCODE = 'WF153'; END IF;
  RETURN (
    WITH mine AS (
      SELECT r AS r, r.arrived_at, r.id FROM wf.ws_results r
       WHERE r.company = me.company AND r.removed_at IS NULL AND wf._rs_may(me, r.department, r.admins_only)),
    page AS (
      SELECT m.* FROM mine m
       WHERE (p_department IS NULL OR (m.r).department = p_department) AND (p_kind IS NULL OR (m.r).kind = p_kind)
         -- A long number is masked before it is searched, so a search cannot confirm a masked one.
         AND (v_q = '' OR position(v_q IN lower(regexp_replace((m.r).title || ' ' || COALESCE((m.r).edited->>'answer', (m.r).answer), '\d( ?\d){5,}', 'X', 'g'))) > 0)
         AND (p_from IS NULL OR m.arrived_at >= p_from) AND (p_to IS NULL OR m.arrived_at < p_to + 1)
         AND (p_before IS NULL OR (m.arrived_at, m.id) < (SELECT b.arrived_at, b.id FROM mine b WHERE b.id = p_before))
       ORDER BY m.arrived_at DESC, m.id DESC LIMIT 51)
    SELECT jsonb_build_object(
      'results', (SELECT COALESCE(jsonb_agg(wf._rs_row(x.r) ORDER BY x.arrived_at DESC, x.id DESC), '[]') FROM (SELECT * FROM page ORDER BY arrived_at DESC, id DESC LIMIT 50) x),
      'more', (SELECT count(*) > 50 FROM page),
      -- Shelves: only departments I may open, counted over what I may see.
      'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name,
                          'count', (SELECT count(*) FROM mine m WHERE (m.r).department = d.slug),
                          'new', (SELECT count(*) FROM mine m WHERE (m.r).department = d.slug AND (m.r).status = 'new')) ORDER BY d.position), '[]')
                        FROM wf.ws_departments d WHERE d.company = me.company AND d.slug <> 'outcome' AND wf._ws_in_department(me, d.slug)),
      'asks', (SELECT COALESCE(jsonb_agg(wf._rs_line(x) ORDER BY x.created_at DESC), '[]') FROM (
                 SELECT a.* FROM wf.ws_asks a WHERE a.company = me.company AND wf._ws_in_department(me, a.department)
                    AND (NOT a.admins_only OR me.is_admin OR a.asked_by = me.id)
                    AND (me.is_admin OR NOT (a.advisor AND a.schedule_id IS NOT NULL))
                    AND (p_department IS NULL OR a.department = p_department)
                    AND (a.about_result IS NULL OR EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = a.about_result AND wf._rs_may(me, r.department, r.admins_only)))
                  ORDER BY a.created_at DESC LIMIT 20) x),
      'testCompany', (SELECT c.own_test FROM wf.ws_companies c WHERE c.project_id = me.company)));
END $$;

-- _wo_months as 0058 had it.
CREATE OR REPLACE FUNCTION wf._wo_months(p_company text, p_departments text[], p_admins_too boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.month DESC), '[]') FROM (
    SELECT wf._wo_month(r.arrived_at) AS month, count(*) AS answers, count(w.id) AS said, COALESCE(sum(w.minutes), 0) AS minutes,
           COALESCE(sum(w.money_paise) FILTER (WHERE w.money_kind = 'saved' AND w.confirmed_by IS NOT NULL), 0) AS "savedPaise",
           COALESCE(sum(w.money_paise) FILTER (WHERE w.money_kind = 'earned' AND w.confirmed_by IS NOT NULL), 0) AS "earnedPaise"
      FROM wf.ws_results r LEFT JOIN wf.ws_worth w ON w.result_id = r.id AND w.ended_at IS NULL
     WHERE r.company = p_company AND wf._wo_real(r) AND (p_departments IS NULL OR r.department = ANY (p_departments)) AND (p_admins_too OR NOT r.admins_only)
     GROUP BY 1) m
$$;

-- _ow_asks as 0067 had it.
CREATE OR REPLACE FUNCTION wf._ow_asks(p_company text, p_since timestamptz)
RETURNS TABLE (department text, at timestamptz, outcome text, reason text, seconds numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT a.department, a.created_at,
         CASE WHEN j.state = 'failed' AND j.reason IS DISTINCT FROM 'cancelled' AND j.reason IS DISTINCT FROM 'restored' THEN 'failed'
              WHEN j.state = 'failed' OR a.state = 'cancelled' THEN 'cancelled'
              WHEN a.state = 'done' THEN 'finished' ELSE 'waiting' END,
         j.reason,
         (SELECT extract(epoch FROM min(r.arrived_at) - a.created_at) FROM wf.ws_errands e JOIN wf.ws_results r ON r.errand_id = e.id
           WHERE e.company = a.company AND ((e.maker = 'ask' AND e.ref = a.id::text || '/' || a.returns)
              OR EXISTS (SELECT 1 FROM wf.ws_job_made m WHERE m.job_id = j.id AND m.company = e.company AND m.maker = e.maker AND m.ref = e.ref)))
    FROM wf.ws_asks a LEFT JOIN wf.ws_jobs j ON j.ask_id = a.id
   WHERE a.company = p_company AND a.created_at >= p_since AND NOT a.practice
$$;
