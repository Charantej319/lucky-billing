import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Ban,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Eye,
  IndianRupee,
  PlusCircle,
  Search,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { formatIndianDate, formatINR } from '../lib/money';
import type { Invoice, InvoiceStatus, InvoiceType } from '../types/database';
import { AddPaymentModal } from '../components/AddPaymentModal';

const PAGE_SIZE = 50;

interface SearchInvoicesResult {
  total_count: number;
  active_count: number;
  cancelled_count: number;
  active_sales_paise: number;
  pending_balance_paise: number;
  limit: number;
  offset: number;
  rows: Invoice[];
}

export function BillsListPage() {
  const { activeCompany } = useAuth();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [summary, setSummary] = useState({
    activeCount: 0,
    activeTotal: 0,
    pending: 0,
    cancelled: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | InvoiceStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | InvoiceType>('all');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [offset, setOffset] = useState(0);

  const [payingInvoice, setPayingInvoice] = useState<Invoice | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    setOffset(0);
  }, [activeCompany?.id, debouncedQuery, statusFilter, typeFilter, pendingOnly, fromDate, toDate]);

  const load = useCallback(async () => {
    if (!activeCompany) return;
    setLoading(true);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc('search_invoices', {
      p_company_id: activeCompany.id,
      p_query: debouncedQuery,
      p_status: statusFilter,
      p_invoice_type: typeFilter,
      p_pending_only: pendingOnly,
      p_from_date: fromDate || null,
      p_to_date: toDate || null,
      p_limit: PAGE_SIZE,
      p_offset: offset,
    });
    if (rpcError) {
      setError(rpcError.message);
      setInvoices([]);
      setTotalCount(0);
    } else if (data) {
      const res = data as SearchInvoicesResult;
      setInvoices(res.rows ?? []);
      setTotalCount(Number(res.total_count ?? 0));
      setSummary({
        activeCount: Number(res.active_count ?? 0),
        activeTotal: Number(res.active_sales_paise ?? 0),
        pending: Number(res.pending_balance_paise ?? 0),
        cancelled: Number(res.cancelled_count ?? 0),
      });
    }
    setLoading(false);
  }, [activeCompany, debouncedQuery, statusFilter, typeFilter, pendingOnly, fromDate, toDate, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  const rangeStart = totalCount === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + invoices.length, totalCount);
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < totalCount;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-extrabold text-[#101020] sm:text-2xl">
            {activeCompany?.name ?? 'Bills'}
          </h1>
          <p className="text-xs text-slate-600">
            GSTIN <span className="font-mono font-semibold">{activeCompany?.gstin}</span> · Prefix{' '}
            <span className="font-mono font-bold">{activeCompany?.invoice_prefix}</span>
          </p>
        </div>

        <Link
          to="/bills/new"
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#00A070] px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#007050]"
        >
          <PlusCircle className="h-4 w-4" />
          New Bill
        </Link>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-[10px] font-bold uppercase text-slate-500">Active Bills</div>
          <div className="mt-0.5 text-xl font-extrabold tabular-nums">{summary.activeCount}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-[10px] font-bold uppercase text-[#007050]">Active Sales</div>
          <div className="mt-0.5 text-xl font-extrabold text-[#007050] tabular-nums">
            {formatINR(summary.activeTotal, { showDecimals: false })}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-[10px] font-bold uppercase text-amber-700">Pending Balance</div>
          <div className="mt-0.5 text-xl font-extrabold text-amber-700 tabular-nums">
            {formatINR(summary.pending, { showDecimals: false })}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-[10px] font-bold uppercase text-red-700">Cancelled</div>
          <div className="mt-0.5 text-xl font-extrabold text-red-700 tabular-nums">{summary.cancelled}</div>
        </div>
      </div>

      {/* Search & filters */}
      <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search bill no., name, phone, or chassis no.…"
            className="w-full rounded-xl border border-slate-300 py-2 pr-3 pl-9 text-sm"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as 'all' | InvoiceStatus)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold">
            <option value="all">All Status</option>
            <option value="active">Active</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as 'all' | InvoiceType)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold">
            <option value="all">Retail &amp; Dealer</option>
            <option value="retail">Retail</option>
            <option value="dealer">Dealer</option>
          </select>
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold">
            <input type="checkbox" checked={pendingOnly} onChange={(e) => setPendingOnly(e.target.checked)} className="accent-[#00A070]" />
            Pending only
          </label>
          <input type="date" aria-label="From date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          <span className="text-xs text-slate-400">to</span>
          <input type="date" aria-label="To date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs" />
        </div>
      </div>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading bills…</div>
      ) : invoices.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-600">
          No bills match your search/filters.
        </div>
      ) : (
        <>
          {/* Mobile cards */}
          <div className="space-y-2.5 md:hidden">
            {invoices.map((inv) => (
              <div key={inv.id} className={`rounded-2xl border bg-white p-3.5 ${inv.status === 'cancelled' ? 'border-red-200 bg-red-50/30' : 'border-slate-200'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-black">{inv.invoice_number}</span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${inv.invoice_type === 'dealer' ? 'bg-[#E6F4FC] text-[#006AA8]' : 'bg-[#E6F6F0] text-[#007050]'}`}>
                        {inv.invoice_type}
                      </span>
                      {inv.status === 'cancelled' && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-800">
                          <Ban className="h-3 w-3" /> CANCELLED
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-sm font-bold">{inv.customer_shop_name || inv.customer_name}</div>
                    <div className="text-xs text-slate-500">{formatIndianDate(inv.invoice_date)}{inv.customer_phone ? ` · ${inv.customer_phone}` : ''}</div>
                  </div>
                  <div className="text-right">
                    <div className={`text-base font-extrabold tabular-nums ${inv.status === 'cancelled' ? 'text-slate-400 line-through' : ''}`}>
                      {formatINR(inv.grand_total_paise, { showDecimals: false })}
                    </div>
                    {inv.status === 'active' && inv.balance_due_paise > 0 && (
                      <div className="text-[11px] font-bold text-amber-700 tabular-nums">
                        Due {formatINR(inv.balance_due_paise, { showDecimals: false })}
                      </div>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-2">
                  <Link to={`/bills/${inv.id}`} className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-300 py-1.5 text-xs font-bold">
                    <Eye className="h-3.5 w-3.5" /> View
                  </Link>
                  {inv.status === 'active' && (
                    <Link to={`/bills/${inv.id}/edit`} className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#E6F6F0] py-1.5 text-xs font-bold text-[#007050]">
                      <Edit3 className="h-3.5 w-3.5" /> Edit
                    </Link>
                  )}
                  {inv.status === 'active' && inv.balance_due_paise > 0 && (
                    <button type="button" onClick={() => setPayingInvoice(inv)} className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#FEF7E0] py-1.5 text-xs font-bold text-[#101020]">
                      <IndianRupee className="h-3.5 w-3.5" /> Pay
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop table */}
          <div className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">Bill No.</th>
                  <th className="px-3 py-3">Date</th>
                  <th className="px-3 py-3">Customer</th>
                  <th className="px-3 py-3">Type</th>
                  <th className="px-3 py-3 text-right">Total</th>
                  <th className="px-3 py-3 text-right">Paid</th>
                  <th className="px-3 py-3 text-right">Due</th>
                  <th className="px-3 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => (
                  <tr key={inv.id} className={inv.status === 'cancelled' ? 'bg-red-50/40' : 'hover:bg-slate-50'}>
                    <td className="px-4 py-3 font-mono font-extrabold">{inv.invoice_number}</td>
                    <td className="px-3 py-3 text-xs whitespace-nowrap">{formatIndianDate(inv.invoice_date)}</td>
                    <td className="px-3 py-3">
                      <div className="font-bold">{inv.customer_shop_name || inv.customer_name}</div>
                      {inv.customer_phone && <div className="text-xs text-slate-500">{inv.customer_phone}</div>}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${inv.invoice_type === 'dealer' ? 'bg-[#E6F4FC] text-[#006AA8]' : 'bg-[#E6F6F0] text-[#007050]'}`}>
                        {inv.invoice_type}
                      </span>
                    </td>
                    <td className={`px-3 py-3 text-right font-bold tabular-nums ${inv.status === 'cancelled' ? 'text-slate-400 line-through' : ''}`}>
                      {formatINR(inv.grand_total_paise, { showDecimals: false })}
                    </td>
                    <td className="px-3 py-3 text-right text-xs font-semibold text-[#007050] tabular-nums">
                      {formatINR(inv.amount_paid_paise, { showDecimals: false })}
                    </td>
                    <td className="px-3 py-3 text-right text-xs font-bold tabular-nums">
                      {inv.status === 'active' && inv.balance_due_paise > 0 ? (
                        <span className="text-amber-700">{formatINR(inv.balance_due_paise, { showDecimals: false })}</span>
                      ) : '—'}
                    </td>
                    <td className="px-3 py-3 text-center">
                      {inv.status === 'cancelled' ? (
                        <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-800">Cancelled</span>
                      ) : (
                        <span className="rounded-full bg-[#E6F6F0] px-2 py-0.5 text-[10px] font-bold text-[#007050]">Active</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <Link to={`/bills/${inv.id}`} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100">View</Link>
                        {inv.status === 'active' && (
                          <Link to={`/bills/${inv.id}/edit`} className="rounded-lg border border-[#00A070]/40 bg-[#E6F6F0] px-2.5 py-1 text-xs font-semibold text-[#007050]">Edit</Link>
                        )}
                        {inv.status === 'active' && inv.balance_due_paise > 0 && (
                          <button type="button" onClick={() => setPayingInvoice(inv)} className="rounded-lg bg-[#FEF7E0] px-2.5 py-1 text-xs font-bold text-[#101020]">Pay</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs">
            <span className="text-slate-600">
              Showing <strong className="tabular-nums">{rangeStart.toLocaleString('en-IN')}–{rangeEnd.toLocaleString('en-IN')}</strong> of{' '}
              <strong className="tabular-nums">{totalCount.toLocaleString('en-IN')}</strong> bills
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!canPrev}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-[#101020] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> Previous
              </button>
              <button
                type="button"
                disabled={!canNext}
                onClick={() => setOffset((o) => o + PAGE_SIZE)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-[#101020] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </>
      )}

      {payingInvoice && (
        <AddPaymentModal invoice={payingInvoice} onClose={() => setPayingInvoice(null)} onSaved={load} />
      )}
    </div>
  );
}
