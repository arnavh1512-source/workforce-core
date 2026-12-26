-- 0072: made for established companies (decision 57, ADR-0090): their kinds of business, and Outcome
-- that stays quick with much stored work.
-- A company may keep an older kind it chose: it stays readable and can be put back by Undo,
-- but it can no longer be chosen. Rollback: the matching down file.
ALTER TABLE wf.ws_business_kinds DROP CONSTRAINT ws_business_kinds_kind_check;
ALTER TABLE wf.ws_business_kinds ADD CONSTRAINT ws_business_kinds_kind_check CHECK (kind IN (
  'manufacturing', 'distribution', 'consumer_brand', 'export_import', 'it_services', 'construction', 'logistics', 'pharma_supply', 'education', 'other',
  'online_shop', 'counter_shop', 'clinic', 'restaurant', 'workshop', 'wholesaler', 'services', 'coaching', 'real_estate'));

CREATE OR REPLACE FUNCTION wf.ws_business_set(p_token_hash text, p_kind text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_lock(p_token_hash);
BEGIN
  PERFORM wf._ws_admin(me);
  IF COALESCE(p_kind IN ('manufacturing', 'distribution', 'consumer_brand', 'export_import', 'it_services', 'construction', 'logistics', 'pharma_supply', 'education', 'other'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'that is not a kind of business' USING ERRCODE = 'WF153';
  END IF;
  RETURN wf._nw_business_put(me, p_kind, NULL);
END $$;

-- ---- A company with much work (measured with 50,000 requests: every page took seconds) ----
-- ws_outcome, 0064, with the same answers: which departments the person may open is worked out once,
-- not once for every stored row, and the shelves are counted in one pass.
CREATE INDEX ws_asks_company_newest ON wf.ws_asks (company, created_at DESC);

CREATE OR REPLACE FUNCTION wf.ws_outcome(p_token_hash text, p_department text, p_kind text, p_query text, p_from date, p_to date, p_before uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, wf, pg_temp AS $$
DECLARE me wf.ws_users := wf._ws_me(p_token_hash); v_q text := lower(btrim(COALESCE(p_query, ''))); v_mine text[];
BEGIN
  IF p_department IS NOT NULL THEN
    PERFORM wf._ws_require_department(me, p_department);
    PERFORM wf._ws_note_admin_view(me, p_department);
  END IF;
  IF length(v_q) > 200 THEN RAISE EXCEPTION 'a search is 200 characters at most' USING ERRCODE = 'WF153'; END IF;
  v_mine := ARRAY(SELECT d.slug FROM wf.ws_departments d WHERE d.company = me.company AND wf._ws_in_department(me, d.slug));
  RETURN (
    WITH page AS (
      SELECT r AS r, r.arrived_at, r.id FROM wf.ws_results r
       WHERE r.company = me.company AND r.removed_at IS NULL AND r.department = ANY (v_mine) AND (NOT r.admins_only OR me.is_admin)
         AND (p_department IS NULL OR r.department = p_department) AND (p_kind IS NULL OR r.kind = p_kind)
         -- A long number is masked before it is searched, so a search cannot confirm a masked one.
         AND (v_q = '' OR position(v_q IN lower(regexp_replace(r.title || ' ' || COALESCE(r.edited->>'answer', r.answer), '\d( ?\d){5,}', 'X', 'g'))) > 0)
         AND (p_from IS NULL OR r.arrived_at >= p_from) AND (p_to IS NULL OR r.arrived_at < p_to + 1)
         AND (p_before IS NULL OR (r.arrived_at, r.id) < (SELECT b.arrived_at, b.id FROM wf.ws_results b
               WHERE b.id = p_before AND b.company = me.company AND b.removed_at IS NULL AND b.department = ANY (v_mine) AND (NOT b.admins_only OR me.is_admin)))
       ORDER BY r.arrived_at DESC, r.id DESC LIMIT 51),
    shelves AS (
      SELECT r.department, count(*) AS n, count(*) FILTER (WHERE r.status = 'new') AS fresh FROM wf.ws_results r
       WHERE r.company = me.company AND r.removed_at IS NULL AND r.department = ANY (v_mine) AND (NOT r.admins_only OR me.is_admin)
       GROUP BY r.department)
    SELECT jsonb_build_object(
      'results', (SELECT COALESCE(jsonb_agg(wf._rs_row(x.r) ORDER BY x.arrived_at DESC, x.id DESC), '[]') FROM (SELECT * FROM page ORDER BY arrived_at DESC, id DESC LIMIT 50) x),
      'more', (SELECT count(*) > 50 FROM page),
      -- Shelves: only departments I may open, counted over what I may see.
      'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('slug', d.slug, 'name', d.name,
                          'count', COALESCE(s.n, 0), 'new', COALESCE(s.fresh, 0)) ORDER BY d.position), '[]')
                        FROM wf.ws_departments d LEFT JOIN shelves s ON s.department = d.slug
                       WHERE d.company = me.company AND d.slug <> 'outcome' AND d.slug = ANY (v_mine)),
      'asks', (SELECT COALESCE(jsonb_agg(wf._rs_line(x) ORDER BY x.created_at DESC), '[]') FROM (
                 SELECT a.* FROM wf.ws_asks a WHERE a.company = me.company AND a.department = ANY (v_mine)
                    AND (NOT a.admins_only OR me.is_admin OR a.asked_by = me.id)
                    AND (me.is_admin OR NOT (a.advisor AND a.schedule_id IS NOT NULL))
                    AND (p_department IS NULL OR a.department = p_department)
                    AND (a.about_result IS NULL OR EXISTS (SELECT 1 FROM wf.ws_results r WHERE r.id = a.about_result AND wf._rs_may(me, r.department, r.admins_only)))
                  ORDER BY a.created_at DESC LIMIT 20) x),
      'testCompany', (SELECT c.own_test FROM wf.ws_companies c WHERE c.project_id = me.company)));
END $$;

-- 0058's months of "What it was worth" (also read by a department's Ask page), with the same answers:
-- stand-in and practice work are left out by one join, not looked up result by result.
CREATE OR REPLACE FUNCTION wf._wo_months(p_company text, p_departments text[], p_admins_too boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.month DESC), '[]') FROM (
    SELECT wf._wo_month(r.arrived_at) AS month, count(*) AS answers, count(w.id) AS said, COALESCE(sum(w.minutes), 0) AS minutes,
           COALESCE(sum(w.money_paise) FILTER (WHERE w.money_kind = 'saved' AND w.confirmed_by IS NOT NULL), 0) AS "savedPaise",
           COALESCE(sum(w.money_paise) FILTER (WHERE w.money_kind = 'earned' AND w.confirmed_by IS NOT NULL), 0) AS "earnedPaise"
      FROM wf.ws_results r LEFT JOIN wf.ws_worth w ON w.result_id = r.id AND w.ended_at IS NULL
     WHERE r.company = p_company AND r.removed_at IS NULL AND r.status <> 'not_right'
       AND NOT EXISTS (SELECT 1 FROM wf.ws_errands e JOIN wf.ws_job_made jm ON jm.company = e.company AND jm.maker = e.maker AND jm.ref = e.ref
                         JOIN wf.ws_jobs j ON j.id = jm.job_id WHERE e.id = r.errand_id AND j.stand_in)
       AND NOT EXISTS (SELECT 1 FROM wf.ws_errands e JOIN wf.ws_asks a ON a.company = e.company AND e.ref = a.id::text || '/' || a.returns
                        WHERE e.id = r.errand_id AND e.maker = 'ask' AND a.practice)
       AND (p_departments IS NULL OR r.department = ANY (p_departments)) AND (p_admins_too OR NOT r.admins_only)
     GROUP BY 1) m
$$;

-- 0067's requests as the owner's pages count them, with the same answers. It looked through every errand of
-- the company once for every request (50,000 requests: over a minute); now the two ways an errand belongs
-- to a request are each looked up by key.
CREATE OR REPLACE FUNCTION wf._ow_asks(p_company text, p_since timestamptz)
RETURNS TABLE (department text, at timestamptz, outcome text, reason text, seconds numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$
  SELECT a.department, a.created_at,
         CASE WHEN j.state = 'failed' AND j.reason IS DISTINCT FROM 'cancelled' AND j.reason IS DISTINCT FROM 'restored' THEN 'failed'
              WHEN j.state = 'failed' OR a.state = 'cancelled' THEN 'cancelled'
              WHEN a.state = 'done' THEN 'finished' ELSE 'waiting' END,
         j.reason,
         (SELECT extract(epoch FROM min(r.arrived_at) - a.created_at) FROM (
             SELECT e.id FROM wf.ws_errands e WHERE e.company = a.company AND e.maker = 'ask' AND e.ref = a.id::text || '/' || a.returns
             UNION ALL
             SELECT e.id FROM wf.ws_job_made m JOIN wf.ws_errands e ON e.company = m.company AND e.maker = m.maker AND e.ref = m.ref
              WHERE m.job_id = j.id AND m.company = a.company) x
           JOIN wf.ws_results r ON r.errand_id = x.id)
    FROM wf.ws_asks a LEFT JOIN wf.ws_jobs j ON j.ask_id = a.id
   WHERE a.company = p_company AND a.created_at >= p_since AND NOT a.practice
$$;
