import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { buildRestoreSql } from './restore-backup.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const schemaSql = fs.readFileSync(path.join(rootDir, 'supabase', 'schema.sql'), 'utf8');
const guardsMigSql = fs.readFileSync(
  path.join(rootDir, 'supabase', 'migrations', '20261223_billing_guards_and_restore.sql'),
  'utf8',
);

const ADMIN_ID = '00000000-0000-0000-0000-000000000001';
const EMP_LEV_ID = '00000000-0000-0000-0000-000000000002';
const EMP_LM_ID = '00000000-0000-0000-0000-000000000003';
const NEW_USER_ID = '00000000-0000-0000-0000-000000000004';

const SUPABASE_STUB = `
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE ROLE anon NOLOGIN NOINHERIT;
  CREATE ROLE authenticated NOLOGIN NOINHERIT;
  CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;

  CREATE TABLE IF NOT EXISTS auth.users (
    id UUID PRIMARY KEY,
    email TEXT,
    raw_user_meta_data JSONB DEFAULT '{}'::jsonb
  );

  CREATE OR REPLACE FUNCTION auth.uid()
  RETURNS UUID
  LANGUAGE sql STABLE
  AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
  $$;

  GRANT USAGE ON SCHEMA public TO anon, authenticated;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;

  CREATE SCHEMA IF NOT EXISTS storage;
  CREATE TABLE IF NOT EXISTS storage.buckets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    public BOOLEAN NOT NULL DEFAULT false,
    file_size_limit BIGINT,
    allowed_mime_types TEXT[]
  );
  CREATE TABLE IF NOT EXISTS storage.objects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bucket_id TEXT REFERENCES storage.buckets(id),
    name TEXT NOT NULL,
    owner UUID
  );
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  GRANT USAGE ON SCHEMA storage TO anon, authenticated;
  GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
`;

async function createTestDb(seedUsers = true) {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  const sanitized = schemaSql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sanitized);

  await db.exec(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${ADMIN_ID}', 'admin@lucky.test', '{"full_name":"Admin"}'),
      ('${EMP_LEV_ID}', 'emp.lev@lucky.test', '{"full_name":"LEV Staff"}'),
      ('${EMP_LM_ID}', 'emp.lm@lucky.test', '{"full_name":"LM Staff"}'),
      ('${NEW_USER_ID}', 'newuser@lucky.test', '{"full_name":"New User"}');
  `);

  if (seedUsers) {
    // Explicitly activate admin & existing employees (new auth users start is_active = false!)
    await db.exec(`
      UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN_ID}';
      UPDATE public.profiles SET is_active = true WHERE id IN ('${EMP_LEV_ID}', '${EMP_LM_ID}');

      INSERT INTO public.user_companies (user_id, company_id)
      SELECT '${EMP_LEV_ID}', id FROM public.companies WHERE invoice_prefix = 'LEV-';

      INSERT INTO public.user_companies (user_id, company_id)
      SELECT '${EMP_LM_ID}', id FROM public.companies WHERE invoice_prefix = 'LM-';
    `);
  }

  const companies = await db.query(`SELECT id, invoice_prefix FROM public.companies`);
  return {
    db,
    levId: companies.rows.find((r) => r.invoice_prefix === 'LEV-').id,
    lmId: companies.rows.find((r) => r.invoice_prefix === 'LM-').id,
  };
}

async function asRole(db, role, userId, fn) {
  await db.exec(`RESET ROLE;`);
  await db.exec(`SELECT set_config('request.jwt.claim.sub', '${userId ?? ''}', false);`);
  await db.exec(`SET ROLE ${role};`);
  try {
    return await fn();
  } finally {
    await db.exec(`RESET ROLE;`);
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '', false);`);
  }
}

async function expectThrows(fn, pattern, label) {
  let threw = false;
  let msg = '';
  try {
    await fn();
  } catch (err) {
    threw = true;
    msg = err?.message ?? String(err);
  }
  assert.equal(threw, true, `Expected error for "${label}"`);
  if (pattern) assert.match(msg, pattern, `Unexpected error for "${label}": ${msg}`);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${passed}. ${name}`);
}

async function runSuite() {
  console.log('Running Lucky Billing v2 PostgreSQL (PGlite) security & business-rule tests...\n');
  const { db, levId, lmId } = await createTestDb(true);

  await test('All 11 BBM/Bahubali models and 2 companies with 5 starting terms are seeded', async () => {
    const mRes = await db.query(`SELECT name FROM public.vehicle_models ORDER BY name`);
    assert.equal(mRes.rows.length, 11);
    const cRes = await db.query(`SELECT invoice_prefix, default_terms FROM public.companies`);
    assert.equal(cRes.rows.length, 2);
    assert.ok(cRes.rows[0].default_terms.includes('Water servicing is strictly prohibited'));
  });

  // ITEM 5: New auth users start inactive (is_active = false) until admin activates
  await test('Item 5: New auth users start with is_active = false until admin activates', async () => {
    const row = (await db.query(`SELECT is_active FROM public.profiles WHERE id = $1`, [NEW_USER_ID])).rows[0];
    assert.equal(row.is_active, false);

    // Assign company while still inactive -> still blocked from billing
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`INSERT INTO public.user_companies (user_id, company_id) VALUES ($1, $2)`, [NEW_USER_ID, levId]),
    );
    await expectThrows(
      () => asRole(db, 'authenticated', NEW_USER_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '500', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            levId,
            JSON.stringify({ name: 'Test', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([{ model_name_snapshot: 'BBM Volt', hsn_sac_snapshot: '8711', gst_rate_bps: 500, qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, units: [] }]),
          ],
        ),
      ),
      /inactive/i,
      'inactive new user create_invoice',
    );

    // Admin activates user -> now allowed
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`UPDATE public.profiles SET is_active = true WHERE id = $1`, [NEW_USER_ID]),
    );
    const activeRow = (await db.query(`SELECT is_active FROM public.profiles WHERE id = $1`, [NEW_USER_ID])).rows[0];
    assert.equal(activeRow.is_active, true);
  });

  // Admin creates battery/variant with prices + zero-price variant + products
  const modelId = (await db.query(`SELECT id FROM public.vehicle_models WHERE name = 'BBM Sportz Plus'`)).rows[0].id;
  const voltModelId = (await db.query(`SELECT id FROM public.vehicle_models WHERE name = 'BBM Volt'`)).rows[0].id;
  const batId = (await db.query(`SELECT id FROM public.battery_types LIMIT 1`)).rows[0].id;
  const colId = (await db.query(`SELECT id FROM public.colours LIMIT 1`)).rows[0].id;

  const variantId = (
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(
        `INSERT INTO public.model_variants (model_id, battery_type_id, range_label, retail_price_paise, dealer_price_paise)
         VALUES ($1, $2, '80 km', 6800000, 6200000) RETURNING id`,
        [modelId, batId],
      ),
    )
  ).rows[0].id;

  const voltVariantId = (
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(
        `INSERT INTO public.model_variants (model_id, battery_type_id, range_label, retail_price_paise, dealer_price_paise)
         VALUES ($1, $2, '90 km', 6800000, 6200000) RETURNING id`,
        [voltModelId, batId],
      ),
    )
  ).rows[0].id;

  const zeroVariantId = (
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(
        `INSERT INTO public.model_variants (model_id, battery_type_id, range_label, retail_price_paise, dealer_price_paise)
         VALUES ($1, $2, '100 km zero', 0, 0) RETURNING id`,
        [voltModelId, batId],
      ),
    )
  ).rows[0].id;

  // Admin creates shared products (accessory + standalone battery + spare_part)
  const accessoryProductId = (
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(
        `INSERT INTO public.products (name, category, part_code, description, hsn_code, gst_rate_bps, retail_price_paise, dealer_price_paise, warranty_months, image_url)
         VALUES ('Premium Helmet & Guard', 'accessory', 'ACC-01', 'ISI Helmet', '8714', 1800, 500000, 400000, 6, 'products/helmet.webp')
         RETURNING id`,
      ),
    )
  ).rows[0].id;

  const batteryProductId = (
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(
        `INSERT INTO public.products (name, category, part_code, description, hsn_code, gst_rate_bps, retail_price_paise, dealer_price_paise, warranty_months, image_url)
         VALUES ('LFP 60V 30Ah Pack', 'battery', 'BAT-60-30', 'Standalone battery', '8507', 1800, 2200000, 1950000, 36, 'products/lfp60.png')
         RETURNING id`,
      ),
    )
  ).rows[0].id;

  const spareProductId = (
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(
        `INSERT INTO public.products (name, category, part_code, hsn_code, gst_rate_bps, retail_price_paise, dealer_price_paise, is_active)
         VALUES ('Old Throttle', 'spare_part', 'SP-99', '8714', 1800, 150000, 120000, false)
         RETURNING id`,
      ),
    )
  ).rows[0].id;

  // ITEM 1: Reject zero catalogue price, missing catalogue link, and inactive product
  await test('Item 1: Zero price in catalogue, non-catalogue line, and inactive item are rejected', async () => {
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '001', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            levId,
            JSON.stringify({ name: 'Zero Price', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
            JSON.stringify([{ variant_id: zeroVariantId, qty: 1, unit_price_incl_paise: 999999, discount_paise: 0, units: [] }]),
          ],
        ),
      ),
      /price is missing or ₹0/i,
      'zero catalogue price rejected even if client sends fake price',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '002', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            levId,
            JSON.stringify({ name: 'Free Text', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
            JSON.stringify([{ model_name_snapshot: 'Custom Item', hsn_sac_snapshot: '8714', gst_rate_bps: 1800, qty: 1, unit_price_incl_paise: 50000, discount_paise: 0, units: [] }]),
          ],
        ),
      ),
      /must be a catalogue item/i,
      'non-catalogue free-text line rejected',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '003', '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            levId,
            JSON.stringify({ name: 'Inactive Prod', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([{ product_id: spareProductId, qty: 1, discount_paise: 0 }]),
          ],
        ),
      ),
      /inactive/i,
      'inactive product rejected',
    );
  });

  // Retail bill with 2 vehicles, leading zeros '0042', mileage & QR snapshots
  let retailInvId;
  await test('Retail bill with 2 vehicles saves atomically, preserves leading zeros, mileage & QR snapshots', async () => {
    const qr = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`UPDATE public.companies SET upi_qr_url = $1 WHERE id = $2`, [qr, levId]),
    );
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`UPDATE public.vehicle_models SET mileage = '85 km/charge' WHERE id = $1`, [modelId]),
    );

    const items = [
      {
        model_id: modelId,
        variant_id: variantId,
        colour_id: colId,
        model_name_snapshot: 'BBM Sportz Plus',
        battery_name_snapshot: 'Graphene',
        range_label_snapshot: '80 km',
        mileage_snapshot: '85 km/charge',
        colour_name_snapshot: 'Green',
        hsn_sac_snapshot: '8711',
        gst_rate_bps: 500,
        battery_warranty_months_snapshot: 24,
        charger_warranty_months_snapshot: 12,
        qty: 2,
        unit_price_incl_paise: 6800000,
        discount_paise: 0,
        units: [
          { chassis_no: 'CH-1001', motor_no: 'MT-1001', battery_no: 'BT-1001', charger_no: 'CG-1001' },
          { chassis_no: 'CH-1002', motor_no: 'MT-1002', battery_no: 'BT-1002', charger_no: 'CG-1002' },
        ],
      },
    ];
    const payments = [
      { mode: 'cash', amount_paise: 5000000, payment_date: '2026-12-23' },
      { mode: 'bajaj_finance', amount_paise: 6000000, down_payment_paise: 1000000, financed_amount_paise: 5000000, loan_reference: 'BJ-991' },
    ];
    const customer = { name: 'Ravi Kumar', phone: '9876543210', address: 'Khammam', state_name: 'Telangana', state_code: '36' };
    const res = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.create_invoice($1, '0042', '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, $4::jsonb) AS id`,
        [levId, JSON.stringify(customer), JSON.stringify(items), JSON.stringify(payments)],
      ),
    );
    retailInvId = res.rows[0].id;

    const inv = (
      await asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`SELECT * FROM public.invoices WHERE id = $1`, [retailInvId]),
      )
    ).rows[0];
    assert.equal(inv.invoice_number, 'LEV-0042');
    assert.ok(inv.company_upi_qr_snapshot.startsWith('data:image/png;base64,'));
    const savedItem = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT mileage_snapshot FROM public.invoice_items WHERE invoice_id = $1`, [retailInvId]),
    )).rows[0];
    assert.equal(savedItem.mileage_snapshot, '85 km/charge');
    assert.equal(Number(inv.grand_total_paise), 13600000);
    assert.equal(Number(inv.amount_paid_paise), 11000000);
    assert.equal(Number(inv.balance_due_paise), 2600000);
  });

  // ITEM 2: Numeric duplicate serials ('42' == '0042') blocked per company while printing typed value
  await test('Item 2: Serial 42 clashes with 0042 for same company, allowed for other company', async () => {
    const clashCheck = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT * FROM public.check_invoice_seq_in_use($1, '42')`, [levId]),
    );
    assert.equal(clashCheck.rows[0].invoice_number, 'LEV-0042');

    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '42', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            levId,
            JSON.stringify({ name: 'Dup 42', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
            JSON.stringify([{ model_name_snapshot: 'BBM Volt', hsn_sac_snapshot: '8711', gst_rate_bps: 500, qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, units: [] }]),
          ],
        ),
      ),
      /conflicts with existing bill LEV-0042/i,
      '42 vs 0042 clash in LEV',
    );

    // Same numeric serial '42' IS allowed in LM (separate company!)
    const lmRes = await asRole(db, 'authenticated', EMP_LM_ID, () =>
      db.query(
        `SELECT public.create_invoice($1, '42', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb) AS id`,
        [
          lmId,
          JSON.stringify({ name: 'Dealer One', shop_name: 'EV Hub', phone: '9000000001', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
          JSON.stringify([{ variant_id: voltVariantId, qty: 1, discount_paise: 0, units: [] }]),
        ],
      ),
    );
    const inv = (await asRole(db, 'authenticated', EMP_LM_ID, () =>
      db.query(`SELECT invoice_number, grand_total_paise, taxable_total_paise, cgst_total_paise, sgst_total_paise, igst_total_paise FROM public.invoices WHERE id = $1`, [lmRes.rows[0].id]),
    )).rows[0];
    assert.equal(inv.invoice_number, 'LM-42');
    // Dealer bill strictly uses catalogue dealer_price_paise (6200000 = Rs 62,000)
    assert.equal(Number(inv.grand_total_paise), 6200000);
    assert.equal(Number(inv.taxable_total_paise), 5904762);
    assert.equal(Number(inv.cgst_total_paise), 147619);
    assert.equal(Number(inv.sgst_total_paise), 147619);
    assert.equal(Number(inv.igst_total_paise), 0);
  });

  // ITEM 3: Overpayment rejected on create, edit & add_payment; lowering total below paid blocked
  await test('Item 3: Overpayments rejected on create, edit, add_payment; lowering total below paid blocked', async () => {
    // Create with overpayment
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '0099', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, $4::jsonb)`,
          [
            levId,
            JSON.stringify({ name: 'Overpay', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
            JSON.stringify([{ variant_id: voltVariantId, qty: 1, discount_paise: 0, units: [] }]),
            JSON.stringify([{ mode: 'cash', amount_paise: 7000000 }]),
          ],
        ),
      ),
      /cannot exceed bill total/i,
      'create_invoice overpayment',
    );

    // Edit lowering total below paid (paid is 11000000; try lowering to 6800000)
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.update_invoice($1, '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, NULL)`,
          [
            retailInvId,
            JSON.stringify({ name: 'Ravi Kumar', phone: '9876543210', address: 'Khammam', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([{
              variant_id: variantId, qty: 1, discount_paise: 0,
              units: [{ chassis_no: 'CH-1001', motor_no: 'MT-1001', battery_no: 'BT-1001', charger_no: 'CG-1001' }],
            }]),
          ],
        ),
      ),
      /Cannot lower bill total/i,
      'edit lowering total below paid',
    );

    // add_payment exceeding remaining balance (remaining is 2600000; try 2700000)
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`SELECT public.add_payment($1, '2026-12-24', 'upi', 2700000, 0, 0, '', 'OVER', '')`, [retailInvId]),
      ),
      /exceeds remaining balance/i,
      'add_payment overpayment',
    );

    // Admin edit replacing payments > total also rejected
    await expectThrows(
      () => asRole(db, 'authenticated', ADMIN_ID, () =>
        db.query(
          `SELECT public.update_invoice($1, '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, $4::jsonb)`,
          [
            retailInvId,
            JSON.stringify({ name: 'Ravi Kumar', phone: '9876543210', address: 'Khammam', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([{
              variant_id: variantId, qty: 2, discount_paise: 0,
              units: [
                { chassis_no: 'CH-1001', motor_no: 'MT-1001', battery_no: 'BT-1001', charger_no: 'CG-1001' },
                { chassis_no: 'CH-1002', motor_no: 'MT-1002', battery_no: 'BT-1002', charger_no: 'CG-1002' },
              ],
            }]),
            JSON.stringify([{ mode: 'cash', amount_paise: 14000000 }]),
          ],
        ),
      ),
      /cannot exceed bill total/i,
      'admin edit overpayment',
    );
  });

  // ITEM 4: Only admin may remove/change recorded payments; employees may add them
  await test('Item 4: Only admin can change/remove recorded payments; employees can add payments', async () => {
    // Employee tries to pass p_payments array on update_invoice -> BLOCKED
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.update_invoice($1, '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            retailInvId,
            JSON.stringify({ name: 'Ravi Kumar', phone: '9876543210', address: 'Khammam', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([{
              variant_id: variantId, qty: 2, discount_paise: 0,
              units: [
                { chassis_no: 'CH-1001', motor_no: 'MT-1001', battery_no: 'BT-1001', charger_no: 'CG-1001' },
                { chassis_no: 'CH-1002', motor_no: 'MT-1002', battery_no: 'BT-1002', charger_no: 'CG-1002' },
              ],
            }]),
          ],
        ),
      ),
      /Only admin can remove or change recorded payments/i,
      'employee remove payments via update_invoice',
    );

    // Employee CAN add a payment up to remaining balance
    await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT public.add_payment($1, '2026-12-24', 'upi', 2600000, 0, 0, '', 'UPI-FINAL', 'Balance cleared')`, [retailInvId]),
    );
    const paidRow = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT amount_paid_paise, balance_due_paise FROM public.invoices WHERE id = $1`, [retailInvId]),
    )).rows[0];
    assert.equal(Number(paidRow.amount_paid_paise), 13600000);
    assert.equal(Number(paidRow.balance_due_paise), 0);

    // Admin CAN modify recorded payments
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(
        `SELECT public.update_invoice($1, '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, $4::jsonb)`,
        [
          retailInvId,
          JSON.stringify({ name: 'Ravi Kumar', phone: '9876543210', address: 'Khammam', state_name: 'Telangana', state_code: '36' }),
          JSON.stringify([{
            variant_id: variantId, qty: 2, discount_paise: 0,
            units: [
              { chassis_no: 'CH-1001', motor_no: 'MT-1001', battery_no: 'BT-1001', charger_no: 'CG-1001' },
              { chassis_no: 'CH-1002', motor_no: 'MT-1002', battery_no: 'BT-1002', charger_no: 'CG-1002' },
            ],
          }]),
          JSON.stringify([{ mode: 'cash', amount_paise: 10000000, payment_date: '2026-12-23' }]),
        ],
      ),
    );
    const adminPayRow = (await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`SELECT amount_paid_paise, balance_due_paise FROM public.invoices WHERE id = $1`, [retailInvId]),
    )).rows[0];
    assert.equal(Number(adminPayRow.amount_paid_paise), 10000000);
    assert.equal(Number(adminPayRow.balance_due_paise), 3600000);
  });

  await test('Duplicate active chassis number is BLOCKED across both companies', async () => {
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LM_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '02', '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            lmId,
            JSON.stringify({ name: 'Buyer', phone: '9111111111', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([{
              variant_id: voltVariantId, qty: 1, discount_paise: 0,
              units: [{ chassis_no: 'ch-1001', motor_no: 'M9', battery_no: 'B9', charger_no: 'C9' }],
            }]),
          ],
        ),
      ),
      /already used on active bill/i,
      'duplicate chassis across companies',
    );
  });

  await test('Employee CANNOT change master prices, cancel, delete, or read other company', async () => {
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`UPDATE public.model_variants SET retail_price_paise = 100 WHERE id = $1`, [variantId]).then((r) => {
          if (r.affectedRows === 0) throw new Error('RLS blocked 0 rows');
        }),
      ),
      /RLS blocked/i,
      'employee update model_variants price',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () => db.query(`SELECT public.cancel_invoice($1, 'Hack')`, [retailInvId])),
      /Only admin can cancel/i,
      'employee cancel',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () => db.query(`DELETE FROM public.invoices WHERE id = $1`, [retailInvId])),
      /permission denied/i,
      'employee delete invoice',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () => db.query(`UPDATE public.invoices SET status = 'cancelled' WHERE id = $1`, [retailInvId])),
      /permission denied/i,
      'employee direct status update',
    );
    const other = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT * FROM public.invoices WHERE company_id = $1`, [lmId]),
    );
    assert.equal(other.rows.length, 0);
  });

  await test('Employee CANNOT read, edit, or delete audit_log; Admin can read only', async () => {
    const empLog = await asRole(db, 'authenticated', EMP_LEV_ID, () => db.query(`SELECT * FROM public.audit_log`));
    assert.equal(empLog.rows.length, 0);
    const adminLog = await asRole(db, 'authenticated', ADMIN_ID, () => db.query(`SELECT action FROM public.audit_log`));
    assert.ok(adminLog.rows.some((r) => r.action === 'create'));
    assert.ok(adminLog.rows.some((r) => r.action === 'payment'));
    await expectThrows(
      () => asRole(db, 'authenticated', ADMIN_ID, () => db.query(`DELETE FROM public.audit_log`)),
      /permission denied/i,
      'delete audit_log',
    );
    await expectThrows(
      () => db.query(`UPDATE public.audit_log SET action = 'create'`),
      /append-only/i,
      'update audit_log even as owner',
    );
  });

  // Cancel bill + ITEM 6 export_backup_json WHERE clause + ITEM 7 restore cancelled bill
  let backupData;
  await test('Item 6: Cancelled bill locks number, export_backup_json has explicit WHERE clause & exports', async () => {
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`SELECT public.cancel_invoice($1, 'Wrong model')`, [retailInvId]),
    );

    // Cancelled number '42' cannot be reused even without leading zeros
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '42', '2026-12-24', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
          [
            levId,
            JSON.stringify({ name: 'Reuse', phone: '9222222222', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
            JSON.stringify([{ model_name_snapshot: 'BBM Volt', hsn_sac_snapshot: '8711', gst_rate_bps: 500, qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, units: [] }]),
          ],
        ),
      ),
      /conflicts with cancelled bill LEV-0042/i,
      'reuse cancelled numeric serial 42',
    );

    const fnDef = (await db.query(`SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'export_backup_json'`)).rows[0].def;
    assert.match(fnDef, /UPDATE public\.companies SET last_backup_at = v_now WHERE id IS NOT NULL/i);

    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () => db.query(`SELECT public.export_backup_json()`)),
      /Only admin/i,
      'employee backup export',
    );
    backupData = (await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`SELECT public.export_backup_json() AS data`),
    )).rows[0].data;
    assert.equal(backupData.version, '2.0');
    assert.ok(Array.isArray(backupData.tables.products));
    assert.equal(backupData.tables.products.length, 3);
    assert.ok(backupData.tables.invoices.some((i) => i.status === 'cancelled'));
  });

  // ITEM 7: Restore cancelled bills with their items into a fresh DB without weakening app guards!
  await test('Item 7: restore-backup script restores cancelled bills & items while keeping guards enabled', async () => {
    const { db: freshDb } = await createTestDb(false);
    // Clear seeded companies/profiles? No — ON CONFLICT DO NOTHING keeps existing seeded rows;
    // verify cancelled bill is NOT yet in freshDb
    const before = await freshDb.query(`SELECT * FROM public.invoices WHERE id = $1`, [retailInvId]);
    assert.equal(before.rows.length, 0);

    const restoreSql = buildRestoreSql(backupData, { clearSeed: true });
    await freshDb.exec(restoreSql);

    // Cancelled bill AND its items, units, payments & audit log are all restored!
    const restoredInv = (await freshDb.query(`SELECT status, invoice_number, cancel_reason FROM public.invoices WHERE id = $1`, [retailInvId])).rows[0];
    assert.equal(restoredInv.status, 'cancelled');
    assert.equal(restoredInv.invoice_number, 'LEV-0042');
    assert.equal(restoredInv.cancel_reason, 'Wrong model');

    const restoredItems = await freshDb.query(`SELECT * FROM public.invoice_items WHERE invoice_id = $1`, [retailInvId]);
    assert.equal(restoredItems.rows.length, 1);

    const restoredUnits = await freshDb.query(`SELECT * FROM public.invoice_vehicle_units WHERE invoice_id = $1`, [retailInvId]);
    assert.equal(restoredUnits.rows.length, 2);

    // Guards MUST still be enabled right after restore!
    await expectThrows(
      () => freshDb.query(`UPDATE public.invoice_items SET model_name_snapshot = 'Tamper' WHERE invoice_id = $1`, [retailInvId]),
      /cancelled/i,
      'guard_invoice_items_write still active after restore',
    );
    await expectThrows(
      () => freshDb.query(`UPDATE public.invoices SET status = 'active' WHERE id = $1`, [retailInvId]),
      /Cancelled bills are read-only/i,
      'guard_invoices_update still active after restore',
    );
    await freshDb.close();
  });

  await test('Whole-bill discount (proportional GST), round-off, catalogue pricing & standalone battery serials', async () => {
    // Employee calls API directly attempting to spoof price (Rs 1), GST (0%), HSN ('0000')
    // Server MUST ignore all client-sent price/GST/HSN and read from catalogue!
    const items = [
      {
        variant_id: variantId,
        colour_id: colId,
        qty: 1,
        unit_price_incl_paise: 100,   // SPOOFED! Must be ignored -> 6800000 from DB
        gst_rate_bps: 0,              // SPOOFED! Must be ignored -> 500 from DB
        hsn_sac_snapshot: '0000',     // SPOOFED! Must be ignored -> '8711' from DB
        discount_paise: 0,
        units: [{ chassis_no: 'CH-MIX-1', motor_no: 'MT-MIX-1', battery_no: 'BT-MIX-1', charger_no: 'CG-MIX-1' }],
      },
      {
        product_id: accessoryProductId,
        qty: 1,
        unit_price_incl_paise: 100,   // SPOOFED! Must be ignored -> 500000 from DB
        gst_rate_bps: 0,              // SPOOFED! Must be ignored -> 1800 from DB
        hsn_sac_snapshot: '9999',     // SPOOFED! Must be ignored -> '8714' from DB
        discount_paise: 0,
        units: [], // NO serial numbers even on RETAIL bill!
      },
    ];
    const res = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.create_invoice(
          $1, '901', '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 100003
        ) AS id`,
        [
          levId,
          JSON.stringify({ name: 'Mixed Buyer', phone: '9333333333', state_name: 'Telangana', state_code: '36' }),
          JSON.stringify(items),
        ],
      ),
    );
    const mixedInvId = res.rows[0].id;
    const inv = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT * FROM public.invoices WHERE id = $1`, [mixedInvId]),
    )).rows[0];
    assert.equal(Number(inv.bill_discount_paise), 100003);
    assert.equal(Number(inv.subtotal_incl_paise), 7199997);
    assert.equal(Number(inv.round_off_paise), 3);
    assert.equal(Number(inv.grand_total_paise), 7200000);
    assert.equal(Number(inv.taxable_total_paise) + Number(inv.tax_total_paise), Number(inv.subtotal_incl_paise));

    const savedItems = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT * FROM public.invoice_items WHERE invoice_id = $1 ORDER BY sort_order`, [mixedInvId]),
    )).rows;
    assert.equal(savedItems.length, 2);
    assert.equal(savedItems[0].line_type, 'vehicle');
    assert.equal(Number(savedItems[0].unit_price_incl_paise), 6800000);
    assert.equal(Number(savedItems[0].gst_rate_bps), 500);
    assert.equal(savedItems[0].hsn_sac_snapshot, '8711');
    assert.equal(savedItems[1].line_type, 'accessory');
    assert.equal(savedItems[1].product_id, accessoryProductId);
    assert.equal(savedItems[1].part_code_snapshot, 'ACC-01');
    assert.equal(Number(savedItems[1].unit_price_incl_paise), 500000);
    assert.equal(Number(savedItems[1].gst_rate_bps), 1800);
    assert.equal(savedItems[1].hsn_sac_snapshot, '8714');
    assert.equal(
      Number(savedItems[0].bill_discount_share_paise) + Number(savedItems[1].bill_discount_share_paise),
      100003,
    );

    // Admin changes catalogue price AND deactivates accessory product
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`UPDATE public.products SET retail_price_paise = 900000, dealer_price_paise = 750000, is_active = false WHERE id = $1`, [accessoryProductId]),
    );
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`UPDATE public.products SET retail_price_paise = 2400000, dealer_price_paise = 2100000 WHERE id = $1`, [batteryProductId]),
    );

    // Verify products audit_log captured INSERT & UPDATE
    const prodAudit = await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`SELECT action FROM public.audit_log WHERE entity_type = 'product' ORDER BY created_at`),
    );
    assert.ok(prodAudit.rows.some((r) => r.action === 'create'));
    assert.ok(prodAudit.rows.some((r) => r.action === 'update'));

    // Employee CANNOT modify products catalogue directly
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`UPDATE public.products SET retail_price_paise = 100 WHERE id = $1`, [batteryProductId]).then((r) => {
          if (r.affectedRows === 0) throw new Error('RLS blocked 0 rows');
        }),
      ),
      /RLS blocked/i,
      'employee update products price blocked',
    );

    // Edit bill keeping SAME bill type:
    //  - Existing lines keep their SAVED price (even after admin raised price & deactivated accessory!)
    //  - Discount > line total is rejected
    //  - Swapping catalogue item on existing line is rejected
    //  - New standalone battery line takes CURRENT catalogue price (2400000) & optional serial number
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.update_invoice($1, '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, NULL, 0)`,
          [
            mixedInvId,
            JSON.stringify({ name: 'Mixed Buyer', phone: '9333333333', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([
              { id: savedItems[1].id, qty: 1, discount_paise: 500001 }, // exceeds 500000!
            ]),
          ],
        ),
      ),
      /Discount exceeds line total/i,
      'discount exceeding line total rejected',
    );

    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.update_invoice($1, '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, NULL, 0)`,
          [
            mixedInvId,
            JSON.stringify({ name: 'Mixed Buyer', phone: '9333333333', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([
              { id: savedItems[1].id, product_id: batteryProductId, qty: 1, discount_paise: 0 },
            ]),
          ],
        ),
      ),
      /cannot swap product/i,
      'swapping product on existing line rejected',
    );

    await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.update_invoice($1, '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, NULL, 0)`,
        [
          mixedInvId,
          JSON.stringify({ name: 'Mixed Buyer', phone: '9333333333', state_name: 'Telangana', state_code: '36' }),
          JSON.stringify([
            {
              id: savedItems[0].id,
              qty: 1,
              unit_price_incl_paise: 1, // spoofed on edit -> ignored, keeps 6800000!
              discount_paise: 100000,
              units: [{ chassis_no: 'CH-MIX-1', motor_no: 'MT-MIX-1', battery_no: 'BT-MIX-1', charger_no: 'CG-MIX-1' }],
            },
            {
              id: savedItems[1].id,
              qty: 2,                    // employee changed qty 1 -> 2, keeps saved 500000 (not new 900000!)
              discount_paise: 0,
            },
            {
              product_id: batteryProductId, // NEW line -> takes CURRENT retail price 2400000!
              qty: 1,
              unit_price_incl_paise: 500,   // spoofed -> ignored!
              discount_paise: 0,
              serial_no_snapshot: 'BAT-SN-777',
            },
          ]),
        ],
      ),
    );

    const editedItems = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT * FROM public.invoice_items WHERE invoice_id = $1 ORDER BY sort_order`, [mixedInvId]),
    )).rows;
    assert.equal(editedItems.length, 3);
    assert.equal(Number(editedItems[0].unit_price_incl_paise), 6800000);
    assert.equal(Number(editedItems[0].discount_paise), 100000);
    assert.equal(Number(editedItems[1].unit_price_incl_paise), 500000); // kept old saved price!
    assert.equal(Number(editedItems[1].qty), 2);
    assert.equal(editedItems[2].line_type, 'battery');
    assert.equal(Number(editedItems[2].unit_price_incl_paise), 2400000); // current catalogue price!
    assert.equal(editedItems[2].serial_no_snapshot, 'BAT-SN-777');

    // Re-activate accessory so bill-type switch retail -> dealer re-prices ALL lines to current dealer price
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`UPDATE public.products SET is_active = true WHERE id = $1`, [accessoryProductId]),
    );
    // Switching retail -> dealer WITHOUT GSTIN must be rejected
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.update_invoice($1, '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, NULL, 0)`,
          [
            mixedInvId,
            JSON.stringify({ name: 'Mixed Buyer', phone: '9333333333', state_name: 'Telangana', state_code: '36' }),
            JSON.stringify([
              { id: editedItems[0].id, qty: 1, discount_paise: 0 },
              { id: editedItems[1].id, qty: 1, discount_paise: 0 },
              { id: editedItems[2].id, qty: 1, discount_paise: 0 },
            ]),
          ],
        ),
      ),
      /GSTIN is required for dealer bills/i,
      'switching retail to dealer without GSTIN rejected',
    );
    await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.update_invoice($1, '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, NULL, 0)`,
        [
          mixedInvId,
          JSON.stringify({ name: 'Mixed Buyer', phone: '9333333333', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
          JSON.stringify([
            { id: editedItems[0].id, qty: 1, discount_paise: 0 },
            { id: editedItems[1].id, qty: 1, discount_paise: 0 },
            { id: editedItems[2].id, qty: 1, discount_paise: 0 },
          ]),
        ],
      ),
    );
    const dealerItems = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT unit_price_incl_paise FROM public.invoice_items WHERE invoice_id = $1 ORDER BY sort_order`, [mixedInvId]),
    )).rows;
    assert.equal(Number(dealerItems[0].unit_price_incl_paise), 6200000); // current variant dealer price
    assert.equal(Number(dealerItems[1].unit_price_incl_paise), 750000);  // current accessory dealer price
    assert.equal(Number(dealerItems[2].unit_price_incl_paise), 2100000); // current battery dealer price
  });

  await test('Dealer bill accepts optional partial serials, blocks duplicate chassis & preserves serials across edits', async () => {
    const cust = { name: 'Dealer Serial Buyer', shop_name: 'EV Trade', phone: '9444444444', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' };
    const createRes = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.create_invoice($1, '950', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 0) AS id`,
        [
          levId,
          JSON.stringify(cust),
          JSON.stringify([{
            variant_id: variantId,
            qty: 2,
            discount_paise: 0,
            units: [{ chassis_no: 'CH-DLR-950', motor_no: 'MT-DLR-950', battery_no: '', charger_no: '' }],
          }]),
        ],
      ),
    );
    const dealerInvId = createRes.rows[0].id;
    const savedLine = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT id FROM public.invoice_items WHERE invoice_id = $1`, [dealerInvId]),
    )).rows[0];
    const units1 = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT chassis_no, motor_no, battery_no, charger_no FROM public.invoice_vehicle_units WHERE invoice_id = $1`, [dealerInvId]),
    )).rows;
    assert.equal(units1.length, 1);
    assert.equal(units1[0].chassis_no, 'CH-DLR-950');
    assert.equal(units1[0].motor_no, 'MT-DLR-950');
    assert.equal(units1[0].battery_no, '');
    assert.equal(units1[0].charger_no, '');

    // Duplicate active chassis on another dealer bill MUST still be blocked
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LM_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '951', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 0)`,
          [
            lmId,
            JSON.stringify({ name: 'Other Dealer', phone: '9555555555', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
            JSON.stringify([{
              variant_id: voltVariantId,
              qty: 1,
              discount_paise: 0,
              units: [{ chassis_no: 'ch-dlr-950', motor_no: '', battery_no: '', charger_no: '' }],
            }]),
          ],
        ),
      ),
      /already used on active bill/i,
      'duplicate chassis blocked on dealer bill',
    );

    // Editing dealer bill keeps saved serial numbers
    await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.update_invoice($1, '2026-12-23', 'dealer', $2::jsonb, 'Terms', 'Updated', $3::jsonb, NULL, 0)`,
        [
          dealerInvId,
          JSON.stringify(cust),
          JSON.stringify([{
            id: savedLine.id,
            qty: 2,
            discount_paise: 10000,
            units: [{ chassis_no: 'CH-DLR-950', motor_no: 'MT-DLR-950', battery_no: '', charger_no: '' }],
          }]),
        ],
      ),
    );
    const units2 = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT chassis_no, motor_no FROM public.invoice_vehicle_units WHERE invoice_id = $1`, [dealerInvId]),
    )).rows;
    assert.equal(units2.length, 1);
    assert.equal(units2[0].chassis_no, 'CH-DLR-950');
    assert.equal(units2[0].motor_no, 'MT-DLR-950');
  });

  await test('Storage bucket product-images is private with JPG/PNG/WebP, 2 MB limit & admin-only writes', async () => {
    const bucket = (await db.query(`SELECT * FROM storage.buckets WHERE id = 'product-images'`)).rows[0];
    assert.equal(bucket.public, false);
    assert.equal(Number(bucket.file_size_limit), 2097152);
    assert.deepEqual(bucket.allowed_mime_types, ['image/jpeg', 'image/png', 'image/webp']);

    // Admin can upload JPG/PNG/WebP
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('product-images', 'products/test.webp')`),
    );
    // Non-image extension blocked even for admin
    await expectThrows(
      () => asRole(db, 'authenticated', ADMIN_ID, () =>
        db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('product-images', 'products/evil.svg')`),
      ),
      /row-level security/i,
      'svg upload blocked',
    );
    // Employee can SELECT but CANNOT INSERT/UPDATE/DELETE
    const seen = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'product-images'`),
    );
    assert.equal(seen.rows.length, 1);
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('product-images', 'products/emp.png')`),
      ),
      /row-level security/i,
      'employee storage upload blocked',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`DELETE FROM storage.objects WHERE bucket_id = 'product-images'`).then((r) => {
          if (r.affectedRows === 0) throw new Error('RLS blocked 0 rows');
        }),
      ),
      /RLS blocked/i,
      'employee storage delete blocked',
    );
    // anon cannot read storage.objects
    await expectThrows(
      () => asRole(db, 'anon', '', () =>
        db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'product-images'`),
      ),
      /permission denied/i,
      'anon storage select blocked',
    );
  });

  await test('Customer GSTIN rules: mandatory on dealer, optional on retail, 15-char format, mismatch allowed', async () => {
    const vLine = JSON.stringify([{ variant_id: voltVariantId, qty: 1, discount_paise: 0, units: [] }]);
    // Dealer create without GSTIN -> rejected
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '960', '2026-12-26', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 0)`,
          [levId, JSON.stringify({ name: 'No GSTIN Dealer', state_name: 'Telangana', state_code: '36' }), vLine],
        ),
      ),
      /GSTIN is required for dealer bills/i,
      'dealer create without GSTIN rejected',
    );
    // Dealer create with invalid GSTIN -> rejected
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '961', '2026-12-26', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 0)`,
          [levId, JSON.stringify({ name: 'Bad GSTIN Dealer', state_name: 'Telangana', state_code: '36', gstin: 'BAD123' }), vLine],
        ),
      ),
      /Invalid GSTIN format/i,
      'dealer create with invalid GSTIN rejected',
    );
    // Retail create with invalid GSTIN -> rejected
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.create_invoice($1, '962', '2026-12-26', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 0)`,
          [
            levId,
            JSON.stringify({ name: 'Bad GSTIN Retail', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z' }),
            JSON.stringify([{
              variant_id: voltVariantId, qty: 1, discount_paise: 0,
              units: [{ chassis_no: 'CH-GST-BAD', motor_no: 'M1', battery_no: 'B1', charger_no: 'C1' }],
            }]),
          ],
        ),
      ),
      /Invalid GSTIN format/i,
      'retail create with invalid GSTIN rejected',
    );
    // Retail create WITH valid GSTIN (different state code 29 vs PoS 36) -> allowed & GST stays CGST+SGST per PoS 36
    const retGstinId = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.create_invoice($1, '963', '2026-12-26', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 0) AS id`,
        [
          levId,
          JSON.stringify({
            name: 'Firm Retail Buyer',
            shop_name: 'Sri Sai Enterprises',
            state_name: 'Telangana',
            state_code: '36',
            gstin: '29abcde1234f1z5',
          }),
          JSON.stringify([{
            variant_id: voltVariantId, qty: 1, discount_paise: 0,
            units: [{ chassis_no: 'CH-GST-OK', motor_no: 'M2', battery_no: 'B2', charger_no: 'C2' }],
          }]),
        ],
      ),
    )).rows[0].id;
    const retInv = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT customer_gstin, customer_shop_name, supply_type, cgst_total_paise, sgst_total_paise, igst_total_paise FROM public.invoices WHERE id = $1`, [retGstinId]),
    )).rows[0];
    assert.equal(retInv.customer_gstin, '29ABCDE1234F1Z5');
    assert.equal(retInv.customer_shop_name, 'Sri Sai Enterprises');
    assert.equal(retInv.supply_type, 'intra'); // PoS 36 matches seller state 36 -> CGST+SGST unchanged!
    assert.ok(Number(retInv.cgst_total_paise) > 0 && Number(retInv.sgst_total_paise) > 0);
    assert.equal(Number(retInv.igst_total_paise), 0);

    // Editing a dealer bill removing GSTIN -> rejected
    const dlrId = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(
        `SELECT public.create_invoice($1, '964', '2026-12-26', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb, 0) AS id`,
        [levId, JSON.stringify({ name: 'Valid Dealer', state_name: 'Karnataka', state_code: '29', gstin: '29ABCDE1234F1Z5' }), vLine],
      ),
    )).rows[0].id;
    const dlrInv = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT supply_type, igst_total_paise, cgst_total_paise FROM public.invoices WHERE id = $1`, [dlrId]),
    )).rows[0];
    assert.equal(dlrInv.supply_type, 'inter'); // PoS 29 != seller 36 -> IGST unchanged!
    assert.ok(Number(dlrInv.igst_total_paise) > 0 && Number(dlrInv.cgst_total_paise) === 0);
    const dlrLineId = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT id FROM public.invoice_items WHERE invoice_id = $1`, [dlrId]),
    )).rows[0].id;
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(
          `SELECT public.update_invoice($1, '2026-12-26', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, NULL, 0)`,
          [
            dlrId,
            JSON.stringify({ name: 'Valid Dealer', state_name: 'Karnataka', state_code: '29', gstin: '' }),
            JSON.stringify([{ id: dlrLineId, qty: 1, discount_paise: 0 }]),
          ],
        ),
      ),
      /GSTIN is required for dealer bills/i,
      'editing dealer bill to clear GSTIN rejected',
    );
  });

  await test('All migrations #2–#6 run cleanly in chronological order', async () => {
    await db.exec(guardsMigSql);
    for (const file of [
      '20261223_bill_discount_roundoff_and_items.sql',
      '20261223_server_side_paging_and_aggregates.sql',
      '20261223_products_catalog_and_pricing.sql',
      '20261226_gstin_validation.sql',
    ]) {
      const sql = fs.readFileSync(path.join(rootDir, 'supabase', 'migrations', file), 'utf8');
      await db.exec(sql);
    }
  });

  await test('Server-side paging, chassis search, customers, dashboard & backup handle >1000 rows without truncation', async () => {
    const { db: bigDb, levId: bLevId, lmId: bLmId } = await createTestDb(true);

    // Seed 1,050 customers + 1,050 LEV invoices (1,040 active + 10 cancelled) + 5 active LM invoices
    // Plus a distinct oldest active bill with chassis CH-OLDEST-1050 beyond row #1000,
    // an accessory line (qty 5) that must NOT count as vehicles_sold,
    // and two vehicle models with inverted qty vs sales to verify by_model sorts by sales_paise DESC.
    await bigDb.query(`
      WITH custs AS (
        INSERT INTO public.customers (company_id, customer_type, name, phone, state_name, state_code)
        SELECT
          $1,
          'retail',
          'Customer ' || g,
          '90000' || lpad(g::text, 5, '0'),
          'Telangana',
          '36'
        FROM generate_series(1, 1050) AS g
        RETURNING id, name, phone
      ),
      numbered AS (
        SELECT
          id,
          name,
          phone,
          substring(name FROM '[0-9]+$')::int AS n
        FROM custs
      ),
      invs AS (
        INSERT INTO public.invoices (
          company_id, invoice_prefix_snapshot, invoice_number_seq, invoice_number,
          invoice_date, invoice_type, status, customer_id,
          company_name_snapshot, company_address_snapshot, company_gstin_snapshot,
          company_state_name_snapshot, company_state_code_snapshot, company_logo_mode_snapshot,
          customer_name, customer_phone, place_of_supply_state, place_of_supply_code, supply_type,
          items_gross_paise, items_discount_paise, subtotal_incl_paise,
          taxable_total_paise, tax_total_paise, grand_total_paise,
          amount_paid_paise, balance_due_paise,
          created_at
        )
        SELECT
          $1,
          'LEV-',
          (5000 + n)::text,
          'LEV-' || (5000 + n)::text,
          CASE WHEN n = 1 THEN DATE '2026-10-01' ELSE DATE '2026-11-01' + ((n % 20)) END,
          'retail',
          'active',
          id,
          'LUCKY ELECTRIC VEHICLES', 'Ballepalli, Khammam', '36BCQPG3649N1ZX',
          'Telangana', '36', 'full',
          name, phone, 'Telangana', '36', 'intra',
          CASE WHEN n > 1040 THEN 5000000 ELSE 1000000 END,
          0,
          CASE WHEN n > 1040 THEN 5000000 ELSE 1000000 END,
          CASE WHEN n > 1040 THEN 4761905 ELSE 952381 END,
          CASE WHEN n > 1040 THEN 238095 ELSE 47619 END,
          CASE WHEN n > 1040 THEN 5000000 ELSE 1000000 END,
          CASE WHEN n > 1040 THEN 0 ELSE 600000 END,
          CASE WHEN n > 1040 THEN 0 ELSE 400000 END,
          TIMESTAMPTZ '2026-11-01 00:00:00+00' + (n || ' seconds')::interval
        FROM numbered
        RETURNING id, invoice_number_seq, status
      ),
      items AS (
        INSERT INTO public.invoice_items (
          invoice_id, company_id, sort_order, line_type,
          model_name_snapshot, hsn_sac_snapshot, gst_rate_bps,
          qty, unit_price_incl_paise, discount_paise,
          line_total_incl_paise, taxable_paise, tax_total_paise
        )
        SELECT
          id,
          $1,
          0,
          'vehicle',
          CASE WHEN invoice_number_seq = '5001' THEN 'BBM Flagship' ELSE 'BBM Volt' END,
          '8711',
          500,
          CASE WHEN invoice_number_seq = '5001' THEN 1 ELSE 1 END,
          CASE WHEN invoice_number_seq::int > 6040 THEN 5000000 ELSE 1000000 END,
          0,
          CASE WHEN invoice_number_seq::int > 6040 THEN 5000000 ELSE 1000000 END,
          CASE WHEN invoice_number_seq::int > 6040 THEN 4761905 ELSE 952381 END,
          CASE WHEN invoice_number_seq::int > 6040 THEN 238095 ELSE 47619 END
        FROM invs
        RETURNING id, invoice_id, model_name_snapshot
      )
      INSERT INTO public.invoice_vehicle_units (
        invoice_item_id, invoice_id, company_id, unit_index,
        chassis_no, motor_no, battery_no, charger_no, is_active_invoice
      )
      SELECT id, invoice_id, $1, 1, 'CH-OLDEST-1050', 'M-OLD', 'B-OLD', 'C-OLD', true
      FROM items
      WHERE model_name_snapshot = 'BBM Flagship';
    `, [bLevId]);

    // Cancel the last 10 bills via real admin cancel_invoice() RPC
    const toCancel = (await bigDb.query(
      `SELECT id FROM public.invoices WHERE company_id = $1 AND invoice_number_seq::int > 6040`,
      [bLevId],
    )).rows;
    await asRole(bigDb, 'authenticated', ADMIN_ID, async () => {
      for (const row of toCancel) {
        await bigDb.query(`SELECT public.cancel_invoice($1, 'Test cancel')`, [row.id]);
      }
    });

    // Add 1 accessory line (qty 5) on LEV-5002 — must NOT be counted in vehicles_sold or by_model
    await bigDb.query(`
      INSERT INTO public.invoice_items (
        invoice_id, company_id, sort_order, line_type,
        model_name_snapshot, hsn_sac_snapshot, gst_rate_bps,
        qty, unit_price_incl_paise, discount_paise,
        line_total_incl_paise, taxable_paise, tax_total_paise
      )
      SELECT id, $1, 1, 'accessory', 'Helmet', '8714', 1800, 5, 100000, 0, 500000, 423729, 76271
      FROM public.invoices WHERE company_id = $1 AND invoice_number_seq = '5002';
    `, [bLevId]);

    // Add 5 active LM invoices for cross-company isolation check
    await bigDb.query(`
      INSERT INTO public.invoices (
        company_id, invoice_prefix_snapshot, invoice_number_seq, invoice_number,
        invoice_date, invoice_type, status,
        company_name_snapshot, company_address_snapshot, company_gstin_snapshot,
        company_state_name_snapshot, company_state_code_snapshot, company_logo_mode_snapshot,
        customer_name, place_of_supply_state, place_of_supply_code, supply_type,
        items_gross_paise, items_discount_paise, subtotal_incl_paise,
        taxable_total_paise, tax_total_paise, grand_total_paise,
        amount_paid_paise, balance_due_paise
      )
      SELECT
        $1, 'LM-', g::text, 'LM-' || g::text,
        DATE '2026-11-15', 'dealer', 'active',
        'LUCKY MOTORS', 'Alkapuri, Karimnagar', '36CMQPG5361N1ZE',
        'Telangana', '36', 'emblem',
        'LM Buyer ' || g, 'Telangana', '36', 'intra',
        2000000, 0, 2000000, 1904762, 95238, 2000000, 2000000, 0
      FROM generate_series(1, 5) AS g;
    `, [bLmId]);

    // 1. search_invoices: exact totals + deep page + chassis past row 1000 + company isolation
    const page1 = (await asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
      bigDb.query(`SELECT public.search_invoices($1, '', 'all', 'all', false, NULL, NULL, 50, 0) AS res`, [bLevId]),
    )).rows[0].res;
    assert.equal(Number(page1.total_count), 1050);
    assert.equal(Number(page1.active_count), 1040);
    assert.equal(Number(page1.cancelled_count), 10);
    assert.equal(Number(page1.active_sales_paise), 1040 * 1000000);
    assert.equal(Number(page1.pending_balance_paise), 1040 * 400000);
    assert.equal(page1.rows.length, 50);

    const deepPage = (await asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
      bigDb.query(`SELECT public.search_invoices($1, '', 'all', 'all', false, NULL, NULL, 50, 1000) AS res`, [bLevId]),
    )).rows[0].res;
    assert.equal(deepPage.rows.length, 50);
    const p1Ids = new Set(page1.rows.map((r) => r.id));
    assert.ok(deepPage.rows.every((r) => !p1Ids.has(r.id)));

    const chassisHit = (await asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
      bigDb.query(`SELECT public.search_invoices($1, 'ch-oldest-1050', 'all', 'all', false, NULL, NULL, 50, 0) AS res`, [bLevId]),
    )).rows[0].res;
    assert.equal(Number(chassisHit.total_count), 1);
    assert.equal(chassisHit.rows[0].invoice_number, 'LEV-5001');

    await expectThrows(
      () => asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
        bigDb.query(`SELECT public.search_invoices($1, '', 'all', 'all', false, NULL, NULL, 50, 0)`, [bLmId]),
      ),
      /do not have access/i,
      'employee cannot search other company invoices',
    );

    // 2. get_customers_summary: paging & exact per-customer aggregates past 1000 rows
    const custPage = (await asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
      bigDb.query(`SELECT public.get_customers_summary($1, '', 50, 1000) AS res`, [bLevId]),
    )).rows[0].res;
    assert.equal(Number(custPage.total_count), 1050);
    assert.equal(custPage.rows.length, 50);

    const custSearch = (await asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
      bigDb.query(`SELECT public.get_customers_summary($1, '9000000001', 50, 0) AS res`, [bLevId]),
    )).rows[0].res;
    assert.equal(Number(custSearch.total_count), 1);
    assert.equal(Number(custSearch.rows[0].active_count), 1);
    assert.equal(Number(custSearch.rows[0].total_sales_paise), 1000000);
    assert.equal(Number(custSearch.rows[0].pending_paise), 400000);

    // 3. get_dashboard_summary: exact SQL aggregates excluding cancelled, accessories & other company
    const empDash = (await asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
      bigDb.query(`SELECT public.get_dashboard_summary(14) AS res`),
    )).rows[0].res;
    assert.equal(Number(empDash.kpis.active_bills), 1040);
    assert.equal(Number(empDash.kpis.total_sales_paise), 1040 * 1000000);
    assert.equal(Number(empDash.kpis.collected_paise), 1040 * 600000);
    assert.equal(Number(empDash.kpis.pending_paise), 1040 * 400000);
    assert.equal(Number(empDash.kpis.vehicles_sold), 1040);
    assert.equal(empDash.by_company.length, 1);
    assert.equal(empDash.by_day.length, 14);
    assert.equal(empDash.by_model[0].model, 'BBM Volt');
    assert.equal(Number(empDash.by_model[0].qty), 1039);
    assert.equal(empDash.by_model[1].model, 'BBM Flagship');
    assert.equal(Number(empDash.by_model[1].qty), 1);

    const adminDash = (await asRole(bigDb, 'authenticated', ADMIN_ID, () =>
      bigDb.query(`SELECT public.get_dashboard_summary(14) AS res`),
    )).rows[0].res;
    assert.equal(Number(adminDash.kpis.active_bills), 1045);
    assert.equal(adminDash.by_company.length, 2);

    // 4. export_backup_page: page all 1,055 invoices in chunks of 500 with zero duplicates or gaps
    const seenInvIds = new Set();
    let offset = 0;
    let totalInvs = 0;
    let pages = 0;
    while (true) {
      const p = (await asRole(bigDb, 'authenticated', ADMIN_ID, () =>
        bigDb.query(`SELECT public.export_backup_page('invoices', 500, $1) AS res`, [offset]),
      )).rows[0].res;
      totalInvs = Number(p.total_count);
      pages += 1;
      for (const r of p.rows) {
        assert.ok(!seenInvIds.has(r.id), `duplicate invoice id in paged export: ${r.id}`);
        seenInvIds.add(r.id);
      }
      offset += p.rows.length;
      if (p.rows.length === 0 || offset >= totalInvs) break;
    }
    assert.equal(totalInvs, 1055);
    assert.equal(seenInvIds.size, 1055);
    assert.equal(pages, 3);

    // mark_backup_completed updates last_backup_at and logs 'backup' in audit_log
    await asRole(bigDb, 'authenticated', ADMIN_ID, () =>
      bigDb.query(`SELECT public.mark_backup_completed()`),
    );
    const bkAudit = await asRole(bigDb, 'authenticated', ADMIN_ID, () =>
      bigDb.query(`SELECT action FROM public.audit_log WHERE action = 'backup'`),
    );
    assert.equal(bkAudit.rows.length, 1);

    // Security checks on all 5 new RPCs
    await expectThrows(
      () => asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
        bigDb.query(`SELECT public.export_backup_page('invoices', 100, 0)`),
      ),
      /Only admin/i,
      'employee export_backup_page',
    );
    await expectThrows(
      () => asRole(bigDb, 'authenticated', ADMIN_ID, () =>
        bigDb.query(`SELECT public.export_backup_page('pg_shadow', 100, 0)`),
      ),
      /Invalid backup table name/i,
      'export_backup_page table allowlist',
    );
    await expectThrows(
      () => asRole(bigDb, 'authenticated', EMP_LEV_ID, () =>
        bigDb.query(`SELECT public.mark_backup_completed()`),
      ),
      /Only admin/i,
      'employee mark_backup_completed',
    );
    for (const [label, sql] of [
      ['anon search_invoices', `SELECT public.search_invoices(NULL, '', 'all', 'all', false, NULL, NULL, 10, 0)`],
      ['anon get_customers_summary', `SELECT public.get_customers_summary('${bLevId}'::uuid, '', 10, 0)`],
      ['anon get_dashboard_summary', `SELECT public.get_dashboard_summary(14)`],
      ['anon export_backup_page', `SELECT public.export_backup_page('invoices', 10, 0)`],
      ['anon mark_backup_completed', `SELECT public.mark_backup_completed()`],
    ]) {
      await expectThrows(
        () => asRole(bigDb, 'anon', '', () => bigDb.query(sql)),
        /permission denied/i,
        label,
      );
    }

    await bigDb.close();
  });

  await test('Migration pauses safely and reports existing numeric serial clashes without dropping data', async () => {
    const { db: clashDb, levId: cLevId } = await createTestDb(true);
    // Drop numeric index to simulate an old DB that already had both '0042' and '42'
    await clashDb.exec(`DROP INDEX IF EXISTS public.uq_invoices_company_seq_numeric;`);
    await clashDb.query(`
      INSERT INTO public.invoices (
        company_id, invoice_prefix_snapshot, invoice_number_seq, invoice_number,
        invoice_date, invoice_type, status,
        company_name_snapshot, company_address_snapshot, company_gstin_snapshot,
        company_state_name_snapshot, company_state_code_snapshot, company_logo_mode_snapshot,
        customer_name, place_of_supply_state, place_of_supply_code, supply_type,
        items_gross_paise, items_discount_paise, subtotal_incl_paise,
        taxable_total_paise, tax_total_paise, grand_total_paise
      ) VALUES
      ($1, 'LEV-', '0042', 'LEV-0042', '2026-12-01', 'dealer', 'active', 'LEV', 'Khm', '36X', 'Telangana', '36', 'full', 'A', 'Telangana', '36', 'intra', 10000, 0, 10000, 9524, 476, 10000),
      ($1, 'LEV-', '42',   'LEV-42',   '2026-12-02', 'dealer', 'active', 'LEV', 'Khm', '36X', 'Telangana', '36', 'full', 'B', 'Telangana', '36', 'intra', 10000, 0, 10000, 9524, 476, 10000);
    `, [cLevId]);

    await expectThrows(
      () => clashDb.exec(guardsMigSql),
      /numeric invoice serial clash/i,
      'migration detects 0042 vs 42 clash and aborts cleanly',
    );
    await clashDb.exec(`ROLLBACK;`);
    // Confirm NO data was dropped
    const stillThere = await clashDb.query(`SELECT count(*)::int AS c FROM public.invoices`);
    assert.equal(stillThere.rows[0].c, 2);
    await clashDb.close();
  });

  await test('anon and save_invoice_internal permissions are locked', async () => {
    await expectThrows(
      () => asRole(db, 'anon', '', () => db.query(`SELECT public.export_backup_json()`)),
      /permission denied/i,
      'anon export_backup_json',
    );
    await expectThrows(
      () => asRole(db, 'anon', '', () => db.query(`SELECT * FROM public.check_invoice_seq_in_use($1, '42')`, [levId])),
      /permission denied/i,
      'anon check_invoice_seq_in_use',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`SELECT public.save_invoice_internal(NULL, $1, '99', '2026-12-23', 'dealer', '{}'::jsonb, '', '', '[]'::jsonb, '[]'::jsonb, 0)`, [levId]),
      ),
      /permission denied/i,
      'direct save_invoice_internal',
    );
  });

  console.log(`\nAll ${passed} Lucky Billing v2 PostgreSQL security & business-rule tests passed!`);
  await db.close();
}

runSuite().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
