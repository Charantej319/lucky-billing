import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import {
  amountInWordsINR,
  calculateInvoice,
  formatGstBps,
  formatINR,
  isValidInvoiceSeq,
  todayISODate,
} from '../lib/money';
import { findStateByCode, INDIAN_STATES } from '../lib/states';
import { getGstinStateCode, normalizeGstin, validateCustomerGstin } from '../lib/gstin';
import {
  DEFAULT_TERMS_TEXT,
  LINE_TYPE_LABELS,
  PAYMENT_MODE_LABELS,
  type BatteryType,
  type Colour,
  type Customer,
  type DraftLineItem,
  type DraftPayment,
  type Invoice,
  type InvoiceItem,
  type InvoiceType,
  type LineItemType,
  type ModelVariant,
  type Payment,
  type PaymentMode,
  type Product,
  type ProductCategory,
  type VehicleModel,
  type VehicleUnit,
} from '../types/database';
import { MoneyInput } from '../components/MoneyInput';
import { BrandLogo } from '../components/BrandLogo';
import { CatalogImage } from '../components/CatalogImage';

const STEPS = [
  'Company',
  'Bill Type',
  'Customer',
  'Vehicles',
  'Payment',
  'Review',
] as const;

function makeKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function emptyUnit(): VehicleUnit {
  return { chassis_no: '', motor_no: '', battery_no: '', charger_no: '' };
}

function syncUnitsCount(units: VehicleUnit[], qty: number): VehicleUnit[] {
  const safeQty = Math.max(1, Math.trunc(qty));
  if (units.length === safeQty) return units;
  if (units.length > safeQty) return units.slice(0, safeQty);
  return [...units, ...Array.from({ length: safeQty - units.length }, emptyUnit)];
}

function emptyDraftItem(lineType: LineItemType = 'vehicle'): DraftLineItem {
  const defaultHsn =
    lineType === 'vehicle'
      ? '8711'
      : lineType === 'battery'
        ? '8507'
        : lineType === 'charger'
          ? '8504'
          : lineType === 'service'
            ? '9987'
            : '8714';
  return {
    key: makeKey(),
    existing_id: null,
    line_type: lineType,
    model_id: null,
    variant_id: null,
    product_id: null,
    colour_id: null,
    model_name_snapshot: '',
    old_name_snapshot: '',
    battery_name_snapshot: '',
    range_label_snapshot: '',
    mileage_snapshot: '',
    colour_name_snapshot: '',
    part_code_snapshot: '',
    serial_no_snapshot: '',
    hsn_sac_snapshot: defaultHsn,
    gst_rate_bps: lineType === 'vehicle' ? 500 : 1800,
    battery_warranty_months_snapshot: lineType === 'vehicle' ? 12 : 0,
    charger_warranty_months_snapshot: lineType === 'vehicle' ? 12 : 0,
    qty: 1,
    unit_price_incl_paise: 0,
    discount_paise: 0,
    units: lineType === 'vehicle' ? [emptyUnit()] : [],
  };
}

function emptyPayment(defaultMode: PaymentMode = 'cash', amountPaise = 0): DraftPayment {
  return {
    key: makeKey(),
    payment_date: todayISODate(),
    mode: defaultMode,
    amount_paise: amountPaise,
    down_payment_paise: 0,
    financed_amount_paise: 0,
    loan_reference: '',
    reference: '',
    notes: '',
  };
}

export function BillEditorPage() {
  const { id } = useParams<{ id: string }>();
  const isEditing = Boolean(id);
  const navigate = useNavigate();
  const { companies, activeCompany, setActiveCompanyId, isAdmin } = useAuth();

  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Master data
  const [models, setModels] = useState<VehicleModel[]>([]);
  const [batteries, setBatteries] = useState<BatteryType[]>([]);
  const [colours, setColours] = useState<Colour[]>([]);
  const [variants, setVariants] = useState<ModelVariant[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [savedLineById, setSavedLineById] = useState<Record<string, InvoiceItem>>({});

  // Existing invoice (when editing)
  const [lockedInvoice, setLockedInvoice] = useState<Invoice | null>(null);
  const [existingPayments, setExistingPayments] = useState<Payment[]>([]);
  const [replacePaymentsOnEdit, setReplacePaymentsOnEdit] = useState(false);

  // Step 1: Company & invoice number
  const [companyId, setCompanyId] = useState(activeCompany?.id ?? '');
  const [invoiceSeq, setInvoiceSeq] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayISODate);
  const [dupInvoiceWarning, setDupInvoiceWarning] = useState<string | null>(null);

  // Step 2: Bill type
  const [invoiceType, setInvoiceType] = useState<InvoiceType>('retail');

  // Step 3: Customer
  const [phoneMatches, setPhoneMatches] = useState<Customer[]>([]);
  const [custName, setCustName] = useState('');
  const [custShopName, setCustShopName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custAddress, setCustAddress] = useState('');
  const [custStateCode, setCustStateCode] = useState('36');
  const [custGstin, setCustGstin] = useState('');
  const [shipSame, setShipSame] = useState(true);
  const [shipName, setShipName] = useState('');
  const [shipAddress, setShipAddress] = useState('');

  // Step 4: Vehicles / items + whole-bill flat discount + card picker state
  const [items, setItems] = useState<DraftLineItem[]>([emptyDraftItem('vehicle')]);
  const [billDiscountPaise, setBillDiscountPaise] = useState(0);
  const [chassisWarnings, setChassisWarnings] = useState<Record<string, boolean>>({});
  const [pickerTab, setPickerTab] = useState<'vehicles' | 'parts'>('vehicles');
  const [pickerCategory, setPickerCategory] = useState<'all' | ProductCategory>('all');
  const [pickerQuery, setPickerQuery] = useState('');

  // Step 5: Payments
  const [payments, setPayments] = useState<DraftPayment[]>([]);

  // Step 6: Terms & notes
  const [termsText, setTermsText] = useState(DEFAULT_TERMS_TEXT);
  const [notes, setNotes] = useState('');

  const selectedCompany =
    companies.find((c) => c.id === companyId) ?? activeCompany ?? companies[0] ?? null;
  const prefix = lockedInvoice?.invoice_prefix_snapshot ?? selectedCompany?.invoice_prefix ?? '';
  const sellerStateCode =
    lockedInvoice?.company_state_code_snapshot ?? selectedCompany?.state_code ?? '36';
  const supplyType = custStateCode === sellerStateCode ? 'intra' : 'inter';

  // Load master data & existing invoice (if editing)
  useEffect(() => {
    let alive = true;
    const run = async () => {
      setLoading(true);
      const [mRes, bRes, cRes, vRes, pRes] = await Promise.all([
        supabase.from('vehicle_models').select('*').eq('is_active', true).order('name'),
        supabase.from('battery_types').select('*').eq('is_active', true).order('name'),
        supabase.from('colours').select('*').eq('is_active', true).order('name'),
        supabase.from('model_variants').select('*').eq('is_active', true).order('range_label'),
        supabase.from('products').select('*').eq('is_active', true).order('name'),
      ]);
      if (!alive) return;
      setModels((mRes.data as VehicleModel[]) ?? []);
      setBatteries((bRes.data as BatteryType[]) ?? []);
      setColours((cRes.data as Colour[]) ?? []);
      setVariants((vRes.data as ModelVariant[]) ?? []);
      setProducts((pRes.data as Product[]) ?? []);

      if (id) {
        const [invRes, itemsRes, unitsRes, payRes] = await Promise.all([
          supabase.from('invoices').select('*').eq('id', id).maybeSingle(),
          supabase.from('invoice_items').select('*').eq('invoice_id', id).order('sort_order'),
          supabase.from('invoice_vehicle_units').select('*').eq('invoice_id', id).order('unit_index'),
          supabase.from('payments').select('*').eq('invoice_id', id).order('payment_date'),
        ]);
        if (!alive) return;
        if (invRes.error || !invRes.data) {
          setError(invRes.error?.message ?? 'Invoice not found.');
          setLoading(false);
          return;
        }
        const inv = invRes.data as Invoice;
        if (inv.status === 'cancelled') {
          navigate(`/bills/${inv.id}`, { replace: true });
          return;
        }
        setLockedInvoice(inv);
        setCompanyId(inv.company_id);
        setActiveCompanyId(inv.company_id);
        setInvoiceSeq(inv.invoice_number_seq);
        setInvoiceDate(inv.invoice_date);
        setInvoiceType(inv.invoice_type);
        setCustName(inv.customer_name);
        setCustShopName(inv.customer_shop_name);
        setCustPhone(inv.customer_phone);
        setCustAddress(inv.customer_address);
        setCustStateCode(inv.place_of_supply_code);
        setCustGstin(inv.customer_gstin);
        const sameShip =
          (!inv.shipped_to_name || inv.shipped_to_name === inv.customer_name) &&
          (!inv.shipped_to_address || inv.shipped_to_address === inv.customer_address);
        setShipSame(sameShip);
        setShipName(inv.shipped_to_name);
        setShipAddress(inv.shipped_to_address);
        setTermsText(inv.terms_text);
        setNotes(inv.notes);
        setBillDiscountPaise(inv.bill_discount_paise ?? 0);

        const loadedUnits = (unitsRes.data as VehicleUnit[]) ?? [];
        const rawItems = (itemsRes.data as InvoiceItem[]) ?? [];
        const savedMap: Record<string, InvoiceItem> = {};
        for (const it of rawItems) savedMap[it.id] = it;
        setSavedLineById(savedMap);

        const loadedItems: DraftLineItem[] = rawItems.map((it) => {
          const itemUnits = loadedUnits
            .filter((u) => u.invoice_item_id === it.id)
            .map((u) => ({
              chassis_no: u.chassis_no,
              motor_no: u.motor_no,
              battery_no: u.battery_no,
              charger_no: u.charger_no,
            }));
          return {
            key: it.id,
            existing_id: it.id,
            line_type: it.line_type ?? 'vehicle',
            model_id: it.model_id,
            variant_id: it.variant_id,
            product_id: it.product_id ?? null,
            colour_id: it.colour_id,
            model_name_snapshot: it.model_name_snapshot,
            old_name_snapshot: it.old_name_snapshot,
            battery_name_snapshot: it.battery_name_snapshot,
            range_label_snapshot: it.range_label_snapshot,
            mileage_snapshot: it.mileage_snapshot ?? '',
            colour_name_snapshot: it.colour_name_snapshot,
            part_code_snapshot: it.part_code_snapshot ?? '',
            serial_no_snapshot: it.serial_no_snapshot ?? '',
            hsn_sac_snapshot: it.hsn_sac_snapshot,
            gst_rate_bps: it.gst_rate_bps,
            battery_warranty_months_snapshot: it.battery_warranty_months_snapshot,
            charger_warranty_months_snapshot: it.charger_warranty_months_snapshot,
            qty: it.qty,
            unit_price_incl_paise: it.unit_price_incl_paise,
            discount_paise: it.discount_paise,
            units: (it.line_type ?? 'vehicle') === 'vehicle' ? syncUnitsCount(itemUnits, it.qty) : [],
          };
        });
        setItems(loadedItems.length > 0 ? loadedItems : [emptyDraftItem()]);

        const pays = (payRes.data as Payment[]) ?? [];
        setExistingPayments(pays);
        setPayments(
          pays.map((p) => ({
            key: p.id,
            payment_date: p.payment_date,
            mode: p.mode,
            amount_paise: p.amount_paise,
            down_payment_paise: p.down_payment_paise,
            financed_amount_paise: p.financed_amount_paise,
            loan_reference: p.loan_reference,
            reference: p.reference,
            notes: p.notes,
          })),
        );
      } else if (activeCompany) {
        setCompanyId(activeCompany.id);
        setCustStateCode(activeCompany.state_code || '36');
        setTermsText(activeCompany.default_terms || DEFAULT_TERMS_TEXT);
      }

      setLoading(false);
    };
    void run();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Warn immediately when typed invoice number matches an existing numeric serial for this company (e.g. 42 = 0042)
  useEffect(() => {
    if (isEditing || !selectedCompany || !isValidInvoiceSeq(invoiceSeq)) {
      setDupInvoiceWarning(null);
      return;
    }
    const trimmed = invoiceSeq.trim();
    const typedFull = `${selectedCompany.invoice_prefix}${trimmed}`;
    const timer = setTimeout(async () => {
      const { data, error: rpcErr } = await supabase.rpc('check_invoice_seq_in_use', {
        p_company_id: selectedCompany.id,
        p_invoice_number_seq: trimmed,
      });
      if (rpcErr) return;
      const row = Array.isArray(data) ? data[0] : data;
      if (row) {
        setDupInvoiceWarning(
          row.status === 'cancelled'
            ? `${typedFull} conflicts with cancelled bill ${row.invoice_number} (cancelled numbers cannot be reused).`
            : `${typedFull} conflicts with existing bill ${row.invoice_number} for ${selectedCompany.name}.`,
        );
      } else {
        setDupInvoiceWarning(null);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [isEditing, selectedCompany, invoiceSeq]);

  // Search existing customers by phone
  useEffect(() => {
    const cleanPhone = custPhone.trim();
    if (!companyId || cleanPhone.length < 3) {
      setPhoneMatches([]);
      return;
    }
    const timer = setTimeout(async () => {
      const { data } = await supabase
        .from('customers')
        .select('*')
        .eq('company_id', companyId)
        .ilike('phone', `%${cleanPhone}%`)
        .limit(5);
      setPhoneMatches((data as Customer[]) ?? []);
    }, 250);
    return () => clearTimeout(timer);
  }, [companyId, custPhone]);

  const effectivePaymentsSum = useMemo(() => {
    if (isEditing && !replacePaymentsOnEdit) {
      return existingPayments.reduce((acc, p) => acc + p.amount_paise, 0);
    }
    return payments.reduce(
      (acc, p) =>
        acc + (p.mode === 'bajaj_finance' ? p.down_payment_paise + p.financed_amount_paise : p.amount_paise),
      0,
    );
  }, [isEditing, replacePaymentsOnEdit, existingPayments, payments]);

  const calc = useMemo(
    () =>
      calculateInvoice(
        items.map((it) => ({
          qty: it.qty,
          unit_price_incl_paise: it.unit_price_incl_paise,
          discount_paise: it.discount_paise,
          gst_rate_bps: it.gst_rate_bps,
        })),
        supplyType,
        effectivePaymentsSum,
        billDiscountPaise,
      ),
    [items, supplyType, effectivePaymentsSum, billDiscountPaise],
  );

  const batteryNameById = (bid: string) => batteries.find((b) => b.id === bid)?.name ?? '';

  const isBlankDraftLine = (it: DraftLineItem) =>
    !it.existing_id && !it.variant_id && !it.product_id && !it.model_name_snapshot.trim();

  const addVehicleVariantCard = (v: ModelVariant) => {
    const model = models.find((m) => m.id === v.model_id);
    if (!model) return;
    const price = invoiceType === 'dealer' ? v.dealer_price_paise : v.retail_price_paise;
    const nextLine: DraftLineItem = {
      key: makeKey(),
      existing_id: null,
      line_type: 'vehicle',
      model_id: model.id,
      variant_id: v.id,
      product_id: null,
      colour_id: null,
      model_name_snapshot: model.name,
      old_name_snapshot: model.old_name,
      battery_name_snapshot: batteryNameById(v.battery_type_id),
      range_label_snapshot: v.range_label,
      mileage_snapshot: model.mileage || '',
      colour_name_snapshot: '',
      part_code_snapshot: '',
      serial_no_snapshot: '',
      hsn_sac_snapshot: model.hsn_code || '8711',
      gst_rate_bps: model.gst_rate_bps,
      battery_warranty_months_snapshot: model.battery_warranty_months,
      charger_warranty_months_snapshot: model.charger_warranty_months,
      qty: 1,
      unit_price_incl_paise: price,
      discount_paise: 0,
      units: [emptyUnit()],
    };
    setItems((prev) => {
      const cleaned = prev.length === 1 && isBlankDraftLine(prev[0]) ? [] : prev;
      return [...cleaned, nextLine];
    });
  };

  const addProductCard = (prod: Product) => {
    const price = invoiceType === 'dealer' ? prod.dealer_price_paise : prod.retail_price_paise;
    setItems((prev) => {
      const cleaned = prev.length === 1 && isBlankDraftLine(prev[0]) ? [] : prev;
      // For spare parts & accessories, tapping again increments qty on the non-saved line
      if (prod.category !== 'battery') {
        const idx = cleaned.findIndex((it) => !it.existing_id && it.product_id === prod.id);
        if (idx >= 0) {
          return cleaned.map((it, i) => (i === idx ? { ...it, qty: it.qty + 1 } : it));
        }
      }
      const nextLine: DraftLineItem = {
        key: makeKey(),
        existing_id: null,
        line_type: prod.category,
        model_id: null,
        variant_id: null,
        product_id: prod.id,
        colour_id: null,
        model_name_snapshot: prod.name,
        old_name_snapshot: '',
        battery_name_snapshot: '',
        range_label_snapshot: '',
        mileage_snapshot: '',
        colour_name_snapshot: '',
        part_code_snapshot: prod.part_code || '',
        serial_no_snapshot: '',
        hsn_sac_snapshot: prod.hsn_code,
        gst_rate_bps: prod.gst_rate_bps,
        battery_warranty_months_snapshot: prod.warranty_months ?? 0,
        charger_warranty_months_snapshot: 0,
        qty: 1,
        unit_price_incl_paise: price,
        discount_paise: 0,
        units: [],
      };
      return [...cleaned, nextLine];
    });
  };

  const updateItem = (key: string, patch: Partial<DraftLineItem>) => {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  };

  const selectModel = (key: string, modelId: string) => {
    const model = models.find((m) => m.id === modelId);
    if (!model) {
      updateItem(key, { model_id: null, variant_id: null });
      return;
    }
    updateItem(key, {
      model_id: model.id,
      variant_id: null,
      model_name_snapshot: model.name,
      old_name_snapshot: model.old_name,
      battery_name_snapshot: '',
      range_label_snapshot: '',
      mileage_snapshot: model.mileage || '',
      hsn_sac_snapshot: model.hsn_code || '8711',
      gst_rate_bps: model.gst_rate_bps,
      battery_warranty_months_snapshot: model.battery_warranty_months,
      charger_warranty_months_snapshot: model.charger_warranty_months,
    });
  };

  const selectVariant = (key: string, variantId: string) => {
    const v = variants.find((x) => x.id === variantId);
    if (!v) {
      updateItem(key, { variant_id: null });
      return;
    }
    const price = invoiceType === 'dealer' ? v.dealer_price_paise : v.retail_price_paise;
    updateItem(key, {
      variant_id: v.id,
      battery_name_snapshot: batteryNameById(v.battery_type_id),
      range_label_snapshot: v.range_label,
      unit_price_incl_paise: price,
    });
  };

  const selectColour = (key: string, colourId: string) => {
    const col = colours.find((c) => c.id === colourId);
    updateItem(key, {
      colour_id: col ? col.id : null,
      colour_name_snapshot: col ? col.name : '',
    });
  };

  const selectProduct = (key: string, productId: string) => {
    const prod = products.find((p) => p.id === productId);
    if (!prod) {
      updateItem(key, {
        product_id: null,
        model_name_snapshot: '',
        part_code_snapshot: '',
        unit_price_incl_paise: 0,
      });
      return;
    }
    const price = invoiceType === 'dealer' ? prod.dealer_price_paise : prod.retail_price_paise;
    updateItem(key, {
      line_type: prod.category,
      product_id: prod.id,
      model_id: null,
      variant_id: null,
      colour_id: null,
      model_name_snapshot: prod.name,
      part_code_snapshot: prod.part_code || '',
      hsn_sac_snapshot: prod.hsn_code,
      gst_rate_bps: prod.gst_rate_bps,
      battery_warranty_months_snapshot: prod.warranty_months ?? 0,
      charger_warranty_months_snapshot: 0,
      unit_price_incl_paise: price,
      serial_no_snapshot: prod.category === 'battery' ? '' : '',
      units: [],
    });
  };

  const updateUnit = (itemKey: string, unitIdx: number, patch: Partial<VehicleUnit>) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.key !== itemKey) return it;
        const nextUnits = syncUnitsCount(it.units, it.qty).map((u, idx) =>
          idx === unitIdx ? { ...u, ...patch } : u,
        );
        return { ...it, units: nextUnits };
      }),
    );
  };

  const checkChassis = async (chassisNo: string) => {
    const clean = chassisNo.trim().toUpperCase();
    if (!clean) return;
    const { data } = await supabase.rpc('check_chassis_in_use', {
      p_chassis_no: clean,
      p_exclude_invoice_id: isEditing ? id : null,
    });
    setChassisWarnings((prev) => ({ ...prev, [clean]: Boolean(data) }));
  };

  const applyCustomer = (c: Customer) => {
    const cleanGstin = normalizeGstin(c.gstin ?? '');
    const gstinState = getGstinStateCode(cleanGstin);
    setCustName(c.name);
    setCustShopName(c.shop_name);
    setCustPhone(c.phone);
    setCustAddress(c.address);
    setCustStateCode(
      c.state_code || (gstinState && findStateByCode(gstinState) ? gstinState : '36'),
    );
    setCustGstin(cleanGstin);
    setPhoneMatches([]);
  };

  const handleGstinChange = (raw: string) => {
    const next = raw.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 15);
    setCustGstin(next);
    const gstinState = getGstinStateCode(next);
    if (gstinState && findStateByCode(gstinState)) {
      setCustStateCode(gstinState);
    }
  };

  const gstinStateCode = getGstinStateCode(custGstin);
  const gstinStateMismatch = Boolean(gstinStateCode && gstinStateCode !== custStateCode);
  const gstinMismatchState = gstinStateCode ? findStateByCode(gstinStateCode) : undefined;
  const currentPosState = findStateByCode(custStateCode);

  const validateStep = (s: number): string | null => {
    if (s === 0) {
      if (!selectedCompany) return 'Please select a company.';
      if (!isEditing && !isValidInvoiceSeq(invoiceSeq)) {
        return 'Enter digits only for the invoice serial number (leading zeros are kept).';
      }
      if (!isEditing && dupInvoiceWarning) return dupInvoiceWarning;
    }
    if (s === 2) {
      if (!custName.trim()) return 'Customer name is required.';
      const gstinErr = validateCustomerGstin(custGstin, invoiceType);
      if (gstinErr) return gstinErr;
    }
    if (s === 3) {
      if (items.length === 0) return 'Add at least one vehicle line item.';
      const seen = new Set<string>();
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const isExisting = Boolean(it.existing_id);
        if (!isExisting) {
          if (it.line_type === 'vehicle' && !it.variant_id) {
            return `Line ${i + 1}: Select a vehicle model and variant from the catalogue.`;
          }
          if (it.line_type !== 'vehicle' && !it.product_id) {
            return `Line ${i + 1}: Select a ${LINE_TYPE_LABELS[it.line_type].toLowerCase()} from the catalogue.`;
          }
        }
        if (it.qty <= 0) return `Line ${i + 1}: Quantity must be at least 1.`;
        if (it.unit_price_incl_paise <= 0) {
          return `Line ${i + 1}: ${invoiceType} price is missing or ₹0 in catalogue. Ask admin to set it.`;
        }
        if (it.discount_paise > it.qty * it.unit_price_incl_paise) {
          return `Line ${i + 1}: Discount cannot exceed line total.`;
        }
        if (it.line_type === 'vehicle') {
          const unitArr = syncUnitsCount(it.units, it.qty);
          for (let u = 0; u < unitArr.length; u++) {
            const un = unitArr[u];
            if (
              invoiceType === 'retail' &&
              (!un.chassis_no.trim() || !un.motor_no.trim() || !un.battery_no.trim() || !un.charger_no.trim())
            ) {
              return `Line ${i + 1}, Unit ${u + 1}: Enter chassis, motor, battery & charger numbers for retail bills.`;
            }
            const ch = un.chassis_no.trim().toUpperCase();
            if (ch) {
              if (seen.has(ch)) return `Duplicate chassis number ${ch} on this bill.`;
              if (chassisWarnings[ch]) return `Chassis number ${ch} is already used on an active bill.`;
              seen.add(ch);
            }
          }
        }
      }
      const subtotalAfterItemDisc = items.reduce(
        (s, it) => s + Math.max(0, it.qty * it.unit_price_incl_paise - it.discount_paise),
        0,
      );
      if (billDiscountPaise > subtotalAfterItemDisc) {
        return 'Whole-bill discount cannot exceed subtotal after item discounts.';
      }
    }
    if (s === 4) {
      if (!isEditing || (isAdmin && replacePaymentsOnEdit)) {
        let totalPay = 0;
        for (let i = 0; i < payments.length; i++) {
          const p = payments[i];
          const amt = p.mode === 'bajaj_finance' ? p.down_payment_paise + p.financed_amount_paise : p.amount_paise;
          if (amt <= 0) return `Payment ${i + 1}: Amount must be greater than ₹0 (or remove the row).`;
          totalPay += amt;
        }
        if (totalPay > calc.grand_total_paise) {
          return `Total payments (${formatINR(totalPay)}) cannot exceed bill total (${formatINR(calc.grand_total_paise)}).`;
        }
      } else if (effectivePaymentsSum > calc.grand_total_paise) {
        return `Bill total (${formatINR(calc.grand_total_paise)}) cannot be lower than already paid amount (${formatINR(effectivePaymentsSum)}).`;
      }
    }
    return null;
  };

  const goNext = () => {
    const err = validateStep(step);
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };

  const handleSave = async () => {
    for (const s of [0, 2, 3, 4]) {
      const err = validateStep(s);
      if (err) {
        setError(err);
        setStep(s);
        return;
      }
    }
    setError(null);
    setSaving(true);

    const posState = findStateByCode(custStateCode);
    const customerPayload = {
      name: custName.trim(),
      shop_name: custShopName.trim(),
      phone: custPhone.trim(),
      address: custAddress.trim(),
      state_name: posState?.name ?? 'Telangana',
      state_code: custStateCode,
      gstin: custGstin.trim().toUpperCase(),
      shipped_to_name: shipSame ? (custShopName.trim() || custName.trim()) : shipName.trim(),
      shipped_to_address: shipSame ? custAddress.trim() : shipAddress.trim(),
    };

    const itemsPayload = items.map((it) => ({
      ...(it.existing_id ? { id: it.existing_id } : {}),
      line_type: it.line_type,
      variant_id: it.line_type === 'vehicle' ? it.variant_id : null,
      product_id: it.line_type !== 'vehicle' ? it.product_id : null,
      colour_id: it.line_type === 'vehicle' ? it.colour_id : null,
      serial_no_snapshot: it.line_type === 'battery' ? it.serial_no_snapshot.trim() : '',
      qty: it.qty,
      discount_paise: it.discount_paise,
      units:
        it.line_type === 'vehicle'
          ? syncUnitsCount(it.units, it.qty)
              .map((u) => ({
                chassis_no: u.chassis_no.trim().toUpperCase(),
                motor_no: u.motor_no.trim(),
                battery_no: u.battery_no.trim(),
                charger_no: u.charger_no.trim(),
              }))
              .filter(
                (u) =>
                  invoiceType === 'retail' ||
                  Boolean(u.chassis_no || u.motor_no || u.battery_no || u.charger_no),
              )
          : [],
    }));

    const paymentsPayload =
      isEditing && (!isAdmin || !replacePaymentsOnEdit)
        ? null
        : payments.map((p) => {
            const amt =
              p.mode === 'bajaj_finance'
                ? p.down_payment_paise + p.financed_amount_paise
                : p.amount_paise;
            return {
              payment_date: p.payment_date,
              mode: p.mode,
              amount_paise: amt,
              down_payment_paise: p.mode === 'bajaj_finance' ? p.down_payment_paise : 0,
              financed_amount_paise: p.mode === 'bajaj_finance' ? p.financed_amount_paise : 0,
              loan_reference: p.mode === 'bajaj_finance' ? p.loan_reference.trim() : '',
              reference: p.reference.trim(),
              notes: p.notes.trim(),
            };
          });

    const res = isEditing
      ? await supabase.rpc('update_invoice', {
          p_invoice_id: id,
          p_invoice_date: invoiceDate,
          p_invoice_type: invoiceType,
          p_customer: customerPayload,
          p_terms_text: termsText,
          p_notes: notes.trim(),
          p_items: itemsPayload,
          p_payments: paymentsPayload,
          p_bill_discount_paise: billDiscountPaise,
        })
      : await supabase.rpc('create_invoice', {
          p_company_id: selectedCompany!.id,
          p_invoice_number_seq: invoiceSeq.trim(),
          p_invoice_date: invoiceDate,
          p_invoice_type: invoiceType,
          p_customer: customerPayload,
          p_terms_text: termsText,
          p_notes: notes.trim(),
          p_items: itemsPayload,
          p_payments: paymentsPayload ?? [],
          p_bill_discount_paise: billDiscountPaise,
        });

    setSaving(false);
    if (res.error) {
      setError(res.error.message);
      return;
    }
    navigate(`/bills/${(res.data as string) || id}`);
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        Loading bill wizard…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & Stepper */}
      <div className="flex items-center gap-2">
        <Link
          to={isEditing ? `/bills/${id}` : '/'}
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white hover:bg-slate-100"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-lg font-extrabold text-[#101020] sm:text-xl">
            {isEditing ? `Edit Bill ${lockedInvoice?.invoice_number}` : 'New Bill'}
          </h1>
          <p className="text-xs text-slate-600">
            Step {step + 1} of {STEPS.length}: <strong>{STEPS[step]}</strong>
          </p>
        </div>
      </div>

      {/* Clickable Stepper */}
      <div className="flex gap-1 overflow-x-auto pb-1">
        {STEPS.map((label, idx) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              if (idx <= step || !validateStep(step)) {
                setError(null);
                setStep(idx);
              }
            }}
            className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-bold transition-colors ${
              idx === step
                ? 'bg-[#00A070] text-white shadow-xs'
                : idx < step
                  ? 'bg-[#E6F6F0] text-[#007050]'
                  : 'border border-slate-200 bg-white text-slate-500'
            }`}
          >
            {idx + 1}. {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* STEP 1: COMPANY & INVOICE NUMBER */}
      {step === 0 && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="text-sm font-extrabold uppercase tracking-wide text-[#007050]">
            Select Company &amp; Enter Bill Book Number
          </h2>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {companies.map((c) => {
              const selected = c.id === companyId;
              return (
                <button
                  key={c.id}
                  type="button"
                  disabled={isEditing}
                  onClick={() => {
                    setCompanyId(c.id);
                    setActiveCompanyId(c.id);
                    setCustStateCode(c.state_code || '36');
                    if (!isEditing) setTermsText(c.default_terms || DEFAULT_TERMS_TEXT);
                  }}
                  className={`flex items-center gap-3 rounded-2xl border-2 p-3.5 text-left transition-colors ${
                    selected
                      ? c.invoice_prefix === 'LEV-'
                        ? 'border-[#00A070] bg-[#E6F6F0]'
                        : 'border-[#1090D0] bg-[#E6F4FC]'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  } disabled:opacity-75`}
                >
                  <BrandLogo mode={c.logo_mode} companyName={c.name} size="md" />
                  <div className="min-w-0">
                    <div className="font-extrabold text-[#101020]">{c.name}</div>
                    <div className="text-xs text-slate-600">{c.city} · {c.pincode}</div>
                    <div className="mt-0.5 font-mono text-xs font-bold">
                      Prefix: {c.invoice_prefix} · {c.gstin}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Invoice Serial Number (from paper bill book) *
              </label>
              <div className="flex overflow-hidden rounded-lg border border-slate-300 focus-within:border-[#00A070] focus-within:ring-2 focus-within:ring-[#00A070]/20">
                <span className="flex items-center border-r border-slate-300 bg-slate-100 px-3 font-mono text-sm font-extrabold">
                  {prefix}
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={isEditing}
                  value={invoiceSeq}
                  onChange={(e) => setInvoiceSeq(e.target.value.replace(/\D/g, ''))}
                  placeholder="e.g. 0042"
                  className="w-full px-3 py-2.5 font-mono text-sm font-bold text-[#101020] focus:outline-none disabled:bg-slate-50"
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Leading zeros are preserved (e.g. <code>0042</code> → <code>{prefix}0042</code>).
              </p>
              {dupInvoiceWarning && (
                <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-red-300 bg-red-50 p-2 text-xs font-bold text-red-800">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{dupInvoiceWarning}</span>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Invoice Date *</label>
              <input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-semibold"
              />
            </div>
          </div>
        </section>
      )}

      {/* STEP 2: BILL TYPE */}
      {step === 1 && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="text-sm font-extrabold uppercase tracking-wide text-[#007050]">
            Choose Bill Type
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(['retail', 'dealer'] as const).map((t) => {
              const active = invoiceType === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setInvoiceType(t);
                    setItems((prev) =>
                      prev.map((it) => {
                        // Existing line returning to the bill's original saved type restores its saved price
                        if (it.existing_id && lockedInvoice && t === lockedInvoice.invoice_type) {
                          const saved = savedLineById[it.existing_id];
                          if (saved) {
                            return {
                              ...it,
                              unit_price_incl_paise: saved.unit_price_incl_paise,
                              gst_rate_bps: saved.gst_rate_bps,
                              hsn_sac_snapshot: saved.hsn_sac_snapshot,
                              battery_warranty_months_snapshot: saved.battery_warranty_months_snapshot,
                              charger_warranty_months_snapshot: saved.charger_warranty_months_snapshot,
                            };
                          }
                        }
                        if (it.variant_id) {
                          const v = variants.find((x) => x.id === it.variant_id);
                          if (!v) return it;
                          return {
                            ...it,
                            unit_price_incl_paise:
                              t === 'dealer' ? v.dealer_price_paise : v.retail_price_paise,
                          };
                        }
                        if (it.product_id) {
                          const p = products.find((x) => x.id === it.product_id);
                          if (!p) return it;
                          return {
                            ...it,
                            unit_price_incl_paise:
                              t === 'dealer' ? p.dealer_price_paise : p.retail_price_paise,
                            gst_rate_bps: p.gst_rate_bps,
                            hsn_sac_snapshot: p.hsn_code,
                          };
                        }
                        return it;
                      }),
                    );
                  }}
                  className={`rounded-2xl border-2 p-5 text-left transition-colors ${
                    active
                      ? t === 'retail'
                        ? 'border-[#00A070] bg-[#E6F6F0]'
                        : 'border-[#1090D0] bg-[#E6F4FC]'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="text-lg font-extrabold uppercase text-[#101020]">{t} Bill</div>
                  <p className="mt-1 text-xs text-slate-700">
                    {t === 'retail'
                      ? 'Walk-in / end customer. Uses retail pricing and requires chassis, motor, battery & charger numbers for every vehicle unit.'
                      : 'B2B / sub-dealer sale. Uses dealer pricing, includes shop name & GSTIN, and serial numbers are optional.'}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* STEP 3: CUSTOMER */}
      {step === 2 && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="text-sm font-extrabold uppercase tracking-wide text-[#007050]">
            Customer / {invoiceType === 'dealer' ? 'Dealer' : 'Buyer'} Details
          </h2>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="relative">
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Phone (searches existing customers)
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="tel"
                  value={custPhone}
                  onChange={(e) => setCustPhone(e.target.value)}
                  placeholder="Type phone to search…"
                  className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm"
                />
              </div>
              {phoneMatches.length > 0 && (
                <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                  {phoneMatches.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => applyCustomer(c)}
                      className="block w-full border-b border-slate-100 px-3 py-2 text-left text-xs hover:bg-[#E6F6F0]"
                    >
                      <div className="font-bold text-[#101020]">
                        {c.shop_name ? `${c.shop_name} — ${c.name}` : c.name}
                      </div>
                      <div className="text-slate-600">
                        {c.phone} · {c.state_name} {c.gstin ? `· ${c.gstin}` : ''}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Customer Name *</label>
              <input
                required
                value={custName}
                onChange={(e) => setCustName(e.target.value)}
                placeholder="Full name"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Business / Firm Name
              </label>
              <input
                value={custShopName}
                onChange={(e) => setCustShopName(e.target.value)}
                placeholder="Business, showroom, or firm name (optional)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Customer GSTIN{invoiceType === 'dealer' ? ' *' : ' (optional)'}
              </label>
              <input
                required={invoiceType === 'dealer'}
                maxLength={15}
                value={custGstin}
                onChange={(e) => handleGstinChange(e.target.value)}
                placeholder="36ABCDE1234F1Z5"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase"
              />
              {custGstin.trim() && validateCustomerGstin(custGstin, invoiceType) && (
                <p className="mt-1 text-[11px] font-semibold text-red-700">
                  {validateCustomerGstin(custGstin, invoiceType)}
                </p>
              )}
              {invoiceType === 'dealer' && !custGstin.trim() && (
                <p className="mt-1 text-[11px] font-semibold text-amber-700">
                  Mandatory for dealer bills.
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Place of Supply / State
              </label>
              <select
                value={custStateCode}
                onChange={(e) => setCustStateCode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-medium"
              >
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name} {s.code === sellerStateCode ? '(CGST+SGST)' : '(IGST)'}
                  </option>
                ))}
              </select>
              {gstinStateMismatch && (
                <p className="mt-1 flex items-start gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                  <span>
                    GSTIN state code ({gstinStateCode}
                    {gstinMismatchState ? ` — ${gstinMismatchState.name}` : ''}) differs from Place of Supply (
                    {custStateCode}
                    {currentPosState ? ` — ${currentPosState.name}` : ''}). Please verify before saving.
                  </span>
                </p>
              )}
            </div>

            <div className="sm:col-span-1">
              <label className="mb-1 block text-xs font-bold text-slate-700">Address</label>
              <textarea
                rows={2}
                value={custAddress}
                onChange={(e) => setCustAddress(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="border-t border-slate-100 pt-3">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={shipSame}
                onChange={(e) => setShipSame(e.target.checked)}
                className="h-4 w-4 accent-[#00A070]"
              />
              Shipped-to address is same as Billed-to
            </label>
            {!shipSame && (
              <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  value={shipName}
                  onChange={(e) => setShipName(e.target.value)}
                  placeholder="Shipped-to Name"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  value={shipAddress}
                  onChange={(e) => setShipAddress(e.target.value)}
                  placeholder="Shipped-to Address"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            )}
          </div>
        </section>
      )}

      {/* STEP 4: VEHICLES */}
      {step === 3 && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold uppercase tracking-wide text-[#007050]">
                Items ({invoiceType.toUpperCase()} · {supplyType === 'intra' ? 'CGST+SGST' : 'IGST'})
              </h2>
              <p className="text-xs text-slate-600">
                Tap a card to add it. Price, GST % &amp; HSN come from the Admin catalogue (read-only).
                {isEditing && lockedInvoice && invoiceType === lockedInvoice.invoice_type
                  ? ' Existing lines keep their saved price; edit quantity & discount only.'
                  : ''}
              </p>
            </div>
          </div>

          {/* Tap-to-add Catalogue Card Picker */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
                <button
                  type="button"
                  onClick={() => setPickerTab('vehicles')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                    pickerTab === 'vehicles' ? 'bg-[#00A070] text-white' : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Vehicles
                </button>
                <button
                  type="button"
                  onClick={() => setPickerTab('parts')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                    pickerTab === 'parts' ? 'bg-[#1090D0] text-white' : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Parts &amp; Accessories
                </button>
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={pickerTab === 'vehicles' ? 'Search model or range…' : 'Search part, code, HSN…'}
                  className="w-full rounded-xl border border-slate-300 bg-white py-1.5 pr-3 pl-9 text-xs sm:text-sm"
                />
              </div>
            </div>

            {pickerTab === 'parts' && (
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'spare_part', 'accessory', 'battery'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setPickerCategory(cat)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                      pickerCategory === cat
                        ? 'bg-[#101020] text-white'
                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {cat === 'all' ? 'All' : LINE_TYPE_LABELS[cat]}
                  </button>
                ))}
              </div>
            )}

            {pickerTab === 'vehicles' ? (
              (() => {
                const q = pickerQuery.trim().toLowerCase();
                const cards = variants
                  .map((v) => {
                    const model = models.find((m) => m.id === v.model_id);
                    return model ? { v, model, bat: batteryNameById(v.battery_type_id) } : null;
                  })
                  .filter((x): x is { v: ModelVariant; model: VehicleModel; bat: string } => {
                    if (!x) return false;
                    if (!q) return true;
                    return (
                      x.model.name.toLowerCase().includes(q) ||
                      x.model.old_name.toLowerCase().includes(q) ||
                      x.bat.toLowerCase().includes(q) ||
                      x.v.range_label.toLowerCase().includes(q)
                    );
                  });
                if (cards.length === 0) {
                  return (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
                      No active vehicle variants match. Ask Admin to add variants &amp; prices.
                    </div>
                  );
                }
                return (
                  <div className="grid max-h-[340px] grid-cols-2 gap-2.5 overflow-y-auto pr-0.5 sm:grid-cols-3 lg:grid-cols-4">
                    {cards.map(({ v, model, bat }) => {
                      const price = invoiceType === 'dealer' ? v.dealer_price_paise : v.retail_price_paise;
                      const countOnBill = items
                        .filter((it) => it.variant_id === v.id)
                        .reduce((s, it) => s + it.qty, 0);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => addVehicleVariantCard(v)}
                          className="group relative flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-2 text-left transition-all hover:border-[#00A070] hover:shadow-sm active:scale-[0.98]"
                        >
                          {countOnBill > 0 && (
                            <span className="absolute top-1.5 right-1.5 z-10 rounded-full bg-[#00A070] px-1.5 py-0.5 text-[10px] font-bold text-white shadow-xs">
                              {countOnBill} added
                            </span>
                          )}
                          <CatalogImage
                            path={model.image_url}
                            alt={model.name}
                            className="h-24 w-full rounded-lg border border-slate-100 bg-slate-50 object-cover"
                          />
                          <div className="mt-2 line-clamp-1 text-xs font-extrabold text-[#101020]">
                            {model.name}
                          </div>
                          <div className="line-clamp-1 text-[10.5px] text-slate-500">
                            {[bat, v.range_label].filter(Boolean).join(' · ')}
                          </div>
                          <div className="mt-1 text-xs font-black tabular-nums text-[#007050]">
                            {price > 0 ? formatINR(price, { showDecimals: false }) : 'Price not set'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })()
            ) : (
              (() => {
                const q = pickerQuery.trim().toLowerCase();
                const cards = products.filter((p) => {
                  if (pickerCategory !== 'all' && p.category !== pickerCategory) return false;
                  if (!q) return true;
                  return (
                    p.name.toLowerCase().includes(q) ||
                    p.part_code.toLowerCase().includes(q) ||
                    p.hsn_code.toLowerCase().includes(q)
                  );
                });
                if (cards.length === 0) {
                  return (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
                      No active parts or accessories match. Ask Admin to add items in Spare Parts &amp; Accessories.
                    </div>
                  );
                }
                return (
                  <div className="grid max-h-[340px] grid-cols-2 gap-2.5 overflow-y-auto pr-0.5 sm:grid-cols-3 lg:grid-cols-4">
                    {cards.map((p) => {
                      const price = invoiceType === 'dealer' ? p.dealer_price_paise : p.retail_price_paise;
                      const countOnBill = items
                        .filter((it) => it.product_id === p.id)
                        .reduce((s, it) => s + it.qty, 0);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => addProductCard(p)}
                          className="group relative flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-2 text-left transition-all hover:border-[#1090D0] hover:shadow-sm active:scale-[0.98]"
                        >
                          {countOnBill > 0 && (
                            <span className="absolute top-1.5 right-1.5 z-10 rounded-full bg-[#1090D0] px-1.5 py-0.5 text-[10px] font-bold text-white shadow-xs">
                              {countOnBill} added
                            </span>
                          )}
                          <CatalogImage
                            path={p.image_url}
                            alt={p.name}
                            className="h-24 w-full rounded-lg border border-slate-100 bg-slate-50 object-cover"
                          />
                          <div className="mt-2 line-clamp-1 text-xs font-extrabold text-[#101020]">
                            {p.name}
                          </div>
                          <div className="line-clamp-1 text-[10.5px] text-slate-500">
                            {LINE_TYPE_LABELS[p.category]}{p.part_code ? ` · ${p.part_code}` : ''}
                          </div>
                          <div className="mt-1 text-xs font-black tabular-nums text-[#006AA8]">
                            {price > 0 ? formatINR(price, { showDecimals: false }) : 'Price not set'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })()
            )}
          </div>

          <div className="space-y-4">
            <div className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
              Selected Items on Bill ({items.filter((it) => !isBlankDraftLine(it)).length})
            </div>
            {items.map((item, idx) => {
              const lineCalc = calc.items[idx];
              const isVehicle = item.line_type === 'vehicle';
              const isProductCat =
                item.line_type === 'spare_part' ||
                item.line_type === 'accessory' ||
                item.line_type === 'battery';
              const isExisting = Boolean(item.existing_id);
              const lockSavedCatalog = isExisting && lockedInvoice?.invoice_type === invoiceType;
              const modelVariants = variants.filter((v) => v.model_id === item.model_id);
              const categoryProducts = isProductCat
                ? products.filter((p) => p.category === (item.line_type as ProductCategory))
                : [];
              const selectedModel = models.find((m) => m.id === item.model_id);
              const selectedProduct = products.find((p) => p.id === item.product_id);
              const unitArr = syncUnitsCount(item.units, item.qty);

              return (
                <div key={item.key} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:p-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {(selectedModel?.image_url || selectedProduct?.image_url) && (
                        <CatalogImage
                          path={isVehicle ? selectedModel?.image_url : selectedProduct?.image_url}
                          alt={item.model_name_snapshot || LINE_TYPE_LABELS[item.line_type]}
                          className="h-8 w-8 rounded-lg border border-slate-200 bg-white object-cover"
                        />
                      )}
                      <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#101020]">
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#101020] text-[10px] text-white">
                          {idx + 1}
                        </span>
                        {LINE_TYPE_LABELS[item.line_type]} Line
                        {lockSavedCatalog && (
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                            Saved price locked
                          </span>
                        )}
                      </span>
                    </div>
                    {items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setItems((prev) => prev.filter((x) => x.key !== item.key))}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Remove
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {isVehicle ? (
                      <>
                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-slate-700">Model *</label>
                          {isExisting ? (
                            <div className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm font-bold text-slate-800">
                              {item.model_name_snapshot}
                            </div>
                          ) : (
                            <select
                              value={item.model_id ?? ''}
                              onChange={(e) => selectModel(item.key, e.target.value)}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-medium"
                            >
                              <option value="">Select model…</option>
                              {models.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}{m.old_name ? ` (${m.old_name})` : ''}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-slate-700">
                            Variant (Battery + Range) *
                          </label>
                          {isExisting ? (
                            <div className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-800">
                              {[item.battery_name_snapshot, item.range_label_snapshot].filter(Boolean).join(' · ') || '—'}
                            </div>
                          ) : (
                            <select
                              value={item.variant_id ?? ''}
                              onChange={(e) => selectVariant(item.key, e.target.value)}
                              disabled={!item.model_id || modelVariants.length === 0}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm disabled:bg-slate-100"
                            >
                              <option value="">
                                {modelVariants.length === 0 ? 'No variants — ask Admin' : 'Select variant…'}
                              </option>
                              {modelVariants.map((v) => {
                                const p = invoiceType === 'dealer' ? v.dealer_price_paise : v.retail_price_paise;
                                return (
                                  <option key={v.id} value={v.id}>
                                    {batteryNameById(v.battery_type_id)} · {v.range_label} — {formatINR(p, { showDecimals: false })}
                                  </option>
                                );
                              })}
                            </select>
                          )}
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-slate-700">Colour</label>
                          {isExisting ? (
                            <div className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-800">
                              {item.colour_name_snapshot || '—'}
                            </div>
                          ) : (
                            <select
                              value={item.colour_id ?? ''}
                              onChange={(e) => selectColour(item.key, e.target.value)}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm"
                            >
                              <option value="">Select colour…</option>
                              {colours.map((c) => (
                                <option key={c.id} value={c.id}>{c.name}</option>
                              ))}
                            </select>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <label className="mb-1 block text-[11px] font-bold text-slate-700">
                          {LINE_TYPE_LABELS[item.line_type]} (from Catalogue) *
                        </label>
                        {isExisting ? (
                          <div className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm font-bold text-slate-800">
                            {item.model_name_snapshot}
                            {item.part_code_snapshot ? ` · ${item.part_code_snapshot}` : ''}
                          </div>
                        ) : (
                          <select
                            value={item.product_id ?? ''}
                            onChange={(e) => selectProduct(item.key, e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-medium"
                          >
                            <option value="">
                              {categoryProducts.length === 0
                                ? `No active ${LINE_TYPE_LABELS[item.line_type].toLowerCase()}s — ask Admin to add`
                                : `Select ${LINE_TYPE_LABELS[item.line_type].toLowerCase()}…`}
                            </option>
                            {categoryProducts.map((p) => {
                              const pr = invoiceType === 'dealer' ? p.dealer_price_paise : p.retail_price_paise;
                              return (
                                <option key={p.id} value={p.id}>
                                  {p.name}{p.part_code ? ` (${p.part_code})` : ''} — {formatINR(pr, { showDecimals: false })}
                                </option>
                              );
                            })}
                          </select>
                        )}
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-slate-700">Quantity *</label>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={item.qty}
                        onChange={(e) => {
                          const q = Math.max(1, Math.trunc(Number(e.target.value) || 1));
                          updateItem(item.key, {
                            qty: q,
                            units: isVehicle ? syncUnitsCount(item.units, q) : [],
                          });
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold tabular-nums"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-slate-700">
                        Price (incl. GST · Admin-set)
                      </label>
                      <div className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm font-extrabold text-[#101020] tabular-nums">
                        {item.unit_price_incl_paise > 0
                          ? formatINR(item.unit_price_incl_paise)
                          : '— (missing/₹0)'}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-slate-700">
                        Line Discount (₹)
                      </label>
                      <MoneyInput
                        valuePaise={item.discount_paise}
                        onChangePaise={(p) => updateItem(item.key, { discount_paise: p })}
                      />
                    </div>

                    {item.line_type === 'battery' && (
                      <div>
                        <label className="mb-1 block text-[11px] font-bold text-slate-700">
                          Battery Serial No. (optional)
                        </label>
                        <input
                          value={item.serial_no_snapshot}
                          onChange={(e) => updateItem(item.key, { serial_no_snapshot: e.target.value })}
                          placeholder="Optional serial"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 sm:col-span-2">
                      <span>HSN: <strong className="font-mono">{item.hsn_sac_snapshot || '—'}</strong></span>
                      <span>GST: <strong>{formatGstBps(item.gst_rate_bps)}</strong></span>
                      {isVehicle ? (
                        <>
                          {item.mileage_snapshot && <span>Mileage: <strong>{item.mileage_snapshot}</strong></span>}
                          <span>War: <strong>Bat {item.battery_warranty_months_snapshot}m · Chg {item.charger_warranty_months_snapshot}m</strong></span>
                        </>
                      ) : (
                        <>
                          {item.part_code_snapshot && <span>Code: <strong className="font-mono">{item.part_code_snapshot}</strong></span>}
                          {item.battery_warranty_months_snapshot > 0 && (
                            <span>Warranty: <strong>{item.battery_warranty_months_snapshot} mo</strong></span>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Live line GST summary */}
                  {lineCalc && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] tabular-nums">
                      <span className="text-slate-600">
                        {lineCalc.bill_discount_share_paise > 0 && (
                          <>Bill Disc Share: <strong>−{formatINR(lineCalc.bill_discount_share_paise)}</strong> · </>
                        )}
                        Taxable: <strong>{formatINR(lineCalc.taxable_paise)}</strong> ·{' '}
                        {supplyType === 'intra'
                          ? `CGST: ${formatINR(lineCalc.cgst_paise)} · SGST: ${formatINR(lineCalc.sgst_paise)}`
                          : `IGST: ${formatINR(lineCalc.igst_paise)}`}
                      </span>
                      <span className="font-extrabold text-[#101020]">
                        Line Total: {formatINR(lineCalc.line_total_incl_paise)}
                      </span>
                    </div>
                  )}

                  {/* Per-unit serial numbers (Mandatory on RETAIL, Optional on DEALER) */}
                  {isVehicle && (
                    <div className="mt-3 space-y-2 border-t border-slate-200 pt-3">
                      <div className="text-[11px] font-extrabold uppercase tracking-wide text-[#007050]">
                        Unit Serial Numbers ({invoiceType === 'retail' ? 'Required' : 'Optional'} — {unitArr.length} set{unitArr.length > 1 ? 's' : ''})
                      </div>
                      {unitArr.map((u, uIdx) => {
                        const cleanCh = u.chassis_no.trim().toUpperCase();
                        const chDup = Boolean(cleanCh && chassisWarnings[cleanCh]);
                        const reqMark = invoiceType === 'retail' ? ' *' : '';
                        return (
                          <div
                            key={uIdx}
                            className={`grid grid-cols-1 gap-2 rounded-lg border p-2.5 sm:grid-cols-2 lg:grid-cols-4 ${
                              chDup ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div>
                              <label className="mb-0.5 block text-[10px] font-bold uppercase text-slate-600">
                                Unit {uIdx + 1} Chassis No.{reqMark}
                              </label>
                              <input
                                value={u.chassis_no}
                                onChange={(e) =>
                                  updateUnit(item.key, uIdx, { chassis_no: e.target.value.toUpperCase() })
                                }
                                onBlur={(e) => void checkChassis(e.target.value)}
                                className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs uppercase"
                              />
                              {chDup && (
                                <p className="mt-0.5 text-[10px] font-bold text-red-700">
                                  Already used on an active bill!
                                </p>
                              )}
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10px] font-bold uppercase text-slate-600">
                                Unit {uIdx + 1} Motor No.{reqMark}
                              </label>
                              <input
                                value={u.motor_no}
                                onChange={(e) => updateUnit(item.key, uIdx, { motor_no: e.target.value })}
                                className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
                              />
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10px] font-bold uppercase text-slate-600">
                                Unit {uIdx + 1} Battery No.{reqMark}
                              </label>
                              <input
                                value={u.battery_no}
                                onChange={(e) => updateUnit(item.key, uIdx, { battery_no: e.target.value })}
                                className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
                              />
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10px] font-bold uppercase text-slate-600">
                                Unit {uIdx + 1} Charger No.{reqMark}
                              </label>
                              <input
                                value={u.charger_no}
                                onChange={(e) => updateUnit(item.key, uIdx, { charger_no: e.target.value })}
                                className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Whole-bill flat ₹ discount & live round-off summary */}
          <div className="mt-4 flex flex-col gap-3 rounded-xl border-2 border-[#00A070]/30 bg-[#E6F6F0]/40 p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="wizard-bill-discount" className="text-xs font-extrabold uppercase tracking-wide text-[#007050]">
                Whole-Bill Flat Discount (₹)
              </label>
              <div className="w-36">
                <MoneyInput
                  id="wizard-bill-discount"
                  valuePaise={billDiscountPaise}
                  onChangePaise={setBillDiscountPaise}
                />
              </div>
              <span className="text-[11px] text-slate-600">
                Split proportionally across all lines for exact GST.
              </span>
            </div>
            <div className="text-right text-xs tabular-nums">
              <div className="text-slate-600">
                Subtotal: <strong>{formatINR(calc.subtotal_incl_paise)}</strong> · Round Off:{' '}
                <strong>
                  {calc.round_off_paise >= 0 ? '+' : ''}
                  {formatINR(calc.round_off_paise)}
                </strong>
              </div>
              <div className="text-base font-black text-[#101020]">
                Grand Total: {formatINR(calc.grand_total_paise, { showDecimals: false })}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* STEP 5: PAYMENT */}
      {step === 4 && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold uppercase tracking-wide text-[#007050]">
                Payment Details
              </h2>
              <p className="text-xs text-slate-600">
                Grand Total: <strong>{formatINR(calc.grand_total_paise)}</strong> · Add one or more payments (or leave empty for full balance due).
              </p>
            </div>
            {(!isEditing || (isAdmin && replacePaymentsOnEdit)) && (
              <div className="flex flex-wrap gap-1.5">
                {(['cash', 'upi', 'bajaj_finance', 'advance'] as PaymentMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() =>
                      setPayments((prev) => [
                        ...prev,
                        emptyPayment(m, m === 'bajaj_finance' ? 0 : calc.balance_due_paise),
                      ])
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-[#E6F6F0] px-2.5 py-1.5 text-xs font-bold text-[#007050]"
                  >
                    <Plus className="h-3.5 w-3.5" /> {PAYMENT_MODE_LABELS[m]}
                  </button>
                ))}
              </div>
            )}
          </div>

          {isEditing && (!isAdmin || !replacePaymentsOnEdit) && (
            <div className="rounded-xl border border-[#1090D0]/40 bg-[#E6F4FC] p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Keeping <strong>{existingPayments.length}</strong> recorded payment(s) totaling{' '}
                  <strong>{formatINR(effectivePaymentsSum)}</strong>.{' '}
                  {isAdmin
                    ? 'Use Record Payment on the bill view to add later payments.'
                    : 'Only admin can edit or remove recorded payments. Use Record Payment on the bill view to add new payments.'}
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setReplacePaymentsOnEdit(true)}
                    className="font-bold text-[#006AA8] underline"
                  >
                    Edit payments instead
                  </button>
                )}
              </div>
            </div>
          )}

          {(!isEditing || (isAdmin && replacePaymentsOnEdit)) && (
            <div className="space-y-3">
              {payments.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
                  No payment added yet — full amount will be recorded as Balance Due.
                </div>
              ) : (
                payments.map((p, idx) => (
                  <div key={p.key} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[#101020]">
                        Payment {idx + 1} — {PAYMENT_MODE_LABELS[p.mode]}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPayments((prev) => prev.filter((x) => x.key !== p.key))}
                        className="text-xs font-semibold text-red-700"
                      >
                        Remove
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <select
                        value={p.mode}
                        onChange={(e) =>
                          setPayments((prev) =>
                            prev.map((x) =>
                              x.key === p.key ? { ...x, mode: e.target.value as PaymentMode } : x,
                            ),
                          )
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-semibold"
                      >
                        {Object.entries(PAYMENT_MODE_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>{label}</option>
                        ))}
                      </select>
                      <input
                        type="date"
                        value={p.payment_date}
                        onChange={(e) =>
                          setPayments((prev) =>
                            prev.map((x) => (x.key === p.key ? { ...x, payment_date: e.target.value } : x)),
                          )
                        }
                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      />
                      {p.mode !== 'bajaj_finance' && (
                        <MoneyInput
                          valuePaise={p.amount_paise}
                          onChangePaise={(val) =>
                            setPayments((prev) =>
                              prev.map((x) => (x.key === p.key ? { ...x, amount_paise: val } : x)),
                            )
                          }
                        />
                      )}
                    </div>
                    {p.mode === 'bajaj_finance' ? (
                      <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <div>
                          <label className="mb-0.5 block text-[10px] font-bold uppercase text-slate-600">Down Payment</label>
                          <MoneyInput
                            valuePaise={p.down_payment_paise}
                            onChangePaise={(val) =>
                              setPayments((prev) =>
                                prev.map((x) => (x.key === p.key ? { ...x, down_payment_paise: val } : x)),
                              )
                            }
                          />
                        </div>
                        <div>
                          <label className="mb-0.5 block text-[10px] font-bold uppercase text-slate-600">Financed Amount</label>
                          <MoneyInput
                            valuePaise={p.financed_amount_paise}
                            onChangePaise={(val) =>
                              setPayments((prev) =>
                                prev.map((x) => (x.key === p.key ? { ...x, financed_amount_paise: val } : x)),
                              )
                            }
                          />
                        </div>
                        <div>
                          <label className="mb-0.5 block text-[10px] font-bold uppercase text-slate-600">Loan Reference</label>
                          <input
                            value={p.loan_reference}
                            onChange={(e) =>
                              setPayments((prev) =>
                                prev.map((x) => (x.key === p.key ? { ...x, loan_reference: e.target.value } : x)),
                              )
                            }
                            placeholder="LAN / loan ID"
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="mt-2.5 space-y-2">
                        <input
                          value={p.reference}
                          onChange={(e) =>
                            setPayments((prev) =>
                              prev.map((x) => (x.key === p.key ? { ...x, reference: e.target.value } : x)),
                            )
                          }
                          placeholder="UPI ref / bank UTR (optional)"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        />
                        {p.mode === 'upi' && selectedCompany?.upi_qr_url && (
                          <div className="flex items-center gap-3 rounded-lg border border-[#1090D0]/30 bg-white p-2.5">
                            <img
                              src={selectedCompany.upi_qr_url}
                              alt={`${selectedCompany.name} UPI QR`}
                              className="h-24 w-24 rounded border border-slate-200 object-contain p-0.5"
                            />
                            <div className="text-xs">
                              <div className="font-bold text-[#006AA8]">Scan to Pay — {selectedCompany.name}</div>
                              {selectedCompany.upi_id && <div className="font-mono text-slate-700">{selectedCompany.upi_id}</div>}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
            <div>
              <div className="text-[10px] font-bold uppercase text-slate-500">Grand Total</div>
              <div className="text-sm font-extrabold tabular-nums sm:text-base">{formatINR(calc.grand_total_paise)}</div>
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase text-[#007050]">Total Paid</div>
              <div className="text-sm font-extrabold text-[#007050] tabular-nums sm:text-base">{formatINR(calc.amount_paid_paise)}</div>
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase text-amber-700">Balance Due</div>
              <div className="text-sm font-extrabold text-amber-700 tabular-nums sm:text-base">{formatINR(calc.balance_due_paise)}</div>
            </div>
          </div>
        </section>
      )}

      {/* STEP 6: REVIEW & SAVE */}
      {step === 5 && (
        <section className="space-y-4 rounded-2xl border-2 border-[#00A070]/50 bg-white p-4 sm:p-5">
          <h2 className="text-sm font-extrabold uppercase tracking-wide text-[#007050]">
            Review &amp; Save Bill
          </h2>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <div className="font-extrabold text-[#101020]">{selectedCompany?.name}</div>
              <div>Bill No: <strong className="font-mono">{prefix}{invoiceSeq}</strong> · {invoiceType.toUpperCase()}</div>
              <div>Date: {invoiceDate} · {supplyType === 'intra' ? 'CGST + SGST' : 'IGST'}</div>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <div className="font-extrabold text-[#101020]">
                {custShopName ? `${custShopName} (${custName})` : custName}
              </div>
              <div>{custPhone || 'No phone'} · {findStateByCode(custStateCode)?.name ?? 'Telangana'}</div>
              {custGstin && <div className="font-mono">GSTIN: {custGstin}</div>}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 p-3 text-xs space-y-1.5">
            {items.map((it, idx) => (
              <div key={it.key} className="flex justify-between gap-2 border-b border-slate-100 pb-1 last:border-b-0">
                <div>
                  <strong>{idx + 1}. {it.model_name_snapshot}</strong> × {it.qty}{' '}
                  <span className="text-slate-600">
                    ({[it.battery_name_snapshot, it.range_label_snapshot, it.colour_name_snapshot].filter(Boolean).join(', ')})
                  </span>
                </div>
                <strong className="tabular-nums">{formatINR(calc.items[idx]?.line_total_incl_paise ?? 0)}</strong>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Terms &amp; Conditions (saved on this bill)
              </label>
              <textarea
                rows={5}
                value={termsText}
                onChange={(e) => setTermsText(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Extra notes (optional)"
                className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm space-y-1">
              <div className="flex justify-between text-xs"><span>Items Total (incl. GST)</span><span className="tabular-nums font-semibold">{formatINR(calc.items_gross_paise)}</span></div>
              {calc.items_discount_paise > 0 && (
                <div className="flex justify-between text-xs text-amber-800"><span>Line Discounts</span><span className="tabular-nums font-semibold">−{formatINR(calc.items_discount_paise)}</span></div>
              )}
              {calc.bill_discount_paise > 0 && (
                <div className="flex justify-between text-xs text-amber-800"><span>Whole-Bill Discount</span><span className="tabular-nums font-semibold">−{formatINR(calc.bill_discount_paise)}</span></div>
              )}
              <div className="flex justify-between text-xs"><span>Taxable Value</span><span className="tabular-nums font-semibold">{formatINR(calc.taxable_total_paise)}</span></div>
              {supplyType === 'intra' ? (
                <>
                  <div className="flex justify-between text-xs"><span>CGST</span><span className="tabular-nums">{formatINR(calc.cgst_total_paise)}</span></div>
                  <div className="flex justify-between text-xs"><span>SGST</span><span className="tabular-nums">{formatINR(calc.sgst_total_paise)}</span></div>
                </>
              ) : (
                <div className="flex justify-between text-xs"><span>IGST</span><span className="tabular-nums">{formatINR(calc.igst_total_paise)}</span></div>
              )}
              <div className="flex justify-between text-xs">
                <span>Round Off</span>
                <span className="tabular-nums">
                  {calc.round_off_paise >= 0 ? '+' : ''}
                  {formatINR(calc.round_off_paise)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-300 pt-1 text-base font-black">
                <span>Grand Total</span>
                <span className="tabular-nums">{formatINR(calc.grand_total_paise, { showDecimals: false })}</span>
              </div>
              <div className="text-[11px] text-slate-600">{amountInWordsINR(calc.grand_total_paise)}</div>
              <div className="flex justify-between border-t border-slate-200 pt-1 text-xs">
                <span>Paid</span><strong className="text-[#007050] tabular-nums">{formatINR(calc.amount_paid_paise)}</strong>
              </div>
              <div className="flex justify-between text-xs">
                <span>Balance Due</span><strong className="text-amber-700 tabular-nums">{formatINR(calc.balance_due_paise)}</strong>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Navigation bar */}
      <div className="sticky bottom-16 z-30 flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-lg backdrop-blur md:bottom-4">
        <button
          type="button"
          onClick={() => (step === 0 ? navigate(isEditing ? `/bills/${id}` : '/') : setStep((s) => s - 1))}
          className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700"
        >
          <ArrowLeft className="h-4 w-4" /> {step === 0 ? 'Cancel' : 'Back'}
        </button>

        <div className="hidden text-center text-xs sm:block">
          <div className="text-slate-500">Grand Total</div>
          <div className="font-extrabold text-[#101020] tabular-nums">{formatINR(calc.grand_total_paise)}</div>
        </div>

        {step < STEPS.length - 1 ? (
          <button
            type="button"
            onClick={goNext}
            className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#007050]"
          >
            Next <ArrowRight className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#00A070] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#007050] disabled:opacity-60"
          >
            <Check className="h-4 w-4" />
            {saving ? 'Saving…' : isEditing ? 'Save Changes' : 'Save Bill'}
          </button>
        )}
      </div>
    </div>
  );
}
