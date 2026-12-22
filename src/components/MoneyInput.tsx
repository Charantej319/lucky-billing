import { useEffect, useState } from 'react';
import { paiseToInputString, parseRupeesToPaise } from '../lib/money';

interface MoneyInputProps {
  valuePaise: number;
  onChangePaise: (paise: number) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  'aria-label'?: string;
}

/**
 * Rupee text input backed strictly by integer paise (no floating-point math).
 */
export function MoneyInput({
  valuePaise,
  onChangePaise,
  placeholder = '0',
  disabled = false,
  className = '',
  id,
  'aria-label': ariaLabel,
}: MoneyInputProps) {
  const [text, setText] = useState(() => paiseToInputString(valuePaise));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(paiseToInputString(valuePaise));
    }
  }, [valuePaise, focused]);

  const handleChange = (raw: string) => {
    const cleaned = raw.replace(/[^\d.]/g, '');
    // Prevent multiple decimals or >2 decimal places
    if (!/^\d*(\.\d{0,2})?$/.test(cleaned)) return;
    setText(cleaned);
    const parsed = parseRupeesToPaise(cleaned);
    if (!Number.isNaN(parsed)) {
      onChangePaise(parsed);
    }
  };

  return (
    <div className="relative">
      <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs font-bold text-slate-500">
        ₹
      </span>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        disabled={disabled}
        value={text}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setText(paiseToInputString(valuePaise));
        }}
        onChange={(e) => handleChange(e.target.value)}
        className={`w-full rounded-lg border border-slate-300 bg-white py-2 pr-2.5 pl-6 text-sm font-medium text-[#101020] tabular-nums focus:border-[#00A070] focus:ring-2 focus:ring-[#00A070]/20 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500 ${className}`}
      />
    </div>
  );
}
