import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  Download,
  Edit3,
  IndianRupee,
  Printer,
  Share2,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import {
  amountInWordsINR,
  formatGstBps,
  formatIndianDate,
  formatINR,
} from '../lib/money';
import {
  downloadInvoicePdf,
  INVOICE_COPIES,
  shareInvoicePdf,
  type InvoiceCopyLabel,
} from '../lib/pdfGenerator';
import {
  PAYMENT_MODE_LABELS,
  type Invoice,
  type InvoiceItem,
  type Payment,
  type VehicleUnit,
} from '../types/database';
import { BrandLogo } from '../components/BrandLogo';
import { AddPaymentModal } from '../components/AddPaymentModal';

export function BillViewPage() {
  const { id } = useParams<{ id: string }>();
  const { isAdmin, companies, setActiveCompanyId } = useAuth();

  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [items, setItems] = useState<InvoiceItem[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [copyMode, setCopyMode] = useState<'single-0' | 'single-1' | 'single-2' | 'all'>('single-0');
  const [busyPdf, setBusyPdf] = useState(false);

  const [payOpen, setPayOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    const [invRes, itemsRes, unitsRes, payRes] = await Promise.all([
      supabase.from('invoices').select('*').eq('id', id).maybeSingle(),
      supabase.from('invoice_items').select('*').eq('invoice_id', id).order('sort_order'),
      supabase.from('invoice_vehicle_units').select('*').eq('invoice_id', id).order('unit_index'),
      supabase.from('payments').select('*').eq('invoice_id', id).order('payment_date'),
    ]);

    if (invRes.error || !invRes.data) {
      setError(invRes.error?.message ?? 'Bill not found or access denied.');
      setInvoice(null);
      setItems([]);
      setPayments([]);
    } else {
      const inv = invRes.data as Invoice;
      const units = (unitsRes.data as VehicleUnit[]) ?? [];
      const mergedItems = ((itemsRes.data as InvoiceItem[]) ?? []).map((it) => ({
        ...it,
        units: units.filter((u) => u.invoice_item_id === it.id),
      }));
      setInvoice(inv);
      setItems(mergedItems);
      setPayments((payRes.data as Payment[]) ?? []);
      if (companies.some((c) => c.id === inv.company_id)) {
        setActiveCompanyId(inv.company_id);
      }
    }
    setLoading(false);
  }, [id, companies, setActiveCompanyId]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedCopies: InvoiceCopyLabel[] =
    copyMode === 'all'
      ? INVOICE_COPIES
      : [INVOICE_COPIES[Number(copyMode.split('-')[1])] ?? INVOICE_COPIES[0]];

  const handleDownload = async () => {
    if (!invoice) return;
    setBusyPdf(true);
    setNotice(null);
    try {
      await downloadInvoicePdf(invoice, items, payments, selectedCopies);
    } finally {
      setBusyPdf(false);
    }
  };

  const handleShare = async () => {
    if (!invoice) return;
    setBusyPdf(true);
    setNotice(null);
    try {
      const result = await shareInvoicePdf(invoice, items, payments, selectedCopies);
      if (result === 'downloaded') {
        setNotice('PDF downloaded (your browser does not support direct file sharing — attach it in WhatsApp manually).');
      }
    } finally {
      setBusyPdf(false);
    }
  };

  const handleCancelSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!invoice || !cancelReason.trim()) return;
    setCancelling(true);
    setError(null);
    const { error: err } = await supabase.rpc('cancel_invoice', {
      p_invoice_id: invoice.id,
      p_reason: cancelReason.trim(),
    });
    setCancelling(false);
    if (err) {
      setError(err.message);
      return;
    }
    setCancelOpen(false);
    setCancelReason('');
    await load();
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        Loading invoice…
      </div>
    );
  }

  if (!invoice) {
    return (
      <div className="space-y-3">
        <Link to="/" className="inline-flex items-center gap-1.5 text-sm font-bold text-[#007050]">
          <ArrowLeft className="h-4 w-4" /> Back to Bills
        </Link>
        <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
          {error ?? 'Bill not found.'}
        </div>
      </div>
    );
  }

  const isLEV = invoice.invoice_prefix_snapshot === 'LEV-';
  const accentBorder = isLEV ? 'border-[#00A070]' : 'border-[#1090D0]';
  const accentText = isLEV ? 'text-[#007050]' : 'text-[#006AA8]';
  const accentBgSoft = isLEV ? 'bg-[#E6F6F0]' : 'bg-[#E6F4FC]';
  const isIntra = invoice.supply_type === 'intra';

  const uniqueWarranties = Array.from(
    new Map(
      items
        .filter((it) => it.battery_warranty_months_snapshot > 0 || it.charger_warranty_months_snapshot > 0)
        .map((it) => {
          const isVehicle = (it.line_type ?? 'vehicle') === 'vehicle';
          const text = isVehicle
            ? `Battery ${it.battery_warranty_months_snapshot} months, Charger ${it.charger_warranty_months_snapshot} months`
            : `Warranty ${it.battery_warranty_months_snapshot} months`;
          return [
            `${it.model_name_snapshot}|${text}`,
            { model: it.model_name_snapshot, text },
          ];
        }),
    ).values(),
  );

  const hasBank = Boolean(
    invoice.company_bank_name_snapshot ||
      invoice.company_bank_account_snapshot ||
      invoice.company_upi_snapshot ||
      invoice.company_upi_qr_snapshot,
  );

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="no-print space-y-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Link to="/" className="inline-flex items-center gap-1 rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-bold hover:bg-slate-100">
              <ArrowLeft className="h-4 w-4" /> Bills
            </Link>
            <span className="font-mono text-sm font-black">{invoice.invoice_number}</span>
            {invoice.status === 'cancelled' && (
              <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-800">CANCELLED</span>
            )}
          </div>

          <select
            aria-label="Invoice copy label"
            value={copyMode}
            onChange={(e) => setCopyMode(e.target.value as typeof copyMode)}
            className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold"
          >
            <option value="single-0">Original Copy</option>
            <option value="single-1">Duplicate Copy</option>
            <option value="single-2">Triplicate Copy</option>
            <option value="all">All 3 Copies (PDF)</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#101020] px-3.5 py-2 text-xs font-bold text-white"
          >
            <Printer className="h-4 w-4" /> Print
          </button>
          <button
            type="button"
            disabled={busyPdf}
            onClick={() => void handleDownload()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1090D0] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#006AA8] disabled:opacity-60"
          >
            <Download className="h-4 w-4" /> Download PDF
          </button>
          <button
            type="button"
            disabled={busyPdf}
            onClick={() => void handleShare()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#00A070] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#007050] disabled:opacity-60"
          >
            <Share2 className="h-4 w-4" /> Share (WhatsApp)
          </button>
          {invoice.status === 'active' && invoice.balance_due_paise > 0 && (
            <button
              type="button"
              onClick={() => setPayOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#F0B010] px-3.5 py-2 text-xs font-bold text-[#101020]"
            >
              <IndianRupee className="h-4 w-4" /> Record Payment
            </button>
          )}
          {invoice.status === 'active' && (
            <Link
              to={`/bills/${invoice.id}/edit`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#00A070]/50 bg-[#E6F6F0] px-3.5 py-2 text-xs font-bold text-[#007050]"
            >
              <Edit3 className="h-4 w-4" /> Edit
            </Link>
          )}
          {isAdmin && invoice.status === 'active' && (
            <button
              type="button"
              onClick={() => setCancelOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-white px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
            >
              <Ban className="h-4 w-4" /> Cancel Bill
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="no-print rounded-xl border border-[#1090D0]/40 bg-[#E6F4FC] px-3.5 py-2 text-xs font-semibold text-[#006AA8]">
          {notice}
        </div>
      )}
      {error && (
        <div className="no-print flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {copyMode === 'all' && (
        <div className="no-print rounded-xl border border-[#00A070]/30 bg-[#E6F6F0] px-3.5 py-2 text-xs font-semibold text-[#007050]">
          All 3 Copies selected — showing <strong>Original</strong> on screen. Browser <strong>Print</strong>, <strong>Download PDF</strong>, and <strong>Share</strong> include Original, Duplicate &amp; Triplicate copies.
        </div>
      )}

      {/* On-screen & Browser Print A4 Sheets (all selected copies printed) */}
      {selectedCopies.map((copyLabel, copyIdx) => (
        <article
          key={copyLabel}
          className={`a4-sheet relative mx-auto max-w-[210mm] overflow-hidden rounded-xl border border-slate-300 bg-white p-4 text-[#101020] shadow-md sm:p-6 ${
            copyIdx > 0 ? 'hidden print:block' : ''
          } ${copyIdx < selectedCopies.length - 1 ? 'print-page-break' : ''}`}
        >
        {invoice.status === 'cancelled' && (
          <div className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center print:fixed sm:absolute">
            <div className="-rotate-30 select-none rounded-xl border-8 border-red-600/35 px-8 py-3 text-5xl font-black tracking-[0.25em] text-red-600/35 sm:text-7xl">
              CANCELLED
            </div>
          </div>
        )}

        <div className={`border-2 ${accentBorder} text-[11px] leading-snug`}>
          <div className={`flex items-center justify-between px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-wider ${accentBgSoft} border-b ${accentBorder}`}>
            <span className={accentText}>Tax Invoice</span>
            <span>{copyLabel}</span>
          </div>

          {/* Company Header */}
          <div className={`flex flex-col justify-between gap-3 border-b-2 ${accentBorder} p-3 sm:flex-row sm:items-center`}>
            <div className="flex items-center gap-3">
              <BrandLogo mode={invoice.company_logo_mode_snapshot} companyName={invoice.company_name_snapshot} size="print" />
              <div>
                <h1 className="text-base font-black sm:text-xl">{invoice.company_name_snapshot}</h1>
                <p className="text-[11px] text-slate-700">{invoice.company_address_snapshot}</p>
                <p className="font-mono text-[11px] font-bold">GSTIN: {invoice.company_gstin_snapshot}</p>
                {(invoice.company_phone_snapshot || invoice.company_email_snapshot) && (
                  <p className="text-[10.5px] text-slate-600">
                    {[invoice.company_phone_snapshot && `Ph: ${invoice.company_phone_snapshot}`, invoice.company_email_snapshot].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
            </div>
            <div className="text-left sm:text-right">
              <div className="font-mono text-base font-black">{invoice.invoice_number}</div>
              <div className="text-[11px] font-semibold">Date: {formatIndianDate(invoice.invoice_date)}</div>
              <div className="text-[10px] font-bold uppercase text-slate-600">
                {invoice.invoice_type} Sale · {isIntra ? 'Intra-State' : 'Inter-State'}
              </div>
              <div className="text-[10px] text-slate-600">
                Place of Supply: {invoice.place_of_supply_state} ({invoice.place_of_supply_code})
              </div>
            </div>
          </div>

          {/* Billed To & Shipped To */}
          <div className="grid grid-cols-1 border-b border-slate-300 sm:grid-cols-2">
            <div className="border-b border-slate-300 p-3 sm:border-r sm:border-b-0">
              <div className={`text-[10px] font-extrabold uppercase ${accentText}`}>Billed To ({invoice.invoice_type})</div>
              <div className="mt-0.5 text-sm font-extrabold">
                {invoice.customer_shop_name ? `${invoice.customer_shop_name} (${invoice.customer_name})` : invoice.customer_name}
              </div>
              {invoice.customer_address && <p className="whitespace-pre-line text-[11px] text-slate-700">{invoice.customer_address}</p>}
              <div className="mt-1 flex flex-wrap gap-x-3 text-[11px]">
                {invoice.customer_phone && <span><strong>Ph:</strong> {invoice.customer_phone}</span>}
                {invoice.customer_gstin && <span><strong>GSTIN:</strong> <span className="font-mono font-semibold">{invoice.customer_gstin}</span></span>}
              </div>
            </div>
            <div className="p-3">
              <div className={`text-[10px] font-extrabold uppercase ${accentText}`}>Shipped To</div>
              <div className="mt-0.5 text-sm font-extrabold">
                {invoice.shipped_to_name || invoice.customer_shop_name || invoice.customer_name}
              </div>
              <p className="whitespace-pre-line text-[11px] text-slate-700">
                {invoice.shipped_to_address || invoice.customer_address || '—'}
              </p>
              <div className="mt-1 text-[11px]">
                State: {invoice.place_of_supply_state} ({invoice.place_of_supply_code})
              </div>
            </div>
          </div>

          {/* Items Table */}
          <div className="overflow-x-auto border-b border-slate-300">
            <table className="w-full min-w-[650px] border-collapse text-left text-[10px]">
              <thead className={`${accentBgSoft} border-b border-slate-300 uppercase`}>
                <tr>
                  <th className="w-7 border-r border-slate-300 px-1.5 py-2 text-center">#</th>
                  <th className="border-r border-slate-300 px-2 py-2">Vehicle / Particulars</th>
                  <th className="w-12 border-r border-slate-300 px-1 py-2 text-center">HSN</th>
                  <th className="w-9 border-r border-slate-300 px-1 py-2 text-center">Qty</th>
                  <th className="w-20 border-r border-slate-300 px-1.5 py-2 text-right">Price (incl.)</th>
                  <th className="w-16 border-r border-slate-300 px-1.5 py-2 text-right">Disc.</th>
                  <th className="w-20 border-r border-slate-300 px-1.5 py-2 text-right">Taxable</th>
                  <th className="w-10 border-r border-slate-300 px-1 py-2 text-center">GST</th>
                  {isIntra ? (
                    <>
                      <th className="w-18 border-r border-slate-300 px-1.5 py-2 text-right">CGST</th>
                      <th className="w-18 border-r border-slate-300 px-1.5 py-2 text-right">SGST</th>
                    </>
                  ) : (
                    <th className="w-20 border-r border-slate-300 px-1.5 py-2 text-right">IGST</th>
                  )}
                  <th className="w-20 px-1.5 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((it, idx) => (
                  <tr key={it.id} className="align-top">
                    <td className="border-r border-slate-200 px-1.5 py-2 text-center font-semibold">{idx + 1}</td>
                    <td className="border-r border-slate-200 px-2 py-2">
                      <div className="font-bold">
                        {it.model_name_snapshot}
                        {it.old_name_snapshot && <span className="font-normal text-slate-600"> ({it.old_name_snapshot})</span>}
                      </div>
                      <div className="text-[9.5px] text-slate-600">
                        {[
                          it.part_code_snapshot && `Code: ${it.part_code_snapshot}`,
                          it.serial_no_snapshot && `S/N: ${it.serial_no_snapshot}`,
                          it.battery_name_snapshot,
                          it.range_label_snapshot,
                          it.mileage_snapshot && `Mileage: ${it.mileage_snapshot}`,
                          it.colour_name_snapshot,
                        ].filter(Boolean).join(' · ')}
                      </div>
                      {it.units &&
                        it.units.some(
                          (u) =>
                            u.chassis_no?.trim() ||
                            u.motor_no?.trim() ||
                            u.battery_no?.trim() ||
                            u.charger_no?.trim(),
                        ) && (
                          <div className="mt-1 space-y-0.5 rounded border border-slate-200 bg-slate-50 px-1.5 py-1 font-mono text-[9px]">
                            {it.units
                              .filter(
                                (u) =>
                                  u.chassis_no?.trim() ||
                                  u.motor_no?.trim() ||
                                  u.battery_no?.trim() ||
                                  u.charger_no?.trim(),
                              )
                              .map((u, uIdx) => (
                                <div key={u.id ?? uIdx}>
                                  <strong>U{uIdx + 1}:</strong>{' '}
                                  {[
                                    u.chassis_no?.trim() && `CH:${u.chassis_no.trim()}`,
                                    u.motor_no?.trim() && `MT:${u.motor_no.trim()}`,
                                    u.battery_no?.trim() && `BT:${u.battery_no.trim()}`,
                                    u.charger_no?.trim() && `CG:${u.charger_no.trim()}`,
                                  ]
                                    .filter(Boolean)
                                    .join(' | ')}
                                </div>
                              ))}
                          </div>
                        )}
                    </td>
                    <td className="border-r border-slate-200 px-1 py-2 text-center font-mono">{it.hsn_sac_snapshot}</td>
                    <td className="border-r border-slate-200 px-1 py-2 text-center font-bold tabular-nums">{it.qty}</td>
                    <td className="border-r border-slate-200 px-1.5 py-2 text-right tabular-nums">{formatINR(it.unit_price_incl_paise)}</td>
                    <td className="border-r border-slate-200 px-1.5 py-2 text-right tabular-nums">
                      {it.discount_paise + (it.bill_discount_share_paise ?? 0) > 0
                        ? formatINR(it.discount_paise + (it.bill_discount_share_paise ?? 0))
                        : '—'}
                    </td>
                    <td className="border-r border-slate-200 px-1.5 py-2 text-right tabular-nums">{formatINR(it.taxable_paise)}</td>
                    <td className="border-r border-slate-200 px-1 py-2 text-center font-bold">{formatGstBps(it.gst_rate_bps)}</td>
                    {isIntra ? (
                      <>
                        <td className="border-r border-slate-200 px-1.5 py-2 text-right tabular-nums">{formatINR(it.cgst_paise)}</td>
                        <td className="border-r border-slate-200 px-1.5 py-2 text-right tabular-nums">{formatINR(it.sgst_paise)}</td>
                      </>
                    ) : (
                      <td className="border-r border-slate-200 px-1.5 py-2 text-right tabular-nums">{formatINR(it.igst_paise)}</td>
                    )}
                    <td className="px-1.5 py-2 text-right font-bold tabular-nums">{formatINR(it.line_total_incl_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals & Payments */}
          <div className="invoice-keep-together grid grid-cols-1 border-b border-slate-300 sm:grid-cols-12">
            <div className="border-b border-slate-300 p-3 sm:col-span-7 sm:border-r sm:border-b-0">
              <div className="text-[10px] font-bold uppercase text-slate-500">Amount in Words</div>
              <div className="text-xs font-extrabold">{amountInWordsINR(invoice.grand_total_paise)}</div>

              {payments.length > 0 && (
                <div className="mt-3">
                  <div className={`text-[10px] font-extrabold uppercase ${accentText}`}>Payments Recorded</div>
                  <div className="mt-1 space-y-1 text-[10.5px]">
                    {payments.map((p) => (
                      <div key={p.id} className="rounded border border-slate-200 bg-slate-50 px-2 py-1">
                        <strong>{formatIndianDate(p.payment_date)} · {PAYMENT_MODE_LABELS[p.mode]}:</strong>{' '}
                        <span className="font-bold tabular-nums">{formatINR(p.amount_paise)}</span>
                        {p.mode === 'bajaj_finance' && (
                          <span className="ml-1 text-slate-600">
                            (DP {formatINR(p.down_payment_paise, { showDecimals: false })}, Fin {formatINR(p.financed_amount_paise, { showDecimals: false })}
                            {p.loan_reference ? `, Loan ${p.loan_reference}` : ''})
                          </span>
                        )}
                        {p.reference && <span className="ml-1 font-mono text-slate-600">Ref: {p.reference}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {invoice.status === 'cancelled' && invoice.cancel_reason && (
                <div className="mt-3 rounded border border-red-300 bg-red-50 p-2 text-[10.5px] text-red-900">
                  <strong>Cancelled Reason:</strong> {invoice.cancel_reason}
                  {invoice.cancelled_at && ` (${formatIndianDate(invoice.cancelled_at)})`}
                </div>
              )}
            </div>

            <div className="p-3 sm:col-span-5">
              <dl className="space-y-1 text-[11px]">
                <div className="flex justify-between"><dt className="text-slate-600">Gross Total</dt><dd className="tabular-nums">{formatINR(invoice.items_gross_paise)}</dd></div>
                {invoice.items_discount_paise > 0 && (
                  <div className="flex justify-between"><dt className="text-slate-600">Item Discount</dt><dd className="tabular-nums">−{formatINR(invoice.items_discount_paise)}</dd></div>
                )}
                {(invoice.bill_discount_paise ?? 0) > 0 && (
                  <div className="flex justify-between"><dt className="text-slate-600">Bill Discount</dt><dd className="tabular-nums">−{formatINR(invoice.bill_discount_paise)}</dd></div>
                )}
                <div className="flex justify-between border-t border-slate-200 pt-1"><dt className="text-slate-600">Taxable Value</dt><dd className="font-semibold tabular-nums">{formatINR(invoice.taxable_total_paise)}</dd></div>
                {isIntra ? (
                  <>
                    <div className="flex justify-between"><dt className="text-slate-600">CGST</dt><dd className="tabular-nums">{formatINR(invoice.cgst_total_paise)}</dd></div>
                    <div className="flex justify-between"><dt className="text-slate-600">SGST</dt><dd className="tabular-nums">{formatINR(invoice.sgst_total_paise)}</dd></div>
                  </>
                ) : (
                  <div className="flex justify-between"><dt className="text-slate-600">IGST</dt><dd className="tabular-nums">{formatINR(invoice.igst_total_paise)}</dd></div>
                )}
                <div className="flex justify-between">
                  <dt className="text-slate-600">Round Off</dt>
                  <dd className="tabular-nums">
                    {(invoice.round_off_paise ?? 0) >= 0 ? '+' : ''}
                    {formatINR(invoice.round_off_paise ?? 0)}
                  </dd>
                </div>
                <div className={`flex justify-between border-t-2 ${accentBorder} pt-1 text-sm font-black`}>
                  <dt>Grand Total</dt><dd className="tabular-nums">{formatINR(invoice.grand_total_paise, { showDecimals: false })}</dd>
                </div>
                <div className="flex justify-between text-[#007050]">
                  <dt>Amount Paid</dt><dd className="font-bold tabular-nums">{formatINR(invoice.amount_paid_paise)}</dd>
                </div>
                <div className="flex justify-between font-extrabold">
                  <dt>Balance Due</dt><dd className="tabular-nums">{formatINR(invoice.balance_due_paise)}</dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Warranties, Terms, Bank */}
          <div className="invoice-keep-together grid grid-cols-1 border-b border-slate-300 sm:grid-cols-12">
            <div className="border-b border-slate-300 p-3 sm:col-span-8 sm:border-r sm:border-b-0">
              {uniqueWarranties.length > 0 && (
                <>
                  <div className={`text-[10px] font-extrabold uppercase ${accentText}`}>Warranty (Per Item)</div>
                  <ul className="mt-0.5 space-y-0.5 text-[10px]">
                    {uniqueWarranties.map((w) => (
                      <li key={`${w.model}-${w.text}`}>
                        • <strong>{w.model}:</strong> {w.text}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className={`${uniqueWarranties.length > 0 ? 'mt-2.5' : ''} text-[10px] font-extrabold uppercase ${accentText}`}>Terms &amp; Conditions</div>
              <p className="mt-0.5 whitespace-pre-line text-[10px] text-slate-700">{invoice.terms_text}</p>
            </div>

            <div className="p-3 sm:col-span-4">
              {hasBank && (
                <div className="rounded border border-slate-200 bg-slate-50 p-2 text-[10px]">
                  <div className="font-extrabold uppercase">Bank / UPI</div>
                  {invoice.company_bank_name_snapshot && <div>Bank: {invoice.company_bank_name_snapshot}</div>}
                  {invoice.company_bank_account_snapshot && <div className="font-mono">A/C: {invoice.company_bank_account_snapshot}</div>}
                  {invoice.company_bank_ifsc_snapshot && <div className="font-mono">IFSC: {invoice.company_bank_ifsc_snapshot}</div>}
                  {invoice.company_bank_branch_snapshot && <div>Branch: {invoice.company_bank_branch_snapshot}</div>}
                  {invoice.company_upi_snapshot && <div className="font-bold">UPI: {invoice.company_upi_snapshot}</div>}
                  {invoice.company_upi_qr_snapshot && (
                    <div className="mt-2 flex flex-col items-center rounded border border-slate-200 bg-white p-1.5">
                      <img
                        src={invoice.company_upi_qr_snapshot}
                        alt={`${invoice.company_name_snapshot} UPI QR`}
                        className="h-24 w-24 object-contain"
                      />
                      <span className="mt-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-600">
                        Scan to Pay via UPI
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Signatures */}
          <div className="invoice-keep-together grid grid-cols-2 gap-4 px-3 pt-10 pb-3 text-[10.5px]">
            <div><div className="w-40 border-t border-slate-500 pt-1 font-semibold">Customer Signature</div></div>
            <div className="text-right">
              <div className="mb-1 text-[10px] font-bold">For {invoice.company_name_snapshot}</div>
              <div className="ml-auto w-44 border-t border-slate-500 pt-1 font-semibold">Authorised Signatory</div>
            </div>
          </div>
        </div>
        </article>
      ))}

      {payOpen && (
        <AddPaymentModal invoice={invoice} onClose={() => setPayOpen(false)} onSaved={load} />
      )}

      {cancelOpen && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={(e) => void handleCancelSubmit(e)} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-red-800">Cancel Bill {invoice.invoice_number}</h2>
              <button type="button" onClick={() => setCancelOpen(false)} className="p-1 text-slate-500"><X className="h-5 w-5" /></button>
            </div>
            <p className="text-xs text-slate-600">
              Cancelled bills are never deleted, their invoice number cannot be reused, and they print with a <strong>CANCELLED</strong> watermark. Any chassis numbers on this bill will be freed for re-issuing.
            </p>
            <textarea
              required
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Required cancellation reason…"
              className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setCancelOpen(false)} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold">Keep Bill</button>
              <button type="submit" disabled={cancelling} className="rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white">
                {cancelling ? 'Cancelling…' : 'Confirm Cancel'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
