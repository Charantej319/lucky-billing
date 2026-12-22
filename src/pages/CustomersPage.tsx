import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, Users } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { formatIndianDate, formatINR } from '../lib/money';
import type { Customer, Invoice } from '../types/database';

export function CustomersPage() {
  const { activeCompany } = useAuth();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!activeCompany) return;
    setLoading(true);
    const [cRes, iRes] = await Promise.all([
      supabase.from('customers').select('*').eq('company_id', activeCompany.id).order('updated_at', { ascending: false }),
      supabase.from('invoices').select('*').eq('company_id', activeCompany.id).order('invoice_date', { ascending: false }),
    ]);
    setCustomers((cRes.data as Customer[]) ?? []);
    setInvoices((iRes.data as Invoice[]) ?? []);
    setLoading(false);
  }, [activeCompany]);

  useEffect(() => {
    void load();
  }, [load]);

  const enriched = useMemo(() => {
    const q = query.trim().toLowerCase();
    return customers
      .filter((c) => {
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          c.shop_name.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          c.gstin.toLowerCase().includes(q)
        );
      })
      .map((c) => {
        const custBills = invoices.filter(
          (i) => i.customer_id === c.id || (c.phone && i.customer_phone === c.phone),
        );
        const activeBills = custBills.filter((i) => i.status === 'active');
        const totalSales = activeBills.reduce((s, i) => s + i.grand_total_paise, 0);
        const pending = activeBills.reduce((s, i) => s + i.balance_due_paise, 0);
        return { customer: c, bills: custBills, activeCount: activeBills.length, totalSales, pending };
      });
  }, [customers, invoices, query]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-extrabold text-[#101020] sm:text-2xl">
          <Users className="h-6 w-6 text-[#00A070]" />
          Customers — {activeCompany?.name}
        </h1>
        <p className="text-xs text-slate-600">Purchase history and pending balances per customer.</p>
      </div>

      <div className="relative rounded-2xl border border-slate-200 bg-white p-3">
        <Search className="pointer-events-none absolute top-1/2 left-6 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by phone, name, shop, or GSTIN…"
          className="w-full rounded-xl border border-slate-300 py-2 pr-3 pl-9 text-sm"
        />
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading customers…</div>
      ) : enriched.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-600">
          No customers yet. Customers are saved automatically when you create a bill.
        </div>
      ) : (
        <div className="space-y-2.5">
          {enriched.map(({ customer: c, bills, activeCount, totalSales, pending }) => (
            <div key={c.id} className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-extrabold text-[#101020]">
                      {c.shop_name ? `${c.shop_name} (${c.name})` : c.name}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${c.customer_type === 'dealer' ? 'bg-[#E6F4FC] text-[#006AA8]' : 'bg-[#E6F6F0] text-[#007050]'}`}>
                      {c.customer_type}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600">
                    {c.phone || 'No phone'} · {c.state_name} {c.gstin ? `· ${c.gstin}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <div>
                    <div className="text-slate-500">Active Bills</div>
                    <div className="font-extrabold">{activeCount}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Total Purchases</div>
                    <div className="font-extrabold text-[#007050] tabular-nums">{formatINR(totalSales, { showDecimals: false })}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Pending</div>
                    <div className={`font-extrabold tabular-nums ${pending > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
                      {pending > 0 ? formatINR(pending, { showDecimals: false }) : '—'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setExpandedId(expandedId === c.id ? null : c.id)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 font-bold hover:bg-slate-50"
                  >
                    {expandedId === c.id ? 'Hide Bills' : 'History'}
                  </button>
                </div>
              </div>

              {expandedId === c.id && (
                <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
                  {bills.map((b) => (
                    <Link
                      key={b.id}
                      to={`/bills/${b.id}`}
                      className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs hover:bg-[#E6F6F0]"
                    >
                      <div>
                        <span className="font-mono font-bold">{b.invoice_number}</span>
                        <span className="ml-2 text-slate-600">{formatIndianDate(b.invoice_date)}</span>
                        {b.status === 'cancelled' && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">CANCELLED</span>}
                      </div>
                      <div className="flex items-center gap-3 tabular-nums">
                        <span className="font-bold">{formatINR(b.grand_total_paise, { showDecimals: false })}</span>
                        {b.status === 'active' && b.balance_due_paise > 0 && (
                          <span className="font-bold text-amber-700">Due {formatINR(b.balance_due_paise, { showDecimals: false })}</span>
                        )}
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
