-- ============================================================================
-- Lucky Billing v2 — Additive Migration: Model Mileage + Company UPI QR Codes
-- Run this ONLY if you ALREADY executed the v2 supabase/schema.sql before.
-- For a fresh database, just run supabase/schema.sql (already includes these).
-- Safe & idempotent: uses ADD COLUMN IF NOT EXISTS; zero data loss.
-- ============================================================================

BEGIN;

-- 1. Add columns safely
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS upi_qr_url TEXT NOT NULL DEFAULT '';

ALTER TABLE public.vehicle_models
  ADD COLUMN IF NOT EXISTS mileage TEXT NOT NULL DEFAULT '';

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS company_upi_qr_snapshot TEXT NOT NULL DEFAULT '';

ALTER TABLE public.invoice_items
  ADD COLUMN IF NOT EXISTS mileage_snapshot TEXT NOT NULL DEFAULT '';

-- 2. Update immutable invoices trigger to preserve company_upi_qr_snapshot
CREATE OR REPLACE FUNCTION public.guard_invoices_update()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled bills are read-only and cannot be modified.';
  END IF;
  IF NEW.id <> OLD.id
     OR NEW.company_id <> OLD.company_id
     OR NEW.invoice_prefix_snapshot <> OLD.invoice_prefix_snapshot
     OR NEW.invoice_number_seq <> OLD.invoice_number_seq
     OR NEW.invoice_number <> OLD.invoice_number THEN
    RAISE EXCEPTION 'Company and invoice number cannot be changed after a bill is saved.';
  END IF;

  NEW.created_by := OLD.created_by;
  NEW.created_at := OLD.created_at;
  NEW.company_name_snapshot := OLD.company_name_snapshot;
  NEW.company_address_snapshot := OLD.company_address_snapshot;
  NEW.company_gstin_snapshot := OLD.company_gstin_snapshot;
  NEW.company_phone_snapshot := OLD.company_phone_snapshot;
  NEW.company_email_snapshot := OLD.company_email_snapshot;
  NEW.company_state_name_snapshot := OLD.company_state_name_snapshot;
  NEW.company_state_code_snapshot := OLD.company_state_code_snapshot;
  NEW.company_bank_name_snapshot := OLD.company_bank_name_snapshot;
  NEW.company_bank_account_snapshot := OLD.company_bank_account_snapshot;
  NEW.company_bank_ifsc_snapshot := OLD.company_bank_ifsc_snapshot;
  NEW.company_bank_branch_snapshot := OLD.company_bank_branch_snapshot;
  NEW.company_upi_snapshot := OLD.company_upi_snapshot;
  NEW.company_upi_qr_snapshot := OLD.company_upi_qr_snapshot;
  NEW.company_logo_mode_snapshot := OLD.company_logo_mode_snapshot;

  IF NEW.status = 'cancelled' AND OLD.status = 'active' THEN
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'Only admin can cancel a bill.';
    END IF;
    IF COALESCE(trim(NEW.cancel_reason), '') = '' THEN
      RAISE EXCEPTION 'A cancellation reason is required.';
    END IF;
    NEW.cancelled_at := now();
    NEW.cancelled_by := auth.uid();
  END IF;

  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;

-- 3. Update save_invoice_internal to snapshot mileage & company_upi_qr_snapshot
CREATE OR REPLACE FUNCTION public.save_invoice_internal(
  p_invoice_id UUID,
  p_company_id UUID,
  p_invoice_number_seq TEXT,
  p_invoice_date DATE,
  p_invoice_type TEXT,
  p_customer JSONB,
  p_terms_text TEXT,
  p_notes TEXT,
  p_items JSONB,
  p_payments JSONB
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
  v_invoice_number TEXT;
  v_seller_state_code TEXT;
  v_supply_type TEXT;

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
  v_qty INTEGER;
  v_unit_price BIGINT;
  v_discount BIGINT;
  v_gst_bps INTEGER;
  v_line_gross BIGINT;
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
  v_colour_id UUID;
  v_model_name TEXT;
  v_old_name TEXT;
  v_bat_name TEXT;
  v_range_label TEXT;
  v_mileage TEXT;
  v_colour_name TEXT;
  v_hsn TEXT;
  v_bat_war INTEGER;
  v_chg_war INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'Your account is inactive. Contact admin.'; END IF;

  SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = auth.uid();

  IF p_invoice_type IS NULL OR p_invoice_type NOT IN ('retail', 'dealer') THEN
    RAISE EXCEPTION 'Invoice type must be retail or dealer.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one vehicle line item.';
  END IF;
  IF p_customer IS NULL OR jsonb_typeof(p_customer) <> 'object' THEN
    RAISE EXCEPTION 'Customer details are required.';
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
    v_target_company_id := v_company.id;
    v_invoice_number := v_company.invoice_prefix || v_seq;
    v_seller_state_code := v_company.state_code;

    IF EXISTS (
      SELECT 1 FROM public.invoices i
      WHERE i.company_id = v_target_company_id AND i.invoice_number = v_invoice_number
    ) THEN
      RAISE EXCEPTION 'Invoice number % is already used for % (cancelled numbers cannot be reused).',
        v_invoice_number, v_company.name;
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
    v_old_snapshot := public.get_invoice_snapshot_json(p_invoice_id);
    v_target_company_id := v_existing.company_id;
    v_seq := v_existing.invoice_number_seq;
    v_invoice_number := v_existing.invoice_number;
    v_seller_state_code := v_existing.company_state_code_snapshot;
    v_customer_id := v_existing.customer_id;
  END IF;

  IF v_cust_state_code = v_seller_state_code THEN
    v_supply_type := 'intra';
  ELSE
    v_supply_type := 'inter';
  END IF;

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
      customer_type = p_invoice_type, name = v_cust_name, shop_name = v_cust_shop,
      phone = v_cust_phone, address = v_cust_addr, state_name = v_cust_state_name,
      state_code = v_cust_state_code, gstin = v_cust_gstin
    WHERE id = v_customer_id AND company_id = v_target_company_id;
  END IF;

  v_count := jsonb_array_length(p_items);

  FOR v_idx IN 0 .. v_count - 1 LOOP
    v_item := p_items -> v_idx;
    IF jsonb_typeof(v_item) <> 'object' THEN RAISE EXCEPTION 'Item % must be an object.', v_idx + 1; END IF;
    v_qty := COALESCE((v_item ->> 'qty')::INTEGER, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Quantity must be at least 1 on line %.', v_idx + 1; END IF;
    IF NOT (v_item ? 'unit_price_incl_paise') OR NULLIF(trim(COALESCE(v_item ->> 'unit_price_incl_paise', '')), '') IS NULL THEN
      RAISE EXCEPTION 'Price is required on line %.', v_idx + 1;
    END IF;
    v_unit_price := (v_item ->> 'unit_price_incl_paise')::BIGINT;
    IF v_unit_price < 0 THEN RAISE EXCEPTION 'Price cannot be negative on line %.', v_idx + 1; END IF;
    v_discount := COALESCE((v_item ->> 'discount_paise')::BIGINT, 0);
    IF v_discount < 0 THEN RAISE EXCEPTION 'Discount cannot be negative on line %.', v_idx + 1; END IF;
    IF NOT (v_item ? 'gst_rate_bps') OR NULLIF(trim(COALESCE(v_item ->> 'gst_rate_bps', '')), '') IS NULL THEN
      RAISE EXCEPTION 'GST rate is required on line %.', v_idx + 1;
    END IF;
    v_gst_bps := (v_item ->> 'gst_rate_bps')::INTEGER;
    IF v_gst_bps NOT IN (0, 500, 1200, 1800, 2800) THEN
      RAISE EXCEPTION 'Unsupported GST rate on line % (allowed: 0%%, 5%%, 12%%, 18%%, 28%%).', v_idx + 1;
    END IF;
    IF COALESCE(trim(v_item ->> 'model_name_snapshot'), '') = '' THEN
      RAISE EXCEPTION 'Model name is required on line %.', v_idx + 1;
    END IF;

    v_line_gross := v_qty::BIGINT * v_unit_price;
    IF v_discount > v_line_gross THEN RAISE EXCEPTION 'Discount exceeds line amount on line %.', v_idx + 1; END IF;
    v_line_total := v_line_gross - v_discount;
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

    v_items_gross_total := v_items_gross_total + v_line_gross;
    v_items_disc_total := v_items_disc_total + v_discount;
    v_subtotal_incl := v_subtotal_incl + v_line_total;
    v_taxable_total := v_taxable_total + v_taxable;
    v_cgst_total := v_cgst_total + v_cgst;
    v_sgst_total := v_sgst_total + v_sgst;
    v_igst_total := v_igst_total + v_igst;
    v_tax_total := v_tax_total + v_tax;

    v_units := COALESCE(v_item -> 'units', '[]'::jsonb);
    IF jsonb_typeof(v_units) <> 'array' THEN RAISE EXCEPTION 'units must be an array on line %.', v_idx + 1; END IF;
    IF p_invoice_type = 'retail' AND jsonb_array_length(v_units) <> v_qty THEN
      RAISE EXCEPTION 'RETAIL bill requires % set(s) of chassis, motor, battery & charger numbers on line %.', v_qty, v_idx + 1;
    END IF;

    FOR v_uidx IN 0 .. jsonb_array_length(v_units) - 1 LOOP
      v_unit := v_units -> v_uidx;
      v_chassis := upper(trim(COALESCE(v_unit ->> 'chassis_no', '')));
      v_motor := trim(COALESCE(v_unit ->> 'motor_no', ''));
      v_battery := trim(COALESCE(v_unit ->> 'battery_no', ''));
      v_charger := trim(COALESCE(v_unit ->> 'charger_no', ''));
      IF p_invoice_type = 'retail' AND (v_chassis = '' OR v_motor = '' OR v_battery = '' OR v_charger = '') THEN
        RAISE EXCEPTION 'Line %, unit %: chassis, motor, battery, and charger numbers are all required for retail bills.', v_idx + 1, v_uidx + 1;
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
  END LOOP;

  v_grand_total := v_subtotal_incl;

  IF p_payments IS NOT NULL THEN
    IF jsonb_typeof(p_payments) <> 'array' THEN RAISE EXCEPTION 'payments must be a JSON array.'; END IF;
    FOR v_idx IN 0 .. jsonb_array_length(p_payments) - 1 LOOP
      v_pay := p_payments -> v_idx;
      v_pay_mode := COALESCE(v_pay ->> 'mode', '');
      IF v_pay_mode NOT IN ('cash', 'upi', 'bajaj_finance', 'advance', 'bank_transfer') THEN
        RAISE EXCEPTION 'Invalid payment mode on payment %.', v_idx + 1;
      END IF;
      v_pay_amt := COALESCE((v_pay ->> 'amount_paise')::BIGINT, 0);
      IF v_pay_amt <= 0 THEN RAISE EXCEPTION 'Payment amount must be greater than 0 on payment %.', v_idx + 1; END IF;
      v_down_amt := COALESCE((v_pay ->> 'down_payment_paise')::BIGINT, 0);
      v_fin_amt := COALESCE((v_pay ->> 'financed_amount_paise')::BIGINT, 0);
      IF v_down_amt < 0 OR v_fin_amt < 0 THEN RAISE EXCEPTION 'Down payment / financed amount cannot be negative.'; END IF;
      v_paid_total := v_paid_total + v_pay_amt;
    END LOOP;
  ELSIF p_invoice_id IS NOT NULL THEN
    SELECT COALESCE(sum(pay.amount_paise), 0)::BIGINT INTO v_paid_total
    FROM public.payments pay
    WHERE pay.invoice_id = p_invoice_id AND pay.company_id = v_target_company_id;
  END IF;

  v_balance_due := GREATEST(0, v_grand_total - v_paid_total);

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
      items_gross_paise, items_discount_paise, subtotal_incl_paise,
      taxable_total_paise, cgst_total_paise, sgst_total_paise, igst_total_paise,
      tax_total_paise, grand_total_paise, amount_paid_paise, balance_due_paise,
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
      v_items_gross_total, v_items_disc_total, v_subtotal_incl,
      v_taxable_total, v_cgst_total, v_sgst_total, v_igst_total,
      v_tax_total, v_grand_total, v_paid_total, v_balance_due,
      COALESCE(p_notes, ''), auth.uid(), auth.uid()
    ) RETURNING id INTO v_invoice_id;
  ELSE
    UPDATE public.invoices SET
      invoice_date = COALESCE(p_invoice_date, invoice_date),
      invoice_type = p_invoice_type, customer_id = v_customer_id,
      customer_name = v_cust_name, customer_shop_name = v_cust_shop,
      customer_phone = v_cust_phone, customer_address = v_cust_addr,
      customer_gstin = v_cust_gstin, shipped_to_name = v_ship_name,
      shipped_to_address = v_ship_addr, place_of_supply_state = v_cust_state_name,
      place_of_supply_code = v_cust_state_code, supply_type = v_supply_type,
      terms_text = COALESCE(p_terms_text, terms_text),
      items_gross_paise = v_items_gross_total, items_discount_paise = v_items_disc_total,
      subtotal_incl_paise = v_subtotal_incl, taxable_total_paise = v_taxable_total,
      cgst_total_paise = v_cgst_total, sgst_total_paise = v_sgst_total,
      igst_total_paise = v_igst_total, tax_total_paise = v_tax_total,
      grand_total_paise = v_grand_total, amount_paid_paise = v_paid_total,
      balance_due_paise = v_balance_due, notes = COALESCE(p_notes, '')
    WHERE id = p_invoice_id AND company_id = v_target_company_id;

    v_invoice_id := p_invoice_id;
    DELETE FROM public.invoice_items WHERE invoice_id = v_invoice_id AND company_id = v_target_company_id;
    IF p_payments IS NOT NULL THEN
      DELETE FROM public.payments WHERE invoice_id = v_invoice_id AND company_id = v_target_company_id;
    END IF;
  END IF;

  FOR v_idx IN 0 .. v_count - 1 LOOP
    v_item := p_items -> v_idx;
    v_qty := (v_item ->> 'qty')::INTEGER;
    v_unit_price := (v_item ->> 'unit_price_incl_paise')::BIGINT;
    v_discount := COALESCE((v_item ->> 'discount_paise')::BIGINT, 0);
    v_gst_bps := (v_item ->> 'gst_rate_bps')::INTEGER;
    v_line_total := v_qty::BIGINT * v_unit_price - v_discount;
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

    v_model_id := NULLIF(trim(COALESCE(v_item ->> 'model_id', '')), '')::UUID;
    v_variant_id := NULLIF(trim(COALESCE(v_item ->> 'variant_id', '')), '')::UUID;
    v_colour_id := NULLIF(trim(COALESCE(v_item ->> 'colour_id', '')), '')::UUID;
    v_model_name := trim(v_item ->> 'model_name_snapshot');
    v_old_name := trim(COALESCE(v_item ->> 'old_name_snapshot', ''));
    v_bat_name := trim(COALESCE(v_item ->> 'battery_name_snapshot', ''));
    v_range_label := trim(COALESCE(v_item ->> 'range_label_snapshot', ''));
    v_mileage := trim(COALESCE(v_item ->> 'mileage_snapshot', ''));
    v_colour_name := trim(COALESCE(v_item ->> 'colour_name_snapshot', ''));
    v_hsn := COALESCE(NULLIF(trim(v_item ->> 'hsn_sac_snapshot'), ''), '8711');
    v_bat_war := GREATEST(0, COALESCE((v_item ->> 'battery_warranty_months_snapshot')::INTEGER, 0));
    v_chg_war := GREATEST(0, COALESCE((v_item ->> 'charger_warranty_months_snapshot')::INTEGER, 0));

    INSERT INTO public.invoice_items (
      invoice_id, company_id, sort_order,
      model_id, variant_id, colour_id,
      model_name_snapshot, old_name_snapshot, battery_name_snapshot,
      range_label_snapshot, mileage_snapshot, colour_name_snapshot, hsn_sac_snapshot,
      gst_rate_bps, battery_warranty_months_snapshot, charger_warranty_months_snapshot,
      qty, unit_price_incl_paise, discount_paise, line_total_incl_paise,
      taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_total_paise
    ) VALUES (
      v_invoice_id, v_target_company_id, v_idx,
      v_model_id, v_variant_id, v_colour_id,
      v_model_name, v_old_name, v_bat_name,
      v_range_label, v_mileage, v_colour_name, v_hsn,
      v_gst_bps, v_bat_war, v_chg_war,
      v_qty, v_unit_price, v_discount, v_line_total,
      v_taxable, v_cgst, v_sgst, v_igst, v_tax
    ) RETURNING id INTO v_item_id;

    v_units := COALESCE(v_item -> 'units', '[]'::jsonb);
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
  END LOOP;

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

-- Re-confirm locked permissions
REVOKE ALL ON FUNCTION public.guard_invoices_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_invoice_internal(
  UUID, UUID, TEXT, DATE, TEXT, JSONB, TEXT, TEXT, JSONB, JSONB
) FROM PUBLIC, anon, authenticated;

COMMIT;
