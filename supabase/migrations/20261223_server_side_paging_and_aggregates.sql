-- ============================================================================
-- Lucky Billing v2 — Server-Side Paging, Search & Aggregation RPCs
-- INTENDED FOR: Existing Supabase databases. Does NOT drop any data.
-- Runs atomically inside BEGIN ... COMMIT.
--
-- Eliminates every 1000-row PostgREST cap across:
--   1. search_invoices()        — paged bills + chassis search + exact KPIs
--   2. get_customers_summary()  — paged customers + exact purchase/balance totals
--   3. get_dashboard_summary()  — exact SQL aggregates (by day, company, model)
--   4. export_backup_page() + mark_backup_completed() — chunked 500-row backup
--      export for all 13 tables (no single huge JSON response).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Paged Bills + Chassis Search + Exact Summary KPIs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_invoices(
  p_company_id UUID,
  p_query TEXT DEFAULT '',
  p_status TEXT DEFAULT 'all',          -- 'all' | 'active' | 'cancelled'
  p_invoice_type TEXT DEFAULT 'all',    -- 'all' | 'retail' | 'dealer'
  p_pending_only BOOLEAN DEFAULT false,
  p_from_date DATE DEFAULT NULL,
  p_to_date DATE DEFAULT NULL,
  p_limit INTEGER DEFAULT 50,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_q TEXT := lower(trim(COALESCE(p_query, '')));
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
  v_total_count BIGINT := 0;
  v_active_count BIGINT := 0;
  v_cancelled_count BIGINT := 0;
  v_active_sales BIGINT := 0;
  v_pending_balance BIGINT := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'Your account is inactive. Contact admin.'; END IF;
  IF p_company_id IS NOT NULL AND NOT public.has_company_access(p_company_id) THEN
    RAISE EXCEPTION 'You do not have access to this company.';
  END IF;

  -- Exact counts & sums across ALL matching rows (never capped at 1000)
  SELECT
    count(*)::BIGINT,
    count(*) FILTER (WHERE i.status = 'active')::BIGINT,
    count(*) FILTER (WHERE i.status = 'cancelled')::BIGINT,
    COALESCE(sum(i.grand_total_paise) FILTER (WHERE i.status = 'active'), 0)::BIGINT,
    COALESCE(sum(i.balance_due_paise) FILTER (WHERE i.status = 'active'), 0)::BIGINT
  INTO
    v_total_count,
    v_active_count,
    v_cancelled_count,
    v_active_sales,
    v_pending_balance
  FROM public.invoices i
  WHERE public.has_company_access(i.company_id)
    AND (p_company_id IS NULL OR i.company_id = p_company_id)
    AND (COALESCE(p_status, 'all') = 'all' OR i.status = p_status)
    AND (COALESCE(p_invoice_type, 'all') = 'all' OR i.invoice_type = p_invoice_type)
    AND (NOT COALESCE(p_pending_only, false) OR (i.status = 'active' AND i.balance_due_paise > 0))
    AND (p_from_date IS NULL OR i.invoice_date >= p_from_date)
    AND (p_to_date IS NULL OR i.invoice_date <= p_to_date)
    AND (
      v_q = ''
      OR lower(i.invoice_number) LIKE '%' || v_q || '%'
      OR lower(i.customer_name) LIKE '%' || v_q || '%'
      OR lower(i.customer_shop_name) LIKE '%' || v_q || '%'
      OR lower(i.customer_phone) LIKE '%' || v_q || '%'
      OR EXISTS (
        SELECT 1
        FROM public.invoice_vehicle_units u
        WHERE u.invoice_id = i.id
          AND u.company_id = i.company_id
          AND lower(u.chassis_no) LIKE '%' || v_q || '%'
      )
    );

  -- Paged rows
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.invoice_date DESC, r.created_at DESC, r.id DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT i.*
    FROM public.invoices i
    WHERE public.has_company_access(i.company_id)
      AND (p_company_id IS NULL OR i.company_id = p_company_id)
      AND (COALESCE(p_status, 'all') = 'all' OR i.status = p_status)
      AND (COALESCE(p_invoice_type, 'all') = 'all' OR i.invoice_type = p_invoice_type)
      AND (NOT COALESCE(p_pending_only, false) OR (i.status = 'active' AND i.balance_due_paise > 0))
      AND (p_from_date IS NULL OR i.invoice_date >= p_from_date)
      AND (p_to_date IS NULL OR i.invoice_date <= p_to_date)
      AND (
        v_q = ''
        OR lower(i.invoice_number) LIKE '%' || v_q || '%'
        OR lower(i.customer_name) LIKE '%' || v_q || '%'
        OR lower(i.customer_shop_name) LIKE '%' || v_q || '%'
        OR lower(i.customer_phone) LIKE '%' || v_q || '%'
        OR EXISTS (
          SELECT 1
          FROM public.invoice_vehicle_units u
          WHERE u.invoice_id = i.id
            AND u.company_id = i.company_id
            AND lower(u.chassis_no) LIKE '%' || v_q || '%'
        )
      )
    ORDER BY i.invoice_date DESC, i.created_at DESC, i.id DESC
    LIMIT v_limit OFFSET v_offset
  ) r;

  RETURN jsonb_build_object(
    'total_count', v_total_count,
    'active_count', v_active_count,
    'cancelled_count', v_cancelled_count,
    'active_sales_paise', v_active_sales,
    'pending_balance_paise', v_pending_balance,
    'limit', v_limit,
    'offset', v_offset,
    'rows', v_rows
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Paged Customers Summary with Exact Purchase & Pending Aggregates
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_customers_summary(
  p_company_id UUID,
  p_query TEXT DEFAULT '',
  p_limit INTEGER DEFAULT 50,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_q TEXT := lower(trim(COALESCE(p_query, '')));
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
  v_total_count BIGINT := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'Your account is inactive. Contact admin.'; END IF;
  IF NOT public.has_company_access(p_company_id) THEN
    RAISE EXCEPTION 'You do not have access to this company.';
  END IF;

  SELECT count(*)::BIGINT INTO v_total_count
  FROM public.customers c
  WHERE c.company_id = p_company_id
    AND (
      v_q = ''
      OR lower(c.name) LIKE '%' || v_q || '%'
      OR lower(c.shop_name) LIKE '%' || v_q || '%'
      OR lower(c.phone) LIKE '%' || v_q || '%'
      OR lower(c.gstin) LIKE '%' || v_q || '%'
    );

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY updated_at DESC, id DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      c.updated_at,
      c.id,
      jsonb_build_object(
        'customer', to_jsonb(c),
        'active_count', COALESCE(agg.active_count, 0),
        'total_sales_paise', COALESCE(agg.total_sales_paise, 0),
        'pending_paise', COALESCE(agg.pending_paise, 0)
      ) AS row_obj
    FROM public.customers c
    LEFT JOIN LATERAL (
      SELECT
        count(*) FILTER (WHERE i.status = 'active')::BIGINT AS active_count,
        COALESCE(sum(i.grand_total_paise) FILTER (WHERE i.status = 'active'), 0)::BIGINT AS total_sales_paise,
        COALESCE(sum(i.balance_due_paise) FILTER (WHERE i.status = 'active'), 0)::BIGINT AS pending_paise
      FROM public.invoices i
      WHERE i.company_id = c.company_id
        AND (i.customer_id = c.id OR (c.phone <> '' AND i.customer_phone = c.phone))
    ) agg ON true
    WHERE c.company_id = p_company_id
      AND (
        v_q = ''
        OR lower(c.name) LIKE '%' || v_q || '%'
        OR lower(c.shop_name) LIKE '%' || v_q || '%'
        OR lower(c.phone) LIKE '%' || v_q || '%'
        OR lower(c.gstin) LIKE '%' || v_q || '%'
      )
    ORDER BY c.updated_at DESC, c.id DESC
    LIMIT v_limit OFFSET v_offset
  ) s;

  RETURN jsonb_build_object(
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'rows', v_rows
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Dashboard Summary (exact SQL aggregates, excludes cancelled bills)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_dashboard_summary(
  p_days_limit INTEGER DEFAULT 14
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_days_limit INTEGER := LEAST(GREATEST(COALESCE(p_days_limit, 14), 1), 90);
  v_kpis JSONB;
  v_by_company JSONB;
  v_by_day JSONB;
  v_by_model JSONB;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'Your account is inactive. Contact admin.'; END IF;

  SELECT jsonb_build_object(
    'active_bills', count(*)::BIGINT,
    'total_sales_paise', COALESCE(sum(i.grand_total_paise), 0)::BIGINT,
    'collected_paise', COALESCE(sum(i.amount_paid_paise), 0)::BIGINT,
    'pending_paise', COALESCE(sum(i.balance_due_paise), 0)::BIGINT,
    'pending_bills', count(*) FILTER (WHERE i.balance_due_paise > 0)::BIGINT,
    'vehicles_sold', COALESCE((
      SELECT sum(ii.qty)::BIGINT
      FROM public.invoice_items ii
      JOIN public.invoices inv ON inv.id = ii.invoice_id
      WHERE inv.status = 'active'
        AND ii.line_type = 'vehicle'
        AND public.has_company_access(inv.company_id)
    ), 0)::BIGINT
  )
  INTO v_kpis
  FROM public.invoices i
  WHERE i.status = 'active'
    AND public.has_company_access(i.company_id);

  SELECT COALESCE(jsonb_agg(obj ORDER BY name), '[]'::jsonb)
  INTO v_by_company
  FROM (
    SELECT
      c.name,
      jsonb_build_object(
        'company_id', c.id,
        'name', c.name,
        'bills', count(i.id)::BIGINT,
        'sales_paise', COALESCE(sum(i.grand_total_paise), 0)::BIGINT,
        'pending_paise', COALESCE(sum(i.balance_due_paise), 0)::BIGINT
      ) AS obj
    FROM public.companies c
    LEFT JOIN public.invoices i
      ON i.company_id = c.id AND i.status = 'active'
    WHERE public.has_company_access(c.id)
    GROUP BY c.id, c.name
  ) t;

  SELECT COALESCE(jsonb_agg(obj ORDER BY invoice_date DESC), '[]'::jsonb)
  INTO v_by_day
  FROM (
    SELECT
      i.invoice_date,
      jsonb_build_object(
        'date', i.invoice_date,
        'bills', count(*)::BIGINT,
        'sales_paise', COALESCE(sum(i.grand_total_paise), 0)::BIGINT
      ) AS obj
    FROM public.invoices i
    WHERE i.status = 'active'
      AND public.has_company_access(i.company_id)
    GROUP BY i.invoice_date
    ORDER BY i.invoice_date DESC
    LIMIT v_days_limit
  ) d;

  SELECT COALESCE(jsonb_agg(obj ORDER BY sales_paise DESC, model), '[]'::jsonb)
  INTO v_by_model
  FROM (
    SELECT
      ii.model_name_snapshot AS model,
      COALESCE(sum(ii.line_total_incl_paise), 0)::BIGINT AS sales_paise,
      jsonb_build_object(
        'model', ii.model_name_snapshot,
        'qty', COALESCE(sum(ii.qty), 0)::BIGINT,
        'sales_paise', COALESCE(sum(ii.line_total_incl_paise), 0)::BIGINT
      ) AS obj
    FROM public.invoice_items ii
    JOIN public.invoices i ON i.id = ii.invoice_id
    WHERE i.status = 'active'
      AND ii.line_type = 'vehicle'
      AND public.has_company_access(i.company_id)
    GROUP BY ii.model_name_snapshot
  ) m;

  RETURN jsonb_build_object(
    'kpis', v_kpis,
    'by_company', v_by_company,
    'by_day', v_by_day,
    'by_model', v_by_model
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Paged Admin Backup Export (strict allowlist, deterministic order, 500/page)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.export_backup_page(
  p_table TEXT,
  p_limit INTEGER DEFAULT 500,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000);
  v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
  v_order_col TEXT;
  v_total_count BIGINT := 0;
  v_rows JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only admin can export backups.'; END IF;

  v_order_col := CASE p_table
    WHEN 'companies' THEN 'id'
    WHEN 'profiles' THEN 'id'
    WHEN 'user_companies' THEN 'user_id, company_id'
    WHEN 'vehicle_models' THEN 'id'
    WHEN 'battery_types' THEN 'id'
    WHEN 'colours' THEN 'id'
    WHEN 'model_variants' THEN 'id'
    WHEN 'customers' THEN 'id'
    WHEN 'invoices' THEN 'id'
    WHEN 'invoice_items' THEN 'id'
    WHEN 'invoice_vehicle_units' THEN 'id'
    WHEN 'payments' THEN 'id'
    WHEN 'audit_log' THEN 'created_at, id'
    ELSE NULL
  END;

  IF v_order_col IS NULL THEN
    RAISE EXCEPTION 'Invalid backup table name: %', p_table;
  END IF;

  EXECUTE format('SELECT count(*)::BIGINT FROM public.%I', p_table)
    INTO v_total_count;

  EXECUTE format(
    'SELECT COALESCE(jsonb_agg(to_jsonb(sub)), ''[]''::jsonb)
     FROM (
       SELECT * FROM public.%I
       ORDER BY %s
       LIMIT $1 OFFSET $2
     ) sub',
    p_table,
    v_order_col
  )
  INTO v_rows
  USING v_limit, v_offset;

  RETURN jsonb_build_object(
    'table', p_table,
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'rows', v_rows
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_backup_completed()
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_actor_email TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only admin can mark backups.'; END IF;

  UPDATE public.companies SET last_backup_at = v_now WHERE id IS NOT NULL;

  SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = auth.uid();
  INSERT INTO public.audit_log (
    company_id, entity_type, entity_id, action, actor_id, actor_email, old_data, new_data
  ) VALUES (
    NULL, 'backup', NULL, 'backup', auth.uid(), COALESCE(v_actor_email, ''),
    NULL, jsonb_build_object('exported_at', v_now)
  );

  RETURN v_now;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Lock Function Permissions
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.search_invoices(UUID, TEXT, TEXT, TEXT, BOOLEAN, DATE, DATE, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_customers_summary(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_dashboard_summary(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.export_backup_page(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_backup_completed() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.search_invoices(UUID, TEXT, TEXT, TEXT, BOOLEAN, DATE, DATE, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_customers_summary(UUID, TEXT, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_dashboard_summary(INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.export_backup_page(TEXT, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_backup_completed() TO authenticated;

COMMIT;
