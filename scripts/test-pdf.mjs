import assert from 'node:assert/strict';
import {
  generateInvoicePdfWithMeta,
  INVOICE_COPIES,
} from '../src/lib/pdfGenerator.ts';

const PAGE_LIMIT_Y = 297 - 11; // 286mm

const baseInvoice = (overrides = {}) => ({
  id: 'inv-1',
  company_id: 'comp-1',
  invoice_prefix_snapshot: 'LEV-',
  invoice_number_seq: '0042',
  invoice_number: 'LEV-0042',
  invoice_date: '2026-12-23',
  invoice_type: 'retail',
  status: 'active',
  customer_id: 'cust-1',
  company_name_snapshot: 'LUCKY ELECTRIC VEHICLES',
  company_address_snapshot: 'Ballepalli, Khammam - 507003, Telangana',
  company_gstin_snapshot: '36BCQPG3649N1ZX',
  company_phone_snapshot: '+91 9876543210',
  company_email_snapshot: 'billing@luckyev.test',
  company_state_name_snapshot: 'Telangana',
  company_state_code_snapshot: '36',
  company_bank_name_snapshot: 'State Bank of India',
  company_bank_account_snapshot: '123456789012',
  company_bank_ifsc_snapshot: 'SBIN0001234',
  company_bank_branch_snapshot: 'Khammam Main',
  company_upi_snapshot: 'luckyev@sbi',
  company_upi_qr_snapshot: '',
  company_logo_mode_snapshot: 'full',
  customer_name: 'Ravi Kumar',
  customer_shop_name: '',
  customer_phone: '9876500001',
  customer_address: 'Main Road, Khammam, Telangana - 507001',
  customer_gstin: '',
  shipped_to_name: 'Ravi Kumar',
  shipped_to_address: 'Main Road, Khammam, Telangana - 507001',
  place_of_supply_state: 'Telangana',
  place_of_supply_code: '36',
  supply_type: 'intra',
  terms_text: [
    '- Water servicing is strictly prohibited.',
    '- Use only the supplied or approved charger.',
    '- Do not charge a damaged, swollen or wet battery. Contact the showroom.',
    '- Charge in a dry, ventilated place, away from anything flammable.',
    '- Goods once sold will not be returned or refunded.',
  ].join('\n'),
  items_gross_paise: 6800000,
  items_discount_paise: 0,
  bill_discount_paise: 0,
  total_discount_paise: 0,
  subtotal_incl_paise: 6800000,
  taxable_total_paise: 6476190,
  cgst_total_paise: 161905,
  sgst_total_paise: 161905,
  igst_total_paise: 0,
  tax_total_paise: 323810,
  round_off_paise: 0,
  grand_total_paise: 6800000,
  amount_paid_paise: 5000000,
  balance_due_paise: 1800000,
  notes: '',
  cancel_reason: null,
  cancelled_at: null,
  cancelled_by: null,
  created_by: null,
  updated_by: null,
  created_at: '2026-12-23T00:00:00Z',
  updated_at: '2026-12-23T00:00:00Z',
  ...overrides,
});

function makeRetailItems(count) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `item-${idx + 1}`,
    invoice_id: 'inv-1',
    company_id: 'comp-1',
    sort_order: idx,
    model_id: `m-${idx + 1}`,
    variant_id: null,
    colour_id: null,
    model_name_snapshot: `BBM Model ${idx + 1}`,
    old_name_snapshot: '',
    battery_name_snapshot: 'Lithium-Ion (LFP)',
    range_label_snapshot: '80 km',
    mileage_snapshot: '85 km/charge',
    colour_name_snapshot: 'Green',
    hsn_sac_snapshot: '8711',
    gst_rate_bps: 500,
    battery_warranty_months_snapshot: 24,
    charger_warranty_months_snapshot: 12,
    qty: 1,
    unit_price_incl_paise: 6800000,
    discount_paise: 0,
    line_total_incl_paise: 6800000,
    taxable_paise: 6476190,
    cgst_paise: 161905,
    sgst_paise: 161905,
    igst_paise: 0,
    tax_total_paise: 323810,
    units: [
      {
        chassis_no: `CH-TEST-${String(idx + 1).padStart(4, '0')}`,
        motor_no: `MT-TEST-${String(idx + 1).padStart(4, '0')}`,
        battery_no: `BT-TEST-${String(idx + 1).padStart(4, '0')}`,
        charger_no: `CG-TEST-${String(idx + 1).padStart(4, '0')}`,
      },
    ],
  }));
}

function makeSingleLineWithManyUnits(qty) {
  return [
    {
      id: 'item-bulk',
      invoice_id: 'inv-1',
      company_id: 'comp-1',
      sort_order: 0,
      model_id: 'm-bulk',
      variant_id: null,
      colour_id: null,
      model_name_snapshot: 'BBM Sportz Plus',
      old_name_snapshot: '',
      battery_name_snapshot: 'Lithium-Ion (LFP)',
      range_label_snapshot: '80 km',
      mileage_snapshot: '85 km/charge',
      colour_name_snapshot: 'Blue',
      hsn_sac_snapshot: '8711',
      gst_rate_bps: 500,
      battery_warranty_months_snapshot: 24,
      charger_warranty_months_snapshot: 12,
      qty,
      unit_price_incl_paise: 6800000,
      discount_paise: 0,
      line_total_incl_paise: 6800000 * qty,
      taxable_paise: 6476190 * qty,
      cgst_paise: 161905 * qty,
      sgst_paise: 161905 * qty,
      igst_paise: 0,
      tax_total_paise: 323810 * qty,
      units: Array.from({ length: qty }, (_, idx) => ({
        chassis_no: `CH-BULK-${String(idx + 1).padStart(4, '0')}`,
        motor_no: `MT-BULK-${String(idx + 1).padStart(4, '0')}`,
        battery_no: `BT-BULK-${String(idx + 1).padStart(4, '0')}`,
        charger_no: `CG-BULK-${String(idx + 1).padStart(4, '0')}`,
      })),
    },
  ];
}

const samplePayments = [
  {
    id: 'p1',
    invoice_id: 'inv-1',
    company_id: 'comp-1',
    payment_date: '2026-12-23',
    mode: 'upi',
    amount_paise: 5000000,
    down_payment_paise: 0,
    financed_amount_paise: 0,
    loan_reference: '',
    reference: 'UPI-REF-123456',
    notes: '',
    created_by: null,
    created_at: '2026-12-23T00:00:00Z',
  },
];

function assertNoOverlapAndInBounds(result, label) {
  for (const sec of result.sections) {
    assert.ok(sec.startY >= 0, `${label} [${sec.name}] negative startY: ${sec.startY}`);
    assert.ok(
      sec.endY <= PAGE_LIMIT_Y + 0.5,
      `${label} [${sec.name}] overflowed page limit (${sec.endY.toFixed(1)} > ${PAGE_LIMIT_Y})`,
    );
  }
  // Verify chronological vertical ordering of sequential blocks on the same copy/page
  // (excluding 'bank' when rendered side-by-side beside 'terms')
  for (const copy of new Set(result.sections.map((s) => s.copy))) {
    const seq = result.sections.filter((s) => s.copy === copy && s.name !== 'bank');
    for (let i = 1; i < seq.length; i++) {
      const prev = seq[i - 1];
      const curr = seq[i];
      if (prev.page === curr.page) {
        assert.ok(
          prev.endY <= curr.startY + 0.5,
          `${label} overlap on page ${curr.page}: ${prev.name} (endY=${prev.endY.toFixed(1)}) > ${curr.name} (startY=${curr.startY.toFixed(1)})`,
        );
      } else {
        assert.ok(
          prev.page < curr.page,
          `${label} page order inverted: ${prev.name} p${prev.page} vs ${curr.name} p${curr.page}`,
        );
      }
    }
  }
}

async function run() {
  console.log('Running multi-page PDF layout & 3-copy verification tests...\n');

  const cases = [
    { name: '1 retail vehicle', items: makeRetailItems(1), expectedMinPages: 1, expectedMaxPages: 1 },
    { name: '6 retail vehicles', items: makeRetailItems(6), expectedMinPages: 1, expectedMaxPages: 2 },
    { name: '10 retail vehicles', items: makeRetailItems(10), expectedMinPages: 2, expectedMaxPages: 4 },
    { name: '30 retail vehicles (30 rows)', items: makeRetailItems(30), expectedMinPages: 3, expectedMaxPages: 12 },
    { name: '30 retail vehicles (1 line, qty=30)', items: makeSingleLineWithManyUnits(30), expectedMinPages: 2, expectedMaxPages: 8 },
  ];

  for (const c of cases) {
    const res = await generateInvoicePdfWithMeta(baseInvoice(), c.items, samplePayments, [
      INVOICE_COPIES[0],
    ]);
    assertNoOverlapAndInBounds(res, c.name);
    assert.ok(
      res.totalPages >= c.expectedMinPages && res.totalPages <= c.expectedMaxPages,
      `${c.name}: unexpected page count ${res.totalPages} (expected ${c.expectedMinPages}..${c.expectedMaxPages})`,
    );
    const bytes = res.doc.output('arraybuffer').byteLength;
    assert.ok(bytes > 2000, `${c.name}: PDF unexpectedly tiny (${bytes} bytes)`);
    console.log(`  PASS  ${c.name} -> ${res.totalPages} page(s), ${bytes} bytes, 0 overlaps`);
  }

  // Long terms (90 lines) — must paginate across multiple pages cleanly
  const longTerms = Array.from(
    { length: 90 },
    (_, i) => `${i + 1}. Detailed warranty and EV safety term clause number ${i + 1} applies to all delivered electric vehicles and chargers.`,
  ).join('\n');
  const longRes = await generateInvoicePdfWithMeta(
    baseInvoice({ terms_text: longTerms }),
    makeRetailItems(6),
    samplePayments,
    [INVOICE_COPIES[0]],
  );
  assertNoOverlapAndInBounds(longRes, '6 vehicles + 90-line terms');
  assert.ok(longRes.totalPages >= 2, `Expected >= 2 pages for long terms, got ${longRes.totalPages}`);
  console.log(`  PASS  6 retail vehicles + 90-line long terms -> ${longRes.totalPages} page(s), 0 overlaps`);

  // All 3 copies for 10 vehicles
  const singleRes = await generateInvoicePdfWithMeta(
    baseInvoice(),
    makeRetailItems(10),
    samplePayments,
    [INVOICE_COPIES[0]],
  );
  const allRes = await generateInvoicePdfWithMeta(
    baseInvoice(),
    makeRetailItems(10),
    samplePayments,
    INVOICE_COPIES,
  );
  assertNoOverlapAndInBounds(allRes, 'All 3 copies (10 vehicles)');
  assert.equal(allRes.totalPages, singleRes.totalPages * 3);
  assert.deepEqual(allRes.copyPageCounts, [
    singleRes.totalPages,
    singleRes.totalPages,
    singleRes.totalPages,
  ]);
  console.log(
    `  PASS  All 3 copies (10 vehicles) -> ${allRes.totalPages} pages (${allRes.copyPageCounts.join(' + ')}), 0 overlaps`,
  );

  // Cancelled bill with long terms
  const cancelRes = await generateInvoicePdfWithMeta(
    baseInvoice({
      status: 'cancelled',
      cancel_reason: 'Wrong chassis number entered at delivery; re-issued as LEV-0043.',
      cancelled_at: '2026-12-23T12:00:00Z',
      terms_text: longTerms,
    }),
    makeRetailItems(10),
    samplePayments,
    [INVOICE_COPIES[0]],
  );
  assertNoOverlapAndInBounds(cancelRes, 'Cancelled 10 vehicles + long terms');
  console.log(`  PASS  Cancelled 10 vehicles + long terms -> ${cancelRes.totalPages} page(s), 0 overlaps`);

  // Dealer bill with optional partial serial numbers (only chassis & motor filled)
  const dealerItems = makeRetailItems(2);
  dealerItems[0].units = [{ chassis_no: 'CH-DLR-1', motor_no: 'MT-DLR-1', battery_no: '', charger_no: '' }];
  dealerItems[1].units = [];
  const dealerRes = await generateInvoicePdfWithMeta(
    baseInvoice({ invoice_type: 'dealer', invoice_number: 'LEV-0044', customer_gstin: '29ABCDE1234F1Z5' }),
    dealerItems,
    samplePayments,
    [INVOICE_COPIES[0]],
  );
  assertNoOverlapAndInBounds(dealerRes, 'Dealer bill with partial optional serials');
  const dealerText = dealerRes.doc.output();
  assert.ok(dealerText.includes('CH-DLR-1'), 'Dealer PDF should print entered chassis number');
  assert.ok(dealerText.includes('MT-DLR-1'), 'Dealer PDF should print entered motor number');
  assert.ok(dealerText.includes('GSTIN: 29ABCDE1234F1Z5'), 'Dealer PDF should print buyer GSTIN');
  assert.ok(!dealerText.includes('BT: |'), 'Dealer PDF should omit blank battery/charger labels');
  console.log(`  PASS  Dealer bill with partial optional serials & GSTIN -> ${dealerRes.totalPages} page(s), 0 overlaps`);

  // Retail bill with optional buyer GSTIN prints it cleanly
  const retailGstinRes = await generateInvoicePdfWithMeta(
    baseInvoice({ invoice_type: 'retail', invoice_number: 'LEV-0045', customer_gstin: '36ABCDE1234F1Z5' }),
    makeRetailItems(1),
    samplePayments,
    [INVOICE_COPIES[0]],
  );
  assertNoOverlapAndInBounds(retailGstinRes, 'Retail bill with buyer GSTIN');
  assert.ok(
    retailGstinRes.doc.output().includes('GSTIN: 36ABCDE1234F1Z5'),
    'Retail PDF should print buyer GSTIN when provided',
  );
  console.log(`  PASS  Retail bill with buyer GSTIN -> ${retailGstinRes.totalPages} page(s), 0 overlaps`);

  console.log('\nAll multi-page PDF layout tests passed!');
}

run().catch((err) => {
  console.error('\nPDF TEST FAILED:', err);
  process.exit(1);
});
