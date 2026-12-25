export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function normalizeGstin(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidGstin(raw: string): boolean {
  const g = normalizeGstin(raw);
  return GSTIN_REGEX.test(g);
}

/** Return the 2-digit state code prefix when GSTIN format is valid, else null. */
export function getGstinStateCode(raw: string): string | null {
  const g = normalizeGstin(raw);
  return GSTIN_REGEX.test(g) ? g.slice(0, 2) : null;
}

/**
 * Validate customer GSTIN for a bill type.
 * - Mandatory for dealer bills.
 * - Optional for retail bills.
 * - Whenever provided, must match the standard 15-character GSTIN format.
 */
export function validateCustomerGstin(
  raw: string,
  invoiceType: 'retail' | 'dealer',
): string | null {
  const g = normalizeGstin(raw);
  if (!g) {
    return invoiceType === 'dealer'
      ? 'Customer GSTIN is required for dealer bills.'
      : null;
  }
  if (!GSTIN_REGEX.test(g)) {
    return 'Enter a valid 15-character GSTIN (e.g. 36ABCDE1234F1Z5).';
  }
  return null;
}
