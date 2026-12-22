import type { SupplyType } from '../types/database.ts';

/**
 * Exact integer-paise math engine (NO floating-point arithmetic for money!).
 * Matches public.save_invoice_internal() in supabase/schema.sql 1-for-1.
 *
 * Per-line tax formula (prices INCLUDE GST):
 *   total   = price * qty - discount
 *   taxable = round(total * 100 / (100 + rate), 2)
 *   tax     = total - taxable
 *   If place of supply is seller state (Telangana 36):
 *     CGST = round(tax / 2, 2), SGST = tax - CGST
 *   Else:
 *     IGST = tax
 */

export function divRoundHalfUp(num: bigint, den: bigint): bigint {
  return (num + den / 2n) / den;
}

export function parseRupeesToPaise(raw: string): number {
  const cleaned = raw.replace(/,/g, '').trim();
  if (!cleaned) return 0;
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) {
    return NaN;
  }
  const [wholeStr, fracStr = ''] = cleaned.split('.');
  const total = BigInt(wholeStr) * 100n + BigInt(fracStr.padEnd(2, '0'));
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) return NaN;
  return Number(total);
}

export function paiseToInputString(paise: number): string {
  const safe = Math.trunc(paise);
  if (safe === 0) return '';
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return rem === 0 ? `${sign}${rupees}` : `${sign}${rupees}.${String(rem).padStart(2, '0')}`;
}

export function formatIndianInteger(n: number): string {
  const s = String(Math.abs(Math.trunc(n)));
  if (s.length <= 3) return s;
  const lastThree = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${lastThree}`;
}

export function formatINR(paise: number, options?: { showDecimals?: boolean }): string {
  const safe = Math.trunc(paise);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const showDecimals = options?.showDecimals ?? true;
  if (!showDecimals && rem === 0) {
    return `${sign}₹${formatIndianInteger(rupees)}`;
  }
  return `${sign}₹${formatIndianInteger(rupees)}.${String(rem).padStart(2, '0')}`;
}

/** ASCII-safe INR formatter for jsPDF standard fonts (which lack ₹ glyph). */
export function formatINRPdf(paise: number): string {
  const safe = Math.trunc(paise);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}Rs. ${formatIndianInteger(rupees)}.${String(rem).padStart(2, '0')}`;
}

export function formatGstBps(bps: number): string {
  if (bps % 100 === 0) return `${bps / 100}%`;
  return `${(bps / 100).toFixed(2)}%`;
}

export interface LineCalcInput {
  qty: number;
  unit_price_incl_paise: number;
  discount_paise: number;
  gst_rate_bps: number;
}

export interface LineCalcResult {
  gross_paise: number;
  discount_paise: number;
  line_total_incl_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  tax_total_paise: number;
}

export interface InvoiceCalcResult {
  items: LineCalcResult[];
  items_gross_paise: number;
  items_discount_paise: number;
  subtotal_incl_paise: number;
  taxable_total_paise: number;
  cgst_total_paise: number;
  sgst_total_paise: number;
  igst_total_paise: number;
  tax_total_paise: number;
  grand_total_paise: number;
  amount_paid_paise: number;
  balance_due_paise: number;
  error: string | null;
}

export function calculateLine(
  input: LineCalcInput,
  supplyType: SupplyType,
): LineCalcResult {
  const qty = BigInt(Math.max(0, Math.trunc(input.qty)));
  const price = BigInt(Math.max(0, Math.trunc(input.unit_price_incl_paise)));
  const disc = BigInt(Math.max(0, Math.trunc(input.discount_paise)));
  const gstBps = BigInt(Math.max(0, Math.trunc(input.gst_rate_bps)));

  const gross = qty * price;
  const total = gross > disc ? gross - disc : 0n;
  const taxable = divRoundHalfUp(total * 10000n, 10000n + gstBps);
  const tax = total - taxable;

  let cgst = 0n;
  let sgst = 0n;
  let igst = 0n;
  if (supplyType === 'intra') {
    cgst = divRoundHalfUp(tax, 2n);
    sgst = tax - cgst;
  } else {
    igst = tax;
  }

  return {
    gross_paise: Number(gross),
    discount_paise: Number(disc),
    line_total_incl_paise: Number(total),
    taxable_paise: Number(taxable),
    cgst_paise: Number(cgst),
    sgst_paise: Number(sgst),
    igst_paise: Number(igst),
    tax_total_paise: Number(tax),
  };
}

export function calculateInvoice(
  inputs: LineCalcInput[],
  supplyType: SupplyType,
  amountPaidPaise: number,
): InvoiceCalcResult {
  let error: string | null = null;
  let grossTotal = 0;
  let discTotal = 0;
  let subTotal = 0;
  let taxableTotal = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;
  let taxTotal = 0;

  const items: LineCalcResult[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const it = inputs[i];
    const gross = Math.max(0, Math.trunc(it.qty)) * Math.max(0, Math.trunc(it.unit_price_incl_paise));
    if (it.discount_paise > gross && !error) {
      error = `Line ${i + 1}: Discount cannot exceed line total.`;
    }
    const line = calculateLine(it, supplyType);
    items.push(line);
    grossTotal += line.gross_paise;
    discTotal += line.discount_paise;
    subTotal += line.line_total_incl_paise;
    taxableTotal += line.taxable_paise;
    cgstTotal += line.cgst_paise;
    sgstTotal += line.sgst_paise;
    igstTotal += line.igst_paise;
    taxTotal += line.tax_total_paise;
  }

  const paid = Math.max(0, Math.trunc(amountPaidPaise));
  const balance = subTotal > paid ? subTotal - paid : 0;

  return {
    items,
    items_gross_paise: grossTotal,
    items_discount_paise: discTotal,
    subtotal_incl_paise: subTotal,
    taxable_total_paise: taxableTotal,
    cgst_total_paise: cgstTotal,
    sgst_total_paise: sgstTotal,
    igst_total_paise: igstTotal,
    tax_total_paise: taxTotal,
    grand_total_paise: subTotal,
    amount_paid_paise: paid,
    balance_due_paise: balance,
    error,
  };
}

/** Convert integer paise into Indian currency words (lakh/crore system). */
export function amountInWordsINR(paise: number): string {
  const safe = Math.max(0, Math.trunc(paise));
  const rupees = Math.floor(safe / 100);
  const remPaise = safe % 100;

  if (rupees === 0 && remPaise === 0) return 'Rupees Zero Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const twoDigits = (n: number): string =>
    n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`;

  const threeDigits = (n: number): string => {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return [h ? `${ones[h]} Hundred` : '', r ? twoDigits(r) : ''].filter(Boolean).join(' ');
  };

  const parts: string[] = [];
  let n = rupees;
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;

  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (n) parts.push(threeDigits(n));

  let result = `Rupees ${parts.join(' ')}`;
  if (remPaise > 0) result += ` and ${twoDigits(remPaise)} Paise`;
  return `${result} Only`;
}

export function isValidInvoiceSeq(seq: string): boolean {
  return /^[0-9]+$/.test(seq.trim());
}

export function todayISODate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function formatIndianDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}
