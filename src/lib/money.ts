import type { SupplyType } from '../types/database.ts';

/**
 * Exact integer-paise math engine (NO floating-point arithmetic for money!).
 * Mirrors public.save_invoice_internal() in supabase/schema.sql 1-for-1.
 *
 * Tax-inclusive per-line formula with proportional whole-bill discount:
 *   gross           = price * qty
 *   after_item_disc = gross - item_discount
 *   bill_share      = proportional largest-remainder share of bill_discount
 *   net_total       = after_item_disc - bill_share
 *   taxable         = round(net_total * 100 / (100 + rate), 2)
 *   tax             = net_total - taxable
 *   If place of supply is seller state (Telangana 36):
 *     CGST = round(tax / 2, 2), SGST = tax - CGST
 *   Else:
 *     IGST = tax
 *   subtotal_incl   = sum(net_total)
 *   grand_total     = round(subtotal_incl / 100) * 100  (nearest ₹1)
 *   round_off       = grand_total - subtotal_incl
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
  after_item_discount_paise: number;
  bill_discount_share_paise: number;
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
  error: string | null;
}

export function calculateLine(
  input: LineCalcInput,
  supplyType: SupplyType,
  billDiscountSharePaise = 0,
): LineCalcResult {
  const qty = BigInt(Math.max(0, Math.trunc(input.qty)));
  const price = BigInt(Math.max(0, Math.trunc(input.unit_price_incl_paise)));
  const disc = BigInt(Math.max(0, Math.trunc(input.discount_paise)));
  const share = BigInt(Math.max(0, Math.trunc(billDiscountSharePaise)));
  const gstBps = BigInt(Math.max(0, Math.trunc(input.gst_rate_bps)));

  const gross = qty * price;
  const afterItemDisc = gross > disc ? gross - disc : 0n;
  const total = afterItemDisc > share ? afterItemDisc - share : 0n;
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
    after_item_discount_paise: Number(afterItemDisc),
    bill_discount_share_paise: Number(share),
    line_total_incl_paise: Number(total),
    taxable_paise: Number(taxable),
    cgst_paise: Number(cgst),
    sgst_paise: Number(sgst),
    igst_paise: Number(igst),
    tax_total_paise: Number(tax),
  };
}

/**
 * Calculate invoice totals with proportional whole-bill flat discount
 * (largest-remainder allocation) and nearest-₹1 round-off.
 */
export function calculateInvoice(
  inputs: LineCalcInput[],
  supplyType: SupplyType,
  amountPaidPaise: number,
  billDiscountPaise = 0,
): InvoiceCalcResult {
  let error: string | null = null;
  let grossTotal = 0n;
  let itemDiscTotal = 0n;
  let totalAfterItemDisc = 0n;

  const afterArr: bigint[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const it = inputs[i];
    const qty = BigInt(Math.max(0, Math.trunc(it.qty)));
    const price = BigInt(Math.max(0, Math.trunc(it.unit_price_incl_paise)));
    const disc = BigInt(Math.max(0, Math.trunc(it.discount_paise)));
    const gross = qty * price;
    if (disc > gross && !error) {
      error = `Line ${i + 1}: Discount cannot exceed line total.`;
    }
    const after = gross > disc ? gross - disc : 0n;
    afterArr.push(after);
    grossTotal += gross;
    itemDiscTotal += disc;
    totalAfterItemDisc += after;
  }

  const rawBillDisc = Math.trunc(billDiscountPaise);
  if (rawBillDisc < 0 && !error) {
    error = 'Whole-bill discount cannot be negative.';
  }
  let billDisc = BigInt(Math.max(0, rawBillDisc));
  if (billDisc > totalAfterItemDisc) {
    if (!error) {
      error = 'Whole-bill discount cannot exceed subtotal after item discounts.';
    }
    billDisc = totalAfterItemDisc;
  }

  // Proportional largest-remainder allocation across lines with positive value
  const alloc: bigint[] = new Array(inputs.length).fill(0n);
  const rem: bigint[] = new Array(inputs.length).fill(0n);
  let allocSum = 0n;

  if (billDisc > 0n && totalAfterItemDisc > 0n) {
    for (let i = 0; i < inputs.length; i++) {
      if (afterArr[i] > 0n) {
        const numer = billDisc * afterArr[i];
        alloc[i] = numer / totalAfterItemDisc;
        rem[i] = numer - alloc[i] * totalAfterItemDisc;
        allocSum += alloc[i];
      }
    }
    let remaining = billDisc - allocSum;
    while (remaining > 0n) {
      let bestIdx = 0;
      let bestRem = -1n;
      for (let i = 0; i < inputs.length; i++) {
        if (afterArr[i] > alloc[i] && rem[i] > bestRem) {
          bestRem = rem[i];
          bestIdx = i;
        }
      }
      alloc[bestIdx] += 1n;
      rem[bestIdx] = -1n;
      remaining -= 1n;
    }
  }

  let subTotal = 0n;
  let taxableTotal = 0n;
  let cgstTotal = 0n;
  let sgstTotal = 0n;
  let igstTotal = 0n;
  let taxTotal = 0n;

  const items: LineCalcResult[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const line = calculateLine(inputs[i], supplyType, Number(alloc[i]));
    items.push(line);
    subTotal += BigInt(line.line_total_incl_paise);
    taxableTotal += BigInt(line.taxable_paise);
    cgstTotal += BigInt(line.cgst_paise);
    sgstTotal += BigInt(line.sgst_paise);
    igstTotal += BigInt(line.igst_paise);
    taxTotal += BigInt(line.tax_total_paise);
  }

  // Round grand total to nearest ₹1 (100 paise)
  const grandTotal = divRoundHalfUp(subTotal, 100n) * 100n;
  const roundOff = grandTotal - subTotal;

  const paid = BigInt(Math.max(0, Math.trunc(amountPaidPaise)));
  if (paid > grandTotal && !error) {
    error = 'Total payments cannot exceed bill total.';
  }
  const balance = grandTotal > paid ? grandTotal - paid : 0n;

  return {
    items,
    items_gross_paise: Number(grossTotal),
    items_discount_paise: Number(itemDiscTotal),
    bill_discount_paise: Number(billDisc),
    total_discount_paise: Number(itemDiscTotal + billDisc),
    subtotal_incl_paise: Number(subTotal),
    taxable_total_paise: Number(taxableTotal),
    cgst_total_paise: Number(cgstTotal),
    sgst_total_paise: Number(sgstTotal),
    igst_total_paise: Number(igstTotal),
    tax_total_paise: Number(taxTotal),
    round_off_paise: Number(roundOff),
    grand_total_paise: Number(grandTotal),
    amount_paid_paise: Number(paid),
    balance_due_paise: Number(balance),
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

/** Normalize numeric invoice serial ('0042' -> '42', '0000' -> '0') for duplicate detection. */
export function normalizeInvoiceSeq(seq: string): string {
  const stripped = seq.trim().replace(/^0+/, '');
  return stripped || '0';
}

export function todayISODate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function formatIndianDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}
