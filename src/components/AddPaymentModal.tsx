import { useState, type FormEvent } from 'react';
import { AlertCircle, Check, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { formatINR, todayISODate } from '../lib/money';
import { PAYMENT_MODE_LABELS, type Invoice, type PaymentMode } from '../types/database';
import { MoneyInput } from './MoneyInput';

interface AddPaymentModalProps {
  invoice: Invoice;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

export function AddPaymentModal({ invoice, onClose, onSaved }: AddPaymentModalProps) {
  const { companies } = useAuth();
  const [paymentDate, setPaymentDate] = useState(todayISODate);
  const [mode, setMode] = useState<PaymentMode>('upi');
  const [amountPaise, setAmountPaise] = useState(invoice.balance_due_paise);
  const [downPaise, setDownPaise] = useState(0);
  const [financedPaise, setFinancedPaise] = useState(invoice.balance_due_paise);
  const [loanRef, setLoanRef] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveAmount = mode === 'bajaj_finance' ? downPaise + financedPaise : amountPaise;
  const companyQr =
    invoice.company_upi_qr_snapshot ||
    companies.find((c) => c.id === invoice.company_id)?.upi_qr_url ||
    '';
  const companyUpi =
    invoice.company_upi_snapshot ||
    companies.find((c) => c.id === invoice.company_id)?.upi_id ||
    '';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (effectiveAmount <= 0) {
      setError('Payment amount must be greater than ₹0.');
      return;
    }
    if (effectiveAmount > invoice.balance_due_paise) {
      setError(`Payment exceeds remaining balance due (${formatINR(invoice.balance_due_paise)}).`);
      return;
    }
    setSaving(true);
    setError(null);
    const { error: err } = await supabase.rpc('add_payment', {
      p_invoice_id: invoice.id,
      p_payment_date: paymentDate,
      p_mode: mode,
      p_amount_paise: effectiveAmount,
      p_down_payment_paise: mode === 'bajaj_finance' ? downPaise : 0,
      p_financed_amount_paise: mode === 'bajaj_finance' ? financedPaise : 0,
      p_loan_reference: mode === 'bajaj_finance' ? loanRef.trim() : '',
      p_reference: reference.trim(),
      p_notes: notes.trim(),
    });
    setSaving(false);
    if (err) {
      setError(err.message);
      return;
    }
    await onSaved();
    onClose();
  };

  return (
    <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-extrabold text-[#101020]">
              Record Payment
            </h2>
            <p className="text-xs text-slate-600">
              {invoice.invoice_number} · Balance due{' '}
              <strong className="text-amber-700">{formatINR(invoice.balance_due_paise)}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Date</label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Mode</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as PaymentMode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-semibold"
              >
                {Object.entries(PAYMENT_MODE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {mode === 'bajaj_finance' ? (
            <div className="space-y-2.5 rounded-xl border border-[#1090D0]/30 bg-[#E6F4FC]/60 p-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-slate-700">
                    Down Payment
                  </label>
                  <MoneyInput valuePaise={downPaise} onChangePaise={setDownPaise} />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-slate-700">
                    Financed Amount
                  </label>
                  <MoneyInput valuePaise={financedPaise} onChangePaise={setFinancedPaise} />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-bold text-slate-700">
                  Loan Reference
                </label>
                <input
                  value={loanRef}
                  onChange={(e) => setLoanRef(e.target.value)}
                  placeholder="Bajaj loan / LAN number"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                />
              </div>
              <div className="text-right text-xs font-bold text-[#006AA8]">
                Total Recorded: {formatINR(effectiveAmount)}
              </div>
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Amount (₹)</label>
              <MoneyInput valuePaise={amountPaise} onChangePaise={setAmountPaise} />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Reference (optional)
            </label>
            <input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="UPI ref / UTR / receipt no."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {mode === 'upi' && companyQr && (
            <div className="flex items-center gap-3 rounded-xl border border-[#1090D0]/30 bg-[#E6F4FC]/50 p-2.5">
              <img src={companyQr} alt="Company UPI QR" className="h-24 w-24 rounded border border-slate-200 bg-white object-contain p-0.5" />
              <div className="text-xs">
                <div className="font-bold text-[#006AA8]">Scan to Pay — {invoice.company_name_snapshot}</div>
                {companyUpi && <div className="font-mono text-slate-700">{companyUpi}</div>}
              </div>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Notes (optional)
            </label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#00A070] px-4 py-2 text-sm font-bold text-white hover:bg-[#007050] disabled:opacity-60"
          >
            <Check className="h-4 w-4" />
            {saving ? 'Saving…' : 'Save Payment'}
          </button>
        </div>
      </form>
    </div>
  );
}
