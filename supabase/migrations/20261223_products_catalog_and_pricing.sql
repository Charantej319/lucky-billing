  -- ============================================================================
  -- Lucky Billing v3 — Shared Products Catalogue, Images, Storage Bucket,
  -- Server-Side Catalogue Pricing Enforcement & Audit/Backup Support
  --
  -- INTENDED FOR: Existing Supabase databases (runs after migrations #1–#4).
  -- Does NOT drop or modify any existing data or saved bills.
  -- Runs atomically inside BEGIN ... COMMIT.
  --
  -- Covers:
  --   1. public.products table (spare_part, accessory, battery) with HSN, required
  --      GST %, retail/dealer prices (BIGINT paise), optional warranty, image_url,
  --      is_active, RLS, and append-only audit trigger.
  --   2. image_url column on public.vehicle_models and public.battery_types.
  --   3. Private Supabase Storage bucket `product-images` (JPG/PNG/WebP, 2 MB):
  --      signed-in active users can SELECT; only admin can INSERT/UPDATE/DELETE.
  --   4. invoice_items additive columns: product_id, part_code_snapshot,
  --      serial_no_snapshot, widened line_type CHECK (keeps legacy values).
  --   5. save_invoice_internal():
  --      - IGNORES client-sent price, GST %, and HSN.
  --      - Reads them strictly from catalogue (variant_id / product_id).
  --      - Every new line must be an active catalogue item with non-zero price
  --        for the bill type (dealer -> dealer price, retail -> retail price).
  --      - On edit: existing lines keep their saved price/GST/HSN/warranty when
  --        bill type is unchanged (employees can only change qty & discount,
  --        plus required retail vehicle serials / optional battery serial).
  --        New lines, or ALL lines when bill type changes, re-price from
  --        the current catalogue.
  --   6. Backup RPCs updated to include `products` (14 tables total).
  -- ============================================================================

  BEGIN;

  -- ----------------------------------------------------------------------------
  -- 1. SHARED PRODUCTS CATALOGUE (spare_part, accessory, battery)
  -- ----------------------------------------------------------------------------

  CREATE TABLE IF NOT EXISTS public.products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL CHECK (category IN ('spare_part', 'accessory', 'battery')),
    part_code TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    hsn_code TEXT NOT NULL CHECK (trim(hsn_code) <> ''),
    gst_rate_bps INTEGER NOT NULL CHECK (gst_rate_bps IN (0, 500, 1200, 1800, 2800)),
    retail_price_paise BIGINT NOT NULL DEFAULT 0 CHECK (retail_price_paise >= 0),
    dealer_price_paise BIGINT NOT NULL DEFAULT 0 CHECK (dealer_price_paise >= 0),
    warranty_months INTEGER CHECK (warranty_months IS NULL OR warranty_months >= 0),
    image_url TEXT NOT NULL DEFAULT '',
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE INDEX IF NOT EXISTS idx_products_category_active ON public.products (category, is_active, name);
  CREATE INDEX IF NOT EXISTS idx_products_part_code ON public.products (part_code) WHERE part_code <> '';

  DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
  CREATE TRIGGER trg_products_updated_at
    BEFORE UPDATE ON public.products
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

  ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

  REVOKE ALL ON TABLE public.products FROM PUBLIC, anon, authenticated;
  GRANT SELECT, INSERT, UPDATE ON TABLE public.products TO authenticated;

  DROP POLICY IF EXISTS products_select ON public.products;
  DROP POLICY IF EXISTS products_insert_admin ON public.products;
  DROP POLICY IF EXISTS products_update_admin ON public.products;

  CREATE POLICY products_select ON public.products FOR SELECT TO authenticated
    USING (public.is_active_user());
  CREATE POLICY products_insert_admin ON public.products FOR INSERT TO authenticated
    WITH CHECK (public.is_admin());
  CREATE POLICY products_update_admin ON public.products FOR UPDATE TO authenticated
    USING (public.is_admin()) WITH CHECK (public.is_admin());

  -- Append-only audit trigger on public.products
  CREATE OR REPLACE FUNCTION public.audit_products_change()
  RETURNS TRIGGER
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
  DECLARE
    v_actor_email TEXT;
  BEGIN
    IF TG_OP = 'UPDATE' AND ROW(
      NEW.name, NEW.category, NEW.part_code, NEW.description, NEW.hsn_code,
      NEW.gst_rate_bps, NEW.retail_price_paise, NEW.dealer_price_paise,
      NEW.warranty_months, NEW.image_url, NEW.is_active
    ) IS NOT DISTINCT FROM ROW(
      OLD.name, OLD.category, OLD.part_code, OLD.description, OLD.hsn_code,
      OLD.gst_rate_bps, OLD.retail_price_paise, OLD.dealer_price_paise,
      OLD.warranty_months, OLD.image_url, OLD.is_active
    ) THEN
      RETURN NEW;
    END IF;

    SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = auth.uid();

    INSERT INTO public.audit_log (
      company_id, entity_type, entity_id, action, actor_id, actor_email, old_data, new_data
    ) VALUES (
      NULL,
      'product',
      NEW.id,
      CASE WHEN TG_OP = 'INSERT' THEN 'create' ELSE 'update' END,
      auth.uid(),
      COALESCE(v_actor_email, ''),
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END,
      to_jsonb(NEW)
    );
    RETURN NEW;
  END;
  $$;

  REVOKE ALL ON FUNCTION public.audit_products_change() FROM PUBLIC, anon, authenticated;

  DROP TRIGGER IF EXISTS trg_audit_products ON public.products;
  CREATE TRIGGER trg_audit_products
    AFTER INSERT OR UPDATE ON public.products
    FOR EACH ROW EXECUTE FUNCTION public.audit_products_change();

  -- ----------------------------------------------------------------------------
  -- 2. IMAGE COLUMNS ON vehicle_models AND battery_types
  -- ----------------------------------------------------------------------------

  ALTER TABLE public.vehicle_models ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';
  ALTER TABLE public.battery_types ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';

  -- ----------------------------------------------------------------------------
  -- 3. PRIVATE SUPABASE STORAGE BUCKET `product-images`
  --    - Private bucket: signed-in active users can SELECT (view via signed URL)
  --    - Only admin can INSERT (upload), UPDATE (replace), DELETE
  --    - JPG, PNG, WebP only; 2 MB file size limit
  -- ----------------------------------------------------------------------------

  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'storage' AND table_name = 'buckets'
    ) THEN
      INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      VALUES (
        'product-images',
        'product-images',
        false,
        2097152, -- 2 MB
        ARRAY['image/jpeg', 'image/png', 'image/webp']
      )
      ON CONFLICT (id) DO UPDATE SET
        public = false,
        file_size_limit = 2097152,
        allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'storage' AND table_name = 'objects'
    ) THEN
      DROP POLICY IF EXISTS product_images_select ON storage.objects;
      DROP POLICY IF EXISTS product_images_insert_admin ON storage.objects;
      DROP POLICY IF EXISTS product_images_update_admin ON storage.objects;
      DROP POLICY IF EXISTS product_images_delete_admin ON storage.objects;

      CREATE POLICY product_images_select ON storage.objects
        FOR SELECT TO authenticated
        USING (bucket_id = 'product-images' AND public.is_active_user());

      CREATE POLICY product_images_insert_admin ON storage.objects
        FOR INSERT TO authenticated
        WITH CHECK (
          bucket_id = 'product-images'
          AND public.is_admin()
          AND name ~* '\.(jpe?g|png|webp)$'
        );

      CREATE POLICY product_images_update_admin ON storage.objects
        FOR UPDATE TO authenticated
        USING (bucket_id = 'product-images' AND public.is_admin())
        WITH CHECK (
          bucket_id = 'product-images'
          AND public.is_admin()
          AND name ~* '\.(jpe?g|png|webp)$'
        );

      CREATE POLICY product_images_delete_admin ON storage.objects
        FOR DELETE TO authenticated
        USING (bucket_id = 'product-images' AND public.is_admin());
    END IF;
  END;
  $$;

  -- ----------------------------------------------------------------------------
  -- 4. ADDITIVE invoice_items COLUMNS (non-destructive; keeps existing bills)
  -- ----------------------------------------------------------------------------

  ALTER TABLE public.invoice_items
    ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.products(id),
    ADD COLUMN IF NOT EXISTS part_code_snapshot TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS serial_no_snapshot TEXT NOT NULL DEFAULT '';

  -- Widen line_type CHECK to include spare_part and battery (keep legacy values)
  DO $$
  DECLARE
    v_constraint TEXT;
  BEGIN
    FOR v_constraint IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public'
        AND t.relname = 'invoice_items'
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) ILIKE '%line_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.invoice_items DROP CONSTRAINT %I', v_constraint);
    END LOOP;
  END;
  $$;

  ALTER TABLE public.invoice_items
    ADD CONSTRAINT chk_invoice_items_line_type
    CHECK (line_type IN ('vehicle', 'spare_part', 'accessory', 'battery', 'charger', 'service'));

  CREATE INDEX IF NOT EXISTS idx_invoice_items_product_id
    ON public.invoice_items (product_id) WHERE product_id IS NOT NULL;

  -- ----------------------------------------------------------------------------
  -- 5. HARDENED save_invoice_internal() — SERVER-SIDE CATALOGUE PRICING
  -- ----------------------------------------------------------------------------

  CREATE OR REPLACE FUNCTION public.save_invoice_internal(
    p_invoice_id UUID,              -- NULL = create, non-NULL = update active bill
    p_company_id UUID,
    p_invoice_number_seq TEXT,      -- digits only, preserves leading zeros (e.g. '0042')
    p_invoice_date DATE,
    p_invoice_type TEXT,            -- 'retail' | 'dealer'
    p_customer JSONB,
    p_terms_text TEXT,
    p_notes TEXT,
    p_items JSONB,
    p_payments JSONB,               -- NULL on update keeps existing payments
    p_bill_discount_paise BIGINT DEFAULT 0
  )
  RETURNS UUID
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
  DECLARE
    v_company public.companies%ROWTYPE;
    v_existing public.invoices%ROWTYPE;
    v_old_snapshot JSONB;
    v_new_snapshot JSONB;
    v_actor_email TEXT;
    v_invoice_id UUID;
    v_item_id UUID;
    v_target_company_id UUID;
    v_seq TEXT;
    v_norm_seq TEXT;
    v_invoice_number TEXT;
    v_clash_number TEXT;
    v_clash_status TEXT;
    v_seller_state_code TEXT;
    v_supply_type TEXT;
    v_type_changed BOOLEAN := false;

    v_cust_name TEXT;
    v_cust_shop TEXT;
    v_cust_phone TEXT;
    v_cust_addr TEXT;
    v_cust_state_name TEXT;
    v_cust_state_code TEXT;
    v_cust_gstin TEXT;
    v_ship_name TEXT;
    v_ship_addr TEXT;
    v_customer_id UUID;

    v_count INTEGER;
    v_idx INTEGER;
    v_item JSONB;
    v_existing_item_id UUID;
    v_old_item public.invoice_items%ROWTYPE;
    v_old_items_json JSONB := '{}'::jsonb;
    v_resolved_items JSONB := '[]'::jsonb;

    v_line_type TEXT;
    v_qty INTEGER;
    v_unit_price BIGINT;
    v_discount BIGINT;
    v_gst_bps INTEGER;
    v_line_gross BIGINT;
    v_after_item_disc BIGINT;
    v_after_arr BIGINT[] := '{}';
    v_total_after_item_disc BIGINT := 0;
    v_bill_disc BIGINT;
    v_alloc BIGINT[] := '{}';
    v_rem NUMERIC[] := '{}';
    v_alloc_sum BIGINT := 0;
    v_remaining_paise BIGINT := 0;
    v_k INTEGER;
    v_best_idx INTEGER;
    v_best_rem NUMERIC;
    v_bill_share BIGINT;
    v_line_total BIGINT;
    v_taxable BIGINT;
    v_tax BIGINT;
    v_cgst BIGINT;
    v_sgst BIGINT;
    v_igst BIGINT;

    v_items_gross_total BIGINT := 0;
    v_items_disc_total BIGINT := 0;
    v_subtotal_incl BIGINT := 0;
    v_taxable_total BIGINT := 0;
    v_cgst_total BIGINT := 0;
    v_sgst_total BIGINT := 0;
    v_igst_total BIGINT := 0;
    v_tax_total BIGINT := 0;
    v_round_off INTEGER := 0;
    v_grand_total BIGINT := 0;

    v_units JSONB;
    v_unit JSONB;
    v_uidx INTEGER;
    v_chassis TEXT;
    v_motor TEXT;
    v_battery TEXT;
    v_charger TEXT;
    v_seen_chassis TEXT[] := '{}';
    v_conflict_inv TEXT;

    v_pay JSONB;
    v_pay_mode TEXT;
    v_pay_amt BIGINT;
    v_down_amt BIGINT;
    v_fin_amt BIGINT;
    v_paid_total BIGINT := 0;
    v_balance_due BIGINT := 0;

    v_model_id UUID;
    v_variant_id UUID;
    v_product_id UUID;
    v_colour_id UUID;
    v_model_name TEXT;
    v_old_name TEXT;
    v_bat_name TEXT;
    v_range_label TEXT;
    v_mileage TEXT;
    v_colour_name TEXT;
    v_part_code TEXT;
    v_serial_no TEXT;
    v_hsn TEXT;
    v_bat_war INTEGER;
    v_chg_war INTEGER;
    v_use_saved BOOLEAN;
    v_r JSONB;

    v_variant_rec RECORD;
    v_product_rec public.products%ROWTYPE;
    v_colour_rec public.colours%ROWTYPE;
  BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
    IF NOT public.is_active_user() THEN RAISE EXCEPTION 'Your account is inactive. Contact admin.'; END IF;

    SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = auth.uid();

    IF p_invoice_type IS NULL OR p_invoice_type NOT IN ('retail', 'dealer') THEN
      RAISE EXCEPTION 'Invoice type must be retail or dealer.';
    END IF;
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'Add at least one line item.';
    END IF;
    IF p_customer IS NULL OR jsonb_typeof(p_customer) <> 'object' THEN
      RAISE EXCEPTION 'Customer details are required.';
    END IF;

    v_bill_disc := COALESCE(p_bill_discount_paise, 0);
    IF v_bill_disc < 0 THEN
      RAISE EXCEPTION 'Whole-bill discount cannot be negative.';
    END IF;

    v_cust_name := trim(COALESCE(p_customer ->> 'name', ''));
    IF v_cust_name = '' THEN RAISE EXCEPTION 'Customer name is required.'; END IF;
    v_cust_shop := trim(COALESCE(p_customer ->> 'shop_name', ''));
    v_cust_phone := trim(COALESCE(p_customer ->> 'phone', ''));
    v_cust_addr := trim(COALESCE(p_customer ->> 'address', ''));
    v_cust_state_code := COALESCE(NULLIF(trim(p_customer ->> 'state_code'), ''), '36');
    v_cust_state_name := COALESCE(NULLIF(trim(p_customer ->> 'state_name'), ''), 'Telangana');
    v_cust_gstin := upper(trim(COALESCE(p_customer ->> 'gstin', '')));
    v_ship_name := COALESCE(NULLIF(trim(p_customer ->> 'shipped_to_name'), ''), v_cust_name);
    v_ship_addr := COALESCE(NULLIF(trim(p_customer ->> 'shipped_to_address'), ''), v_cust_addr);

    -- Create vs Update setup
    IF p_invoice_id IS NULL THEN
      IF p_company_id IS NULL THEN RAISE EXCEPTION 'Company ID is required.'; END IF;
      IF NOT public.has_company_access(p_company_id) THEN
        RAISE EXCEPTION 'You do not have access to this company.';
      END IF;
      SELECT c.* INTO v_company FROM public.companies c WHERE c.id = p_company_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Company not found.'; END IF;

      v_seq := trim(COALESCE(p_invoice_number_seq, ''));
      IF v_seq !~ '^[0-9]+$' THEN
        RAISE EXCEPTION 'Invoice serial number must contain digits only.';
      END IF;
      v_norm_seq := public.normalize_invoice_seq(v_seq);
      v_target_company_id := v_company.id;
      v_invoice_number := v_company.invoice_prefix || v_seq;
      v_seller_state_code := v_company.state_code;

      SELECT i.invoice_number, i.status INTO v_clash_number, v_clash_status
      FROM public.invoices i
      WHERE i.company_id = v_target_company_id
        AND public.normalize_invoice_seq(i.invoice_number_seq) = v_norm_seq
      LIMIT 1;
      IF FOUND THEN
        IF v_clash_status = 'cancelled' THEN
          RAISE EXCEPTION 'Invoice number % conflicts with cancelled bill % for % (cancelled numbers cannot be reused).',
            v_invoice_number, v_clash_number, v_company.name;
        ELSE
          RAISE EXCEPTION 'Invoice number % conflicts with existing bill % for %.',
            v_invoice_number, v_clash_number, v_company.name;
        END IF;
      END IF;
    ELSE
      SELECT i.* INTO v_existing FROM public.invoices i WHERE i.id = p_invoice_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found.'; END IF;
      IF NOT public.has_company_access(v_existing.company_id) THEN
        RAISE EXCEPTION 'You do not have access to this company.';
      END IF;
      IF v_existing.status = 'cancelled' THEN
        RAISE EXCEPTION 'Cancelled invoices are read-only and cannot be edited.';
      END IF;
      IF p_payments IS NOT NULL AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Only admin can remove or change recorded payments.';
      END IF;
      v_type_changed := (p_invoice_type <> v_existing.invoice_type);
      v_old_snapshot := public.get_invoice_snapshot_json(p_invoice_id);
      v_target_company_id := v_existing.company_id;
      v_seq := v_existing.invoice_number_seq;
      v_invoice_number := v_existing.invoice_number;
      v_seller_state_code := v_existing.company_state_code_snapshot;
      v_customer_id := v_existing.customer_id;

      -- Cache existing lines keyed by id so edits preserve saved prices/GST/HSN
      SELECT COALESCE(jsonb_object_agg(ii.id::TEXT, to_jsonb(ii)), '{}'::jsonb)
      INTO v_old_items_json
      FROM public.invoice_items ii
      WHERE ii.invoice_id = p_invoice_id AND ii.company_id = v_target_company_id;
    END IF;

    -- Intra-state if place of supply matches seller state (Telangana = 36)
    IF v_cust_state_code = v_seller_state_code THEN
      v_supply_type := 'intra';
    ELSE
      v_supply_type := 'inter';
    END IF;

    -- Upsert customer by phone within this company
    IF v_cust_phone <> '' THEN
      SELECT cu.id INTO v_customer_id
      FROM public.customers cu
      WHERE cu.company_id = v_target_company_id AND cu.phone = v_cust_phone
      ORDER BY cu.updated_at DESC
      LIMIT 1;
    END IF;

    IF v_customer_id IS NULL THEN
      INSERT INTO public.customers (
        company_id, customer_type, name, shop_name, phone, address, state_name, state_code, gstin
      ) VALUES (
        v_target_company_id, p_invoice_type, v_cust_name, v_cust_shop, v_cust_phone,
        v_cust_addr, v_cust_state_name, v_cust_state_code, v_cust_gstin
      ) RETURNING id INTO v_customer_id;
    ELSE
      UPDATE public.customers SET
        customer_type = p_invoice_type,
        name = v_cust_name,
        shop_name = v_cust_shop,
        phone = v_cust_phone,
        address = v_cust_addr,
        state_name = v_cust_state_name,
        state_code = v_cust_state_code,
        gstin = v_cust_gstin
      WHERE id = v_customer_id AND company_id = v_target_company_id;
    END IF;

    v_count := jsonb_array_length(p_items);

    -- Pass 1: Resolve EVERY line from saved snapshot (existing line, same type)
    -- OR strictly from catalogue (new line OR bill type changed).
    -- Client-supplied unit_price_incl_paise, gst_rate_bps, and hsn_sac_snapshot are IGNORED.
    FOR v_idx IN 0 .. v_count - 1 LOOP
      v_item := p_items -> v_idx;
      IF jsonb_typeof(v_item) <> 'object' THEN
        RAISE EXCEPTION 'Item % must be an object.', v_idx + 1;
      END IF;

      v_qty := COALESCE((v_item ->> 'qty')::INTEGER, 0);
      IF v_qty <= 0 THEN RAISE EXCEPTION 'Quantity must be at least 1 on line %.', v_idx + 1; END IF;

      v_discount := COALESCE((v_item ->> 'discount_paise')::BIGINT, 0);
      IF v_discount < 0 THEN RAISE EXCEPTION 'Discount cannot be negative on line %.', v_idx + 1; END IF;

      v_existing_item_id := NULLIF(trim(COALESCE(v_item ->> 'id', '')), '')::UUID;
      v_variant_id := NULLIF(trim(COALESCE(v_item ->> 'variant_id', '')), '')::UUID;
      v_product_id := NULLIF(trim(COALESCE(v_item ->> 'product_id', '')), '')::UUID;
      v_colour_id := NULLIF(trim(COALESCE(v_item ->> 'colour_id', '')), '')::UUID;
      v_use_saved := false;

      IF v_existing_item_id IS NOT NULL THEN
        IF p_invoice_id IS NULL OR NOT (v_old_items_json ? v_existing_item_id::TEXT) THEN
          RAISE EXCEPTION 'Line % references an unknown invoice item id.', v_idx + 1;
        END IF;
        v_old_item := jsonb_populate_record(NULL::public.invoice_items, v_old_items_json -> v_existing_item_id::TEXT);

        -- Prevent swapping catalogue item in-place on an existing saved line
        IF v_variant_id IS DISTINCT FROM v_old_item.variant_id
          AND NOT (v_variant_id IS NULL AND v_old_item.variant_id IS NOT NULL) THEN
          RAISE EXCEPTION 'Line %: cannot swap vehicle variant on an existing line. Remove it and add a new line instead.', v_idx + 1;
        END IF;
        IF v_product_id IS DISTINCT FROM v_old_item.product_id
          AND NOT (v_product_id IS NULL AND v_old_item.product_id IS NOT NULL) THEN
          RAISE EXCEPTION 'Line %: cannot swap product on an existing line. Remove it and add a new line instead.', v_idx + 1;
        END IF;

        IF NOT v_type_changed THEN
          v_use_saved := true;
        ELSE
          -- Bill type changed: re-price using saved catalogue references
          v_variant_id := v_old_item.variant_id;
          v_product_id := v_old_item.product_id;
          v_colour_id := v_old_item.colour_id;
        END IF;
      END IF;

      IF v_use_saved THEN
        -- Existing line, same bill type: keep saved price, GST, HSN, name & warranty.
        -- Only qty, discount, battery optional serial & retail vehicle unit serials may update.
        v_line_type := v_old_item.line_type;
        v_model_id := v_old_item.model_id;
        v_variant_id := v_old_item.variant_id;
        v_product_id := v_old_item.product_id;
        v_colour_id := v_old_item.colour_id;
        v_model_name := v_old_item.model_name_snapshot;
        v_old_name := v_old_item.old_name_snapshot;
        v_bat_name := v_old_item.battery_name_snapshot;
        v_range_label := v_old_item.range_label_snapshot;
        v_mileage := v_old_item.mileage_snapshot;
        v_colour_name := v_old_item.colour_name_snapshot;
        v_part_code := v_old_item.part_code_snapshot;
        v_hsn := v_old_item.hsn_sac_snapshot;
        v_gst_bps := v_old_item.gst_rate_bps;
        v_bat_war := v_old_item.battery_warranty_months_snapshot;
        v_chg_war := v_old_item.charger_warranty_months_snapshot;
        v_unit_price := v_old_item.unit_price_incl_paise;
        v_serial_no := CASE
          WHEN v_line_type = 'battery' THEN
            CASE WHEN v_item ? 'serial_no_snapshot'
              THEN trim(COALESCE(v_item ->> 'serial_no_snapshot', ''))
              ELSE v_old_item.serial_no_snapshot
            END
          ELSE ''
        END;
      ELSIF v_variant_id IS NOT NULL THEN
        IF v_product_id IS NOT NULL THEN
          RAISE EXCEPTION 'Line % cannot reference both a vehicle variant and a product.', v_idx + 1;
        END IF;
        SELECT
          mv.id AS variant_id,
          mv.model_id,
          mv.range_label,
          mv.retail_price_paise,
          mv.dealer_price_paise,
          mv.is_active AS variant_active,
          vm.name AS model_name,
          vm.old_name,
          vm.hsn_code,
          vm.gst_rate_bps,
          vm.mileage,
          vm.battery_warranty_months,
          vm.charger_warranty_months,
          vm.is_active AS model_active,
          bt.name AS battery_name
        INTO v_variant_rec
        FROM public.model_variants mv
        JOIN public.vehicle_models vm ON vm.id = mv.model_id
        JOIN public.battery_types bt ON bt.id = mv.battery_type_id
        WHERE mv.id = v_variant_id;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'Line %: selected vehicle variant does not exist in catalogue.', v_idx + 1;
        END IF;
        IF NOT v_variant_rec.variant_active OR NOT v_variant_rec.model_active THEN
          RAISE EXCEPTION 'Line %: vehicle "%" is inactive and cannot be added to a bill.', v_idx + 1, v_variant_rec.model_name;
        END IF;

        v_unit_price := CASE WHEN p_invoice_type = 'dealer'
          THEN v_variant_rec.dealer_price_paise
          ELSE v_variant_rec.retail_price_paise
        END;
        IF v_unit_price IS NULL OR v_unit_price <= 0 THEN
          RAISE EXCEPTION 'Line %: % price is missing or ₹0 for "%" in catalogue. Ask admin to set it.',
            v_idx + 1, p_invoice_type, v_variant_rec.model_name;
        END IF;

        IF v_variant_rec.gst_rate_bps NOT IN (0, 500, 1200, 1800, 2800) THEN
          RAISE EXCEPTION 'Line %: unsupported GST rate in catalogue for "%".', v_idx + 1, v_variant_rec.model_name;
        END IF;
        IF trim(COALESCE(v_variant_rec.hsn_code, '')) = '' THEN
          RAISE EXCEPTION 'Line %: HSN code is missing in catalogue for "%".', v_idx + 1, v_variant_rec.model_name;
        END IF;

        v_colour_name := '';
        IF v_colour_id IS NOT NULL THEN
          SELECT col.* INTO v_colour_rec FROM public.colours col WHERE col.id = v_colour_id;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Line %: selected colour does not exist.', v_idx + 1;
          END IF;
          v_colour_name := v_colour_rec.name;
        END IF;

        v_line_type := 'vehicle';
        v_model_id := v_variant_rec.model_id;
        v_product_id := NULL;
        v_model_name := v_variant_rec.model_name;
        v_old_name := v_variant_rec.old_name;
        v_bat_name := v_variant_rec.battery_name;
        v_range_label := v_variant_rec.range_label;
        v_mileage := v_variant_rec.mileage;
        v_part_code := '';
        v_serial_no := '';
        v_hsn := trim(v_variant_rec.hsn_code);
        v_gst_bps := v_variant_rec.gst_rate_bps;
        v_bat_war := GREATEST(0, COALESCE(v_variant_rec.battery_warranty_months, 0));
        v_chg_war := GREATEST(0, COALESCE(v_variant_rec.charger_warranty_months, 0));
      ELSIF v_product_id IS NOT NULL THEN
        SELECT pr.* INTO v_product_rec FROM public.products pr WHERE pr.id = v_product_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Line %: selected product does not exist in catalogue.', v_idx + 1;
        END IF;
        IF NOT v_product_rec.is_active THEN
          RAISE EXCEPTION 'Line %: product "%" is inactive and cannot be added to a bill.', v_idx + 1, v_product_rec.name;
        END IF;

        v_unit_price := CASE WHEN p_invoice_type = 'dealer'
          THEN v_product_rec.dealer_price_paise
          ELSE v_product_rec.retail_price_paise
        END;
        IF v_unit_price IS NULL OR v_unit_price <= 0 THEN
          RAISE EXCEPTION 'Line %: % price is missing or ₹0 for "%" in catalogue. Ask admin to set it.',
            v_idx + 1, p_invoice_type, v_product_rec.name;
        END IF;

        IF v_product_rec.gst_rate_bps NOT IN (0, 500, 1200, 1800, 2800) THEN
          RAISE EXCEPTION 'Line %: unsupported GST rate in catalogue for "%".', v_idx + 1, v_product_rec.name;
        END IF;
        IF trim(COALESCE(v_product_rec.hsn_code, '')) = '' THEN
          RAISE EXCEPTION 'Line %: HSN code is missing in catalogue for "%".', v_idx + 1, v_product_rec.name;
        END IF;

        v_line_type := v_product_rec.category;
        v_model_id := NULL;
        v_variant_id := NULL;
        v_colour_id := NULL;
        v_model_name := v_product_rec.name;
        v_old_name := '';
        v_bat_name := '';
        v_range_label := '';
        v_mileage := '';
        v_colour_name := '';
        v_part_code := COALESCE(v_product_rec.part_code, '');
        v_serial_no := CASE WHEN v_line_type = 'battery' THEN trim(COALESCE(v_item ->> 'serial_no_snapshot', '')) ELSE '' END;
        v_hsn := trim(v_product_rec.hsn_code);
        v_gst_bps := v_product_rec.gst_rate_bps;
        v_bat_war := GREATEST(0, COALESCE(v_product_rec.warranty_months, 0));
        v_chg_war := 0;
      ELSE
        IF v_existing_item_id IS NOT NULL AND v_type_changed THEN
          RAISE EXCEPTION 'Line %: cannot switch bill type because legacy line "%" is not linked to a catalogue item.', v_idx + 1, v_old_item.model_name_snapshot;
        END IF;
        RAISE EXCEPTION 'Line %: every bill line must be a catalogue item (select a vehicle variant or product).', v_idx + 1;
      END IF;

      v_line_gross := v_qty::BIGINT * v_unit_price;
      IF v_discount > v_line_gross THEN
        RAISE EXCEPTION 'Discount exceeds line total on line %.', v_idx + 1;
      END IF;
      v_after_item_disc := v_line_gross - v_discount;

      v_items_gross_total := v_items_gross_total + v_line_gross;
      v_items_disc_total := v_items_disc_total + v_discount;
      v_total_after_item_disc := v_total_after_item_disc + v_after_item_disc;
      v_after_arr := array_append(v_after_arr, v_after_item_disc);

      -- Serial numbers required ONLY for 'vehicle' lines on RETAIL bills
      v_units := COALESCE(v_item -> 'units', '[]'::jsonb);
      IF jsonb_typeof(v_units) <> 'array' THEN
        RAISE EXCEPTION 'units must be an array on line %.', v_idx + 1;
      END IF;

      IF v_line_type = 'vehicle' AND p_invoice_type = 'retail' AND jsonb_array_length(v_units) <> v_qty THEN
        RAISE EXCEPTION 'RETAIL bill requires % set(s) of chassis, motor, battery & charger numbers on line %.',
          v_qty, v_idx + 1;
      END IF;

      IF v_line_type = 'vehicle' THEN
        FOR v_uidx IN 0 .. jsonb_array_length(v_units) - 1 LOOP
          v_unit := v_units -> v_uidx;
          v_chassis := upper(trim(COALESCE(v_unit ->> 'chassis_no', '')));
          v_motor := trim(COALESCE(v_unit ->> 'motor_no', ''));
          v_battery := trim(COALESCE(v_unit ->> 'battery_no', ''));
          v_charger := trim(COALESCE(v_unit ->> 'charger_no', ''));

          IF p_invoice_type = 'retail' THEN
            IF v_chassis = '' OR v_motor = '' OR v_battery = '' OR v_charger = '' THEN
              RAISE EXCEPTION 'Line %, unit %: chassis, motor, battery, and charger numbers are all required for retail bills.',
                v_idx + 1, v_uidx + 1;
            END IF;
          END IF;

          IF v_chassis <> '' THEN
            IF v_chassis = ANY(v_seen_chassis) THEN
              RAISE EXCEPTION 'Duplicate chassis number % entered more than once on this bill.', v_chassis;
            END IF;
            v_seen_chassis := array_append(v_seen_chassis, v_chassis);

            SELECT i.invoice_number INTO v_conflict_inv
            FROM public.invoice_vehicle_units u
            JOIN public.invoices i ON i.id = u.invoice_id
            WHERE u.is_active_invoice = true
              AND upper(trim(u.chassis_no)) = v_chassis
              AND (p_invoice_id IS NULL OR u.invoice_id <> p_invoice_id)
            LIMIT 1;

            IF FOUND THEN
              RAISE EXCEPTION 'Chassis number % is already used on active bill %.', v_chassis, v_conflict_inv;
            END IF;
          END IF;
        END LOOP;
      ELSE
        v_units := '[]'::jsonb;
      END IF;

      v_resolved_items := v_resolved_items || jsonb_build_array(
        jsonb_build_object(
          'id', CASE WHEN v_use_saved OR v_existing_item_id IS NOT NULL THEN v_existing_item_id ELSE gen_random_uuid() END,
          'line_type', v_line_type,
          'model_id', v_model_id,
          'variant_id', v_variant_id,
          'product_id', v_product_id,
          'colour_id', v_colour_id,
          'model_name_snapshot', v_model_name,
          'old_name_snapshot', v_old_name,
          'battery_name_snapshot', v_bat_name,
          'range_label_snapshot', v_range_label,
          'mileage_snapshot', v_mileage,
          'colour_name_snapshot', v_colour_name,
          'part_code_snapshot', v_part_code,
          'serial_no_snapshot', v_serial_no,
          'hsn_sac_snapshot', v_hsn,
          'gst_rate_bps', v_gst_bps,
          'battery_warranty_months_snapshot', v_bat_war,
          'charger_warranty_months_snapshot', v_chg_war,
          'qty', v_qty,
          'unit_price_incl_paise', v_unit_price,
          'discount_paise', v_discount,
          'units', v_units
        )
      );
    END LOOP;

    IF v_bill_disc > v_total_after_item_disc THEN
      RAISE EXCEPTION 'Whole-bill discount cannot exceed subtotal after item discounts.';
    END IF;

    -- Pass 2: Proportional largest-remainder allocation of whole-bill flat discount
    v_alloc := array_fill(0::BIGINT, ARRAY[v_count]);
    v_rem := array_fill(0::NUMERIC, ARRAY[v_count]);
    IF v_bill_disc > 0 AND v_total_after_item_disc > 0 THEN
      FOR v_idx IN 1 .. v_count LOOP
        IF v_after_arr[v_idx] > 0 THEN
          v_alloc[v_idx] := floor((v_bill_disc::NUMERIC * v_after_arr[v_idx]::NUMERIC) / v_total_after_item_disc::NUMERIC)::BIGINT;
          v_rem[v_idx] := (v_bill_disc::NUMERIC * v_after_arr[v_idx]::NUMERIC) - (v_alloc[v_idx]::NUMERIC * v_total_after_item_disc::NUMERIC);
          v_alloc_sum := v_alloc_sum + v_alloc[v_idx];
        END IF;
      END LOOP;
      v_remaining_paise := v_bill_disc - v_alloc_sum;
      FOR v_k IN 1 .. v_remaining_paise LOOP
        v_best_idx := 1;
        v_best_rem := -1;
        FOR v_idx IN 1 .. v_count LOOP
          IF v_after_arr[v_idx] > v_alloc[v_idx] AND v_rem[v_idx] > v_best_rem THEN
            v_best_rem := v_rem[v_idx];
            v_best_idx := v_idx;
          END IF;
        END LOOP;
        v_alloc[v_best_idx] := v_alloc[v_best_idx] + 1;
        v_rem[v_best_idx] := -1;
      END LOOP;
    END IF;

    -- Pass 3: Sum net totals & GST after proportional whole-bill discount
    FOR v_idx IN 0 .. v_count - 1 LOOP
      v_r := v_resolved_items -> v_idx;
      v_gst_bps := (v_r ->> 'gst_rate_bps')::INTEGER;
      v_bill_share := v_alloc[v_idx + 1];
      v_line_total := v_after_arr[v_idx + 1] - v_bill_share;
      v_taxable := public.div_round_half_up(v_line_total::NUMERIC * 10000, (10000 + v_gst_bps)::NUMERIC);
      v_tax := v_line_total - v_taxable;
      IF v_supply_type = 'intra' THEN
        v_cgst := public.div_round_half_up(v_tax::NUMERIC, 2);
        v_sgst := v_tax - v_cgst;
        v_igst := 0;
      ELSE
        v_cgst := 0;
        v_sgst := 0;
        v_igst := v_tax;
      END IF;
      v_subtotal_incl := v_subtotal_incl + v_line_total;
      v_taxable_total := v_taxable_total + v_taxable;
      v_cgst_total := v_cgst_total + v_cgst;
      v_sgst_total := v_sgst_total + v_sgst;
      v_igst_total := v_igst_total + v_igst;
      v_tax_total := v_tax_total + v_tax;
    END LOOP;

    -- Round grand total to nearest ₹1 (100 paise)
    v_grand_total := public.div_round_half_up(v_subtotal_incl::NUMERIC, 100) * 100;
    v_round_off := (v_grand_total - v_subtotal_incl)::INTEGER;

    -- Validate payments input if supplied
    IF p_payments IS NOT NULL THEN
      IF jsonb_typeof(p_payments) <> 'array' THEN
        RAISE EXCEPTION 'payments must be a JSON array.';
      END IF;
      FOR v_idx IN 0 .. jsonb_array_length(p_payments) - 1 LOOP
        v_pay := p_payments -> v_idx;
        v_pay_mode := COALESCE(v_pay ->> 'mode', '');
        IF v_pay_mode NOT IN ('cash', 'upi', 'bajaj_finance', 'advance', 'bank_transfer') THEN
          RAISE EXCEPTION 'Invalid payment mode on payment %.', v_idx + 1;
        END IF;
        v_pay_amt := COALESCE((v_pay ->> 'amount_paise')::BIGINT, 0);
        IF v_pay_amt <= 0 THEN
          RAISE EXCEPTION 'Payment amount must be greater than 0 on payment %.', v_idx + 1;
        END IF;
        v_down_amt := COALESCE((v_pay ->> 'down_payment_paise')::BIGINT, 0);
        v_fin_amt := COALESCE((v_pay ->> 'financed_amount_paise')::BIGINT, 0);
        IF v_down_amt < 0 OR v_fin_amt < 0 THEN
          RAISE EXCEPTION 'Down payment / financed amount cannot be negative.';
        END IF;
        v_paid_total := v_paid_total + v_pay_amt;
      END LOOP;
    ELSIF p_invoice_id IS NOT NULL THEN
      SELECT COALESCE(sum(pay.amount_paise), 0)::BIGINT INTO v_paid_total
      FROM public.payments pay
      WHERE pay.invoice_id = p_invoice_id AND pay.company_id = v_target_company_id;
    END IF;

    IF v_paid_total > v_grand_total THEN
      IF p_invoice_id IS NOT NULL AND p_payments IS NULL THEN
        RAISE EXCEPTION 'Cannot lower bill total (% paise) below already paid amount (% paise).',
          v_grand_total, v_paid_total;
      ELSE
        RAISE EXCEPTION 'Total payments (% paise) cannot exceed bill total (% paise).',
          v_paid_total, v_grand_total;
      END IF;
    END IF;

    v_balance_due := v_grand_total - v_paid_total;

    -- Insert or Update parent invoice
    IF p_invoice_id IS NULL THEN
      INSERT INTO public.invoices (
        company_id, invoice_prefix_snapshot, invoice_number_seq, invoice_number,
        invoice_date, invoice_type, status, customer_id,
        company_name_snapshot, company_address_snapshot, company_gstin_snapshot,
        company_phone_snapshot, company_email_snapshot,
        company_state_name_snapshot, company_state_code_snapshot,
        company_bank_name_snapshot, company_bank_account_snapshot,
        company_bank_ifsc_snapshot, company_bank_branch_snapshot,
        company_upi_snapshot, company_upi_qr_snapshot, company_logo_mode_snapshot,
        customer_name, customer_shop_name, customer_phone, customer_address, customer_gstin,
        shipped_to_name, shipped_to_address,
        place_of_supply_state, place_of_supply_code, supply_type,
        terms_text,
        items_gross_paise, items_discount_paise, bill_discount_paise, total_discount_paise,
        subtotal_incl_paise, taxable_total_paise, cgst_total_paise, sgst_total_paise,
        igst_total_paise, tax_total_paise, round_off_paise, grand_total_paise,
        amount_paid_paise, balance_due_paise,
        notes, created_by, updated_by
      ) VALUES (
        v_target_company_id, v_company.invoice_prefix, v_seq, v_invoice_number,
        COALESCE(p_invoice_date, CURRENT_DATE), p_invoice_type, 'active', v_customer_id,
        v_company.name,
        trim(v_company.address_line || ', ' || v_company.city || ' - ' || v_company.pincode || ', ' || v_company.state_name),
        v_company.gstin, v_company.phone, v_company.email,
        v_company.state_name, v_company.state_code,
        v_company.bank_name, v_company.bank_account_no,
        v_company.bank_ifsc, v_company.bank_branch,
        v_company.upi_id, v_company.upi_qr_url, v_company.logo_mode,
        v_cust_name, v_cust_shop, v_cust_phone, v_cust_addr, v_cust_gstin,
        v_ship_name, v_ship_addr,
        v_cust_state_name, v_cust_state_code, v_supply_type,
        COALESCE(p_terms_text, v_company.default_terms),
        v_items_gross_total, v_items_disc_total, v_bill_disc, v_items_disc_total + v_bill_disc,
        v_subtotal_incl, v_taxable_total, v_cgst_total, v_sgst_total,
        v_igst_total, v_tax_total, v_round_off, v_grand_total,
        v_paid_total, v_balance_due,
        COALESCE(p_notes, ''), auth.uid(), auth.uid()
      ) RETURNING id INTO v_invoice_id;
    ELSE
      UPDATE public.invoices SET
        invoice_date = COALESCE(p_invoice_date, invoice_date),
        invoice_type = p_invoice_type,
        customer_id = v_customer_id,
        customer_name = v_cust_name,
        customer_shop_name = v_cust_shop,
        customer_phone = v_cust_phone,
        customer_address = v_cust_addr,
        customer_gstin = v_cust_gstin,
        shipped_to_name = v_ship_name,
        shipped_to_address = v_ship_addr,
        place_of_supply_state = v_cust_state_name,
        place_of_supply_code = v_cust_state_code,
        supply_type = v_supply_type,
        terms_text = COALESCE(p_terms_text, terms_text),
        items_gross_paise = v_items_gross_total,
        items_discount_paise = v_items_disc_total,
        bill_discount_paise = v_bill_disc,
        total_discount_paise = v_items_disc_total + v_bill_disc,
        subtotal_incl_paise = v_subtotal_incl,
        taxable_total_paise = v_taxable_total,
        cgst_total_paise = v_cgst_total,
        sgst_total_paise = v_sgst_total,
        igst_total_paise = v_igst_total,
        tax_total_paise = v_tax_total,
        round_off_paise = v_round_off,
        grand_total_paise = v_grand_total,
        amount_paid_paise = v_paid_total,
        balance_due_paise = v_balance_due,
        notes = COALESCE(p_notes, '')
      WHERE id = p_invoice_id AND company_id = v_target_company_id;

      v_invoice_id := p_invoice_id;
      DELETE FROM public.invoice_items WHERE invoice_id = v_invoice_id AND company_id = v_target_company_id;
      IF p_payments IS NOT NULL THEN
        DELETE FROM public.payments WHERE invoice_id = v_invoice_id AND company_id = v_target_company_id;
      END IF;
    END IF;

    -- Insert resolved line items (preserving existing line IDs on edit)
    FOR v_idx IN 0 .. v_count - 1 LOOP
      v_r := v_resolved_items -> v_idx;
      v_item_id := (v_r ->> 'id')::UUID;
      v_line_type := v_r ->> 'line_type';
      v_qty := (v_r ->> 'qty')::INTEGER;
      v_unit_price := (v_r ->> 'unit_price_incl_paise')::BIGINT;
      v_discount := (v_r ->> 'discount_paise')::BIGINT;
      v_gst_bps := (v_r ->> 'gst_rate_bps')::INTEGER;
      v_bill_share := v_alloc[v_idx + 1];
      v_line_total := v_after_arr[v_idx + 1] - v_bill_share;
      v_taxable := public.div_round_half_up(v_line_total::NUMERIC * 10000, (10000 + v_gst_bps)::NUMERIC);
      v_tax := v_line_total - v_taxable;
      IF v_supply_type = 'intra' THEN
        v_cgst := public.div_round_half_up(v_tax::NUMERIC, 2);
        v_sgst := v_tax - v_cgst;
        v_igst := 0;
      ELSE
        v_cgst := 0;
        v_sgst := 0;
        v_igst := v_tax;
      END IF;

      INSERT INTO public.invoice_items (
        id, invoice_id, company_id, sort_order, line_type,
        model_id, variant_id, product_id, colour_id,
        model_name_snapshot, old_name_snapshot, battery_name_snapshot,
        range_label_snapshot, mileage_snapshot, colour_name_snapshot,
        part_code_snapshot, serial_no_snapshot, hsn_sac_snapshot,
        gst_rate_bps, battery_warranty_months_snapshot, charger_warranty_months_snapshot,
        qty, unit_price_incl_paise, discount_paise, bill_discount_share_paise,
        line_total_incl_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_total_paise
      ) VALUES (
        v_item_id, v_invoice_id, v_target_company_id, v_idx, v_line_type,
        NULLIF(v_r ->> 'model_id', '')::UUID,
        NULLIF(v_r ->> 'variant_id', '')::UUID,
        NULLIF(v_r ->> 'product_id', '')::UUID,
        NULLIF(v_r ->> 'colour_id', '')::UUID,
        v_r ->> 'model_name_snapshot',
        v_r ->> 'old_name_snapshot',
        v_r ->> 'battery_name_snapshot',
        v_r ->> 'range_label_snapshot',
        v_r ->> 'mileage_snapshot',
        v_r ->> 'colour_name_snapshot',
        v_r ->> 'part_code_snapshot',
        v_r ->> 'serial_no_snapshot',
        v_r ->> 'hsn_sac_snapshot',
        v_gst_bps,
        (v_r ->> 'battery_warranty_months_snapshot')::INTEGER,
        (v_r ->> 'charger_warranty_months_snapshot')::INTEGER,
        v_qty, v_unit_price, v_discount, v_bill_share,
        v_line_total, v_taxable, v_cgst, v_sgst, v_igst, v_tax
      );

      IF v_line_type = 'vehicle' THEN
        v_units := COALESCE(v_r -> 'units', '[]'::jsonb);
        FOR v_uidx IN 0 .. jsonb_array_length(v_units) - 1 LOOP
          v_unit := v_units -> v_uidx;
          INSERT INTO public.invoice_vehicle_units (
            invoice_item_id, invoice_id, company_id, unit_index,
            chassis_no, motor_no, battery_no, charger_no, is_active_invoice
          ) VALUES (
            v_item_id, v_invoice_id, v_target_company_id, v_uidx + 1,
            upper(trim(COALESCE(v_unit ->> 'chassis_no', ''))),
            trim(COALESCE(v_unit ->> 'motor_no', '')),
            trim(COALESCE(v_unit ->> 'battery_no', '')),
            trim(COALESCE(v_unit ->> 'charger_no', '')),
            true
          );
        END LOOP;
      END IF;
    END LOOP;

    -- Insert payments if supplied
    IF p_payments IS NOT NULL THEN
      FOR v_idx IN 0 .. jsonb_array_length(p_payments) - 1 LOOP
        v_pay := p_payments -> v_idx;
        INSERT INTO public.payments (
          invoice_id, company_id, payment_date, mode,
          amount_paise, down_payment_paise, financed_amount_paise,
          loan_reference, reference, notes, created_by
        ) VALUES (
          v_invoice_id, v_target_company_id,
          COALESCE(NULLIF(v_pay ->> 'payment_date', '')::DATE, COALESCE(p_invoice_date, CURRENT_DATE)),
          v_pay ->> 'mode',
          (v_pay ->> 'amount_paise')::BIGINT,
          COALESCE((v_pay ->> 'down_payment_paise')::BIGINT, 0),
          COALESCE((v_pay ->> 'financed_amount_paise')::BIGINT, 0),
          trim(COALESCE(v_pay ->> 'loan_reference', '')),
          trim(COALESCE(v_pay ->> 'reference', '')),
          trim(COALESCE(v_pay ->> 'notes', '')),
          auth.uid()
        );
      END LOOP;
    END IF;

    -- Write immutable audit_log entry
    v_new_snapshot := public.get_invoice_snapshot_json(v_invoice_id);
    INSERT INTO public.audit_log (
      company_id, entity_type, entity_id, action, actor_id, actor_email, old_data, new_data
    ) VALUES (
      v_target_company_id, 'invoice', v_invoice_id,
      CASE WHEN p_invoice_id IS NULL THEN 'create' ELSE 'update' END,
      auth.uid(), COALESCE(v_actor_email, ''), v_old_snapshot, v_new_snapshot
    );

    RETURN v_invoice_id;
  END;
  $$;

  REVOKE ALL ON FUNCTION public.save_invoice_internal(
    UUID, UUID, TEXT, DATE, TEXT, JSONB, TEXT, TEXT, JSONB, JSONB, BIGINT
  ) FROM PUBLIC, anon, authenticated;

  -- ----------------------------------------------------------------------------
  -- 6. INCLUDE `products` IN BACKUP RPCs
  -- ----------------------------------------------------------------------------

  CREATE OR REPLACE FUNCTION public.export_backup_json()
  RETURNS JSONB
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
  DECLARE
    v_now TIMESTAMPTZ := now();
    v_actor_email TEXT;
    v_payload JSONB;
  BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only admin can export a full backup.'; END IF;

    UPDATE public.companies SET last_backup_at = v_now WHERE id IS NOT NULL;

    SELECT jsonb_build_object(
      'exported_at', v_now,
      'version', '2.0',
      'tables', jsonb_build_object(
        'companies', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.companies t), '[]'::jsonb),
        'profiles', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.profiles t), '[]'::jsonb),
        'user_companies', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.user_companies t), '[]'::jsonb),
        'vehicle_models', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.vehicle_models t), '[]'::jsonb),
        'battery_types', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.battery_types t), '[]'::jsonb),
        'colours', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.colours t), '[]'::jsonb),
        'model_variants', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.model_variants t), '[]'::jsonb),
        'products', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.products t), '[]'::jsonb),
        'customers', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.customers t), '[]'::jsonb),
        'invoices', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.invoices t), '[]'::jsonb),
        'invoice_items', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.invoice_items t), '[]'::jsonb),
        'invoice_vehicle_units', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.invoice_vehicle_units t), '[]'::jsonb),
        'payments', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.payments t), '[]'::jsonb),
        'audit_log', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.audit_log t), '[]'::jsonb)
      )
    ) INTO v_payload;

    SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = auth.uid();
    INSERT INTO public.audit_log (
      company_id, entity_type, entity_id, action, actor_id, actor_email, old_data, new_data
    ) VALUES (
      NULL, 'backup', NULL, 'backup', auth.uid(), COALESCE(v_actor_email, ''),
      NULL, jsonb_build_object('exported_at', v_now)
    );

    RETURN v_payload;
  END;
  $$;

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
      WHEN 'products' THEN 'id'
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

  REVOKE ALL ON FUNCTION public.export_backup_json() FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.export_backup_page(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.export_backup_json() TO authenticated;
  GRANT EXECUTE ON FUNCTION public.export_backup_page(TEXT, INTEGER, INTEGER) TO authenticated;

  COMMIT;
