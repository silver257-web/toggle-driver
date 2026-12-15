# Architecture — Toggle Driver Website (Stage 9)

## Stack

- React 18 + TypeScript (`strict: true`), Vite 5, npm.
- react-router-dom v6 (BrowserRouter).
- Tailwind CSS v3 with PostCSS + autoprefixer, plus the design tokens in
  `src/styles/index.css`.
- Supabase backend (applied live): typed client
  (`src/lib/supabase.ts`), row types (`src/lib/database.types.ts`),
  versioned migrations in `supabase/migrations/` (schema, RLS, private
  storage buckets, triggers/functions), and the Stage 4 live data layer
  (`src/lib/driverData.ts`) that wires the Driver Portal to real tables.
  No automatic matching or broadcasting — assignments are manual, by
  dispatch (Stage 7). Earnings & payouts (Stage 9) run on the same
  schema with all money math in integer cents — see
  `src/lib/financeData.ts`. Maps (Leaflet + OpenStreetMap, free, no API key)
  were added after Stage 8 — see "Maps" below. See `docs/BACKEND.md`.

## Folder layout

```
index.html                  Page shell, Inter font link, mounts #root
vite.config.ts              Vite + React plugin
tailwind.config.js          Brand colors + Inter font family
postcss.config.js           tailwindcss + autoprefixer
tsconfig.json               strict TS for src/
tsconfig.node.json          TS config for vite.config.ts
.env.example                VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (blank)
src/
  main.tsx                  Entry point, imports styles/index.css
  App.tsx                   Route table
  vite-env.d.ts             Vite client types (asset imports)
  types/index.ts            EarningsPoint, DriverProfile, EarningsRange
  lib/format.ts             money / date formatting, plain-language errors
  lib/driverData.ts         Stage 4 live data layer: assignments, delivery
                            events, proof upload, earnings, payouts, offers,
                            notifications, availability, support, vehicles
  lib/financeData.ts        Stage 9 finance data layer: driver balances,
                            earnings, adjustments, record delivery pay,
                            payouts + ledger, CSV export
  hooks/useLiveData.ts      Loading / error / refresh hook for portal pages
  state/driver.tsx          DriverProvider: driver profile, online state
                            (persisted to driver_availability), unread
                            count, toast. Shared by all /driver pages.
  components/               ToggleLogo, PillButton, Field, OfferCard,
                            AssignmentCard, EarningsChart, PlaceholderPage
                            (layouts are re-exported here for convenience)
  layouts/                  PublicLayout (white nav + footer),
                            DashboardLayout (driver sidebar + top bar +
                            mobile bottom nav + toast),
                            AdminLayout (admin sidebar + top bar)
  pages/                    Public pages
  pages/driver/             Driver Portal pages
  pages/admin/              Super Admin pages (Stages 5–9 built; Stages
                            10–11 still placeholders)
  styles/index.css          Tailwind directives, design tokens, all styles
  assets/                   icon-car.svg, icon-shopping-delivery.svg,
                            icon-delivery-route.svg, delivery-driver.jpg
```

## Routing table

### Public (`PublicLayout`)

| Route | Page | Notes |
|---|---|---|
| `/` | Home | Hero (faded photo), scroll section, counters, desktop preview, How it works, requirements teaser |
| `/about` | About Us | |
| `/how-it-works` | How It Works | 4 steps |
| `/become-a-driver` | Become a Driver | |
| `/requirements` | Driver Requirements | 5 requirements + footnote |
| `/register` | Driver Registration | Real Supabase Auth sign-up with email confirmation (Stage 3) |
| `/login` | Driver Login | Real Supabase Auth login (Stage 3) |
| `/forgot-password` | Forgot password | Password reset email (Stage 3) |
| `/reset-password` | Reset password | Choose a new password from the recovery link (Stage 3) |
| `/faq` | FAQ | |
| `/contact` | Contact Us | Front-end form, no backend yet |
| `/help` | Help and Support | |
| `/terms` | Terms and Conditions | Short-form, generic |
| `/privacy` | Privacy Policy | Short-form, generic |

### Driver Portal (`DashboardLayout`, state from `DriverProvider`)

| Route | Page | Behaviour |
|---|---|---|
| `/driver` | Dashboard home | Map of the active delivery — or the next assignment waiting for an answer — with pickup and destination pins (Leaflet + OpenStreetMap); with no delivery, the service-area view instead. TOGGLE NOW toggle (persisted to driver_availability), live stats (today / offers / active / completed / totals), 7-day earnings chart, recent activity, next offer; onboarding status banner — "onboarding under review" once submitted, "onboarding accepted" once an admin accepts (KYC-first flow) |
| `/driver/kyc` | KYC application | The single 8-step application form (incl. Payment details and Identity verification with SSN + video), per-step save, document uploads (Stage 3 + payout rework + KYC); the first thing a driver sees after sign-up, before the dashboard unlocks. The old `/driver/onboarding` route redirects here. |
| `/driver/application` | Application status | Incomplete / Submitted / Under Review / Approved / Rejected / Suspended (Stage 3) |
| `/driver/assignments` | Assignments | Offered assignments (accept/decline), in-progress deliveries with the event-stepper workflow + proof photos + problem reports, finished and declined assignments; every card with delivery details shows its pickup and destination on a map |
| `/driver/history` | History | Past deliveries from live tables, with search and filter |
| `/driver/earnings` | Earnings | Read-only from driver_earnings / earnings_adjustments: week/month chart, breakdown by type, per-delivery rows, available vs in-payout, next payout (under review / processing) |
| `/driver/payouts` | Payouts | Read-only from payouts / payout_transactions: per-delivery payouts in three states (under review / processing / paid out), each with its delivery reference |
| `/driver/offers` | Offers | Eligible active offers, accept/decline, answered offers |
| `/driver/notifications` | Notifications | In-app notifications, mark read / mark all read |
| `/driver/profile` | Profile | Contact details, address + licence, vehicles, documents, payment details (bank name + last 4 digits only), availability, password change, log out |
| `/driver/support` | Support | Create tickets, view ticket threads, reply |

### Super Admin (`AdminLayout`) — Stage 5 foundation built

| Route | Page |
|---|---|
| `/admin` | Admin Dashboard — live counts, recent activity |
| `/admin/drivers` | Driver Management — search, filter, status badges |
| `/admin/drivers/:id` | Single driver workspace — actions, contact, documents, history |
| `/admin/deliveries` | Delivery Management — list, search/filter, status counts |
| `/admin/deliveries/new` | New delivery — creation form (reference auto-generated) |
| `/admin/deliveries/:id` | Delivery detail — pickup and destination on a map, read-only sections, edit form, status actions (send to dispatch queue, cancel), read-only assignment, audit trail |
| `/admin/dispatch` | Manual Dispatch (manual assignment only) — Stage 7 |
| `/admin/tracking` | Tracking — in-progress and recently finished deliveries, search/filter, proof status — Stage 8. List only, no per-row maps; open a delivery for its map |
| `/admin/tracking/:id` | Tracking timeline — full event history, proof viewing, auditable corrections, plus the delivery's pickup and destination on a map — Stage 8; delivery approval action (creates the payout, under review) — payout rework |
| `/admin/earnings` | Earnings & Payouts — summary cards, four tabs (earnings, adjustments, payouts, record earnings), CSV export — Stage 9 (per-delivery payout model) |
| `/admin/earnings/payouts/:id` | Payout detail — summary with delivery reference and paid-to bank (name + last 4), driver balance, transaction ledger, two-step-confirm actions (approve / mark paid out need payouts.approve) — Stage 9 (per-delivery payout model) |
| `/admin/offers` | Offers — Stage 10 placeholder |
| `/admin/notifications` | Notifications — Stage 10 placeholder |
| `/admin/reports` | Reports — live figures, date ranges, CSV export (Stage 11) |
| `/admin/support` | Support tickets — list, thread, reply, status, assign (Stage 11) |
| `/admin/roles` | Roles & Permissions — six roles, grant/revoke, seed defaults |
| `/admin/audit-logs` | Audit Logs — read-only, search + filters |

All `/admin/*` routes are wrapped in `RequireAdmin`
(`src/components/RequireAdmin.tsx`): signed-out visitors go to
`/login`, signed-in users without an active `admin_roles` row see an
"Admin access only" page. Admin roles/permissions are loaded once per
session by `src/hooks/useAdmin.ts` and the data layer lives in
`src/lib/adminData.ts` (see `docs/BACKEND.md`, "What Stage 5 built")
and `src/lib/deliveryData.ts` (delivery management, Stage 6 — see
`docs/BACKEND.md`, "What Stage 6 built"), `src/lib/dispatchData.ts`
(manual dispatch, Stage 7) and `src/lib/trackingData.ts` (tracking,
Stage 8) and `src/lib/financeData.ts` (earnings & payouts, Stage 9 —
see `docs/BACKEND.md`, "What Stage 9 built"). The Stage 10–11 pages
are `PlaceholderPage`s naming their stage.

## Design tokens

- `--blue: #0071CE`, `--blue-dark: #005DAA`, `--yellow: #FFC220`
- `--ink: #1a1a1a`, `--muted: #5f6368`, `--line: #dfe3e6`
- `--bg: #f2f4f6`, `--card: #ffffff`, `--pale: #eaf3fb`
- `--radius: 8px`
- Font: Inter (Google Fonts), system sans-serif fallback.
- Tailwind theme extends the same brand colors (`brand.blue`,
  `brand.blue-dark`, `brand.yellow`) and the Inter font family.

Rules: royal blue pill buttons with white text; clean white nav; pale blue
sections; sidebar dashboards; 8px-radius cards. Icons must match Ann's
custom SVG style (flat blue/teal, navy outlines) — no other icon set.
The only human photograph is the faded hero photo. No retailer
trademarks.

## What is placeholder vs working

Working: all public pages and copy; real Supabase Auth (sign-up, login,
password reset) and driver onboarding with application status (Stage 3);
the full Driver Portal on live Supabase data (Stage 4) — assignments,
delivery workflow, history, earnings, payouts, offers, notifications,
profile, support, availability; and the Super Admin foundation (Stage 5)
— admin guard, dashboard, driver management and workspace, roles and
permissions, audit logs; delivery management (Stage 6); manual dispatch
(Stage 7); tracking with proof viewing and auditable corrections
(Stage 8); and earnings & payouts (Stage 9, per-delivery payout model) — record delivery pay,
adjustments, and per-delivery payout records with a transaction ledger, all money
math in integer cents, no real money moving. With no admin and no deliveries created
yet, the portal honestly shows empty states.

Placeholder: Super Admin sections for Stages 10–11; contact form submission
(no backend yet).

## Counters

The Home page "Toggle Driver by the numbers" band (128,500 active drivers /
46,800,000 deliveries completed / $892,450,000 paid out to drivers) uses
realistic stand-in figures, NOT Ann's real numbers. They are rendered as
final values from the start and must be swapped for her real figures
before pitching. See `COUNTERS` in `src/pages/Home.tsx` and the README.

## Stage 2 (done)

- Supabase project wiring: `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_ANON_KEY` (see `.env.example` and `docs/BACKEND.md`).
- Typed client + session handling in `src/lib/supabase.ts`; row types in
  `src/lib/database.types.ts`.
- Migrations `supabase/migrations/0001_init.sql` (23 tables),
  `0002_rls.sql` (RLS on every protected table), `0003_storage.sql`
  (private `driver-documents` and `proof-of-delivery` buckets),
  `0004_functions.sql` (updated_at triggers, delivery status-transition
  validation, column-level guards, `audit_action()` helper) — applied
  live (see `docs/BACKEND.md`).

## Stage 3 (done)

- Supabase Auth: real driver accounts, onboarding, and document upload.
- Application status page and dashboard banner.

## Stage 4 (done)

- Driver Portal on live data — see the routing table above and
  `docs/BACKEND.md` ("What Stage 4 built"). `src/data/sample.ts` and
  `src/components/TripCard.tsx` were deleted; no sample data remains
  in the portal.

## Stage 5 (done)

- Super Admin Control Center foundation: admin guard (`RequireAdmin` +
  `useAdmin`), live dashboard, driver management and workspace with
  approval actions and audit rows, roles and permissions (six-role
  matrix, grant/revoke, seed defaults), audit logs. See the routing
  table above and `docs/BACKEND.md` ("What Stage 5 built"). Migration
  0005 (server-side `drivers.approve` trigger guards) is applied live
  as of 2026-12-01 — see `docs/BACKEND.md`.

## Stage 6 (done)

- Delivery management: creation form, list with search/filters and
  status counts, detail page with edit form, cancel (reason required)
  and send-to-dispatch-queue moves, read-only assignment display, and
  audit rows for every change. Data layer `src/lib/deliveryData.ts`.
  See the routing table above and `docs/BACKEND.md` ("What Stage 6
  built").

## Stage 7 (done)

- Manual dispatch: queue, review → select one approved driver →
  assign, monitor responses, reassign with full history. Data layer
  `src/lib/dispatchData.ts`. See the routing table above and
  `docs/BACKEND.md` ("What Stage 7 built").

## Stage 8 (done)

- Tracking and proof of delivery: tracking list (in progress plus
  recently delivered / failed, with driver, last event and proof
  status), per-delivery timeline (full event history, chronological,
  read-only), proof viewing via fresh 60-second signed URLs with the
  step derived from the nearest preceding event, and auditable
  corrections as new event rows (`is_correction`,
  `corrects_event_id`, `correction_reason`, `corrected_by`) that
  never touch the original event, never move the delivery status and
  never change an event's timestamp. Data layer
  `src/lib/trackingData.ts`. No migration was needed or applied. See
  the routing table above and `docs/BACKEND.md` ("What Stage 8
  built").

## Stage 9 (done)

- Earnings & payouts (financial system, reworked to the per-delivery
  payout model): record delivery pay from delivered deliveries,
  earnings adjustments, per-delivery payout records with a transaction
  ledger and derived statuses (Refunded / Reversed / Partially
  refunded), CSV export of filtered rows, and per-action permission
  checks (`earnings.manage`, `earnings.adjust`, `payouts.process`,
  `payouts.approve` — Super Admin only) with one audit row each. A
  payout is created only by approving a delivered delivery (from its
  proof-review page), starts under review, and is approved then
  marked paid out by a Super Admin; a payout that cannot be paid
  returns to under review. Drivers enter bank/payment details at the
  KYC step of onboarding (Payment details) and from their Profile;
  only the bank name + last 4 digits of the account number are ever
  shown. All money math in integer cents; the driver-side balance in
  `loadEarnings` (`src/lib/driverData.ts`) uses the same formula.
  Migration 0007 (`driver_payout_accounts`, three-state
  `payout_status`, `payouts.delivery_id`, earnings payout-link
  policy) is PROPOSED and not yet applied — the code degrades
  gracefully until then (see `docs/BACKEND.md`). No payment provider
  is integrated — payouts are records only. Data layer
  `src/lib/financeData.ts`. See the routing table above and
  `docs/BACKEND.md` ("What Stage 9 built").

## Maps (added after Stage 8)

- Leaflet + OpenStreetMap, free, no API key and no paid provider:
  shared `src/components/MapView.tsx` (pickup and destination pins
  with a route line between them, bounds fitted to the pins) and
  `src/lib/geocode.ts` (client-side Nominatim geocoding, cached in
  memory, at most one request per second). Maps are on Driver Home
  (`/driver`), every assignment card with delivery details
  (`/driver/assignments`), the delivery detail page
  (`/admin/deliveries/:id`) and the tracking detail page
  (`/admin/tracking/:id`); the tracking list stays a list. No live
  GPS, no live driver position and no turn-by-turn navigation —
  location tracking is a future phase. See `docs/BACKEND.md`
  ("Maps").

## Stage 9+ preview

- Super Admin Control Center continues one stage at a time:
  financial management (Stage 9), offers/notifications management
  (Stage 10), support management and reporting (Stage 11).
  Edge Functions and Realtime for dispatch updates.
