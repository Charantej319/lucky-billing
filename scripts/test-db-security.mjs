import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const schemaSql = fs.readFileSync(path.join(rootDir, 'supabase', 'schema.sql'), 'utf8');

const ADMIN_ID = '00000000-0000-0000-0000-000000000001';
const EMP_LEV_ID = '00000000-0000-0000-0000-000000000002';
const EMP_LM_ID = '00000000-0000-0000-0000-000000000003';
const INACTIVE_ID = '00000000-0000-0000-0000-000000000004';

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
`;

async function createTestDb() {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  const sanitized = schemaSql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sanitized);

  await db.exec(`
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${ADMIN_ID}', 'admin@lucky.test', '{"full_name":"Admin"}'),
      ('${EMP_LEV_ID}', 'emp.lev@lucky.test', '{"full_name":"LEV Staff"}'),
      ('${EMP_LM_ID}', 'emp.lm@lucky.test', '{"full_name":"LM Staff"}'),
      ('${INACTIVE_ID}', 'inactive@lucky.test', '{"full_name":"Inactive"}');

    UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN_ID}';
    UPDATE public.profiles SET is_active = false WHERE id = '${INACTIVE_ID}';

    INSERT INTO public.user_companies (user_id, company_id)
    SELECT '${EMP_LEV_ID}', id FROM public.companies WHERE invoice_prefix = 'LEV-';

    INSERT INTO public.user_companies (user_id, company_id)
    SELECT '${EMP_LM_ID}', id FROM public.companies WHERE invoice_prefix = 'LM-';
  `);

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
  const { db, levId, lmId } = await createTestDb();

  await test('All 11 BBM/Bahubali models and 2 companies with 5 starting terms are seeded', async () => {
    const mRes = await db.query(`SELECT name FROM public.vehicle_models ORDER BY name`);
    assert.equal(mRes.rows.length, 11);
    const cRes = await db.query(`SELECT invoice_prefix, default_terms FROM public.companies`);
    assert.equal(cRes.rows.length, 2);
    assert.ok(cRes.rows[0].default_terms.includes('Water servicing is strictly prohibited'));
  });

  // Admin creates battery/variant with prices
  const modelId = (await db.query(`SELECT id FROM public.vehicle_models WHERE name = 'BBM Sportz Plus'`)).rows[0].id;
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

  // Test: Retail bill with 2 vehicles, leading zeros '0042', exact Prompt 4 tax math
  let retailInvId;
  await test('Retail bill with 2 vehicles saves atomically, preserves leading zeros, calculates exact GST', async () => {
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
    const customer = {
      name: 'Ravi Kumar',
      phone: '9876543210',
      address: 'Khammam',
      state_name: 'Telangana',
      state_code: '36',
    };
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
    assert.equal(Number(inv.grand_total_paise), 13600000); // 2 * 68000
    assert.equal(Number(inv.taxable_total_paise), 12952381);
    assert.equal(Number(inv.amount_paid_paise), 11000000);
    assert.equal(Number(inv.balance_due_paise), 2600000);

    const units = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT chassis_no FROM public.invoice_vehicle_units WHERE invoice_id = $1 ORDER BY unit_index`, [retailInvId]),
    );
    assert.deepEqual(units.rows.map((u) => u.chassis_no), ['CH-1001', 'CH-1002']);
  });

  await test('Prompt 4 exact single-unit test: 68000 at 5% -> taxable 64761.90, CGST 1619.05, SGST 1619.05', async () => {
    const res = await asRole(db, 'authenticated', EMP_LM_ID, () =>
      db.query(
        `SELECT public.create_invoice($1, '01', '2026-12-23', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb) AS id`,
        [
          lmId,
          JSON.stringify({ name: 'Dealer One', shop_name: 'EV Hub', phone: '9000000001', state_name: 'Telangana', state_code: '36', gstin: '36ABCDE1234F1Z5' }),
          JSON.stringify([{ model_name_snapshot: 'BBM Volt', hsn_sac_snapshot: '8711', gst_rate_bps: 500, qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, units: [] }]),
        ],
      ),
    );
    const inv = (await asRole(db, 'authenticated', EMP_LM_ID, () =>
      db.query(`SELECT taxable_total_paise, cgst_total_paise, sgst_total_paise, igst_total_paise FROM public.invoices WHERE id = $1`, [res.rows[0].id]),
    )).rows[0];
    assert.equal(Number(inv.taxable_total_paise), 6476190);
    assert.equal(Number(inv.cgst_total_paise), 161905);
    assert.equal(Number(inv.sgst_total_paise), 161905);
    assert.equal(Number(inv.igst_total_paise), 0);
  });

  await test('Duplicate active chassis number is BLOCKED across both companies', async () => {
    await expectThrows(
      () =>
        asRole(db, 'authenticated', EMP_LM_ID, () =>
          db.query(
            `SELECT public.create_invoice($1, '02', '2026-12-23', 'retail', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
            [
              lmId,
              JSON.stringify({ name: 'Buyer', phone: '9111111111', state_name: 'Telangana', state_code: '36' }),
              JSON.stringify([{
                model_name_snapshot: 'BBM Volt', hsn_sac_snapshot: '8711', gst_rate_bps: 500, qty: 1,
                unit_price_incl_paise: 6800000, discount_paise: 0,
                units: [{ chassis_no: 'ch-1001', motor_no: 'M9', battery_no: 'B9', charger_no: 'C9' }],
              }]),
            ],
          ),
        ),
      /already used on active bill/i,
      'duplicate chassis across companies',
    );
  });

  await test('Employee can record a later payment via add_payment RPC', async () => {
    await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT public.add_payment($1, '2026-12-24', 'upi', 2600000, 0, 0, '', 'UPI-FINAL', 'Balance cleared')`, [retailInvId]),
    );
    const inv = (await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT amount_paid_paise, balance_due_paise FROM public.invoices WHERE id = $1`, [retailInvId]),
    )).rows[0];
    assert.equal(Number(inv.amount_paid_paise), 13600000);
    assert.equal(Number(inv.balance_due_paise), 0);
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
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`SELECT public.cancel_invoice($1, 'Hack')`, [retailInvId]),
      ),
      /Only admin can cancel/i,
      'employee cancel',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`DELETE FROM public.invoices WHERE id = $1`, [retailInvId]),
      ),
      /permission denied/i,
      'employee delete invoice',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`UPDATE public.invoices SET status = 'cancelled' WHERE id = $1`, [retailInvId]),
      ),
      /permission denied/i,
      'employee direct status update',
    );
    const other = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT * FROM public.invoices WHERE company_id = $1`, [lmId]),
    );
    assert.equal(other.rows.length, 0);
  });

  await test('Employee CANNOT read, edit, or delete audit_log; Admin can read only', async () => {
    const empLog = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT * FROM public.audit_log`),
    );
    assert.equal(empLog.rows.length, 0);

    const adminLog = await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`SELECT action FROM public.audit_log ORDER BY created_at`),
    );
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

  await test('Admin cancels bill: number CANNOT be reused, chassis IS freed, backup RPC works', async () => {
    await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`SELECT public.cancel_invoice($1, 'Wrong model')`, [retailInvId]),
    );

    // Cancelled invoice number LEV-0042 cannot be reused
    await expectThrows(
      () =>
        asRole(db, 'authenticated', EMP_LEV_ID, () =>
          db.query(
            `SELECT public.create_invoice($1, '0042', '2026-12-24', 'dealer', $2::jsonb, 'Terms', '', $3::jsonb, '[]'::jsonb)`,
            [
              levId,
              JSON.stringify({ name: 'Reuse', phone: '9222222222', state_name: 'Telangana', state_code: '36' }),
              JSON.stringify([{ model_name_snapshot: 'BBM Volt', hsn_sac_snapshot: '8711', gst_rate_bps: 500, qty: 1, unit_price_incl_paise: 6800000, discount_paise: 0, units: [] }]),
            ],
          ),
        ),
      /already used|cannot be reused/i,
      'reuse cancelled invoice number',
    );

    // Chassis CH-1001 IS now available again on a new invoice number
    const check = await asRole(db, 'authenticated', EMP_LEV_ID, () =>
      db.query(`SELECT public.check_chassis_in_use('CH-1001', NULL) AS used`),
    );
    assert.equal(check.rows[0].used, false);

    // Non-admin cannot export backup; admin can
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () => db.query(`SELECT public.export_backup_json()`)),
      /Only admin/i,
      'employee backup export',
    );
    const bak = await asRole(db, 'authenticated', ADMIN_ID, () =>
      db.query(`SELECT public.export_backup_json() AS data`),
    );
    assert.equal(bak.rows[0].data.version, '2.0');
    assert.ok(bak.rows[0].data.tables.vehicle_models.length === 11);
  });

  await test('anon and save_invoice_internal permissions are locked', async () => {
    await expectThrows(
      () => asRole(db, 'anon', '', () => db.query(`SELECT public.export_backup_json()`)),
      /permission denied/i,
      'anon export_backup_json',
    );
    await expectThrows(
      () => asRole(db, 'authenticated', EMP_LEV_ID, () =>
        db.query(`SELECT public.save_invoice_internal(NULL, $1, '99', '2026-12-23', 'dealer', '{}'::jsonb, '', '', '[]'::jsonb, '[]'::jsonb)`, [levId]),
      ),
      /permission denied/i,
      'direct save_invoice_internal',
    );
  });

  await test('Additive mileage + UPI QR migration SQL runs idempotently', async () => {
    const migSql = fs.readFileSync(
      path.join(rootDir, 'supabase', 'migrations', '20261223_add_mileage_and_upi_qr.sql'),
      'utf8',
    );
    await db.exec(migSql);
  });

  console.log(`\nAll ${passed} Lucky Billing v2 PostgreSQL security & business-rule tests passed!`);
  await db.close();
}

runSuite().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
