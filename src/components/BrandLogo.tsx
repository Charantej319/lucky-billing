interface BrandLogoProps {
  mode: 'full' | 'emblem';
  companyName?: string;
  size?: 'sm' | 'md' | 'lg' | 'print';
  className?: string;
}

/**
 * Renders:
 * - mode="full": original logo.png (includes "LUCKY ELECTRIC VEHICLES" text)
 * - mode="emblem": cropped scooter+bolt emblem with "LUCKY MOTORS" text below
 */
export function BrandLogo({
  mode,
  companyName = 'LUCKY MOTORS',
  size = 'md',
  className = '',
}: BrandLogoProps) {
  if (mode === 'full') {
    const dims = {
      sm: 'h-9 w-9',
      md: 'h-12 w-12',
      lg: 'h-20 w-20',
      print: 'h-20 w-20',
    }[size];
    return (
      <img
        src="/logo.png"
        alt={companyName || 'Lucky Electric Vehicles'}
        className={`${dims} object-contain shrink-0 ${className}`}
      />
    );
  }

  const imgDims = {
    sm: 'h-7 w-auto',
    md: 'h-9 w-auto',
    lg: 'h-14 w-auto',
    print: 'h-14 w-auto',
  }[size];

  const textStyle = {
    sm: 'text-[7px] tracking-[0.14em]',
    md: 'text-[8px] tracking-[0.16em]',
    lg: 'text-[11px] tracking-[0.18em]',
    print: 'text-[10px] tracking-[0.18em]',
  }[size];

  return (
    <div className={`inline-flex flex-col items-center justify-center shrink-0 ${className}`}>
      <img
        src="/logo-emblem.png"
        alt={companyName}
        className={`${imgDims} object-contain`}
      />
      <span
        className={`mt-0.5 font-extrabold leading-none text-[#101020] uppercase whitespace-nowrap ${textStyle}`}
      >
        {companyName}
      </span>
    </div>
  );
}
