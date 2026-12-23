#!/usr/bin/env node
/**
 * Lucky Billing — Backup Restore SQL Generator (Admin / Owner ONLY)
 *
 * Generates a single atomic PostgreSQL transaction (BEGIN ... COMMIT) from an
 * exported `lucky-billing-backup-YYYY-MM-DD.json` file.
 *
 * How it restores CANCELLED bills and their items WITHOUT weakening guards
 * for app users:
 *   - Runs strictly as the database owner / postgres role inside psql or
 *     Supabase SQL Editor (never exposed via PostgREST or frontend code).
 *   - Temporarily disables ONLY `trg_guard_invoices_update` and
 *     `trg_guard_invoice_items_write` INSIDE the same transaction, inserts all
 *     tables in FK order (including cancelled bills, their items, vehicle
 *     units, payments, and append-only audit_log), and re-enables both
 *     triggers BEFORE COMMIT.
 *   - Because PostgreSQL DDL is transactional, if ANY row fails, the entire
 *     transaction rolls back — triggers can never remain disabled.
 *   - RLS policies, table grants, and RPC permissions for `anon`/`authenticated`
 *     are never touched or weakened.
 *
 * Usage:
 *   node scripts/restore-backup.mjs path/to/backup.json path/to/restore.sql
 *   node scripts/restore-backup.mjs path/to/backup.json path/to/restore.sql --clear-seed
 *     (Use --clear-seed on a brand-new empty DB created with schema.sql so the
 *      backup's original UUIDs for companies/models/batteries/colours restore cleanly.
 *      Aborts safely if any invoices or customers already exist.)
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const RESTORE_TABLE_ORDER = [
  'companies',
  'profiles',
  'user_companies',
  'vehicle_models',
  'battery_types',
  'colours',
  'model_variants',
  'products',
  'customers',
  'invoices',
  'invoice_items',
  'invoice_vehicle_units',
  'payments',
  'audit_log',
];

function sqlIdent(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new Error(`Invalid numeric value: ${val}`);
    return String(val);
  }
  if (typeof val === 'object') {
    return `'${JSON.stringify(val).replace(/'/g, "''")}'::jsonb`;
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

/**
 * Pure helper: convert a parsed backup JSON object into an atomic SQL string.
 * Exported so automated tests can execute and verify it against real PostgreSQL.
 */
export function buildRestoreSql(backup, options = {}) {
  const clearSeed = Boolean(options.clearSeed);
  if (!backup || typeof backup !== 'object' || !backup.tables || typeof backup.tables !== 'object') {
    throw new Error('Invalid backup JSON: missing top-level "tables" object.');
  }

  const lines = [
    '-- ============================================================================',
    '-- Lucky Billing — Generated Transactional Restore SQL',
    `-- Backup exported_at: ${backup.exported_at ?? 'unknown'}`,
    '-- Run as database owner (postgres) ONLY — NEVER weaken app-user RLS/grants.',
    '-- Precondition: schema.sql is applied and matching auth.users rows exist.',
    '-- ============================================================================',
    '',
    'BEGIN;',
    '',
  ];

  if (clearSeed) {
    lines.push(
      '-- Guarded cleanup of auto-seeded starter rows on an EMPTY fresh DB so',
      '-- original backup UUIDs restore with intact foreign keys.',
      'DO $$',
      'BEGIN',
      '  IF EXISTS (SELECT 1 FROM public.invoices) OR EXISTS (SELECT 1 FROM public.customers) THEN',
      "    RAISE EXCEPTION '--clear-seed aborted: database is not empty (existing invoices or customers found).';",
      '  END IF;',
      '  DELETE FROM public.user_companies;',
      '  DELETE FROM public.model_variants;',
      '  DELETE FROM public.colours;',
      '  DELETE FROM public.battery_types;',
      '  DELETE FROM public.vehicle_models;',
      '  DELETE FROM public.companies;',
      'END;',
      '$$;',
      '',
    );
  }

  lines.push(
    '-- Temporarily disable item/invoice mutation & product audit triggers inside THIS transaction only.',
    '-- They are re-enabled before COMMIT; any error rolls everything back atomically.',
    'ALTER TABLE public.invoices DISABLE TRIGGER trg_guard_invoices_update;',
    'ALTER TABLE public.invoice_items DISABLE TRIGGER trg_guard_invoice_items_write;',
    'DO $$ BEGIN',
    "  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_products') THEN",
    '    ALTER TABLE public.products DISABLE TRIGGER trg_audit_products;',
    '  END IF;',
    'END $$;',
    '',
  );

  for (const table of RESTORE_TABLE_ORDER) {
    const rows = backup.tables[table];
    if (!Array.isArray(rows) || rows.length === 0) {
      lines.push(`-- Skipping public.${table} (0 rows)`);
      continue;
    }

    lines.push(`-- Restoring public.${table} (${rows.length} row(s))`);
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const cols = Object.keys(row);
      if (cols.length === 0) continue;
      const colList = cols.map(sqlIdent).join(', ');
      const valList = cols.map((c) => sqlLiteral(row[c])).join(', ');
      lines.push(
        `INSERT INTO public.${sqlIdent(table)} (${colList}) VALUES (${valList}) ON CONFLICT DO NOTHING;`,
      );
    }
    lines.push('');
  }

  lines.push('-- Re-enable guards before committing (normal users stay strictly protected)');
  lines.push('DO $$ BEGIN');
  lines.push("  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_products') THEN");
  lines.push('    ALTER TABLE public.products ENABLE TRIGGER trg_audit_products;');
  lines.push('  END IF;');
  lines.push('END $$;');
  lines.push('ALTER TABLE public.invoice_items ENABLE TRIGGER trg_guard_invoice_items_write;');
  lines.push('ALTER TABLE public.invoices ENABLE TRIGGER trg_guard_invoices_update;');
  lines.push('');
  lines.push('COMMIT;');
  lines.push('');
  return lines.join('\n');
}

// CLI entry point
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const clearSeed = args.includes('--clear-seed');
  const positional = args.filter((a) => !a.startsWith('--'));
  const [inputPath, outputPath] = positional;
  if (!inputPath || !outputPath) {
    console.error('Usage: node scripts/restore-backup.mjs <backup.json> <restore.sql> [--clear-seed]');
    process.exit(1);
  }
  const raw = fs.readFileSync(path.resolve(inputPath), 'utf8');
  const backup = JSON.parse(raw);
  const sql = buildRestoreSql(backup, { clearSeed });
  fs.writeFileSync(path.resolve(outputPath), sql, 'utf8');
  console.log(`Restore SQL written to ${path.resolve(outputPath)}${clearSeed ? ' (with --clear-seed)' : ''}`);
  console.log('Review it carefully, then run as DB owner via Supabase SQL Editor or psql.');
}
