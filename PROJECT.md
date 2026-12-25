# PROJECT.md — Lucky Billing Web App

> Project brief and finalized decisions for a billing web application serving two separate electric vehicle retail companies.
> Follow this brief in every later step.

## Companies

These are **separate legal businesses**. Never mix their data on a bill.

1. **LUCKY ELECTRIC VEHICLES**
   - Address: Ballepalli, Khammam 507003, Telangana
   - GSTIN: `36BCQPG3649N1ZX`
   - State Code: `36` (Telangana)
   - Invoice prefix: `LEV-`
   - Logo: Full `logo.png`

2. **LUCKY MOTORS**
   - Address: Alkapuri, Karimnagar 505001, Telangana
   - GSTIN: `36CMQPG5361N1ZE`
   - State Code: `36` (Telangana)
   - Invoice prefix: `LM-`
   - Logo: Cropped scooter + lightning bolt emblem (`logo-emblem.png`) with `"LUCKY MOTORS"` rendered in text below

## Users & Permissions

- **1 admin** — access to both companies.
- **4–5 employees** — each assigned to one or both companies.
- New auth users start with `is_active = false` until the admin clicks **Activate** and assigns company access.
- Employees can create and edit **any active bill** in their assigned company, give **flat ₹ discounts** (no limit), and **add** later payments against a balance.
- **Only the admin can cancel a bill, edit/remove recorded payments, manage master data, view the audit log, or export backups.**
- Cancelled bills are read-only; cancelled invoice numbers cannot be reused.
- **Bills are never deleted.**
- **Audit log is kept:** Every bill create, edit, payment, cancel, backup, and product catalogue create/update writes an append-only row to `audit_log` (who, when, old, new). Users cannot edit or delete the log; only the admin can view it.

## Tech Stack

- **Frontend:** React + Vite + TypeScript, Tailwind CSS
- **Backend / Database / Auth:** Supabase (PostgreSQL, Auth, Row Level Security)
- **App Delivery:** Installable PWA (`vite-plugin-pwa`)
- **Hosting:** Cloudflare Pages
- **Cost Constraint:** Free tiers only
- **Architecture Constraint:** No separate backend server; internet connection required

## Brand & UX

- **Logo:** `logo.png` (full LEV wordmark) and `logo-emblem.png` (cropped emblem for Lucky Motors + PWA icons)
- **Colours:** Green, yellow, and blue sampled from `logo.png`, keeping readable text contrast
  - Green: `#00A070` (accessible dark text shade: `#007050`)
  - Blue: `#1090D0` (accessible dark text shade: `#006AA8`)
  - Yellow/Gold: `#F0B010` (accent/badge fill with `#101020` text)
  - Dark Navy: `#101020` (primary text & headings)
- **Responsive Design:** Mobile-first, also good on a PC
- **Output:** Multi-page A4 Tax Invoice PDF (`jspdf` + `jspdf-autotable`), 3-copy browser Print (Original / Duplicate / Triplicate), and Web Share API PDF sharing for WhatsApp with download fallback.

## Finalized Business & Billing Decisions

1. **Tax / GST Rules**
   - Supports **both intra-state (CGST + SGST)** and **inter-state (IGST)** based on place of supply (default Telangana `36` → CGST + SGST).
   - **Tax-inclusive pricing:** Prices include GST; taxable value and GST components are back-calculated in exact integer paise after line-item and proportional whole-bill discounts.
   - Configurable GST rates: `0%`, `5%`, `12%`, `18%`, `28%`, set in the **admin catalogue** (`vehicle_models` and `products`) and read-only on bills (default `5%` for vehicle models, `18%` for spare parts, accessories, and standalone batteries).
   - **Round off grand total to nearest ₹1**, storing exact `round_off_paise` (`-49` to `+50`) and displaying it on bills and PDFs.

2. **Invoice Numbering**
   - **Manually entered** numeric suffix from the paper bill book; leading zeros are preserved for printing (`LEV-0042`).
   - Numeric duplicates per company (`42` = `0042`) are rejected, including cancelled bills.

3. **Line Items, EV Serials & Warranties**
   - **Non-registration EVs** (no RTO / registration / hypothecation fields).
   - **Every bill line must be a catalogue item** — either a **vehicle variant** (`model_variants`) or a **catalogue product** (`products`). There are **no free-typed accessory, charger, or service lines**. A charger sold on its own is added by the admin as an **Accessory** in the `products` catalogue.
   - **Price, GST %, HSN, and warranty come from the admin catalogue and are read-only on the bill** (snapshotted on save; ignored if sent by the client). On edit with the same bill type, existing lines keep their saved snapshot values; new lines — or all lines if the bill type changes — take the current catalogue price for that bill type. Employees can change only **quantity** and **discount** (plus serial numbers where applicable).
   - **Vehicle lines:** model, variant, colour, mileage, qty, catalogue price (> 0), flat ₹ discount, HSN, GST %, and catalogue **battery & charger warranty months (not editable on the bill)**. On **retail** bills, every vehicle unit requires its own unique chassis, motor, battery, and charger number. On **dealer** bills, chassis, motor, battery, and charger numbers are **optional** (any entered chassis number is still checked for duplicates across active bills, and entered serials appear on the bill and PDF).
   - **Product lines (`spare_part`, `accessory`, `battery`):** selected from the shared `products` catalogue with HSN, GST %, catalogue retail/dealer price (> 0), optional part code, optional warranty months (not editable on the bill), and no vehicle serial unit set required even on retail bills. A **battery sold on its own** has an **optional serial number**.
   - **Terms & conditions** prefill from company defaults (starting 5 safety terms) and are editable per bill (snapshotted on save).

4. **Discounts**
   - **Flat ₹ amount only** (no percentages).
   - Supported **both per line item and on the whole bill**.
   - Whole-bill discount is distributed proportionally across lines using exact largest-remainder integer-paise math so GST stays exact across mixed GST rates.
   - No maximum discount limit for employees.

5. **Payments**
   - Multiple payments per bill: Cash, UPI (with separate per-company QR code), Bajaj Finance (down payment, financed amount, loan reference), Advance, Bank Transfer.
   - Payments cannot exceed the rounded grand total on create, edit, or `add_payment`; edits cannot lower bill total below already-paid amount.
   - Only admin can edit/remove recorded payments; employees can add later payments against a balance.

6. **Shared Master Catalog, Products & Images**
   - Shared `vehicle_models`, `battery_types`, `colours`, and `model_variants` (Retail & Dealer tax-inclusive prices > ₹0), managed by admin only.
   - Shared **`products` catalogue** (Admin → **Spare Parts & Accessories**) for three categories: `spare_part`, `accessory`, and `battery` (standalone batteries for sale). A charger sold on its own is added as an **Accessory**. Fields: name, category, part code (optional), description (optional), HSN (required), GST % (required), retail price (> ₹0, incl. GST), dealer price (> ₹0, incl. GST), warranty months (optional), image, and active flag. Every product create/update is recorded in `audit_log`, and the table is included in backup and restore.
   - **Product, model & battery images:** stored in the private **`product-images`** Supabase Storage bucket (JPG, PNG, or WebP only; auto-resized to ~800px and compressed before upload; 2 MB limit). Signed-in active users can view; only admin can upload, replace, or delete. Replaced/removed image files are deleted only after the database save succeeds (cancelled or failed saves keep the previous image and delete newly uploaded files). Placeholders appear when no image is set. Images are shown on the catalogue picker cards and admin screens only — **never on printed invoices or PDFs**.

## Non-Negotiable Rules

1. **Money precision:** Store money in paise (`BIGINT`) — never floating point.
2. **Database-enforced security:** Enforce permissions in the database with Row Level Security (RLS), RPC-only writes, and locked `search_path = ''`.
3. **Secret safety:** The Supabase `service_role` key must never appear in frontend code or git.
4. **Immutable bill snapshots:** Saved bills keep a copy of company details, UPI QR, customer details, item names, mileage, prices, GST rates, warranty months, and terms, so later admin changes do not alter old bills.
