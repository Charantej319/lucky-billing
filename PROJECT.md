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
- Employees can create and edit **any active bill** in their assigned company and give **flat ₹ discounts** (no limit).
- **Only the admin can cancel a bill.** Cancelled bills are read-only.
- **Bills are never deleted.**
- Edit history / audit log is **not required**.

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
- **Output:** A4 print / Save as PDF via browser print stylesheet (no thermal receipt or CSV export needed)

## Finalized Business & Billing Decisions

1. **Tax / GST Rules**
   - Supports **both intra-state (CGST + SGST)** and **inter-state (IGST)** based on customer's state / place of supply (default Telangana `36` → CGST + SGST).
   - **Tax-inclusive pricing:** Catalog and line item unit prices include GST; taxable value and GST components are back-calculated in exact integer paise.
   - Standard GST rates: **5%** for EVs, **18%** for accessories / chargers / service (editable per item).
   - **Round off grand total to nearest ₹1**, storing exact `round_off_paise`.

2. **Invoice Numbering**
   - **Manually entered** numeric suffix by the employee.
   - Company prefix is locked: `LEV-` for Lucky Electric Vehicles, `LM-` for Lucky Motors (e.g., employee enters `101` → `LEV-101`).
   - Digits only; unique per company via database `UNIQUE (company_id, invoice_number)` constraint.

3. **EV & Bill Fields**
   - **Non-registration EVs** (no RTO / registration / hypothecation fields).
   - Vehicle line item fields: **color, chassis no, motor no, battery no, charger no, HSN/SAC**.
   - **Warranty & terms** prefill from defaults and are **editable per bill** (saved as snapshots on the bill).

4. **Discounts**
   - **Flat ₹ amount only** (no percentages).
   - Supported **both per line item and on the whole bill**.
   - No maximum discount limit for employees.

5. **Payments**
   - Track payment mode/reference (Cash, UPI, Bank Transfer, Finance/EMI, Other/Mixed), amount paid, and balance due on each bill.

6. **Shared Catalog with Dual Pricing**
   - Product catalog is **shared across both companies** (managed by admin).
   - Each item has two tax-inclusive prices: **Retail price** and **Dealer price**.
   - Selecting customer type (**Retail** or **Dealer**) on a bill picks the corresponding default price (still editable per bill and snapshotted on save).

## Non-Negotiable Rules

1. **Money precision:** Store money in paise (`BIGINT`) — never floating point.
2. **Database-enforced security:** Enforce permissions in the database with Row Level Security (RLS), not only by hiding UI buttons.
3. **Secret safety:** The Supabase `service_role` key must never appear in frontend code or git.
4. **Immutable bill snapshots:** A saved bill keeps a copy of company details, customer details, item names, prices, tax rates, warranty, and terms, so later admin changes do not alter old bills.
