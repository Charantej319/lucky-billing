# Supabase Setup, Backup/Restore, Deployment & Android Install Guide

## 1. Run the Database Schema (Fresh Supabase Project)
1. Open your Supabase project → **SQL Editor** → **New query**.
2. Paste the entire contents of `supabase/schema.sql` and click **Run** once.
3. This creates all **13 tables** (`companies`, `profiles`, `user_companies`, `vehicle_models`, `battery_types`, `colours`, `model_variants`, `customers`, `invoices`, `invoice_items`, `invoice_vehicle_units`, `payments`, `audit_log`), RLS policies, append-only audit triggers, atomic billing RPCs, and seeds:

*(Already ran the earlier v2 `schema.sql`? Run `supabase/migrations/20261223_add_mileage_and_upi_qr.sql` instead — it safely adds the `mileage` and `upi_qr_url` columns and updates the snapshot trigger/RPC without losing any data.)*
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
   - **Admin → Employees**: assign each employee to `LEV-`, `LM-`, or both.
   - **Admin → Models / Batteries / Colours / Variants & Prices**: add battery & range variants with **tax-inclusive** Retail & Dealer prices.
   - **Admin → Companies**: add phone, email, bank/UPI details, and customize terms.

## 3. Backup & How to Restore
### Exporting a Backup
Log in as **admin → Admin → Backup → Export Full Backup (.json)**.
- Downloads `lucky-billing-backup-YYYY-MM-DD.json` containing all 13 tables.
- Updates **Last backup** timestamp and logs a `backup` entry in `audit_log`.
- Save copies weekly to Google Drive or an external drive.

### Restoring a Backup (Emergency / New Supabase Project)
1. Create a fresh Supabase project and run `supabase/schema.sql` first.
2. Recreate the Auth users in **Authentication → Users** (matching the emails in the backup JSON).
3. Restore tables in dependency order using a local Node/psql script with your Supabase **service_role** key (run **only on your private PC**, never in frontend code or git!):
   1. `companies` (upsert by `id`)
   2. `profiles` (upsert by `id` — map to matching Auth user IDs)
   3. `user_companies`
   4. `vehicle_models`, `battery_types`, `colours`
   5. `model_variants`
   6. `customers`
   7. `invoices`
   8. `invoice_items`
   9. `invoice_vehicle_units`
   10. `payments`
   11. `audit_log` (insert-only; do not update existing rows)
4. Spot-check a few active/cancelled invoice totals and test printing a PDF before handing back to employees.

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
   npm run test:money   # Exact GST & balance tests (incl. 68000 @ 5%)
   npm run test:db      # Real PostgreSQL (PGlite) RLS, RPC & security tests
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
