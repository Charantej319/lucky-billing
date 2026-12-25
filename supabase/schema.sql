-- ============================================================================
-- Lucky Billing v3 — Supabase PostgreSQL Schema, RLS, Audit Log & Atomic RPCs
-- INTENDED FOR: Fresh Supabase project (run once in SQL Editor).
--
-- Tables:
--   1. companies              (LEV- Khammam, LM- Karimnagar)
--   2. profiles               (role: admin / employee, is_active)
--   3. user_companies         (employee -> one or both companies)
--   4. vehicle_models         (name, old_name, HSN 8711, GST %, warranties, image_url)
--   5. battery_types          (shared master list, image_url)
--   6. colours                (shared master list)
--   7. model_variants         (model + battery + range, tax-inclusive prices)
--   8. products               (shared spare_part / accessory / battery catalogue)
--   9. customers              (company-isolated, searchable by phone)
--  10. invoices               (immutable snapshots, unique # per company)
--  11. invoice_items          (line item snapshots, composite FK to invoices)
--  12. invoice_vehicle_units  (per-unit chassis/motor/battery/charger numbers)
--  13. payments               (cash, upi, bajaj_finance, advance, bank_transfer)
--  14. audit_log              (append-only; admin-only SELECT; never editable)
--
-- Security model:
--   - All money stored in integer paise (BIGINT), never floating point.
--   - GST rates supported: 0%, 5%, 12%, 18%, 28% (configurable per model & line).
--   - RPC-ONLY writes for customers, invoices, invoice_items,
--     invoice_vehicle_units, payments, and audit_log.
--   - Invoices are NEVER deleted; cancelled invoice numbers cannot be reused.
--   - Active chassis numbers cannot repeat across active bills (partial UNIQUE).
--   - Only admin manages master data, cancels bills, views audit_log, exports backup.
--   - All SECURITY DEFINER functions use SET search_path = '' and explicit grants.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE public.companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address_line TEXT NOT NULL,
  city TEXT NOT NULL,
  state_name TEXT NOT NULL DEFAULT 'Telangana',
  state_code TEXT NOT NULL DEFAULT '36',
  pincode TEXT NOT NULL,
  gstin TEXT NOT NULL UNIQUE,
  invoice_prefix TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  bank_account_no TEXT NOT NULL DEFAULT '',
  bank_ifsc TEXT NOT NULL DEFAULT '',
  bank_branch TEXT NOT NULL DEFAULT '',
  upi_id TEXT NOT NULL DEFAULT '',
  upi_qr_url TEXT NOT NULL DEFAULT '',
  default_terms TEXT NOT NULL DEFAULT '',
  logo_mode TEXT NOT NULL DEFAULT 'full' CHECK (logo_mode IN ('full', 'emblem')),
  last_backup_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'employee' CHECK (role IN ('admin', 'employee')),
  is_active BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.user_companies (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, company_id)
);

-- Shared master data (admin-managed only)
CREATE TABLE public.vehicle_models (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  old_name TEXT NOT NULL DEFAULT '',
  hsn_code TEXT NOT NULL DEFAULT '8711',
  gst_rate_bps INTEGER NOT NULL DEFAULT 500 CHECK (gst_rate_bps IN (0, 500, 1200, 1800, 2800)),
  mileage TEXT NOT NULL DEFAULT '',
  battery_warranty_months INTEGER NOT NULL DEFAULT 0 CHECK (battery_warranty_months >= 0),
  charger_warranty_months INTEGER NOT NULL DEFAULT 0 CHECK (charger_warranty_months >= 0),
  image_url TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.battery_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.colours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  hex_code TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Model + Battery + Range variants with tax-inclusive Retail & Dealer prices
CREATE TABLE public.model_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id UUID NOT NULL REFERENCES public.vehicle_models(id),
  battery_type_id UUID NOT NULL REFERENCES public.battery_types(id),
  range_label TEXT NOT NULL,
  retail_price_paise BIGINT NOT NULL DEFAULT 0 CHECK (retail_price_paise >= 0),
  dealer_price_paise BIGINT NOT NULL DEFAULT 0 CHECK (dealer_price_paise >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_model_battery_range UNIQUE (model_id, battery_type_id, range_label)
);

-- Shared products catalogue for spare_part, accessory, battery (admin-managed only)
CREATE TABLE public.products (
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

CREATE INDEX idx_products_category_active ON public.products (category, is_active, name);
CREATE INDEX idx_products_part_code ON public.products (part_code) WHERE part_code <> '';

-- Customers (company-isolated; populated/updated via billing RPC)
CREATE TABLE public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id),
  customer_type TEXT NOT NULL CHECK (customer_type IN ('retail', 'dealer')),
  name TEXT NOT NULL,
  shop_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  state_name TEXT NOT NULL DEFAULT 'Telangana',
  state_code TEXT NOT NULL DEFAULT '36',
  gstin TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_customers_id_company UNIQUE (id, company_id)
);

CREATE INDEX idx_customers_company_phone ON public.customers (company_id, phone);
CREATE INDEX idx_customers_company_name ON public.customers (company_id, name);

-- Invoices (NEVER deleted; cancelled invoice numbers cannot be reused)
CREATE TABLE public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id),
  invoice_prefix_snapshot TEXT NOT NULL,
  invoice_number_seq TEXT NOT NULL CHECK (invoice_number_seq ~ '^[0-9]+$'),
  invoice_number TEXT NOT NULL CHECK (invoice_number = invoice_prefix_snapshot || invoice_number_seq),
  invoice_date DATE NOT NULL,
  invoice_type TEXT NOT NULL CHECK (invoice_type IN ('retail', 'dealer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  customer_id UUID,

  -- Immutable company snapshot at save time
  company_name_snapshot TEXT NOT NULL,
  company_address_snapshot TEXT NOT NULL,
  company_gstin_snapshot TEXT NOT NULL,
  company_phone_snapshot TEXT NOT NULL DEFAULT '',
  company_email_snapshot TEXT NOT NULL DEFAULT '',
  company_state_name_snapshot TEXT NOT NULL,
  company_state_code_snapshot TEXT NOT NULL,
  company_bank_name_snapshot TEXT NOT NULL DEFAULT '',
  company_bank_account_snapshot TEXT NOT NULL DEFAULT '',
  company_bank_ifsc_snapshot TEXT NOT NULL DEFAULT '',
  company_bank_branch_snapshot TEXT NOT NULL DEFAULT '',
  company_upi_snapshot TEXT NOT NULL DEFAULT '',
  company_upi_qr_snapshot TEXT NOT NULL DEFAULT '',
  company_logo_mode_snapshot TEXT NOT NULL CHECK (company_logo_mode_snapshot IN ('full', 'emblem')),

  -- Billed-to & shipped-to customer snapshot
  customer_name TEXT NOT NULL,
  customer_shop_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  customer_gstin TEXT NOT NULL DEFAULT '',
  shipped_to_name TEXT NOT NULL DEFAULT '',
  shipped_to_address TEXT NOT NULL DEFAULT '',
  place_of_supply_state TEXT NOT NULL,
  place_of_supply_code TEXT NOT NULL,
  supply_type TEXT NOT NULL CHECK (supply_type IN ('intra', 'inter')),

  -- Snapshot of terms
  terms_text TEXT NOT NULL DEFAULT '',

  -- Totals (integer paise; tax-inclusive pricing)
  items_gross_paise BIGINT NOT NULL CHECK (items_gross_paise >= 0),
  items_discount_paise BIGINT NOT NULL CHECK (items_discount_paise >= 0),
  bill_discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (bill_discount_paise >= 0),
  total_discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (total_discount_paise >= 0),
  subtotal_incl_paise BIGINT NOT NULL CHECK (subtotal_incl_paise >= 0),
  taxable_total_paise BIGINT NOT NULL CHECK (taxable_total_paise >= 0),
  cgst_total_paise BIGINT NOT NULL DEFAULT 0 CHECK (cgst_total_paise >= 0),
  sgst_total_paise BIGINT NOT NULL DEFAULT 0 CHECK (sgst_total_paise >= 0),
  igst_total_paise BIGINT NOT NULL DEFAULT 0 CHECK (igst_total_paise >= 0),
  tax_total_paise BIGINT NOT NULL CHECK (tax_total_paise >= 0),
  round_off_paise INTEGER NOT NULL DEFAULT 0 CHECK (round_off_paise BETWEEN -50 AND 50),
  grand_total_paise BIGINT NOT NULL CHECK (grand_total_paise >= 0),

  -- Payments summary (always equals sum of payments table, never exceeds bill total)
  amount_paid_paise BIGINT NOT NULL DEFAULT 0 CHECK (amount_paid_paise >= 0),
  balance_due_paise BIGINT NOT NULL DEFAULT 0 CHECK (balance_due_paise >= 0),

  notes TEXT NOT NULL DEFAULT '',

  -- Cancellation metadata (admin only)
  cancel_reason TEXT,
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES public.profiles(id),

  created_by UUID REFERENCES public.profiles(id),
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_invoices_company_number UNIQUE (company_id, invoice_number),
  CONSTRAINT uq_invoices_id_company UNIQUE (id, company_id),
  CONSTRAINT chk_invoices_paid_lte_total CHECK (amount_paid_paise <= grand_total_paise),
  CONSTRAINT fk_invoices_customer_company
    FOREIGN KEY (customer_id, company_id) REFERENCES public.customers (id, company_id)
);

-- Normalize numeric invoice serial ('0042' -> '42', '0000' -> '0') without overflow
CREATE OR REPLACE FUNCTION public.normalize_invoice_seq(p_seq TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT COALESCE(NULLIF(ltrim(trim(COALESCE(p_seq, '')), '0'), ''), '0');
$$;

-- Enforce numeric uniqueness per company while preserving exact typed leading zeros
CREATE UNIQUE INDEX uq_invoices_company_seq_numeric
  ON public.invoices (company_id, public.normalize_invoice_seq(invoice_number_seq));

CREATE INDEX idx_invoices_company_date ON public.invoices (company_id, invoice_date DESC, created_at DESC);
CREATE INDEX idx_invoices_company_status ON public.invoices (company_id, status);
CREATE INDEX idx_invoices_company_balance ON public.invoices (company_id, balance_due_paise) WHERE status = 'active' AND balance_due_paise > 0;
CREATE INDEX idx_invoices_customer_phone ON public.invoices (company_id, customer_phone);

CREATE TABLE public.invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL,
  company_id UUID NOT NULL REFERENCES public.companies(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  line_type TEXT NOT NULL DEFAULT 'vehicle' CHECK (line_type IN ('vehicle', 'spare_part', 'accessory', 'battery', 'charger', 'service')),

  -- Catalogue references (display always uses snapshot columns!)
  model_id UUID REFERENCES public.vehicle_models(id),
  variant_id UUID REFERENCES public.model_variants(id),
  product_id UUID REFERENCES public.products(id),
  colour_id UUID REFERENCES public.colours(id),

  -- Immutable snapshots
  model_name_snapshot TEXT NOT NULL,
  old_name_snapshot TEXT NOT NULL DEFAULT '',
  battery_name_snapshot TEXT NOT NULL DEFAULT '',
  range_label_snapshot TEXT NOT NULL DEFAULT '',
  mileage_snapshot TEXT NOT NULL DEFAULT '',
  colour_name_snapshot TEXT NOT NULL DEFAULT '',
  part_code_snapshot TEXT NOT NULL DEFAULT '',
  serial_no_snapshot TEXT NOT NULL DEFAULT '',
  hsn_sac_snapshot TEXT NOT NULL DEFAULT '8711',
  gst_rate_bps INTEGER NOT NULL CHECK (gst_rate_bps IN (0, 500, 1200, 1800, 2800)),
  battery_warranty_months_snapshot INTEGER NOT NULL DEFAULT 0 CHECK (battery_warranty_months_snapshot >= 0),
  charger_warranty_months_snapshot INTEGER NOT NULL DEFAULT 0 CHECK (charger_warranty_months_snapshot >= 0),

  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_incl_paise BIGINT NOT NULL CHECK (unit_price_incl_paise > 0),
  discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  bill_discount_share_paise BIGINT NOT NULL DEFAULT 0 CHECK (bill_discount_share_paise >= 0),
  line_total_incl_paise BIGINT NOT NULL CHECK (line_total_incl_paise >= 0),
  taxable_paise BIGINT NOT NULL CHECK (taxable_paise >= 0),
  cgst_paise BIGINT NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  sgst_paise BIGINT NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  igst_paise BIGINT NOT NULL DEFAULT 0 CHECK (igst_paise >= 0),
  tax_total_paise BIGINT NOT NULL CHECK (tax_total_paise >= 0),

  CONSTRAINT uq_invoice_items_id_inv_company UNIQUE (id, invoice_id, company_id),
  CONSTRAINT fk_invoice_items_invoice_company
    FOREIGN KEY (invoice_id, company_id) REFERENCES public.invoices (id, company_id)
);

CREATE INDEX idx_invoice_items_invoice_id ON public.invoice_items (invoice_id, sort_order);
CREATE INDEX idx_invoice_items_company_id ON public.invoice_items (company_id);
CREATE INDEX idx_invoice_items_product_id ON public.invoice_items (product_id) WHERE product_id IS NOT NULL;

-- Per-vehicle serial numbers (required for RETAIL bills; 1 row per vehicle unit)
CREATE TABLE public.invoice_vehicle_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_item_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  company_id UUID NOT NULL REFERENCES public.companies(id),
  unit_index INTEGER NOT NULL CHECK (unit_index >= 1),
  chassis_no TEXT NOT NULL DEFAULT '',
  motor_no TEXT NOT NULL DEFAULT '',
  battery_no TEXT NOT NULL DEFAULT '',
  charger_no TEXT NOT NULL DEFAULT '',
  is_active_invoice BOOLEAN NOT NULL DEFAULT true,

  CONSTRAINT fk_vehicle_units_item
    FOREIGN KEY (invoice_item_id, invoice_id, company_id)
    REFERENCES public.invoice_items (id, invoice_id, company_id) ON DELETE CASCADE
);

CREATE INDEX idx_vehicle_units_invoice ON public.invoice_vehicle_units (invoice_id);
CREATE INDEX idx_vehicle_units_chassis_search ON public.invoice_vehicle_units (upper(trim(chassis_no)));
-- Chassis numbers must NEVER repeat across active bills (freed automatically if bill is cancelled)
CREATE UNIQUE INDEX uq_active_chassis_no
  ON public.invoice_vehicle_units (upper(trim(chassis_no)))
  WHERE is_active_invoice = true AND trim(chassis_no) <> '';

-- Payments (one or more per bill; supports later payments against balance)
CREATE TABLE public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL,
  company_id UUID NOT NULL REFERENCES public.companies(id),
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  mode TEXT NOT NULL CHECK (mode IN ('cash', 'upi', 'bajaj_finance', 'advance', 'bank_transfer')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  down_payment_paise BIGINT NOT NULL DEFAULT 0 CHECK (down_payment_paise >= 0),
  financed_amount_paise BIGINT NOT NULL DEFAULT 0 CHECK (financed_amount_paise >= 0),
  loan_reference TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT fk_payments_invoice_company
    FOREIGN KEY (invoice_id, company_id) REFERENCES public.invoices (id, company_id)
);

CREATE INDEX idx_payments_invoice_id ON public.payments (invoice_id, payment_date, created_at);
CREATE INDEX idx_payments_company_id ON public.payments (company_id);

-- Append-only Audit Log (users can NEVER edit or delete; admin can only SELECT)
CREATE TABLE public.audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id),
  entity_type TEXT NOT NULL,
  entity_id UUID,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'cancel', 'payment', 'backup')),
  actor_id UUID REFERENCES public.profiles(id),
  actor_email TEXT NOT NULL DEFAULT '',
  old_data JSONB,
  new_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_log_created_at ON public.audit_log (created_at DESC);
CREATE INDEX idx_audit_log_entity ON public.audit_log (entity_type, entity_id);

-- ----------------------------------------------------------------------------
-- 2. HELPER FUNCTIONS (SECURITY DEFINER, locked search_path = '')
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.is_active = true AND p.role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.has_company_access(p_company_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_active = true
      AND (
        p.role = 'admin'
        OR EXISTS (
          SELECT 1 FROM public.user_companies uc
          WHERE uc.user_id = auth.uid() AND uc.company_id = p_company_id
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.div_round_half_up(p_num NUMERIC, p_den NUMERIC)
RETURNS BIGINT
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT floor((p_num + (p_den / 2)) / p_den)::BIGINT;
$$;

CREATE OR REPLACE FUNCTION public.get_invoice_snapshot_json(p_invoice_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'invoice', to_jsonb(i),
    'items', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(ii) || jsonb_build_object(
          'units', COALESCE((
            SELECT jsonb_agg(to_jsonb(u) ORDER BY u.unit_index)
            FROM public.invoice_vehicle_units u
            WHERE u.invoice_item_id = ii.id
          ), '[]'::jsonb)
        )
        ORDER BY ii.sort_order
      )
      FROM public.invoice_items ii
      WHERE ii.invoice_id = i.id
    ), '[]'::jsonb),
    'payments', COALESCE((
      SELECT jsonb_agg(to_jsonb(pay) ORDER BY pay.payment_date, pay.created_at)
      FROM public.payments pay
      WHERE pay.invoice_id = i.id
    ), '[]'::jsonb)
  )
  FROM public.invoices i
  WHERE i.id = p_invoice_id;
$$;

-- ----------------------------------------------------------------------------
-- 3. TRIGGERS (hardened search_path = '')
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_companies_updated_at BEFORE UPDATE ON public.companies FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_vehicle_models_updated_at BEFORE UPDATE ON public.vehicle_models FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_battery_types_updated_at BEFORE UPDATE ON public.battery_types FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_colours_updated_at BEFORE UPDATE ON public.colours FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_model_variants_updated_at BEFORE UPDATE ON public.model_variants FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_customers_updated_at BEFORE UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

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

CREATE TRIGGER trg_audit_products
  AFTER INSERT OR UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.audit_products_change();

-- Auto-create profile row for new Auth user (always employee, INACTIVE until admin activates)
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role, is_active)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', split_part(COALESCE(NEW.email, ''), '@', 1)),
    'employee',
    false
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- Protect profile role/active/identity changes
CREATE OR REPLACE FUNCTION public.guard_profiles_update()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (NEW.id <> OLD.id OR NEW.email <> OLD.email) AND auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'User ID and email cannot be changed.';
  END IF;
  IF (NEW.role <> OLD.role OR NEW.is_active <> OLD.is_active) AND auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only admin can change user roles or active status.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_profiles_update
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profiles_update();

-- Immutable invoices guard (blocks edits to cancelled bills, protects snapshots, admin-only cancel)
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

CREATE TRIGGER trg_guard_invoices_update
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoices_update();

-- Strict guard on invoice_items
CREATE OR REPLACE FUNCTION public.guard_invoice_items_write()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_status TEXT;
  v_inv_company_id UUID;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.invoice_id <> OLD.invoice_id OR NEW.company_id <> OLD.company_id) THEN
    RAISE EXCEPTION 'Invoice item cannot be moved to another invoice or company.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    SELECT i.status INTO v_status FROM public.invoices i WHERE i.id = OLD.invoice_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Parent invoice not found.'; END IF;
    IF v_status = 'cancelled' THEN RAISE EXCEPTION 'Line items of a cancelled bill cannot be modified.'; END IF;
    RETURN OLD;
  END IF;

  SELECT i.status, i.company_id INTO v_status, v_inv_company_id FROM public.invoices i WHERE i.id = NEW.invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Parent invoice not found.'; END IF;
  IF NEW.company_id <> v_inv_company_id THEN RAISE EXCEPTION 'Invoice item company_id must match parent invoice company_id.'; END IF;
  IF v_status = 'cancelled' THEN RAISE EXCEPTION 'Line items of a cancelled bill cannot be modified.'; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_invoice_items_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_items_write();

-- Append-only guard on audit_log (cannot ever be edited or deleted)
CREATE OR REPLACE FUNCTION public.guard_audit_log_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only and cannot be modified or deleted.';
END;
$$;

CREATE TRIGGER trg_audit_log_immutable
  BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.guard_audit_log_immutable();

-- ----------------------------------------------------------------------------
-- 4. ROW LEVEL SECURITY & LEAST-PRIVILEGE TABLE GRANTS
-- ----------------------------------------------------------------------------

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battery_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.colours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_vehicle_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

-- Start from ZERO privileges for PUBLIC, anon, authenticated on every table
REVOKE ALL ON TABLE
  public.companies, public.profiles, public.user_companies,
  public.vehicle_models, public.battery_types, public.colours, public.model_variants,
  public.products,
  public.customers, public.invoices, public.invoice_items,
  public.invoice_vehicle_units, public.payments, public.audit_log
FROM PUBLIC, anon, authenticated;

-- Master data & admin tables
GRANT SELECT, UPDATE ON TABLE public.companies TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.user_companies TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.vehicle_models TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.battery_types TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.colours TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.model_variants TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.products TO authenticated;

-- Transactional & audit tables: SELECT ONLY (all writes are RPC-ONLY!)
GRANT SELECT ON TABLE public.customers TO authenticated;
GRANT SELECT ON TABLE public.invoices TO authenticated;
GRANT SELECT ON TABLE public.invoice_items TO authenticated;
GRANT SELECT ON TABLE public.invoice_vehicle_units TO authenticated;
GRANT SELECT ON TABLE public.payments TO authenticated;
GRANT SELECT ON TABLE public.audit_log TO authenticated;

-- COMPANIES
CREATE POLICY companies_select ON public.companies FOR SELECT TO authenticated
  USING (public.has_company_access(id));
CREATE POLICY companies_update_admin ON public.companies FOR UPDATE TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- PROFILES
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_admin());
CREATE POLICY profiles_update_self_or_admin ON public.profiles FOR UPDATE TO authenticated
  USING ((id = auth.uid() AND public.is_active_user()) OR public.is_admin())
  WITH CHECK ((id = auth.uid() AND public.is_active_user()) OR public.is_admin());

-- USER_COMPANIES
CREATE POLICY user_companies_select ON public.user_companies FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());
CREATE POLICY user_companies_insert_admin ON public.user_companies FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());
CREATE POLICY user_companies_delete_admin ON public.user_companies FOR DELETE TO authenticated
  USING (public.is_admin());

-- MASTER DATA (all active users SELECT; only admin INSERT/UPDATE)
CREATE POLICY vehicle_models_select ON public.vehicle_models FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY vehicle_models_insert_admin ON public.vehicle_models FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY vehicle_models_update_admin ON public.vehicle_models FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY battery_types_select ON public.battery_types FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY battery_types_insert_admin ON public.battery_types FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY battery_types_update_admin ON public.battery_types FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY colours_select ON public.colours FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY colours_insert_admin ON public.colours FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY colours_update_admin ON public.colours FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY model_variants_select ON public.model_variants FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY model_variants_insert_admin ON public.model_variants FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY model_variants_update_admin ON public.model_variants FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY products_select ON public.products FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY products_insert_admin ON public.products FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY products_update_admin ON public.products FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- CUSTOMERS, INVOICES, ITEMS, VEHICLE UNITS, PAYMENTS (SELECT ONLY, company-isolated)
CREATE POLICY customers_select ON public.customers FOR SELECT TO authenticated
  USING (public.has_company_access(company_id));

CREATE POLICY invoices_select ON public.invoices FOR SELECT TO authenticated
  USING (public.has_company_access(company_id));

CREATE POLICY invoice_items_select ON public.invoice_items FOR SELECT TO authenticated
  USING (
    public.has_company_access(company_id)
    AND EXISTS (
      SELECT 1 FROM public.invoices i
      WHERE i.id = invoice_items.invoice_id AND i.company_id = invoice_items.company_id
    )
  );

CREATE POLICY vehicle_units_select ON public.invoice_vehicle_units FOR SELECT TO authenticated
  USING (
    public.has_company_access(company_id)
    AND EXISTS (
      SELECT 1 FROM public.invoices i
      WHERE i.id = invoice_vehicle_units.invoice_id AND i.company_id = invoice_vehicle_units.company_id
    )
  );

CREATE POLICY payments_select ON public.payments FOR SELECT TO authenticated
  USING (
    public.has_company_access(company_id)
    AND EXISTS (
      SELECT 1 FROM public.invoices i
      WHERE i.id = payments.invoice_id AND i.company_id = payments.company_id
    )
  );

-- AUDIT LOG (admin-only SELECT; append-only via RPCs)
CREATE POLICY audit_log_select_admin ON public.audit_log FOR SELECT TO authenticated
  USING (public.is_admin());

-- PRIVATE SUPABASE STORAGE BUCKET `product-images` (JPG/PNG/WebP only, 2 MB limit)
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
-- 5. ATOMIC BILLING RPCs (single-transaction save + audit log)
-- ----------------------------------------------------------------------------

-- Internal save function (NEVER executable directly by PUBLIC/anon/authenticated)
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
  IF p_invoice_type = 'dealer' AND v_cust_gstin = '' THEN
    RAISE EXCEPTION 'GSTIN is required for dealer bills.';
  END IF;
  IF v_cust_gstin <> '' AND v_cust_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$' THEN
    RAISE EXCEPTION 'Invalid GSTIN format. Enter a valid 15-character GSTIN (e.g. 36ABCDE1234F1Z5).';
  END IF;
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

-- Public RPC wrappers
CREATE OR REPLACE FUNCTION public.create_invoice(
  p_company_id UUID,
  p_invoice_number_seq TEXT,
  p_invoice_date DATE,
  p_invoice_type TEXT,
  p_customer JSONB,
  p_terms_text TEXT,
  p_notes TEXT,
  p_items JSONB,
  p_payments JSONB,
  p_bill_discount_paise BIGINT DEFAULT 0
)
RETURNS UUID
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.save_invoice_internal(
    NULL, p_company_id, p_invoice_number_seq, p_invoice_date, p_invoice_type,
    p_customer, p_terms_text, p_notes, p_items, COALESCE(p_payments, '[]'::jsonb),
    COALESCE(p_bill_discount_paise, 0)
  );
$$;

CREATE OR REPLACE FUNCTION public.update_invoice(
  p_invoice_id UUID,
  p_invoice_date DATE,
  p_invoice_type TEXT,
  p_customer JSONB,
  p_terms_text TEXT,
  p_notes TEXT,
  p_items JSONB,
  p_payments JSONB DEFAULT NULL,
  p_bill_discount_paise BIGINT DEFAULT 0
)
RETURNS UUID
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.save_invoice_internal(
    p_invoice_id, NULL, NULL, p_invoice_date, p_invoice_type,
    p_customer, p_terms_text, p_notes, p_items, p_payments,
    COALESCE(p_bill_discount_paise, 0)
  );
$$;

-- Record a later payment against an active invoice's pending balance
CREATE OR REPLACE FUNCTION public.add_payment(
  p_invoice_id UUID,
  p_payment_date DATE,
  p_mode TEXT,
  p_amount_paise BIGINT,
  p_down_payment_paise BIGINT DEFAULT 0,
  p_financed_amount_paise BIGINT DEFAULT 0,
  p_loan_reference TEXT DEFAULT '',
  p_reference TEXT DEFAULT '',
  p_notes TEXT DEFAULT ''
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_inv public.invoices%ROWTYPE;
  v_pay_id UUID;
  v_existing_paid BIGINT;
  v_paid_total BIGINT;
  v_old_snapshot JSONB;
  v_actor_email TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'Your account is inactive. Contact admin.'; END IF;
  IF p_mode NOT IN ('cash', 'upi', 'bajaj_finance', 'advance', 'bank_transfer') THEN
    RAISE EXCEPTION 'Invalid payment mode.';
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than 0.';
  END IF;

  SELECT i.* INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found.'; END IF;
  IF NOT public.has_company_access(v_inv.company_id) THEN
    RAISE EXCEPTION 'You do not have access to this company.';
  END IF;
  IF v_inv.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot add payment to a cancelled invoice.';
  END IF;

  SELECT COALESCE(sum(pay.amount_paise), 0)::BIGINT INTO v_existing_paid
  FROM public.payments pay
  WHERE pay.invoice_id = v_inv.id AND pay.company_id = v_inv.company_id;

  IF v_existing_paid + p_amount_paise > v_inv.grand_total_paise THEN
    RAISE EXCEPTION 'Payment exceeds remaining balance due (% paise remaining).',
      GREATEST(0, v_inv.grand_total_paise - v_existing_paid);
  END IF;

  v_old_snapshot := jsonb_build_object(
    'invoice_number', v_inv.invoice_number,
    'amount_paid_paise', v_inv.amount_paid_paise,
    'balance_due_paise', v_inv.balance_due_paise
  );

  INSERT INTO public.payments (
    invoice_id, company_id, payment_date, mode,
    amount_paise, down_payment_paise, financed_amount_paise,
    loan_reference, reference, notes, created_by
  ) VALUES (
    v_inv.id, v_inv.company_id, COALESCE(p_payment_date, CURRENT_DATE), p_mode,
    p_amount_paise, GREATEST(0, COALESCE(p_down_payment_paise, 0)),
    GREATEST(0, COALESCE(p_financed_amount_paise, 0)),
    trim(COALESCE(p_loan_reference, '')), trim(COALESCE(p_reference, '')),
    trim(COALESCE(p_notes, '')), auth.uid()
  ) RETURNING id INTO v_pay_id;

  v_paid_total := v_existing_paid + p_amount_paise;

  UPDATE public.invoices SET
    amount_paid_paise = v_paid_total,
    balance_due_paise = v_inv.grand_total_paise - v_paid_total
  WHERE id = v_inv.id;

  SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = auth.uid();
  INSERT INTO public.audit_log (
    company_id, entity_type, entity_id, action, actor_id, actor_email, old_data, new_data
  ) VALUES (
    v_inv.company_id, 'invoice', v_inv.id, 'payment', auth.uid(), COALESCE(v_actor_email, ''),
    v_old_snapshot,
    jsonb_build_object(
      'payment_id', v_pay_id,
      'mode', p_mode,
      'amount_paise', p_amount_paise,
      'amount_paid_paise', v_paid_total,
      'balance_due_paise', v_inv.grand_total_paise - v_paid_total
    )
  );

  RETURN v_pay_id;
END;
$$;

-- Admin-only cancel (frees chassis numbers for reuse while locking the invoice number forever)
CREATE OR REPLACE FUNCTION public.cancel_invoice(
  p_invoice_id UUID,
  p_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_inv public.invoices%ROWTYPE;
  v_old_snapshot JSONB;
  v_new_snapshot JSONB;
  v_actor_email TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'Your account is inactive. Contact admin.'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only admin can cancel a bill.'; END IF;
  IF p_invoice_id IS NULL THEN RAISE EXCEPTION 'Invoice ID is required.'; END IF;
  IF COALESCE(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'A cancellation reason is required.'; END IF;

  SELECT i.* INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found.'; END IF;
  IF v_inv.status = 'cancelled' THEN RAISE EXCEPTION 'Invoice is already cancelled.'; END IF;

  v_old_snapshot := public.get_invoice_snapshot_json(p_invoice_id);

  UPDATE public.invoices
  SET status = 'cancelled',
      cancel_reason = trim(p_reason),
      cancelled_at = now(),
      cancelled_by = auth.uid()
  WHERE id = p_invoice_id AND status = 'active';

  -- Free chassis numbers from cancelled bill so a corrected bill can reuse them
  UPDATE public.invoice_vehicle_units
  SET is_active_invoice = false
  WHERE invoice_id = p_invoice_id;

  v_new_snapshot := public.get_invoice_snapshot_json(p_invoice_id);
  SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = auth.uid();

  INSERT INTO public.audit_log (
    company_id, entity_type, entity_id, action, actor_id, actor_email, old_data, new_data
  ) VALUES (
    v_inv.company_id, 'invoice', p_invoice_id, 'cancel', auth.uid(), COALESCE(v_actor_email, ''),
    v_old_snapshot, v_new_snapshot
  );
END;
$$;

-- Check if an invoice serial number (numeric value, e.g. '42' = '0042') is already used for this company
CREATE OR REPLACE FUNCTION public.check_invoice_seq_in_use(
  p_company_id UUID,
  p_invoice_number_seq TEXT
)
RETURNS TABLE(invoice_number TEXT, status TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT i.invoice_number, i.status
  FROM public.invoices i
  WHERE auth.uid() IS NOT NULL
    AND public.has_company_access(p_company_id)
    AND i.company_id = p_company_id
    AND trim(COALESCE(p_invoice_number_seq, '')) ~ '^[0-9]+$'
    AND public.normalize_invoice_seq(i.invoice_number_seq) = public.normalize_invoice_seq(p_invoice_number_seq)
  LIMIT 1;
$$;

-- Check if a chassis number is already used on an active bill (no cross-company data leaked)
CREATE OR REPLACE FUNCTION public.check_chassis_in_use(
  p_chassis_no TEXT,
  p_exclude_invoice_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL OR NOT public.is_active_user() OR COALESCE(trim(p_chassis_no), '') = '' THEN false
    ELSE EXISTS (
      SELECT 1 FROM public.invoice_vehicle_units u
      WHERE u.is_active_invoice = true
        AND upper(trim(u.chassis_no)) = upper(trim(p_chassis_no))
        AND (p_exclude_invoice_id IS NULL OR u.invoice_id <> p_exclude_invoice_id)
    )
  END;
$$;

-- Admin-only full backup export (records last_backup_at and writes audit_log entry)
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

-- Paged Bills + Chassis Search + Exact Summary KPIs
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

-- Paged Customers Summary with Exact Purchase & Pending Aggregates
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

-- Dashboard Summary (exact SQL aggregates, excludes cancelled bills)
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

-- Paged Admin Backup Export (strict allowlist, deterministic order, 500/page)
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
-- 6. FUNCTION EXECUTION PERMISSIONS (revoke PUBLIC & anon explicitly)
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.save_invoice_internal(
  UUID, UUID, TEXT, DATE, TEXT, JSONB, TEXT, TEXT, JSONB, JSONB, BIGINT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_invoice_snapshot_json(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_products_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_profiles_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_invoices_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_invoice_items_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_audit_log_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.div_round_half_up(NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_company_access(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_company_access(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.create_invoice(UUID, TEXT, DATE, TEXT, JSONB, TEXT, TEXT, JSONB, JSONB, BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_invoice(UUID, DATE, TEXT, JSONB, TEXT, TEXT, JSONB, JSONB, BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.add_payment(UUID, DATE, TEXT, BIGINT, BIGINT, BIGINT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_invoice(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.normalize_invoice_seq(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_invoice_seq_in_use(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_chassis_in_use(TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.export_backup_json() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.search_invoices(UUID, TEXT, TEXT, TEXT, BOOLEAN, DATE, DATE, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_customers_summary(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_dashboard_summary(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.export_backup_page(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_backup_completed() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_invoice(UUID, TEXT, DATE, TEXT, JSONB, TEXT, TEXT, JSONB, JSONB, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_invoice(UUID, DATE, TEXT, JSONB, TEXT, TEXT, JSONB, JSONB, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_payment(UUID, DATE, TEXT, BIGINT, BIGINT, BIGINT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_invoice(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_invoice_seq_in_use(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_chassis_in_use(TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.export_backup_json() TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_invoices(UUID, TEXT, TEXT, TEXT, BOOLEAN, DATE, DATE, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_customers_summary(UUID, TEXT, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_dashboard_summary(INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.export_backup_page(TEXT, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_backup_completed() TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. SEED DATA
-- ----------------------------------------------------------------------------

INSERT INTO public.companies (
  slug, name, address_line, city, state_name, state_code, pincode, gstin,
  invoice_prefix, default_terms, logo_mode
) VALUES
(
  'lucky-electric-vehicles',
  'LUCKY ELECTRIC VEHICLES',
  'Ballepalli',
  'Khammam',
  'Telangana',
  '36',
  '507003',
  '36BCQPG3649N1ZX',
  'LEV-',
  E'- Water servicing is strictly prohibited.\n- Use only the supplied or approved charger.\n- Do not charge a damaged, swollen or wet battery. Contact the showroom.\n- Charge in a dry, ventilated place, away from anything flammable.\n- Goods once sold will not be returned or refunded.',
  'full'
),
(
  'lucky-motors',
  'LUCKY MOTORS',
  'Alkapuri',
  'Karimnagar',
  'Telangana',
  '36',
  '505001',
  '36CMQPG5361N1ZE',
  'LM-',
  E'- Water servicing is strictly prohibited.\n- Use only the supplied or approved charger.\n- Do not charge a damaged, swollen or wet battery. Contact the showroom.\n- Charge in a dry, ventilated place, away from anything flammable.\n- Goods once sold will not be returned or refunded.',
  'emblem'
)
ON CONFLICT (gstin) DO NOTHING;

-- Seed 11 BBM / Bahubali vehicle models (no prices; admin adds variants & prices)
INSERT INTO public.vehicle_models (name, old_name, hsn_code, gst_rate_bps, battery_warranty_months, charger_warranty_months) VALUES
  ('BBM Sportz Lite', '', '8711', 500, 12, 12),
  ('BBM Sportz Plus', '', '8711', 500, 12, 12),
  ('BBM Arena', '', '8711', 500, 12, 12),
  ('BBM Arena Big', '', '8711', 500, 12, 12),
  ('BBM Veespa', '', '8711', 500, 12, 12),
  ('BBM E4', '', '8711', 500, 12, 12),
  ('BBM Space 9', '', '8711', 500, 12, 12),
  ('BBM Qube', '', '8711', 500, 12, 12),
  ('BBM Volt', '', '8711', 500, 12, 12),
  ('Bahubali-2', '', '8711', 500, 12, 12),
  ('Bahubali-3', '', '8711', 500, 12, 12)
ON CONFLICT (name) DO NOTHING;

-- Helpful starter battery types & colours (editable/deactivatable by admin)
INSERT INTO public.battery_types (name, description) VALUES
  ('Graphene', 'Lead-acid graphene battery pack'),
  ('Lithium-Ion (LFP)', 'Lithium iron phosphate battery pack')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.colours (name, hex_code) VALUES
  ('White', '#FFFFFF'),
  ('Black', '#18181B'),
  ('Red', '#DC2626'),
  ('Blue', '#1D4ED8'),
  ('Grey', '#6B7280'),
  ('Green', '#00A070')
ON CONFLICT (name) DO NOTHING;
