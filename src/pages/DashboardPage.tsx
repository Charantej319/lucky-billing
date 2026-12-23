import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, ChevronLeft, ChevronRight, IndianRupee } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatIndianDate, formatINR } from '../lib/money';
import type { Invoice } from '../types/database';
import { AddPaymentModal } from '../components/AddPaymentModal';

const PENDING_PAGE_SIZE = 25;

interface DashboardSummary {
  kpis: {
    active_bills: number;
    total_sales_paise: number;
    collected_paise: number;
    pending_paise: number;
    pending_bills: number;
    vehicles_sold: number;
  };
  by_company: Array<{
    company_id: string;
    name: string;
    bills: number;
    sales_paise: number;
    pending_paise: number;
  }>;
  by_day: Array<{
    date: string;
    bills: number;
    sales_paise: number;
  }>;
  by_model: Array<{
    model: string;
    qty: number;
    sales_paise: number;
  }>;
}

interface PendingSearchResponse {
  total_count: number;
  rows: Invoice[];
}

export function DashboardPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [pendingBills, setPendingBills] = useState<Invoice[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingOffset, setPendingOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payingInvoice, setPayingInvoice] = useState<Invoice | null>(null);

  const loadSummary = useCallback(async () => {
    const { data, error: rpcError } = await supabase.rpc('get_dashboard_summary', {
      p_days_limit: 14,
    });
    if (rpcError) {
      setError(rpcError.message);
      setSummary(null);
    } else if (data) {
      setSummary(data as DashboardSummary);
    }
  }, []);

  const loadPending = useCallback(async (offset: number) => {
    const { data, error: rpcError } = await supabase.rpc('search_invoices', {
      p_company_id: null,
      p_query: '',
      p_status: 'active',
      p_invoice_type: 'all',
      p_pending_only: true,
      p_from_date: null,
      p_to_date: null,
      p_limit: PENDING_PAGE_SIZE,
      p_offset: offset,
    });
    if (rpcError) {
      setError(rpcError.message);
      setPendingBills([]);
      setPendingTotal(0);
    } else if (data) {
      const res = data as PendingSearchResponse;
      setPendingBills(res.rows ?? []);
      setPendingTotal(Number(res.total_count ?? 0));
    }
  }, []);

  const loadAll = useCallback(async (offset = pendingOffset) => {
    setLoading(true);
    setError(null);
    await Promise.all([loadSummary(), loadPending(offset)]);
    setLoading(false);
  }, [loadSummary, loadPending, pendingOffset]);

  useEffect(() => {
    void loadAll(pendingOffset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingOffset]);

  const kpis = summary?.kpis ?? {
    active_bills: 0,
    total_sales_paise: 0,
    collected_paise: 0,
    pending_paise: 0,
    pending_bills: 0,
    vehicles_sold: 0,
  };
  const byCompany = summary?.by_company ?? [];
  const byDay = summary?.by_day ?? [];
  const byModel = summary?.by_model ?? [];

  const maxDaySales = Math.max(1, ...byDay.map((v) => Number(v.sales_paise)));
  const maxModelSales = Math.max(1, ...byModel.map((v) => Number(v.sales_paise)));

  const rangeStart = pendingTotal === 0 ? 0 : pendingOffset + 1;
  const rangeEnd = Math.min(pendingOffset + pendingBills.length, pendingTotal);
  const canPrev = pendingOffset > 0;
  const canNext = pendingOffset + PENDING_PAGE_SIZE < pendingTotal;

  if (loading && !summary) {
    return <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading dashboard…</div>;
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-extrabold text-[#101020] sm:text-2xl">
          <BarChart3 className="h-6 w-6 text-[#00A070]" />
          Sales Dashboard
        </h1>
        <p className="text-xs text-slate-600">All figures are aggregated in the database and <strong>exclude cancelled bills</strong>.</p>
      </div>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-slate-500">Active Sales ({Number(kpis.active_bills).toLocaleString('en-IN')} bills)</div>
          <div className="mt-1 text-xl font-black text-[#007050] tabular-nums">{formatINR(Number(kpis.total_sales_paise), { showDecimals: false })}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-slate-500">Collected</div>
          <div className="mt-1 text-xl font-black text-[#006AA8] tabular-nums">{formatINR(Number(kpis.collected_paise), { showDecimals: false })}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-amber-700">Pending Balances</div>
          <div className="mt-1 text-xl font-black text-amber-700 tabular-nums">{formatINR(Number(kpis.pending_paise), { showDecimals: false })}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-slate-500">Vehicles Sold</div>
          <div className="mt-1 text-xl font-black text-[#101020] tabular-nums">{Number(kpis.vehicles_sold).toLocaleString('en-IN')}</div>
        </div>
      </div>

      {/* Sales by Company */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-[#101020]">Sales by Company</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {byCompany.map((c) => (
            <div key={c.company_id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="font-extrabold text-[#101020]">{c.name}</div>
              <div className="mt-1 flex flex-wrap gap-x-4 text-xs">
                <span>Bills: <strong className="tabular-nums">{Number(c.bills).toLocaleString('en-IN')}</strong></span>
                <span className="text-[#007050]">Sales: <strong className="tabular-nums">{formatINR(Number(c.sales_paise), { showDecimals: false })}</strong></span>
                <span className="text-amber-700">Pending: <strong className="tabular-nums">{formatINR(Number(c.pending_paise), { showDecimals: false })}</strong></span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Sales by Day */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-[#101020]">Sales by Day</h2>
          {byDay.length === 0 ? (
            <p className="text-xs text-slate-500">No active sales yet.</p>
          ) : (
            <div className="space-y-2">
              {byDay.map((info) => (
                <div key={info.date} className="text-xs">
                  <div className="flex justify-between">
                    <span className="font-semibold">{formatIndianDate(info.date)} ({Number(info.bills)})</span>
                    <span className="font-bold tabular-nums">{formatINR(Number(info.sales_paise), { showDecimals: false })}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-[#00A070]" style={{ width: `${(Number(info.sales_paise) / maxDaySales) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Sales by Model */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-[#101020]">Sales by Model</h2>
          {byModel.length === 0 ? (
            <p className="text-xs text-slate-500">No vehicles sold yet.</p>
          ) : (
            <div className="space-y-2">
              {byModel.map((info) => (
                <div key={info.model} className="text-xs">
                  <div className="flex justify-between">
                    <span className="font-semibold">{info.model} ({Number(info.qty)} units)</span>
                    <span className="font-bold tabular-nums">{formatINR(Number(info.sales_paise), { showDecimals: false })}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-[#1090D0]" style={{ width: `${(Number(info.sales_paise) / maxModelSales) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Pending Balances */}
      <section className="rounded-2xl border border-amber-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-amber-800">
          Pending Balances ({pendingTotal.toLocaleString('en-IN')})
        </h2>
        {pendingBills.length === 0 ? (
          <p className="text-xs text-slate-500">All active bills are fully paid!</p>
        ) : (
          <div className="space-y-2">
            {pendingBills.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-100 bg-amber-50/40 px-3 py-2.5 text-xs">
                <div>
                  <Link to={`/bills/${inv.id}`} className="font-mono font-black text-[#101020] hover:underline">
                    {inv.invoice_number}
                  </Link>
                  <span className="ml-2 font-bold">{inv.customer_shop_name || inv.customer_name}</span>
                  <span className="ml-2 text-slate-500">{formatIndianDate(inv.invoice_date)}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-extrabold text-amber-800 tabular-nums">
                    Due {formatINR(inv.balance_due_paise, { showDecimals: false })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPayingInvoice(inv)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#F0B010] px-2.5 py-1 font-bold text-[#101020]"
                  >
                    <IndianRupee className="h-3.5 w-3.5" /> Record Payment
                  </button>
                </div>
              </div>
            ))}

            {pendingTotal > PENDING_PAGE_SIZE && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-amber-100 pt-3 text-xs">
                <span className="text-slate-600">
                  Showing <strong className="tabular-nums">{rangeStart.toLocaleString('en-IN')}–{rangeEnd.toLocaleString('en-IN')}</strong> of{' '}
                  <strong className="tabular-nums">{pendingTotal.toLocaleString('en-IN')}</strong> pending bills
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!canPrev}
                    onClick={() => setPendingOffset((o) => Math.max(0, o - PENDING_PAGE_SIZE))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-[#101020] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> Previous
                  </button>
                  <button
                    type="button"
                    disabled={!canNext}
                    onClick={() => setPendingOffset((o) => o + PENDING_PAGE_SIZE)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-[#101020] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {payingInvoice && (
        <AddPaymentModal invoice={payingInvoice} onClose={() => setPayingInvoice(null)} onSaved={() => void loadAll(pendingOffset)} />
      )}
    </div>
  );
}
