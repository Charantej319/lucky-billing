import assert from 'node:assert/strict';
import { planImageCleanup } from '../src/lib/imageCleanup.ts';
import { getGstinStateCode, isValidGstin, validateCustomerGstin } from '../src/lib/gstin.ts';
import {
  amountInWordsINR,
  calculateInvoice,
  calculateLine,
  formatINR,
  normalizeInvoiceSeq,
  parseRupeesToPaise,
} from '../src/lib/money.ts';

// 1. Parsing & formatting
assert.equal(parseRupeesToPaise('68000'), 6800000);
assert.equal(parseRupeesToPaise('68,000.50'), 6800050);
assert.equal(parseRupeesToPaise('0.01'), 1);
assert.equal(formatINR(123456750), '₹12,34,567.50');
assert.equal(formatINR(6800000, { showDecimals: false }), '₹68,000');

// 2. EXACT Prompt 4 test case: 68000 at 5% intra-state (Telangana)
// Expected: taxable 64761.90, CGST 1619.05, SGST 1619.05
const p4 = calculateLine(
  { qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, gst_rate_bps: 500 },
  'intra',
);
assert.equal(p4.line_total_incl_paise, 6800000);
assert.equal(p4.taxable_paise, 6476190); // 64761.90
assert.equal(p4.tax_total_paise, 323810); // 3238.10
assert.equal(p4.cgst_paise, 161905); // 1619.05
assert.equal(p4.sgst_paise, 161905); // 1619.05
assert.equal(p4.igst_paise, 0);

// 3. Inter-state (e.g. Andhra Pradesh) 68000 at 5%
const p4Inter = calculateLine(
  { qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, gst_rate_bps: 500 },
  'inter',
);
assert.equal(p4Inter.taxable_paise, 6476190);
assert.equal(p4Inter.cgst_paise, 0);
assert.equal(p4Inter.sgst_paise, 0);
assert.equal(p4Inter.igst_paise, 323810);

// 4. Multi-vehicle with discount & part payment balance
const multi = calculateInvoice(
  [
    { qty: 2, unit_price_incl_paise: 6800000, discount_paise: 400000, gst_rate_bps: 500 },
    { qty: 1, unit_price_incl_paise: 500000, discount_paise: 0, gst_rate_bps: 1800 },
  ],
  'intra',
  10000000, // ₹1,00,000 paid
);
assert.equal(multi.error, null);
assert.equal(multi.items_gross_paise, 14100000);
assert.equal(multi.items_discount_paise, 400000);
assert.equal(multi.grand_total_paise, 13700000); // ₹1,37,000
assert.equal(multi.amount_paid_paise, 10000000);
assert.equal(multi.balance_due_paise, 3700000); // ₹37,000 balance due
assert.equal(multi.taxable_total_paise + multi.tax_total_paise, multi.grand_total_paise);
assert.equal(multi.cgst_total_paise + multi.sgst_total_paise, multi.tax_total_paise);

// 5. All supported GST rates (0%, 5%, 12%, 18%, 28%)
for (const bps of [0, 500, 1200, 1800, 2800]) {
  const res = calculateLine(
    { qty: 1, unit_price_incl_paise: 100000, discount_paise: 0, gst_rate_bps: bps },
    'intra',
  );
  assert.equal(res.taxable_paise + res.tax_total_paise, 100000);
  assert.equal(res.cgst_paise + res.sgst_paise, res.tax_total_paise);
  if (bps === 0) assert.equal(res.tax_total_paise, 0);
}

// 6. Odd-paisa tax rounding: CGST = round(tax/2), SGST = tax - CGST
const odd = calculateLine(
  { qty: 1, unit_price_incl_paise: 10001, discount_paise: 0, gst_rate_bps: 1800 },
  'intra',
);
assert.equal(odd.cgst_paise + odd.sgst_paise, odd.tax_total_paise);
assert.equal(odd.taxable_paise + odd.tax_total_paise, 10001);

// 7. Discount exceeding gross triggers error
const over = calculateInvoice(
  [{ qty: 1, unit_price_incl_paise: 10000, discount_paise: 12000, gst_rate_bps: 500 }],
  'intra',
  0,
);
assert.ok(over.error);

// 8. Overpayment triggers validation error and clamps balance due to 0
const overpaid = calculateInvoice(
  [{ qty: 1, unit_price_incl_paise: 500000, discount_paise: 0, gst_rate_bps: 500 }],
  'intra',
  600000,
);
assert.ok(overpaid.error);
assert.equal(overpaid.balance_due_paise, 0);

// 8b. Numeric invoice serial normalization
assert.equal(normalizeInvoiceSeq('0042'), '42');
assert.equal(normalizeInvoiceSeq('42'), '42');
assert.equal(normalizeInvoiceSeq('0000'), '0');
assert.equal(normalizeInvoiceSeq('000123'), '123');

// 8c. Proportional whole-bill flat discount across mixed GST rates (5% EV + 18% charger)
const prop = calculateInvoice(
  [
    { qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, gst_rate_bps: 500 },
    { qty: 1, unit_price_incl_paise: 500000, discount_paise: 0, gst_rate_bps: 1800 },
  ],
  'intra',
  0,
  100003, // odd paise to verify exact largest-remainder allocation
);
assert.equal(prop.error, null);
assert.equal(prop.bill_discount_paise, 100003);
assert.equal(
  prop.items[0].bill_discount_share_paise + prop.items[1].bill_discount_share_paise,
  100003,
);
assert.equal(prop.subtotal_incl_paise, 7300000 - 100003); // 7199997 (₹71,999.97)
assert.equal(prop.round_off_paise, 3); // +3 paise rounds to ₹72,000.00
assert.equal(prop.grand_total_paise, 7200000);
assert.equal(prop.taxable_total_paise + prop.tax_total_paise, prop.subtotal_incl_paise);
assert.equal(prop.cgst_total_paise + prop.sgst_total_paise, prop.tax_total_paise);

// 8d. Round-off down (-49p) and up (+50p)
const rDown = calculateInvoice(
  [{ qty: 1, unit_price_incl_paise: 10049, discount_paise: 0, gst_rate_bps: 1800 }],
  'intra',
  0,
);
assert.equal(rDown.round_off_paise, -49);
assert.equal(rDown.grand_total_paise, 10000);

const rUp = calculateInvoice(
  [{ qty: 1, unit_price_incl_paise: 10050, discount_paise: 0, gst_rate_bps: 1800 }],
  'intra',
  0,
);
assert.equal(rUp.round_off_paise, 50);
assert.equal(rUp.grand_total_paise, 10100);

// 8e. Whole-bill discount > subtotal after item discounts triggers error
const tooBigDisc = calculateInvoice(
  [{ qty: 1, unit_price_incl_paise: 10000, discount_paise: 2000, gst_rate_bps: 500 }],
  'intra',
  0,
  9000,
);
assert.ok(tooBigDisc.error);

// 9. Indian words (lakh / crore)
assert.equal(amountInWordsINR(6800000), 'Rupees Sixty Eight Thousand Only');
assert.equal(amountInWordsINR(13700000), 'Rupees One Lakh Thirty Seven Thousand Only');
assert.equal(amountInWordsINR(1250000000), 'Rupees One Crore Twenty Five Lakh Only');

// 10. Deferred catalogue image cleanup rules
// Replace image -> Save succeeds: deletes ONLY the old saved image
assert.deepEqual(
  planImageCleanup({
    savedPath: 'products/old.webp',
    finalPath: 'products/new.webp',
    pendingUploads: ['products/new.webp'],
    outcome: 'saved',
  }),
  { deletePaths: ['products/old.webp'], nextFormPath: 'products/new.webp' },
);
// Replace twice (A -> B) -> Save succeeds: deletes A and old saved image, keeps B
assert.deepEqual(
  planImageCleanup({
    savedPath: 'models/old.webp',
    finalPath: 'models/new-b.webp',
    pendingUploads: ['models/new-a.webp', 'models/new-b.webp'],
    outcome: 'saved',
  }),
  { deletePaths: ['models/new-a.webp', 'models/old.webp'], nextFormPath: 'models/new-b.webp' },
);
// Remove image -> Save succeeds: deletes the old saved image
assert.deepEqual(
  planImageCleanup({
    savedPath: 'batteries/old.png',
    finalPath: '',
    pendingUploads: [],
    outcome: 'saved',
  }),
  { deletePaths: ['batteries/old.png'], nextFormPath: '' },
);
// Replace image -> Cancel: keeps old saved image, deletes newly uploaded file
assert.deepEqual(
  planImageCleanup({
    savedPath: 'products/old.webp',
    finalPath: 'products/new.webp',
    pendingUploads: ['products/new.webp'],
    outcome: 'cancelled',
  }),
  { deletePaths: ['products/new.webp'], nextFormPath: 'products/old.webp' },
);
// Remove image -> Cancel: deletes nothing, keeps old saved image
assert.deepEqual(
  planImageCleanup({
    savedPath: 'products/old.webp',
    finalPath: '',
    pendingUploads: [],
    outcome: 'cancelled',
  }),
  { deletePaths: [], nextFormPath: 'products/old.webp' },
);
// Replace twice (A -> B) -> Save fails: keeps old saved image, deletes both A and B
assert.deepEqual(
  planImageCleanup({
    savedPath: 'models/old.webp',
    finalPath: 'models/new-b.webp',
    pendingUploads: ['models/new-a.webp', 'models/new-b.webp'],
    outcome: 'failed',
  }),
  { deletePaths: ['models/new-a.webp', 'models/new-b.webp'], nextFormPath: 'models/old.webp' },
);
// Remove image -> Save fails: deletes nothing, restores old saved image
assert.deepEqual(
  planImageCleanup({
    savedPath: 'batteries/old.png',
    finalPath: '',
    pendingUploads: [],
    outcome: 'failed',
  }),
  { deletePaths: [], nextFormPath: 'batteries/old.png' },
);
// New record -> Upload -> Cancel: deletes uploaded file, leaves path empty
assert.deepEqual(
  planImageCleanup({
    savedPath: '',
    finalPath: 'products/temp.webp',
    pendingUploads: ['products/temp.webp'],
    outcome: 'cancelled',
  }),
  { deletePaths: ['products/temp.webp'], nextFormPath: '' },
);

// 11. Customer GSTIN format, requirement, and state code extraction
assert.equal(isValidGstin('36BCQPG3649N1ZX'), true);
assert.equal(isValidGstin('36CMQPG5361N1ZE'), true);
assert.equal(isValidGstin('29abcde1234f1z5'), true);
assert.equal(isValidGstin('36ABCDE1234F1Z'), false);    // 14 chars
assert.equal(isValidGstin('36ABCDE1234F1Z55'), false);  // 16 chars
assert.equal(isValidGstin('36ABCDE1234F1A5'), false);   // 14th char must be Z
assert.equal(isValidGstin('XXABCDE1234F1Z5'), false);   // first 2 must be digits
assert.equal(getGstinStateCode('29ABCDE1234F1Z5'), '29');
assert.equal(getGstinStateCode('INVALID'), null);
assert.equal(validateCustomerGstin('', 'retail'), null);
assert.match(validateCustomerGstin('', 'dealer') ?? '', /required/i);
assert.match(validateCustomerGstin('BADGSTIN', 'retail') ?? '', /15-character/i);
assert.match(validateCustomerGstin('BADGSTIN', 'dealer') ?? '', /15-character/i);
assert.equal(validateCustomerGstin('36ABCDE1234F1Z5', 'dealer'), null);
assert.equal(validateCustomerGstin('29ABCDE1234F1Z5', 'retail'), null);

console.log('All money, GST, balance, image-cleanup, and GSTIN tests passed!');
