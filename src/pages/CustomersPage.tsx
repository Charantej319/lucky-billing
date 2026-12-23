import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search, Users } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { formatIndianDate, formatINR } from '../lib/money';
import type { Customer, Invoice } from '../types/database';

const PAGE_SIZE = 50;
const HISTORY_PAGE_SIZE = 50;

interface CustomerSummaryRow {
  customer: Customer;
  active_count: number;
  total_sales_paise: number;
  pending_paise: number;
}

interface CustomersSummaryResponse {
  total_count: number;
  limit: number;
  offset: number;
  rows: CustomerSummaryRow[];
}

export function CustomersPage() {
  const { activeCompany } = useAuth();
  const [rows, setRows] = useState<CustomerSummaryRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [historyBills, setHistoryBills] = useState<Record<string, Invoice[]>>({});
  const [historyTotal, setHistoryTotal] = useState<Record<string, number>>({});
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    setOffset(0);
    setExpandedId(null);
  }, [activeCompany?.id, debouncedQuery]);

  const load = useCallback(async () => {
    if (!activeCompany) return;
    setLoading(true);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc('get_customers_summary', {
      p_company_id: activeCompany.id,
      p_query: debouncedQuery,
      p_limit: PAGE_SIZE,
      p_offset: offset,
    });
    if (rpcError) {
      setError(rpcError.message);
      setRows([]);
      setTotalCount(0);
    } else if (data) {
      const res = data as CustomersSummaryResponse;
      setRows(res.rows ?? []);
      setTotalCount(Number(res.total_count ?? 0));
    }
    setLoading(false);
  }, [activeCompany, debouncedQuery, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadCustomerHistory = useCallback(async (c: Customer, startOffset = 0) => {
    if (!activeCompany) return;
    setHistoryLoadingId(c.id);
    let q = supabase
      .from('invoices')
      .select('*', { count: 'exact' })
      .eq('company_id', activeCompany.id);

    const safePhone = c.phone.trim().replaceAll('"', '');
    if (safePhone) {
      q = q.or(`customer_id.eq.${c.id},customer_phone.eq."${safePhone}"`);
    } else {
      q = q.eq('customer_id', c.id);
    }

    const { data, count } = await q
      .order('invoice_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(startOffset, startOffset + HISTORY_PAGE_SIZE - 1);

    const fetched = (data as Invoice[]) ?? [];
    setHistoryBills((prev) => ({
      ...prev,
      [c.id]: startOffset === 0 ? fetched : [...(prev[c.id] ?? []), ...fetched],
    }));
    setHistoryTotal((prev) => ({
      ...prev,
      [c.id]: count ?? fetched.length,
    }));
    setHistoryLoadingId(null);
  }, [activeCompany]);

  const toggleHistory = (c: Customer) => {
    if (expandedId === c.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(c.id);
    if (!historyBills[c.id]) {
      void loadCustomerHistory(c, 0);
    }
  };

  const rangeStart = totalCount === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + rows.length, totalCount);
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < totalCount;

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

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading customers…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-600">
          {debouncedQuery.trim()
            ? 'No customers match your search.'
            : 'No customers yet. Customers are saved automatically when you create a bill.'}
        </div>
      ) : (
        <>
          <div className="space-y-2.5">
            {rows.map(({ customer: c, active_count, total_sales_paise, pending_paise }) => {
              const bills = historyBills[c.id] ?? [];
              const hTotal = historyTotal[c.id] ?? 0;
              const isLoadingHist = historyLoadingId === c.id;
              return (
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
                        <div className="font-extrabold tabular-nums">{Number(active_count)}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Total Purchases</div>
                        <div className="font-extrabold text-[#007050] tabular-nums">{formatINR(Number(total_sales_paise), { showDecimals: false })}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Pending</div>
                        <div className={`font-extrabold tabular-nums ${Number(pending_paise) > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
                          {Number(pending_paise) > 0 ? formatINR(Number(pending_paise), { showDecimals: false }) : '—'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleHistory(c)}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 font-bold hover:bg-slate-50"
                      >
                        {expandedId === c.id ? 'Hide Bills' : 'History'}
                      </button>
                    </div>
                  </div>

                  {expandedId === c.id && (
                    <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
                      {isLoadingHist && bills.length === 0 ? (
                        <div className="py-2 text-xs text-slate-500">Loading customer bills…</div>
                      ) : bills.length === 0 ? (
                        <div className="py-2 text-xs text-slate-500">No bills found for this customer.</div>
                      ) : (
                        <>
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
                          {bills.length < hTotal && (
                            <button
                              type="button"
                              disabled={isLoadingHist}
                              onClick={() => void loadCustomerHistory(c, bills.length)}
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white py-1.5 text-xs font-bold text-[#101020] hover:bg-slate-50 disabled:opacity-50"
                            >
                              {isLoadingHist ? 'Loading…' : `Load more bills (${bills.length} of ${hTotal})`}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs">
            <span className="text-slate-600">
              Showing <strong className="tabular-nums">{rangeStart.toLocaleString('en-IN')}–{rangeEnd.toLocaleString('en-IN')}</strong> of{' '}
              <strong className="tabular-nums">{totalCount.toLocaleString('en-IN')}</strong> customers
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
    </div>
  );
}
