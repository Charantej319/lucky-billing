# Supabase Setup, Backup/Restore, Deployment & Android Install Guide

## 1. Run the Database Schema (Fresh Supabase Project)
1. Open your Supabase project → **SQL Editor** → **New query**.
2. Paste the entire contents of `supabase/schema.sql` and click **Run** once.
3. This creates all **14 tables** (`companies`, `profiles`, `user_companies`, `vehicle_models`, `battery_types`, `colours`, `model_variants`, `products`, `customers`, `invoices`, `invoice_items`, `invoice_vehicle_units`, `payments`, `audit_log`), private `product-images` Storage bucket, RLS policies, append-only audit triggers, atomic billing RPCs with server-side catalogue pricing, and seeds:

*(Already ran an earlier v2 `schema.sql`? Run these migrations in order in Supabase SQL Editor — none drops data:)*
1. `supabase/migrations/20261223_add_mileage_and_upi_qr.sql` (if not already run)
2. `supabase/migrations/20261223_billing_guards_and_restore.sql` (first checks & lists any existing serial clashes, zero-price lines, or overpaid bills before applying constraints)
3. `supabase/migrations/20261223_bill_discount_roundoff_and_items.sql` (adds whole-bill flat discount proportional split, nearest-₹1 `round_off_paise`, and legacy non-vehicle line columns; superseded for new lines by migration #5)
4. `supabase/migrations/20261223_server_side_paging_and_aggregates.sql` (adds server-side paging, chassis search, customer/dashboard SQL aggregates, and chunked 500-row backup export RPCs so nothing depends on fetching more than 1000 rows)
5. `supabase/migrations/20261223_products_catalog_and_pricing.sql` (adds shared `products` catalogue for `spare_part`/`accessory`/`battery`, image fields on models & batteries, private `product-images` Storage bucket, `products` audit & backup, and server-side catalogue pricing enforcement ignoring client-sent prices/GST/HSN; every new bill line must be a vehicle variant or catalogue product — no free-typed lines)
6. `supabase/migrations/20261226_gstin_validation.sql` (requires valid 15-character GSTIN on dealer bills and validates format whenever GSTIN is entered on retail or dealer bills; does not alter existing saved bills)
   - **2 companies:** `LUCKY ELECTRIC VEHICLES` (`LEV-`) and `LUCKY MOTORS` (`LM-`) with your 5 starting terms.
   - **11 models (no prices yet):** BBM Sportz Lite, BBM Sportz Plus, BBM Arena, BBM Arena Big, BBM Veespa, BBM E4, BBM Space 9, BBM Qube, BBM Volt, Bahubali-2, Bahubali-3.
   - Starter battery types (`Graphene`, `Lithium-Ion (LFP)`) and colours.

## 2. Disable Public Sign-Up & Create Accounts
1. Supabase Dashboard → **Authentication → Providers → Email** → turn **OFF** *"Allow new users to sign up"*.
2. Supabase Dashboard → **Authentication → Users → Add user → Create new user**:
   - Enter email & strong password, check **Auto Confirm User**, click **Create user**.
   - Repeat for the **admin** account and your 4–5 **employee** accounts.
3. Promote your **admin** account (replace the email) in **SQL Editor**:
   ```sql
   UPDATE public.profiles
   SET role = 'admin', is_active = true
   WHERE email = 'admin@example.com';
   ```
4. Log into the app as admin:
   - **Admin → Employees**: click **Activate** (new auth users start inactive for safety), then assign each employee to `LEV-`, `LM-`, or both.
   - **Admin → Models / Batteries / Colours / Variants & Prices**: add battery & range variants with **tax-inclusive** Retail & Dealer prices (both > ₹0) and optional model/battery images (auto-resized to ~800px and compressed into the private `product-images` bucket).
   - **Admin → Spare Parts & Accessories**: add spare parts, accessories (including standalone chargers), and batteries for sale with HSN, GST %, both Retail & Dealer prices (> ₹0, tax-inclusive), optional part code/description/warranty, and optional image. Warranties, prices, GST %, and HSN come strictly from the catalogue and are read-only on bills.
   - **Admin → Companies**: add phone, email, bank/UPI details, and customize terms.

## 3. Backup & How to Restore
### Exporting a Backup
Log in as **admin → Admin → Backup → Export Full Backup (.json)**.
- Downloads `lucky-billing-backup-YYYY-MM-DD.json` containing all 14 tables.
- Updates **Last backup** timestamp and logs a `backup` entry in `audit_log`.
- Save copies weekly to Google Drive or an external drive.

### Restoring a Backup (Emergency / New Supabase Project)
Use `scripts/restore-backup.mjs` to generate a **single atomic transaction** (`BEGIN ... COMMIT`) that restores all 14 tables — including `products` and **cancelled bills and their items** — without weakening any RLS policies or triggers for app users:
```bash
node scripts/restore-backup.mjs lucky-billing-backup-YYYY-MM-DD.json restore.sql --clear-seed
```
1. Create a fresh Supabase project and run `supabase/schema.sql` first.
2. Recreate the Auth users in **Authentication → Users** (matching the emails/IDs in the backup JSON).
3. Review `restore.sql`, then run it as the database owner (`postgres`) in **Supabase SQL Editor** or via `psql "$DATABASE_URL" -f restore.sql`.
   - `--clear-seed` safely aborts if any invoices or customers exist; on an empty fresh DB it clears only the auto-seeded starter UUIDs so the backup's original IDs restore cleanly with intact foreign keys.
   - Inside that single transaction, only `trg_guard_invoices_update` and `trg_guard_invoice_items_write` are disabled temporarily and **re-enabled before `COMMIT`**. If any row fails, PostgreSQL rolls back everything automatically so guards can never remain disabled.
4. Spot-check active & cancelled bills, payment balances, and test printing a PDF before handing back to employees.

*(Tip: Supabase's free tier also lets you run `pg_dump` directly via your database connection string in Project Settings → Database.)*

## 4. Local Development & Automated Checks
1. Copy `.env.example` to `.env.local` and set your **Project URL** and **anon public key** (from Supabase → **Project Settings → API**):
   ```
   VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_ANON_PUBLIC_KEY
   ```
   > **NEVER** put `service_role` in `.env*`, frontend code, Cloudflare Pages env vars, or git.
2. Run checks:
   ```bash
   npm run test:money   # Exact GST, balance & image-cleanup tests (incl. 68000 @ 5%)
   npm run test:db      # Real PostgreSQL (PGlite) RLS, RPC & security tests
   npm run test:pdf     # Multi-page A4 PDF & dealer/retail serial layout tests
   npm run typecheck
   npm run build
   ```

## 5. Deploy to Cloudflare Pages (Step by Step)
1. Push this project to a private GitHub or GitLab repository (confirm `.env.local` is not committed).
2. Log in to **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
3. Select your repository and enter:
   - **Framework preset:** `Vite`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
4. Under **Environment variables (Production)**, add:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
5. Click **Save and Deploy**. Cloudflare builds and gives you an `https://*.pages.dev` URL (`public/_redirects` handles direct page refreshes automatically).

## 6. Install on Android Phones (PWA)
1. Open your deployed `https://...pages.dev` URL in **Google Chrome** on Android.
2. Tap the **⋮ (three dots)** menu → **Install app** (or **Add to Home screen**).
3. Tap **Install**. The **Lucky Billing** scooter icon appears on the home screen and opens full-screen like a native app.
4. For WhatsApp invoice sharing: open any bill → tap **Share (WhatsApp)** → choose **WhatsApp** in Android's share sheet to send the A4 PDF directly to the customer.
