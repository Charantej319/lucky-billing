import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, IndianRupee } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { formatIndianDate, formatINR } from '../lib/money';
import type { Invoice, InvoiceItem } from '../types/database';
import { AddPaymentModal } from '../components/AddPaymentModal';

export function DashboardPage() {
  const { companies } = useAuth();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [items, setItems] = useState<InvoiceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [payingInvoice, setPayingInvoice] = useState<Invoice | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [invRes, itemRes] = await Promise.all([
      supabase.from('invoices').select('*').order('invoice_date', { ascending: false }).limit(1000),
      supabase.from('invoice_items').select('*').limit(3000),
    ]);
    setInvoices((invRes.data as Invoice[]) ?? []);
    setItems((itemRes.data as InvoiceItem[]) ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // STRICTLY exclude cancelled bills from all sales metrics
  const activeInvoices = useMemo(() => invoices.filter((i) => i.status === 'active'), [invoices]);
  const activeIds = useMemo(() => new Set(activeInvoices.map((i) => i.id)), [activeInvoices]);
  const activeItems = useMemo(() => items.filter((it) => activeIds.has(it.invoice_id)), [items, activeIds]);

  const kpis = useMemo(() => {
    const totalSales = activeInvoices.reduce((s, i) => s + i.grand_total_paise, 0);
    const collected = activeInvoices.reduce((s, i) => s + i.amount_paid_paise, 0);
    const pending = activeInvoices.reduce((s, i) => s + i.balance_due_paise, 0);
    const units = activeItems.reduce((s, it) => s + it.qty, 0);
    return { totalSales, collected, pending, units, bills: activeInvoices.length };
  }, [activeInvoices, activeItems]);

  const byDay = useMemo(() => {
    const map = new Map<string, { sales: number; count: number }>();
    for (const inv of activeInvoices) {
      const cur = map.get(inv.invoice_date) ?? { sales: 0, count: 0 };
      cur.sales += inv.grand_total_paise;
      cur.count += 1;
      map.set(inv.invoice_date, cur);
    }
    return Array.from(map.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 14);
  }, [activeInvoices]);

  const byCompany = useMemo(() => {
    const map = new Map<string, { name: string; sales: number; count: number; pending: number }>();
    for (const c of companies) {
      map.set(c.id, { name: c.name, sales: 0, count: 0, pending: 0 });
    }
    for (const inv of activeInvoices) {
      const cur = map.get(inv.company_id) ?? { name: inv.company_name_snapshot, sales: 0, count: 0, pending: 0 };
      cur.sales += inv.grand_total_paise;
      cur.count += 1;
      cur.pending += inv.balance_due_paise;
      map.set(inv.company_id, cur);
    }
    return Array.from(map.values());
  }, [companies, activeInvoices]);

  const byModel = useMemo(() => {
    const map = new Map<string, { qty: number; sales: number }>();
    for (const it of activeItems) {
      const cur = map.get(it.model_name_snapshot) ?? { qty: 0, sales: 0 };
      cur.qty += it.qty;
      cur.sales += it.line_total_incl_paise;
      map.set(it.model_name_snapshot, cur);
    }
    return Array.from(map.entries()).sort((a, b) => b[1].sales - a[1].sales);
  }, [activeItems]);

  const pendingBills = useMemo(
    () => activeInvoices.filter((i) => i.balance_due_paise > 0).sort((a, b) => b.balance_due_paise - a.balance_due_paise),
    [activeInvoices],
  );

  const maxDaySales = Math.max(1, ...byDay.map(([, v]) => v.sales));
  const maxModelSales = Math.max(1, ...byModel.map(([, v]) => v.sales));

  if (loading) {
    return <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading dashboard…</div>;
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-extrabold text-[#101020] sm:text-2xl">
          <BarChart3 className="h-6 w-6 text-[#00A070]" />
          Sales Dashboard
        </h1>
        <p className="text-xs text-slate-600">All figures <strong>exclude cancelled bills</strong>.</p>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-slate-500">Active Sales ({kpis.bills} bills)</div>
          <div className="mt-1 text-xl font-black text-[#007050] tabular-nums">{formatINR(kpis.totalSales, { showDecimals: false })}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-slate-500">Collected</div>
          <div className="mt-1 text-xl font-black text-[#006AA8] tabular-nums">{formatINR(kpis.collected, { showDecimals: false })}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-amber-700">Pending Balances</div>
          <div className="mt-1 text-xl font-black text-amber-700 tabular-nums">{formatINR(kpis.pending, { showDecimals: false })}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[10px] font-bold uppercase text-slate-500">Vehicles Sold</div>
          <div className="mt-1 text-xl font-black text-[#101020] tabular-nums">{kpis.units}</div>
        </div>
      </div>

      {/* Sales by Company */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-[#101020]">Sales by Company</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {byCompany.map((c) => (
            <div key={c.name} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="font-extrabold text-[#101020]">{c.name}</div>
              <div className="mt-1 flex flex-wrap gap-x-4 text-xs">
                <span>Bills: <strong>{c.count}</strong></span>
                <span className="text-[#007050]">Sales: <strong className="tabular-nums">{formatINR(c.sales, { showDecimals: false })}</strong></span>
                <span className="text-amber-700">Pending: <strong className="tabular-nums">{formatINR(c.pending, { showDecimals: false })}</strong></span>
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
              {byDay.map(([date, info]) => (
                <div key={date} className="text-xs">
                  <div className="flex justify-between">
                    <span className="font-semibold">{formatIndianDate(date)} ({info.count})</span>
                    <span className="font-bold tabular-nums">{formatINR(info.sales, { showDecimals: false })}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-[#00A070]" style={{ width: `${(info.sales / maxDaySales) * 100}%` }} />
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
              {byModel.map(([model, info]) => (
                <div key={model} className="text-xs">
                  <div className="flex justify-between">
                    <span className="font-semibold">{model} ({info.qty} units)</span>
                    <span className="font-bold tabular-nums">{formatINR(info.sales, { showDecimals: false })}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-[#1090D0]" style={{ width: `${(info.sales / maxModelSales) * 100}%` }} />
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
          Pending Balances ({pendingBills.length})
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
          </div>
        )}
      </section>

      {payingInvoice && (
        <AddPaymentModal invoice={payingInvoice} onClose={() => setPayingInvoice(null)} onSaved={load} />
      )}
    </div>
  );
}
