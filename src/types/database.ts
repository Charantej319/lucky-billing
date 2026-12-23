export type UserRole = 'admin' | 'employee';
export type InvoiceType = 'retail' | 'dealer';
export type LineItemType =
  | 'vehicle'
  | 'spare_part'
  | 'accessory'
  | 'battery'
  | 'charger'
  | 'service';
export type ProductCategory = 'spare_part' | 'accessory' | 'battery';
export type SupplyType = 'intra' | 'inter';
export type InvoiceStatus = 'active' | 'cancelled';
export type PaymentMode =
  | 'cash'
  | 'upi'
  | 'bajaj_finance'
  | 'advance'
  | 'bank_transfer';

export interface Company {
  id: string;
  slug: string;
  name: string;
  address_line: string;
  city: string;
  state_name: string;
  state_code: string;
  pincode: string;
  gstin: string;
  invoice_prefix: string;
  phone: string;
  email: string;
  bank_name: string;
  bank_account_no: string;
  bank_ifsc: string;
  bank_branch: string;
  upi_id: string;
  upi_qr_url: string;
  default_terms: string;
  logo_mode: 'full' | 'emblem';
  last_backup_at: string | null;
  updated_at: string;
}

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserCompany {
  user_id: string;
  company_id: string;
}

export interface VehicleModel {
  id: string;
  name: string;
  old_name: string;
  hsn_code: string;
  gst_rate_bps: number;
  mileage: string;
  battery_warranty_months: number;
  charger_warranty_months: number;
  image_url: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface BatteryType {
  id: string;
  name: string;
  description: string;
  image_url: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Colour {
  id: string;
  name: string;
  hex_code: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ModelVariant {
  id: string;
  model_id: string;
  battery_type_id: string;
  range_label: string;
  retail_price_paise: number;
  dealer_price_paise: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  name: string;
  category: ProductCategory;
  part_code: string;
  description: string;
  hsn_code: string;
  gst_rate_bps: number;
  retail_price_paise: number;
  dealer_price_paise: number;
  warranty_months: number | null;
  image_url: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Customer {
  id: string;
  company_id: string;
  customer_type: InvoiceType;
  name: string;
  shop_name: string;
  phone: string;
  address: string;
  state_name: string;
  state_code: string;
  gstin: string;
  created_at: string;
  updated_at: string;
}

export interface VehicleUnit {
  id?: string;
  invoice_item_id?: string;
  invoice_id?: string;
  company_id?: string;
  unit_index?: number;
  chassis_no: string;
  motor_no: string;
  battery_no: string;
  charger_no: string;
  is_active_invoice?: boolean;
}

export interface Invoice {
  id: string;
  company_id: string;
  invoice_prefix_snapshot: string;
  invoice_number_seq: string;
  invoice_number: string;
  invoice_date: string;
  invoice_type: InvoiceType;
  status: InvoiceStatus;
  customer_id: string | null;

  company_name_snapshot: string;
  company_address_snapshot: string;
  company_gstin_snapshot: string;
  company_phone_snapshot: string;
  company_email_snapshot: string;
  company_state_name_snapshot: string;
  company_state_code_snapshot: string;
  company_bank_name_snapshot: string;
  company_bank_account_snapshot: string;
  company_bank_ifsc_snapshot: string;
  company_bank_branch_snapshot: string;
  company_upi_snapshot: string;
  company_upi_qr_snapshot: string;
  company_logo_mode_snapshot: 'full' | 'emblem';

  customer_name: string;
  customer_shop_name: string;
  customer_phone: string;
  customer_address: string;
  customer_gstin: string;
  shipped_to_name: string;
  shipped_to_address: string;
  place_of_supply_state: string;
  place_of_supply_code: string;
  supply_type: SupplyType;

  terms_text: string;

  items_gross_paise: number;
  items_discount_paise: number;
  bill_discount_paise: number;
  total_discount_paise: number;
  subtotal_incl_paise: number;
  taxable_total_paise: number;
  cgst_total_paise: number;
  sgst_total_paise: number;
  igst_total_paise: number;
  tax_total_paise: number;
  round_off_paise: number;
  grand_total_paise: number;

  amount_paid_paise: number;
  balance_due_paise: number;

  notes: string;

  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;

  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  company_id: string;
  sort_order: number;
  line_type: LineItemType;
  model_id: string | null;
  variant_id: string | null;
  product_id: string | null;
  colour_id: string | null;
  model_name_snapshot: string;
  old_name_snapshot: string;
  battery_name_snapshot: string;
  range_label_snapshot: string;
  mileage_snapshot: string;
  colour_name_snapshot: string;
  part_code_snapshot: string;
  serial_no_snapshot: string;
  hsn_sac_snapshot: string;
  gst_rate_bps: number;
  battery_warranty_months_snapshot: number;
  charger_warranty_months_snapshot: number;
  qty: number;
  unit_price_incl_paise: number;
  discount_paise: number;
  bill_discount_share_paise: number;
  line_total_incl_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  tax_total_paise: number;
  units?: VehicleUnit[];
}

export interface Payment {
  id: string;
  invoice_id: string;
  company_id: string;
  payment_date: string;
  mode: PaymentMode;
  amount_paise: number;
  down_payment_paise: number;
  financed_amount_paise: number;
  loan_reference: string;
  reference: string;
  notes: string;
  created_by: string | null;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  company_id: string | null;
  entity_type: string;
  entity_id: string | null;
  action: 'create' | 'update' | 'cancel' | 'payment' | 'backup';
  actor_id: string | null;
  actor_email: string;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  created_at: string;
}

export interface DraftLineItem {
  key: string;
  /** Present when editing a line that already exists on the saved invoice. */
  existing_id?: string | null;
  line_type: LineItemType;
  model_id: string | null;
  variant_id: string | null;
  product_id: string | null;
  colour_id: string | null;
  model_name_snapshot: string;
  old_name_snapshot: string;
  battery_name_snapshot: string;
  range_label_snapshot: string;
  mileage_snapshot: string;
  colour_name_snapshot: string;
  part_code_snapshot: string;
  serial_no_snapshot: string;
  hsn_sac_snapshot: string;
  gst_rate_bps: number;
  battery_warranty_months_snapshot: number;
  charger_warranty_months_snapshot: number;
  qty: number;
  unit_price_incl_paise: number;
  discount_paise: number;
  units: VehicleUnit[];
}

export interface DraftPayment {
  key: string;
  payment_date: string;
  mode: PaymentMode;
  amount_paise: number;
  down_payment_paise: number;
  financed_amount_paise: number;
  loan_reference: string;
  reference: string;
  notes: string;
}

export const PRODUCT_CATEGORY_LABELS: Record<ProductCategory, string> = {
  spare_part: 'Spare Part',
  accessory: 'Accessory',
  battery: 'Battery',
};

export const LINE_TYPE_LABELS: Record<LineItemType, string> = {
  vehicle: 'Vehicle',
  spare_part: 'Spare Part',
  accessory: 'Accessory',
  battery: 'Battery',
  charger: 'Charger',
  service: 'Service',
};

export const PAYMENT_MODE_LABELS: Record<PaymentMode, string> = {
  cash: 'Cash',
  upi: 'UPI',
  bajaj_finance: 'Bajaj Finance',
  advance: 'Advance',
  bank_transfer: 'Bank Transfer',
};

export const GST_RATE_OPTIONS = [
  { bps: 0, label: '0% (Exempt)' },
  { bps: 500, label: '5%' },
  { bps: 1200, label: '12%' },
  { bps: 1800, label: '18%' },
  { bps: 2800, label: '28%' },
] as const;

export const DEFAULT_TERMS_TEXT = [
  '- Water servicing is strictly prohibited.',
  '- Use only the supplied or approved charger.',
  '- Do not charge a damaged, swollen or wet battery. Contact the showroom.',
  '- Charge in a dry, ventilated place, away from anything flammable.',
  '- Goods once sold will not be returned or refunded.',
].join('\n');
