# Backend — Supabase Foundation (Stages 2–11)

One backend for all three parts of the site (public website, Driver
Portal, Super Admin Control Center): Supabase Auth, Supabase PostgreSQL,
Supabase Storage. No customer or merchant anything — drivers and delivery
operations only, per the brief.

## Stage 12 fixes (data layer + migrations 0009–0016)

Written 2026-12-02, **NOT applied live and NOT deployed yet**. Ann
approved "fix everything and redeploy" after Stage 12 testing found
10 FAILs plus three bigger findings: GAP-delivered (no UI path could
ever make a delivery `delivered`, so the whole earnings → payout
chain was unreachable), C9 (a Finance Manager could approve payouts
with a direct API call), and D2.7 (bank masking was display-only —
a direct admin REST SELECT returned full account/routing numbers).
This section covers the data-layer + migration half of the fix
(Builder A). The UI/pages half is separate work; the UI builder
depends on the new/changed exported functions listed under each item
below.

### New migrations (apply in numeric order, in the SQL editor)

| Migration | Purpose | Applied live |
|---|---|---|
| 0005 | Admin permission trigger guards (`drivers.approve`) | YES (2026-12-01; the file header still says "NOT YET APPLIED" — stale) |
| 0006 | Dispatch status sync + extended transition map | YES (verified live 2026-12-02; header stale) |
| 0007 | Payout accounts, three-state payout enum, `payouts.delivery_id` | YES (applied 2026-12-01; the two unused enum values `failed`/`cancelled` could not be dropped and remain, unused) |
| 0008 | Support internal notes table | YES (applied live 2026-12-02) |
| 0009 | `contact_messages` table for the public Contact form (F1) | YES (applied live 2026-12-02) |
| 0010 | Audit-log INSERT is admin-only (F6) | YES (applied live 2026-12-02) |
| 0011 | Payout approve/paid-out transitions require `payouts.approve` (C9) | YES (applied live 2026-12-02) |
| 0012 | Bank masking at the DB layer + `masked_payout_account()` (D2.7) | YES (applied live 2026-12-02) |
| 0013 | Sync `deliveries.status` from driver progress events (GAP-delivered) | YES (applied live 2026-12-02) |
| 0014 | Cancellation propagates to assignments + notifications | YES (applied live 2026-12-02) |
| 0015 | Driver contact/licence edits require `drivers.approve` (F2) | YES (applied live 2026-12-02) |
| 0016 | Admin driver create/delete policies + `driver_profiles.deleted_at` (F3) | YES (applied live 2026-12-02) |

Migrations 0008–0016 were applied live on 2026-12-02 (in numeric order, in
the SQL editor) and verified. The two ship together with the code:
`loadPayoutAccountDisplay()` now calls
`masked_payout_account()` (0012), and `listDrivers()` filters on
`deleted_at` (0016) with a pre-0016 fallback. Every new migration was
parse-checked with pglast before applying.

### What changed, per item

- **F1 — Contact form (migration 0009 + `src/lib/contactData.ts`).**
  New `contact_messages` table (name, email, message, `is_read`,
  `resolved_at`/`resolved_by`); anyone may INSERT (non-empty fields,
  email contains `@`), only admins SELECT/UPDATE, no DELETE policy.
  New functions: `submitContactMessage(input)` (anon, validates
  client-side, plain-language error incl. when 0009 is not applied),
  `validateContactMessage(input)`, `listContactMessages()`,
  `markContactMessageRead(id)`, `markContactMessageResolved(id)`
  (admin, `support.manage` first, one audit row each:
  `contact_message.read` / `contact_message.resolve`). No audit row
  is written for a public submission (no signed-in actor). The UI
  builder wires the public form and an admin triage view to these.
- **F2 — Driver contact edits (`adminData.ts` + migration 0015).**
  `updateDriverContact()` now calls `requirePermission(
  'drivers.approve')` FIRST. The role matrix has no finer-grained
  driver-edit permission, so `drivers.approve` is the permission for
  driver record edits. Migration 0015 adds the server-side backstop:
  BEFORE UPDATE triggers on `driver_profiles` (date_of_birth,
  address, licence columns) and `profiles` (first_name, last_name,
  phone) that require `drivers.approve` unless the caller is the
  driver themself. Approval/review fields are untouched (0004/0005
  already own them); `background_check_status` is covered by
  neither guard — flagged, not fixed here.
- **F3 — Admin create/delete drivers (`adminData.ts` + migration
  0016, reworked by 0025).** `createAdminDriver(input)` (RPC
  `create_admin_driver`, migration 0025) creates the whole driver
  account — Auth user, `profiles` row and `driver_profiles` row
  (status `approved`, `kyc_exempt = true`) — so an admin-created
  driver skips KYC and the waitlist and goes straight to the
  Driver Portal. `deleteDriverAccount(driverId, reason,
  hardDelete?)`, plus `restoreDriverAccount(driverId)` (undoes a
  soft delete). Migration 0016 adds `driver_profiles.deleted_at`,
  an admin INSERT policy (`drivers.approve`), and a hard-DELETE
  policy that only allows deleting a driver with no linked history
  (no assignments, earnings, payouts, tickets or offer responses).
  `listDrivers()` gained `includeDeleted` (default false —
  soft-deleted drivers are
  hidden).
- **F4 — Reports offer responses (`supportData.ts`).**
  `loadReportData()` now labels all four `offer_response` statuses
  (Pending / Accepted / Declined / Expired — never collapsing
  non-accepted into "Declined") and date-filters the figure with
  the report range. Same return shape (`offerResponses:
  Array<{label, count}>`).
- **F5 — `approveDelivery()` duplicate guard (`financeData.ts`).**
  The guard now queries the `payouts` table itself
  (`payouts.delivery_id`) AND the linked earnings' `payout_id`, so
  an orphan payout (payout row created, earnings link failed —
  Stage 12 live test F5.2) is seen and a second payout is refused
  with the same plain-language message as before. The payout insert
  now sets `delivery_id` (migration 0007); the old live symptom was
  payouts with `delivery_id` NULL. New orphans cannot occur.
- **F6 — Audit forgery (migration 0010).** The 0002 policy
  `audit_logs_insert_own_action` (only `actor_id = auth.uid()`) is
  dropped and replaced with `audit_logs_insert_admin_only`
  (`is_admin()`). `audit_action()` is SECURITY DEFINER so every
  data-layer `writeAudit()` call keeps working. Append-only
  (no UPDATE/DELETE policy) is unchanged.
- **F9 — Delivery audit trail (`deliveryData.ts`).** `loadDelivery()`
  now loads audit rows whose `target_id` is the delivery id, any of
  its assignment ids, or any of its event ids — so `dispatch.assign`,
  `dispatch.reassign` and `tracking.correct` appear on the
  delivery's own trail. Same return shape, newest first.
- **F10 — Reassign in progress (`dispatchData.ts`).**
  `reassignDelivery()` now allows in-progress deliveries (status
  beyond `assigned`, up to `arrived_at_destination`): reason
  required, old assignment → `reassigned`, new assignment with
  `previous_assignment_id` + reason, both drivers notified, one
  `dispatch.reassign` audit row, delivery status stays in its
  current progress step. Terminal deliveries (delivered / failed /
  cancelled) still refuse. The old refusal text (pointing at a
  tracking correction that could never enable a reassign) is gone.
  No migration change was needed: the 0006 transition map already
  allows the moves this needs.
- **C9 — Payout approve guard (migration 0011).** BEFORE UPDATE
  trigger `payouts_guard_approve_permission`: changing a payout's
  status TO `processing` or `paid_out` requires
  `has_permission('payouts.approve')`. Refund/reversal (no status
  change) and `markPayoutFailed` (processing → under_review) are
  unaffected; `approveDelivery` inserts (not updates) and is
  unaffected.
- **D2.7 — Bank masking (migration 0012 + `financeData.ts`).**
  The broad admin SELECT policy on `driver_payout_accounts` is
  replaced with an owner-only policy; new SECURITY DEFINER function
  `masked_payout_account(p_driver_id)` returns bank name, account
  holder name and last 4 only, callable by the owning driver or an
  admin with `payouts.process`. `loadPayoutAccountDisplay()` now
  calls it instead of selecting the raw table, so admin payout
  reads never receive full numbers. The owning driver's own edit
  path (`loadPayoutAccount` / `savePayoutAccount`) still uses their
  own-row SELECT. `maskAccountNumber()` (`driverProfile.ts`) is the
  single display helper (`••••` + last 4); no other ad-hoc masking
  remains in `src/lib`.
- **GAP-delivered — status sync (migration 0013).** SECURITY DEFINER
  trigger on `delivery_events` INSERT, in the 0006 pattern: the
  latest driver progress event moves `deliveries.status` along the
  forward chain (accepted → en_route_to_pickup → arrived_at_pickup
  → picked_up → in_transit → arrived_at_destination → delivered;
  `failed` only from picked_up / in_transit /
  arrived_at_destination). Corrections are no-ops, terminal
  deliveries never move, status never moves backwards, only the
  newest event moves the delivery, and skipped steps are walked one
  allowed step at a time so the validate trigger never rejects the
  move. A driver stepping through Assignments now ends with the
  delivery actually `delivered`, so the earnings → payout chain is
  reachable through the UI. `DELIVERY_STATUS_TRANSITIONS`
  (`deliveryData.ts`) was updated to the 0006-extended map
  (assigned → awaiting_assignment, accepted → assigned).
- **Cancel propagation (migration 0014 + `deliveryData.ts`).** When
  `deliveries.status` becomes `cancelled`, a trigger marks the
  delivery's open assignments (`offered`/`accepted`) as `cancelled`
  (note `Delivery cancelled` in `reassignment_reason`, the only
  note column) and withdraws its pending in-app notifications
  (`deleted_at` set — the same mechanism `withdrawNotification()`
  uses; already-read notifications are left alone).
  `cancelDelivery()` mirrors both steps in the data layer.
- **Item 20 — duplicate assignment notification
  (`dispatchData.ts`).** The assign path has exactly ONE
  notification insert per assignment (`notifyDriver`, called once
  in `assignDelivery`); the live duplicate was two assignments for
  one delivery (declined, then re-offered to the same driver)
  producing two identical notifications. A re-offer to the same
  driver now uses distinct "offered again" wording so the two are
  distinguishable.
- **Item 22 — roles seed (`adminData.ts`).** No code change was
  needed: `ROLE_PERMISSION_MATRIX` already covers all six roles and
  the Roles page already has a "Set up default permissions" button
  wired to `seedDefaultRolePermissions()` (idempotent). The live
  gap was that the seed was never run for operations_manager,
  dispatch_manager and compliance_manager (the first-admin SQL
  seeded super_admin, finance_manager and driver_support only).
  Run it from the Roles page.
- **Item 23 — refused approvals leave a trace (`financeData.ts`).**
  When `approveDelivery()` refuses a second approval, it now writes
  one audit row (`delivery.approve_refused`, with the delivery
  reference and the existing payout id) before throwing the same
  refusal message as before. If the audit write fails, the error
  says the refusal stands but could not be recorded.
- **Item 24 — previous status in audit rows (`adminData.ts`).**
  `writeAudit()` now normalises missing previous values to null
  (never `'?'`): a status-change row whose previous status is
  unknown/null/`'?'` is stored with a null status. Every
  `status_change` call site in the codebase was audited and already
  passes the real previous status (`changeDeliveryStatus`,
  `changeTicketStatus`, `setOfferStatus`, `approvePayout` /
  `markPayoutPaidOut` / `markPayoutFailed`) — no call site passes
  `'?'`. The `'?'` rows seen in the UI pass were written by the
  Stage 12 test's hand-written audit rows (its API mirror), not by
  app code; the normalisation prevents recurrence.
- **Item 34 — driver name/phone mapping (`driverProfile.ts`).**
  `ensureDriverProfile()` still copies first name, last name and
  phone from the sign-up `user_metadata` (keys `first_name`,
  `last_name`, `phone` — verified against `src/pages/Register.tsx`),
  but only when the metadata has a value: when it is empty, the
  stored profile value is kept instead of being overwritten with
  null. (The test driver was created via SQL with no metadata, so
  this is a code-path fix; the live test row keeps its stored
  values.) Note: `ensureDriverProfile()` itself still creates a
  `driver_profiles` row for whoever calls it — the gating is at the
  sign-in call site in `src/state/driver.tsx` (UI half, item 16):
  admins never call it on sign-in, and a real driver's profile is
  created lazily at onboarding instead.
- **Item 18 — payout display status (`format.ts`, `financeData.ts`,
  `driverData.ts`).** New single helper
  `displayPayoutStatus(payout, transactions)` (in `format.ts`, the
  leaf module both sides import without a cycle): a payout whose
  refund + reversal totals its amount reports `Reversed` (not
  `Paid out`); fully refunded → `Refunded`; partly refunded →
  `Partially refunded`; partly reversed (nothing refunded) →
  `Partially reversed` (new label for a case the old code fell back
  to the stored status on); otherwise the stored status label — so
  a failed-then-paid payout shows `Paid out`, with the failed
  attempt visible only in its ledger. The stored `payouts.status`
  is never changed. Both sides use it: admin
  `PayoutWithDriver.displayStatus` / `PayoutDetail.displayStatus`
  and driver `PayoutWithTransactions.displayStatus` (new field).
- **Item 19 — orphan payouts (`financeData.ts`, `driverData.ts`).**
  Payout loading resolves the delivery via `payouts.delivery_id`
  first, then linked earnings, and never renders "Delivery: —"
  when a delivery exists. `resolvePayoutDeliveries()` keeps its
  signature; the resolution order is documented in code.

### UI/pages half (Builder B)

Written 2026-12-02, same batch, **NOT deployed yet**. No
`src/lib/*` data-layer logic was changed except one display helper
(`formatDateOnly`, item 17); no migration was applied; no test data
was deleted. Verification: `npx tsc --noEmit` clean, `npm run
build` passes, local preview returns HTTP 200 on all 22 checked
routes. Forbidden-word grep zero hits; no project ref or publishable key outside
`.env`.

- **F1 — Contact form (`src/pages/Contact.tsx`,
  `src/pages/admin/Support.tsx`).** The public form now submits
  through `submitContactMessage()` with field-specific validation
  from `validateContactMessage()`; the "Thanks — your message has
  been received" note appears ONLY after the write succeeds, and a
  plain error is shown on failure (including when migration 0009 is
  not applied yet). Admin triage is a "Contact messages" section on
  the Support page (`listContactMessages()` /
  `markContactMessageRead()` / `markContactMessageResolved()`),
  read/unread + resolved states. When 0009 is pending the section
  says plainly "Contact messages are not set up yet" instead of
  crashing — detected from the raw error, because `useLiveData`
  replaces raw errors with a fallback message.
- **F2 — Edit-button gating (`src/pages/admin/DriverDetail.tsx`).**
  "Edit contact details" is shown only with `drivers.approve`;
  without it the page shows "Editing driver contact details needs
  the drivers.approve permission." The data layer already enforces
  the check (migration 0015); this is UI gating + the plain note.
- **F3 — Admin create/delete UI (`src/pages/admin/Drivers.tsx`,
  `src/pages/admin/DriverDetail.tsx`).** Drivers page has a
  "Create driver account" form (name/email/phone) with the two-step
  flow explained in plain copy and the plain-language result/error
  shown; a "Show deleted drivers" toggle uses the `includeDeleted`
  list filter and deleted rows are marked "Deleted". Driver detail
  has a delete section (reason required, two-step confirm, soft vs
  hard explained, login removal in the Supabase dashboard noted)
  and a Restore button for soft-deleted drivers. Until migration
  0016 is applied the delete/create calls fail in plain language
  (no `deleted_at` column / no admin INSERT policy) — the UI
  degrades to the error message, it does not pretend success.
- **F7 — History (`src/pages/driver/History.tsx`).** Cancelled
  deliveries now appear with outcome "Cancelled" and a Cancelled
  filter option. The delivery status is checked first: before
  migration 0014 the assignment can still read `accepted` while
  the delivery is already `cancelled` (live test DLV-20261202-
  32ZA). Fee/pay shown is the delivery's own `driver_compensation`
  as before — no amounts invented.
- **F8 — Dashboard (`src/pages/admin/Dashboard.tsx`).** The
  computed `totalPayouts` is now rendered as a "Total payouts"
  tile. The section cards for Deliveries / Dispatch / Tracking /
  Earnings & Payouts no longer say "Coming in Stage 6/7/8/9" —
  they are live links with short descriptions. The `stage` field
  on the section list was removed. Three stale "Stage 6/9/11"
  empty-state lines on DriverDetail were also replaced with plain
  copy.
- **F10 — Tracking reassign UI
  (`src/pages/admin/TrackingDetail.tsx`).** A "Reassign delivery"
  section for in-progress deliveries (assigned … arrived at
  destination): choose another approved driver, reason required,
  two-step confirm naming the current driver + delivery, calls
  `reassignDelivery()`; success shows the new assignment, refusal
  shows the plain message. Needs `dispatch.assign` +
  `deliveries.manage` (checked in the data layer too); without
  them a plain note is shown. The correction form is untouched.
- **Item 15 — Admin sign-in redirect (`src/pages/Login.tsx`,
  `src/pages/Register.tsx`).** After sign-in the user's roles are
  checked: admins go straight to `/admin`, drivers to the Driver
  Portal / onboarding. The old behaviour landed every admin on
  `/driver` first (flashing "You need to log in. Try again" + an
  empty portal). The already-signed-in redirect on both pages does
  the same role check.
- **Item 16 — Admin sign-ins create Pending driver applications
  (`src/state/driver.tsx`).** The session handler now checks the
  signer's admin roles before calling `ensureDriverProfile()`: an
  admin never gets a `driver_profiles` row from sign-in. A real
  driver's profile is still created lazily at the KYC application
  form (`src/pages/driver/KycApplication.tsx` already calls
  `ensureDriverProfile()` when the form loads), so no driver
  flow changes. No `src/lib` change was needed — the gate is at the
  call site.
- **Item 17 — Date off-by-one (`src/lib/format.ts`,
  `src/pages/admin/DriverDetail.tsx`,
  `src/pages/driver/Profile.tsx`).** New `formatDateOnly()` parses
  a YYYY-MM-DD value as UTC and formats in UTC, so a stored date
  of birth / licence expiry / document expiry renders as the same
  calendar date in admin and driver views (the old `formatDate()`
  shifted it a day back in US timezones). Timestamptz fields
  (created_at, etc.) still use `formatDate()` /
  `formatDateTime()`. Stored values unchanged.
- **Item 18 — Payout display UI (`src/pages/driver/Payouts.tsx`,
  `src/pages/admin/PayoutDetail.tsx`,
  `src/pages/admin/Earnings.tsx`).** The driver Payouts page now
  renders the data layer's `displayStatus` and groups sections by
  it (a fully refunded + reversed payout sits under "Reversed or
  refunded", not "Paid out"). Admin PayoutDetail and the Earnings
  payouts table already rendered `displayStatus` (Builder A wired
  them) — verified, no change needed there. The DriverDetail
  workspace payout lines no longer show the stored status label at
  all; they link to the payout detail where `displayStatus` lives.
- **Item 19 — Orphan payout display (`src/pages/driver/Payouts.tsx`,
  `src/pages/admin/PayoutDetail.tsx`,
  `src/pages/admin/Earnings.tsx`).** A payout with no delivery now
  shows "No delivery linked — contact support" instead of a bare
  "—". No reference is invented.
- **Item 22 — Roles seed UI (`src/pages/admin/Roles.tsx`).**
  Verified, no change needed: the "Set up default permissions"
  button is shown whenever any role has no permissions, labelled
  clearly, and wired to `seedDefaultRolePermissions()`. After
  seeding, all six roles show their permissions; the seed itself
  still has to be run (it was never run live).
- **Item 24 — Audit display (`src/pages/admin/AuditLogs.tsx`,
  `src/pages/admin/DriverDetail.tsx`,
  `src/pages/admin/DeliveryDetail.tsx`).** Verified, no change
  needed: all three render sites use `auditValueText()`, which
  returns "—" for a null previous value (and `writeAudit()` now
  normalises missing previous values to null, never `'?'`). No
  `'?'` rendering remains in the pages.
- **Item 25 — Earnings CSV button (`src/styles/index.css`).**
  `.btn-outline-light` is white text on transparent — made for the
  blue hero, unreadable on white admin pages. Inside `.admin-shell`
  it now renders blue text/border on white (hover: pale blue),
  which fixes the Export CSV buttons on Earnings and every other
  admin `outline-light` button (Reports, PayoutDetail,
  SupportDetail). The hero keeps the white version.
- **Item 26 — Proof-card overlap (`src/styles/index.css`).**
  `.field-hint` carries a -8px top margin that pulled the hint over
  the line above it inside cards — the Tracking proof card's "step
  shown" note overlapped the notes line. Inside `.card` the hint
  now has a 6px top margin instead.
- **Item 27 — Admin header (`src/layouts/AdminLayout.tsx`).** The
  topbar title is now role-aware: "Super Admin Control Center"
  only for a Super Admin, otherwise "<Role> — Admin Control
  Center" (e.g. "Finance Manager — Admin Control Center"), or the
  neutral "Admin Control Center" while roles are loading.
- **Item 28 — Masking consistency (`src/pages/admin/Dashboard.tsx`,
  `src/pages/admin/PayoutDetail.tsx`).** The last ad-hoc maskings
  (`` `${bankName} ••••${last4}` ``) now use `maskAccountNumber()`.
  Driver Profile, admin PayoutDetail, admin Dashboard "Payouts
  under review" and driver Payouts all show bank name + last 4
  only. Note: until migration 0012 is applied,
  `loadPayoutAccountDisplay()` returns null and the admin views
  show "No payment details on file yet" — that is the degraded
  state, not missing data.
- **Item 29 — Login button label.** One label everywhere: "Sign
  in". Changed on Login (heading, button, "Signing in…" while
  loading), Register, Forgot password, Reset password, Home hero /
  CTA, and the public header. Driver-portal error strings ("You
  need to log in.") now read "You need to sign in."
- **Item 30 — Forgot-password hint
  (`src/pages/ForgotPassword.tsx`).** "Enter the email from your
  driver account." is now always shown in neutral `field-hint`
  styling before submit; only after a validation failure does the
  same text appear in red (the error replaces the hint).
- **Item 31 — Login stale error (`src/pages/Login.tsx`).** The
  error message clears as soon as the user edits the email or
  password field.
- **Item 32 — Register validation (`src/pages/Register.tsx`).**
  Field-specific messages under each field (first name / last
  name / valid email / password of 6+ characters / agreeing to the
  Driver Terms), cleared as the field is edited; the
  already-registered case is now an email-field message with the
  "Sign in with that email" link.
- **Item 33 — Driver Offers page (`src/pages/driver/Offers.tsx`,
  `src/components/OfferCard.tsx`).** A "Your offer history"
  section lists every response the driver has given (accepted /
  pending / declined / expired), including answers to offers that
  are no longer active or in window — those rows say "An offer
  that is no longer available" with the response and date, because
  the `driver_offers` RLS policy only returns active, eligible
  offers to a driver, so no title can be read for them (none is
  invented). OfferCard now labels pending and expired responses
  correctly instead of rendering them as "declined".
- **Item 35 — Responsive admin tables (`src/styles/index.css`,
  `src/pages/admin/Deliveries.tsx`,
  `src/pages/admin/Earnings.tsx`,
  `src/pages/admin/AuditLogs.tsx`,
  `src/pages/admin/Support.tsx`,
  `src/pages/admin/Drivers.tsx`).** Wide tables are wrapped in a
  `.table-scroll` horizontal-scroll container (min-width 640px).
  Code-verified only — no live narrow-width check is possible in
  this turn.

### Degraded states while migrations 0008–0016 are unapplied (UI)

- **0009 pending:** the public Contact form refuses submissions
  with "the contact inbox has not been set up yet", and the admin
  Contact messages section shows "Contact messages are not set up
  yet". No message is lost silently.
- **0012 pending:** `loadPayoutAccountDisplay()` returns null, so
  admin payout views show "No payment details on file yet" even
  when the driver has payment details saved.
- **0016 pending:** creating a driver record fails (no admin INSERT
  policy) and deleting fails (no `deleted_at` column) — both in
  plain language from the data layer; the "Show deleted drivers"
  toggle is harmless (the list falls back to the unfiltered list).
- **0008 pending:** unchanged from Stage 11 — the internal-notes
  section on SupportDetail still says migration 0008 is pending and
  refuses notes in plain language.
- **0014 pending:** History still shows a cancelled delivery
  (delivery status is checked first), but the assignment row may
  still read `accepted` and the driver may still see the
  cancellation notification until propagation is applied.
- **0017 pending:** the KYC queue, detail page, DriverDetail KYC
  section and dashboard KYC section all say identity verification
  is not set up yet; driver approval is NOT gated (the gate is
  skipped), so approvals work exactly as before.
- **0018 pending (0017 applied, code deployed):** the client gate
  in `reviewDriver()` still refuses approvals without approved KYC,
  but a direct API approve can bypass it until 0018 is applied.

### F3 creation flow + Auth-row limitation

Staff creation is still two steps because an admin cannot invent
an Auth user from client code — the person must already have an
account (sign up through Register, or an operator creates the
Auth user in the Supabase dashboard). A `profiles` row cannot be
created by an admin — `profiles.id` references `auth.users(id)`
— and the Auth Admin API is unusable with the stored `sb_secret_`
key. Driver creation is no longer two-step: migration 0025's
`create_admin_driver()` RPC creates the Auth user server-side.

### Admin-created drivers (migration 0025)

Drivers are created from the Control Center by an admin with
`drivers.approve` — one step, no two-step flow: `createAdminDriver({
firstName, lastName, email, phone, postalCode, location, password,
profilePicture })` uploads the profile picture (if one was chosen)
to the `driver-profile-pictures` bucket, then calls the
`create_admin_driver()` RPC (migration 0025, SECURITY DEFINER),
which creates the Auth user (password hashed server-side with
pgcrypto crypt, bcrypt — the plain password is never stored,
logged or emailed), the `profiles` row and the `driver_profiles`
row with status `approved` and `kyc_exempt = true`, plus one
`driver.create` audit row. The driver skips identity verification
and the waitlist and goes straight to the Driver Portal; the
admin shares the password with the driver themself. The
self-signup + KYC flow is untouched. The old two-step flow
(account must exist first, driver still does KYC) applied to
drivers before 0025; it still applies to *staff* creation below.

Deleting: `deleteDriverAccount(driverId, reason)` soft-deletes by
default (`deleted_at` + status `deactivated`; history retained).
`deleteDriverAccount(driverId, reason, true)` hard-deletes the
`driver_profiles` row only when the driver has no linked history
(checked in client code and enforced by the 0016 policy);
`restoreDriverAccount(driverId)` undoes a soft delete (back to
`under_review`). Neither path deletes the Supabase Auth user row:
to remove the login itself, an operator must delete the user in the
Supabase dashboard (Authentication → Users → delete), which
cascade-deletes the `profiles` row and, through it, the
`driver_profiles` row.

Staff users use the same two steps: `createStaffAccount({ email,
role })` (requires `roles.manage`) finds the profile by email and
grants the role via `grantRole()`; when no account exists it writes
one `staff.invite` audit row and throws a plain message, and when
the role is granted it writes one `staff.create` audit row. The
Roles page "Create staff user" form is the UI. Creating an Auth
user from client code is impossible for staff exactly as for
drivers, and removing a staff login is the same Supabase dashboard
operation.

## KYC — identity verification (admin side)

Written 2026-12-02, **NOT applied live and NOT deployed yet**.
Migrations 0017 (Builder A: data layer — `src/lib/kycData.ts`,
the single KYC application form,
`src/pages/driver/KycApplication.tsx`) + 0018 (this build: the
approval gate) and the admin KYC pages (`/admin/kyc`,
`/admin/kyc/:driverId`).
Builder A's notes live in
`~/workspace/goals/toggle-driver-website/hidden_files/kyc-build/builder-a-notes.md`
— the section below marked "[Builder A: data layer — to merge]"
has now been filled in with the verified data-layer detail.

### What is collected, where it lives, who can see what

A driver submits identity verification in the "Identity verification"
step (step 7 of 8, after Payment) of the single KYC application
form: their SSN, a photo of their ID (a required `id_photo`
document in the Documents step), and a verification video — look
straight ahead, then left, then right — recorded in the browser
or uploaded as a file. Bank details are NOT re-collected: they are
linked from the existing payout account and shown masked.

- Full SSN: only ever visible to a Super Admin (permission
  `kyc.approve`), returned by the review RPC in `src/lib/kycData.ts`
  only when the caller holds it — `loadKycForDriver()` returns
  `ssn: null` for everyone else, and the detail page then shows the
  last 4 digits only (`maskSsn`) with "Full SSN is only visible to
  Super Admins".
- ID photo and video: private buckets, 60-second signed URLs only
  (`idPhotoUrl` / `videoUrl` from the review object;
  `kycVideoViewUrl(path)` refreshes an expired video link). The
  detail page says the link expires and offers a refresh button.
- Bank details: masked only — bank name + last 4, never the full
  account number.
- No automated face matching is used anywhere: a person reviews the
  video. The pages say so in plain language. (Automated matching
  would need a paid service; the stack here is free.)
- No real SSN is written anywhere in the repo, fixtures or tests.
  The only SSN-shaped test value allowed is the obvious sequential
  one, and only inside validation tests — never in committed
  fixtures or documentation examples.

### KYC-first driver flow (2026-12-04)

"Onboarding" is gone as a section. There is one form — the KYC
application (`/driver/kyc`, `src/pages/driver/KycApplication.tsx`,
the old 8-step form reframed) — and a driver cannot reach the
dashboard until an admin accepts them:

1. Sign up → confirm email → sign in → straight to `/driver/kyc`.
   Login and Register both land there; the old `/driver/onboarding`
   route redirects to it.
2. The form collects everything in one place: personal details
   (state dropdown + city lookup), address, driving licence,
   documents (licence + ID photo required), vehicle, payment/bank
   details, SSN, and the verification video. Each step saves as it
   is completed, so a driver who leaves midway resumes where they
   left off on the next sign-in.
3. Submitting sets KYC status `pending` and the home page shows
   **"onboarding under review"**. The driver can see Home and the
   Application status page; the working pages stay locked.
4. An admin reviews the KYC (queue `/admin/kyc`, detail
   `/admin/kyc/:driverId`) and then accepts the driver. Acceptance
   requires approved KYC — enforced by `reviewDriver()` and by
   migration 0018 at the database level. Acceptance flips the home
   page to **"onboarding accepted"** and unlocks the full portal.
5. If the KYC review comes back rejected or needs more information,
   the driver is sent back to the form to resubmit (the review
   note tells them what is needed; only the SSN must be re-entered).

Enforcement is `src/components/RequireDriverAccess.tsx` (wrapping
the driver routes in `src/App.tsx`), driven by
`driverAccess(summary)` in `src/lib/driverProfile.ts`, which reads
the profile status plus the KYC status that
`loadApplicationSummary()` now also loads (`kycStatus`,
`kycAvailable`). While migration 0017 is not applied, the gate
falls back to the plain application items, so a missing migration
never locks a driver out. The sidebar and mobile nav follow the
same three states (KYC form only / Home + Application / full
portal).

### [Builder A: data layer — to merge]

Data-layer detail for the KYC feature (table, bucket, RLS, RPCs,
onboarding step, driver-side behaviour) belongs here — see
`hidden_files/kyc-build/builder-a-notes.md`. Verified against
`src/lib/kycData.ts` and migration 0017 at build time:

- `src/lib/kycData.ts` exports `loadKycStatus(driverId)` (returns
  `KycRecord | null` — null BOTH when the driver has no KYC row and
  when 0017 is unapplied), `isKycAvailable(driverId)` (the
  disambiguator: false only when 0017 is unapplied),
  `submitKyc({ ssn, idDocumentId, videoPath })`,
  `uploadKycVideo(file, fileName)`, `loadKycQueue()`,
  `loadKycForDriver(driverId)`, `reviewKyc(driverId, decision,
  reason)`, `kycVideoViewUrl(path)`, `validateSsn(ssn)`,
  `maskSsn(last4)` and the types `KycStatus`, `KycRecord`,
  `KycQueueRow`, `KycReview`, `KycDecision`, `KycBankDisplay`.
- `driverId` everywhere is the `driver_profiles` id (queue rows,
  detail route `/admin/kyc/:driverId`, gate reads). Confirmed:
  `driver_kyc.driver_id` is the primary key referencing
  `driver_profiles(id)`.
- `KycStatus` is `'not_submitted' | 'pending' | 'approved' |
  'rejected' | 'needs_info'`. `KycRecord` / `KycReview` use
  snake_case (`driver_id`, `ssn_last4`, `id_document_id`,
  `video_path`, `submitted_at`, `reviewed_at`, `review_note`);
  `KycReview` adds `ssn` (full only for `kyc.approve`, null
  otherwise), `idPhotoUrl`, `videoUrl` and `bank`
  (`KycBankDisplay`: `bank_name`, `account_holder_name`,
  `account_last4`, or null). `KycQueueRow` is `driver_id`,
  `first_name`, `last_name`, `email`, `status`, `submitted_at`.
- `loadKycQueue()` returns every driver with a KYC row — pending /
  needs_info first, then rejected, then approved. The admin queue
  page and the dashboard count filter that to the rows still
  needing work (`pending` or `needs_info`, helper
  `kycNeedsReview()` in `adminData.ts`).
- `reviewKyc()` decisions are `'approved' | 'rejected' |
  'needs_info'`; `reason` is a plain string (empty for approve);
  a reason is required for reject and request-info. It requires
  `kyc.approve` first and writes exactly one audit row
  (`kyc.approve` / `kyc.reject` / `kyc.request_info`) with the
  decision and reason only — never the SSN.
- The admin side tells "0017 unapplied" from "no KYC row" with
  `isKycAvailable()`: `loadKycGateState()`, `loadKycSummary()` and
  `loadKycQueueSafe()` in `adminData.ts` all probe it first (the
  queue probe passes a zero UUID — it only asks whether
  `masked_kyc()` exists).
- Security (0017): NO SELECT policy on `driver_kyc` at all. Full
  SSN only via the `kyc_ssn()` SECURITY DEFINER function, gated
  inside on `has_permission('kyc.approve')`. All other reads go
  through `masked_kyc()` (owner or `kyc.view` / `kyc.approve`) and
  the queue through `kyc_queue()` (`kyc.view` / `kyc.approve`).
  `ssn_last4` is derived server-side by a trigger; a CHECK keeps
  the stored SSN at exactly 9 digits. A BEFORE UPDATE trigger
  stops a driver approving their own KYC.

### New permissions

| Permission | Holders | What it controls |
|---|---|---|
| `kyc.approve` | Super Admin only | Decide a KYC review (approve / reject / request more info) and see a full SSN. |
| `kyc.view` | Super Admin, Operations Manager, Driver Support, Compliance Manager | Read-only review: ID photo, video, last-4 SSN, masked bank. Cannot decide, never sees a full SSN. |

Finance Manager and Dispatch Manager hold neither. The split is
deliberate — SSNs and identity documents are the most sensitive
data on the platform, so the decision and the full-SSN view stay
with the Super Admin while Operations, Driver Support and
Compliance can still review masked records and chase missing
items. Neither permission is UI-only: migration 0017 enforces
`kyc.approve` in the `driver_kyc` reviewer UPDATE policy and both
permissions inside its SECURITY DEFINER functions (`kyc_ssn()`,
`masked_kyc()`, `kyc_queue()`). Until 0017 is applied,
`has_permission()` returns false for both and the RPCs refuse —
the safe direction. The roles seed
(`seedDefaultRolePermissions()`) covers them by construction — it
inserts every `ROLE_PERMISSION_MATRIX` row that is missing — so the
next run from the Roles page seeds `kyc.view` for Operations
Manager, Driver Support and Compliance Manager and both
permissions for Super Admin. The seed was never run live for
Operations / Dispatch / Compliance (Stage 12 item 22), so run it
after 0017/0018 are applied.

### The approval gate (both layers) + graceful degradation

> **Change 2026-12-07 (local, not deployed yet): single approval.**
> Approving the KYC now approves the driver in the same step
> (`reviewKyc()` in `src/lib/kycData.ts` also flips
> `driver_profiles` to `approved` and writes a `driver.approve`
> audit row), and the KYC detail page then opens the driver's
> profile. The Approve button is gone from DriverDetail's driver
> actions, and the `approve` branch of `reviewDriver()` (with its
> `loadKycGateState()` gate) is removed — the bullets below
> describe the old two-step flow and are kept for the migration
> history only. Migration 0018's database gate still stands: a
> profile may only move to `approved` once the KYC is approved.
> The manual test steps 6–7 below (gate refusal, then approve
> the KYC, then the driver) no longer apply — step 7 is now just
> "approve the KYC and check the driver is approved".

> **Change 2026-12-08 (local, not deployed yet): waitlist
> (migration 0022).** Approving a KYC no longer approves the
> driver into the portal: `decide_kyc()` now sets the driver
> profile to `waitlisted` (audit action `driver.waitlist`) and
> the driver sees the "Waitlist" page on Home only
> ("You're parked here for now. We'll notify you as soon as a
> spot opens.") until a Super Admin approves them from the
> waitlist. The new SECURITY DEFINER RPC
> `approve_from_waitlist(p_driver_id)` does that move
> (`driver.approve` audit row, `drivers.approve` checked inside)
> and refuses unless the driver is currently `waitlisted`;
> migration 0018's gate still fires on the move to `approved`
> and passes because a waitlisted driver's KYC is approved by
> construction. Existing approved drivers are untouched — only
> KYC approvals after 0022 is applied land on the waitlist.
> Deploy the app code first, then apply 0022 in the Supabase
> dashboard SQL editor (the file has no begin/commit — `ALTER
> TYPE ... ADD VALUE` cannot run inside a transaction block);
> before it is applied, KYC approvals keep approving drivers
> straight into the portal and the admin button reports plainly
> that the waitlist is not set up yet. **Emails are now sent
> (2026-12-08):** approving, rejecting or asking for more
> information on a KYC emails the driver (`sendKycDecisionEmail`
> in `src/lib/kycData.ts`, called from the review page after
> `reviewKyc()` succeeds), and approving a driver from the
> waitlist emails them that a spot opened
> (`sendWaitlistRemovalEmail` in `src/lib/adminData.ts`, called
> from the driver page after `approveFromWaitlist()` succeeds).
> Both are best-effort through `sendDecisionEmail()` in
> `src/lib/emailNotifications.ts` — an email failure never rolls
> back or blocks the decision, and the admin sees the outcome
> next to the success message. The rejection / needs-info email
> carries the review reason and, when the admin wrote one, their
> message to the driver (passed from the review page's own text,
> never re-read from the database — `setKycAdminMessage()` has a
> known silent-failure risk).

A driver cannot be approved until their KYC is approved:

- **Data layer:** `reviewDriver()`'s `approve` branch calls
  `loadKycGateState()` after loading the current row and refuses
  with "KYC not approved yet — review it first." unless the KYC
  status is `approved`. Same refusal style as the existing status
  guard.
- **UI:** DriverDetail disables the Approve button (and its Confirm
  button) with the explanation and a link to the KYC review page
  while KYC is not approved, and shows a KYC section next to
  Documents (status, submitted date, review note, ID photo + video
  links, link to the detail page).
- **Database layer:** migration 0018 extends
  `guard_driver_profile_approval_permission()` (0005) so a direct
  API approve is refused the same way. It fires ONLY on transitions
  TO `approved` — already-approved drivers are unaffected, and
  reject / suspend / deactivate are unaffected. A reactivation back
  to `approved` does fire it (the driver was approved before, so
  their KYC was approved before, unless the row was removed since).
  The check is guarded with `to_regclass('public.driver_kyc')`, so
  applying 0018 on its own never blocks an approval.
- **Graceful degradation (required):** if `driver_kyc` is absent
  (0017 not yet applied), the gate is skipped everywhere —
  `loadKycGateState()` reports `available: false`, the queue,
  detail page, DriverDetail section and dashboard all say plainly
  that identity verification is not set up yet, and approvals work
  exactly as before. The code must NOT be deployed before 0017 +
  0018 are applied together; until then the gate does nothing.

### Admin can create users (two-step for staff, one-step for drivers)

The F3 two-step flow, extended from drivers to staff — see "F3
creation flow + Auth-row limitation" above. Driver creation is
one step since migration 0025: `createAdminDriver()` in
`src/lib/adminData.ts` calls the `create_admin_driver()` RPC,
which creates the Auth user, the `profiles` row and the
`driver_profiles` row (status `approved`, `kyc_exempt = true`),
so an admin-created driver skips KYC and the waitlist. The
Drivers page Create form now links to the new driver record on
success and points at Roles & Permissions for staff users. Staff
creation is new: `createStaffAccount({ email, role })` in
`src/lib/adminData.ts` requires `roles.manage`, looks the profile
up by email, and when no account exists writes one `staff.invite`
audit row and throws a plain message (same pattern as the driver
invite); when the account exists it grants the role via the
existing `grantRole()` path (which writes its own `role.grant` row
and enforces the Super Admin restriction) and writes one
`staff.create` audit row. The Roles page has a "Create staff user"
form (email + role select) with the same two-step explanation.
Driver creation stays gated behind `drivers.approve`, staff
creation behind `roles.manage`.

The limitation is unchanged: no Auth user can be created from
client code (the Auth Admin API is unusable with the stored
`sb_secret_` key; `profiles.id` references `auth.users`), so
removing a login remains a Supabase dashboard operation
(Authentication → Users → delete the user).

### Migrations

| Migration | Purpose | Applied live |
|---|---|---|
| 0017 | `driver_kyc` table, private `kyc-videos` bucket, RLS + RPCs, `id_photo` document type (Builder A) | NO — NOT APPLIED LIVE |
| 0018 | KYC approval gate in `guard_driver_profile_approval_permission()` (0005) | NO — NOT APPLIED LIVE, needs the database password + Ann's direction; apply together with 0017 before deploying the code |

### Manual test plan for the admin parts (Ann runs these herself)

1. **Queue (before 0017):** open `/admin/kyc` — it says identity
   verification is not set up yet, and the dashboard KYC section
   says the same. Approving a driver still works.
2. **Apply 0017 + 0018** (SQL editor, numeric order, database
   password), then deploy the code. Open `/admin/kyc` — the queue
   loads (empty at first).
3. **Submit KYC as a test driver** (onboarding step 7, "Identity verification" — Builder A
   test plan): the driver appears in the queue with name, email,
   "Pending review" and the submitted date; the dashboard KYC count
   goes to 1.
4. **Detail, as Driver Support (kyc.view):** open the row — ID photo
   shows, video plays, SSN shows last-4 only with "Full SSN is only
   visible to Super Admins", bank shows name + last-4. No decision
   buttons — a plain note says deciding needs `kyc.approve`.
5. **Detail, as Super Admin (kyc.approve):** the full SSN shows.
   Click "Request more info" without a reason — Confirm stays
   disabled. Enter a reason, confirm — the status becomes "Needs
   more information" and the note is recorded.
6. **Gate refusal:** on the driver's page (`/admin/drivers/:id`),
   the Approve button is disabled with "KYC not approved yet —
   review it first." and a link to the review. (The data layer
   refuses the same way if called directly.)
7. **Approve the KYC, then the driver:** approve the KYC from the
   detail page, then approve the driver — it succeeds. The audit log
   shows both decisions.
8. **DB backstop:** as a Super Admin, approve a driver whose KYC is
   pending with a direct API call — the database refuses with "KYC
   not approved yet — review it first." (migration 0018).
9. **Staff creation:** on Roles & Permissions, "Create staff user"
   with an email that has no account — the invitation is recorded
   (audit log `staff.invite`) and the form says the person must sign
   up first. Then sign that person up, repeat — the role is granted
   (`staff.create` + `role.grant` rows) and they appear under
   "Current admins".
10. **Roles seed:** on Roles & Permissions, run "Set up default
    permissions" — Operations Manager, Driver Support and Compliance
    Manager gain `kyc.view`, Super Admin gains both. The seed is
    idempotent: running it again seeds 0 rows.

## What Stage 9 built (reworked to the per-delivery payout model)

Earnings & Payouts — the financial system — on the existing schema,
reworked after Ann's correction (2026-12-01): **payouts are PER
DELIVERY and approved from the Super Admin dashboard after every
approved delivery, with exactly three states per delivery — Under
review, Processing, Paid out.** The old balance-based payout model
(create a payout from a driver's available balance, with
pending/paid/failed/cancelled states) is gone: `createPayout` and
`cancelPayout` are removed, the new-payout form is removed from the
Earnings page, and no payout is ever created from an available
balance.

**No migration was applied for this rework.** Migration
`supabase/migrations/0007_driver_payout_accounts.sql` is PROPOSED
and NOT yet applied — it adds the `driver_payout_accounts` table,
the three-state `payout_status` enum, `payouts.delivery_id`, and
the admin UPDATE policy that lets a delivery approval link its
earnings to the payout. Until it is applied, the code degrades
gracefully (see "Before migration 0007 is applied" below) and
nothing breaks: the live database currently has no payouts, so
payout reads return empty.

- **The money model** — all money math is done in integer cents
  (`toCents` / `fromCents` in `financeData.ts`); floating-point
  money math is never used, and amounts are formatted with the
  existing `money()` formatter. Available balance for a driver, in
  cents:
  `Σ(driver_earnings.amount) + Σ(earnings_adjustments.amount) −
  Σ(payouts.amount where status IN
  ('under_review','processing','paid_out')) +
  Σ(payout_transactions.amount where transaction_type IN
  ('refunded','reversed'))`. Every payout state commits funds — a
  payout under review already counts against what the driver has
  available. A refund or reversal returns money to the driver, so
  it is added back by the formula. A negative adjustment must never
  drive the resulting available balance below zero — it is refused
  in plain language. "In payouts" on the driver side is the
  earnings rows that already have a `payout_id` set. Transaction
  types used in `payout_transactions` (free text): 'created',
  'paid', 'failed', 'refunded', 'reversed'. Amounts on transaction
  rows are always positive; the type distinguishes the direction.
  ('failed' is a ledger entry for a payout that could not be paid
  and returned to under review — it is NOT a payout status.)
  Derived payout display status: 'Reversed' when the reversed total
  equals the payout amount minus the refunded total and is > 0;
  'Refunded' when the refunded total equals the payout amount;
  'Partially refunded' when 0 < refunded total < payout amount;
  otherwise the raw status label.
- **Delivery approval creates the payout** —
  `approveDelivery()` in `src/lib/financeData.ts`, called from the
  proof-review page (`src/pages/admin/TrackingDetail.tsx`) for a
  delivered delivery, after the proof photos have been checked. It
  requires `payouts.process` (checked FIRST — the payout insert is
  RLS-gated on it) and does, in order: (a) refuse in plain language
  if the delivery is not 'delivered'; (b) refuse if no earnings
  have been recorded for the delivery yet ("record earnings first"
  — earnings recording stays the Stage 9 flow); (c) refuse if a
  payout already exists for the delivery (checked via the linked
  earnings' `payout_id`); (d) create ONE payout row in state
  'under_review' with amount = the delivery's `driver_earnings` +
  adjustments linked to those earnings, in integer cents;
  (e) set `payout_id` on those earnings rows (the per-delivery
  link — `payouts` has no `delivery_id` until migration 0007);
  (f) write a `delivery_events` row ("Delivery approved — payout
  under review", event type 'delivered') so the timeline shows it;
  (g) write one audit row (`delivery.approve`); (h) insert a
  'created' `payout_transactions` ledger row. If a later step fails
  after the payout row exists, the error says exactly what did and
  did not happen (same pattern as Stage 9's partial-failure
  messages).
- **Three payout states only** — 'under_review' ("Under review"),
  'processing' ("Processing"), 'paid_out' ("Paid out"). The
  transitions, each permission-gated with
  `requirePermission('payouts.approve')` FIRST and one audit row
  each: `approvePayout` (under_review → processing, audit
  `payouts.approve`, no ledger row); `markPayoutPaidOut`
  (processing → paid_out, sets processed_by/at, 'paid' ledger row,
  audit `payouts.paid_out`); `markPayoutFailed` (processing →
  under_review with a required failure reason, 'failed' ledger row,
  failure_reason stored, audit `payouts.failed`) — the payout
  RETURNS to under review; the three visible states stay the only
  states. `refundPayout` and `reversePayout` are kept as audited
  ledger entries for paid_out payouts only (status checks updated
  from 'paid' to 'paid_out'). `insertTransaction`, `downloadCsv`,
  `recordDeliveryEarnings`, `addAdjustment`, `listEarnings` and
  `listAdjustments` are unchanged in behaviour.
- **Per-delivery payout display** — every payout is shown with its
  delivery reference, resolved through the payout's linked earnings
  rows (`driver_earnings` where `payout_id` = payout.id →
  `delivery_id` → `deliveries.reference_number`), in
  `resolvePayoutDeliveries()` (`financeData.ts`) and the driver-side
  equivalent in `loadPayouts` (`driverData.ts`). Code never reads
  `payouts.delivery_id` — that column does not exist until migration
  0007 is applied. `period_start` / `period_end` are no longer
  shown anywhere (they mean nothing for per-delivery payouts); the
  columns stay in the database.
- **Super Admin approval flow** — payouts under review are listed
  on the Super Admin dashboard (`/admin`, "Payouts under review"
  section with delivery, driver, amount, and bank name + last 4
  digits, via `loadPayoutsUnderReview()`) and on the Earnings page
  (Payouts tab, filterable by the three states). Approve and Mark
  paid out are two-step confirms on the payout detail page
  (`/admin/earnings/payouts/:id`), gated on `payouts.approve`.
  `payouts.approve` is in `ROLE_PERMISSION_MATRIX` for
  super_admin ONLY, with a `PERMISSION_DESCRIPTIONS` entry. RLS on
  payouts still requires `payouts.process` for the UPDATE, so in
  practice an approver needs both — Super Admin has both; a Finance
  Manager has `payouts.process` but NOT `payouts.approve`, so they
  can view, prepare, record earnings and adjustments, and handle
  refunds/reversals, but CANNOT approve or mark paid out.
  `seedDefaultRolePermissions()` picks the new permission up from
  the matrix — no separate seeding work.
- **Bank + payment info at KYC** — onboarding has a "Payment
  details" step between Vehicle and Review & submit (7 steps
  total): bank name, account holder name, account number, routing
  number (US, 9 digits), payment method (bank transfer only for
  now). It is required before the application can be submitted —
  EXCEPT when the `driver_payout_accounts` table does not exist
  yet (see "Before migration 0007 is applied"). Saved via
  `loadPayoutAccount` / `savePayoutAccount` in
  `src/lib/driverProfile.ts` (upsert by `driver_id`). Drivers can
  view/edit it later from their Profile page (Payment details
  section). **Bank-detail security (non-negotiable):** the full
  account number and the routing number are NEVER displayed
  anywhere — the UI shows the bank name + last 4 digits of the
  account number only (`maskAccountNumber` → "••••1234"); the
  routing number is never displayed at all. Account/routing numbers
  are never written to logs, audit rows, or error messages: audit
  rows record only THAT bank details were provided/updated (plus
  driver id), never the values — in fact no audit row is written
  for payout-account saves at all.
- **Data layer** — `src/lib/financeData.ts`:
  `parseMoneyInput` (dollars string to integer cents, null when
  invalid — empty, non-numeric, more than two decimals, or zero),
  `loadDriverBalances` (every driver with earnings / adjustments /
  committed / refunded / available in cents, sorted by driver
  name), `availableBalanceFor`, `listEarnings` / `listAdjustments` /
  `listPayouts` (newest first, first 100, with driver names and
  delivery references resolved in code), `listUnrecordedDeliveries`
  (delivered deliveries with no `driver_earnings` row, with the
  latest accepted/completed assignment naming the driver),
  `recordDeliveryEarnings` (base pay from the delivery's own
  `driver_compensation`, never from user input, plus optional tip /
  incentive rows; the duplicate guard is per earning type, so
  re-running after a partly-saved record only adds the missing
  rows), `addAdjustment` (negative amounts checked against the
  available balance first), `loadPayoutDetail`,
  `loadPayoutsUnderReview`, `loadPayoutAccountDisplay`,
  `resolvePayoutDeliveries`, `approveDelivery`, `approvePayout`,
  `markPayoutPaidOut`, `markPayoutFailed`, `refundPayout`,
  `reversePayout`, and `downloadCsv` (client-side Blob download
  with proper CSV escaping). Every write function checks its
  permission FIRST via `requirePermission()` and writes one audit
  row; if the audit write fails after the data change saved, it
  throws `auditFailedError()`.
- **Per-action table**

  | Action | What it does | Permission | Audit action |
  | --- | --- | --- | --- |
  | Record delivery earnings | Inserts a 'delivery' row for the delivery's `driver_compensation`, plus 'tip' / 'incentive' rows when > $0.00 | earnings.manage | earnings.record |
  | Add adjustment | Inserts an `earnings_adjustments` row (positive or negative); a deduction that would take the balance below $0.00 is refused | earnings.adjust | earnings.adjust |
  | Approve delivery | Creates ONE payout, status 'under_review', amount = the delivery's earnings + linked adjustments; links the earnings (`payout_id`); records the approval in the delivery timeline; inserts a 'created' ledger row | payouts.process | delivery.approve |
  | Approve payout | Under review → processing; no ledger row (no money moves) | payouts.approve (+ payouts.process via RLS) | payouts.approve |
  | Mark paid out | Processing → paid out; sets processed_by/at; inserts a 'paid' ledger row | payouts.approve (+ payouts.process via RLS) | payouts.paid_out |
  | Mark failed | Processing → under review with a required failure reason; inserts a 'failed' ledger row; the payout can be approved again once the problem is fixed | payouts.approve (+ payouts.process via RLS) | payouts.failed |
  | Record refund | Paid out only; inserts a 'refunded' ledger row (amount ≤ payout − refunded − reversed); adds the amount back to the available balance — no earnings adjustment is created | payouts.process | payouts.refund |
  | Record reversal | Paid out only; inserts a 'reversed' ledger row for the whole remainder; adds it back to the available balance — no earnings adjustment is created | payouts.process | payouts.reverse |

- **Earnings & Payouts page** (`/admin/earnings`) — summary cards
  at the top (total earnings all time, total adjustments, total
  committed payouts, total available across drivers — all from live
  data, $0.00 when empty, nothing invented). Four tabs: Earnings
  (filters + Export CSV of the filtered rows; the table shows date,
  driver, delivery reference, type, description, amount, and 'In
  payout' vs 'Available'); Adjustments (add-adjustment form with
  driver select, optional linked earning, amount accepting a leading
  minus, reason required; table with +/− amounts and who recorded
  it); Payouts (filters by the three states + Export CSV; the table
  shows date, driver, delivery reference, amount, status, and
  processed by — there is NO new-payout form: payouts are created
  only by approving a delivered delivery); Record earnings
  (delivered deliveries with no earnings yet, each with base pay
  shown read-only from the delivery and tip/incentive inputs;
  deliveries with no accepted driver say plainly that earnings
  cannot be recorded). Each write form is hidden with a
  plain-language note when the admin lacks its permission; the lists
  stay visible to any admin. The page states plainly: "Payouts here
  are records for now — no money is sent from this page. A payout
  provider integration is a later step."
- **Payout detail** (`/admin/earnings/payouts/:id`) — payout
  summary (driver, amount, status including the derived
  Refunded/Reversed/Partially refunded, delivery reference, paid-to
  bank name + last 4 digits, created date, processed by/at, failure
  reason when a payout was returned to under review), the driver's
  current available balance, the transaction ledger (oldest first),
  and the actions (Approve payout, Mark paid out, Mark failed,
  Record refund, Record reversal), each as a two-step confirm with a
  plain-language success/error message. Approve / Mark paid out /
  Mark failed are shown only to admins with `payouts.approve`;
  Record refund / Record reversal only to admins with
  `payouts.process`; each group explains plainly when it is hidden
  and why.
- **Export behaviour** — Export CSV downloads the rows currently
  shown (the active filters, including the date range, are applied
  to the export). Fields containing a comma, quote or newline are
  quoted, with internal quotes doubled.
- **Driver-side pages** — the driver Payouts page is rewritten
  around the three states (Under review / Processing / Paid out
  sections, delivery reference + amount each); the "available
  balance can be included in your next payout" copy and the
  pending/processing vs paid/failed/cancelled split are gone. The
  driver Earnings page "Next payout" now finds a payout in
  under_review or processing and shows its delivery reference.
  `loadEarnings` in `src/lib/driverData.ts` uses the SAME formula
  as the admin side (see the money model above) and its return
  shape is unchanged (`{ rows, adjustments, total, available,
  inPayouts, byType }`).
- **No real money moves** — payouts here are records only. No
  payment provider (Stripe, Wise or any other) is integrated.
  Payout-account details are entered by the driver at onboarding
  (KYC step) and edited from their Profile; the admin side shows
  only the bank name + last 4 digits of the account number.

### Before migration 0007 is applied (graceful degradation)

The live database does not yet have `driver_payout_accounts` or
the new enum values, and `driver_earnings` has no admin UPDATE
policy. The code MUST NOT break before the migration is applied:

- **Onboarding Payment step / Profile payment section:** the
  `driver_payout_accounts` query fails with PostgREST PGRST205
  ("Could not find the table"). `isMissingTableError()` in
  `src/lib/driverProfile.ts` detects that, and the pages show the
  plain-language notice "Payment details can't be saved yet — the
  payout setup hasn't been applied. You can still submit your
  application and add them later from your Profile." The
  application can be submitted without payment details — onboarding
  is NEVER blocked on a missing table.
- **Delivery approval:** writing a payout with status
  'under_review' fails at the database (the enum value does not
  exist yet), and linking the earnings fails at RLS (no UPDATE
  policy yet). `approveDelivery()` catches both and reports them
  in plain language ("the payout setup hasn't been applied yet")
  instead of crashing, saying exactly which steps did and did not
  happen. Reads are unaffected — the live database currently has
  zero payouts, so payout lists and the dashboard section simply
  show their empty states.
- **Known pre-0007 limitation:** if a payout row is created but
  its earnings cannot be linked (step (e) fails), the duplicate
  guard in `approveDelivery()` — which checks the linked earnings'
  `payout_id` — cannot see that payout, so approving the same
  delivery again would create a second payout. Check the Payouts
  tab first, and apply migration 0007 (which adds the UPDATE policy
  and the `delivery_id` backfill) before approving deliveries for
  real.

### Manual test steps (Ann runs these herself — payout rework)

**First: apply migration 0007.** In the Supabase dashboard SQL
editor, run
`supabase/migrations/0007_driver_payout_accounts.sql` top to
bottom (the two DROP VALUE statements at the end run after the
commit — see the file header). Verify in the Table Editor that
`driver_payout_accounts` exists, that `payout_status` has exactly
the values under_review, processing, paid_out, and that `payouts`
has a `delivery_id` column.

1. Sign in as a driver and open onboarding: the steps are now
   Personal, Address, Licence, Documents, Vehicle, Payment,
   Review. On the Payment step enter a bank name, account holder
   name, account number and 9-digit routing number — the payment
   method shows as bank transfer. Submit the application, then open
   your Profile: the Payment details section shows the bank name +
   last 4 digits only (for example "••••1234") — the full account
   number and the routing number are never shown. Change the bank
   name and save: it updates without asking for the account number
   again.
2. Sign in as an admin. Open Earnings & Payouts
   (`/admin/earnings`): with no drivers and no earnings yet the four
   summary cards all show $0.00 and every tab shows its honest empty
   state ("No earnings recorded yet…", "No adjustments recorded
   yet.", "No payouts created yet — approve a delivered delivery
   from its proof-review page to create its payout.", "No delivered
   deliveries are waiting for earnings…"). There is no new-payout
   form on the Payouts tab.
3. Create a delivery, send it to the dispatch queue, assign it to an
   approved driver, and have the driver accept and mark it delivered
   (Driver Portal → Assignments). On the "Record earnings" tab the
   delivery now appears with the driver and the delivery pay shown
   read-only from the delivery. Enter a tip of 2.50 and an incentive
   of 5.00 and submit: the delivery disappears from the list, and on
   the "Earnings" tab three rows appear (delivery pay, tip,
   incentive) with the delivery reference and status "Available".
   The summary cards now show the totals.
4. On the "Adjustments" tab, add an adjustment of 3.00 with a reason:
   it appears in the table with +$3.00 and your name. Try a deduction
   of more than the driver has available (for example -999.00): it is
   refused in plain language and nothing is saved.
5. Open the delivered delivery's tracking page
   (`/admin/tracking`, click the delivery) and check its proof
   photos. Click "Approve delivery" and confirm: the payout is
   created under review. On the admin dashboard (`/admin`) the
   "Payouts under review" section now lists it with the delivery
   reference, driver, amount and the bank name + last 4 digits. On
   the Earnings page Payouts tab it appears with status Under
   review and the delivery reference. In the Driver Portal, the
   driver's Payouts page shows it under "Under review" with the
   delivery reference, and their available balance is already
   reduced by the payout amount. Try approving the same delivery
   again: it is refused in plain language ("already has a payout").
   Try approving a delivery with no earnings recorded: it is refused
   ("record earnings first").
6. Open the payout (click it on the dashboard or the Payouts tab):
   the detail page shows the delivery, the paid-to bank name + last
   4 digits, and the ledger with the 'created' entry. As a Super
   Admin, click "Approve payout" and confirm: the status becomes
   Processing. Click "Mark paid out" and confirm: the status becomes
   Paid out, the ledger gains a 'paid' entry, and processed by/at
   are filled in. Record a refund of part of the amount with a
   reason: the status becomes "Partially refunded" and the refunded
   amount is added back to the driver's available balance. Record a
   reversal with a reason: the status becomes "Reversed" and the
   rest is added back too.
7. Approve a second delivery's payout, then on its detail page click
   "Mark failed" with a reason: the payout RETURNS to under review
   with the failure reason shown — there is no failed state. Approve
   it again and mark it paid out to confirm the round trip works.
8. On the "Earnings" tab, filter by type and by date, then click
   "Export CSV": the downloaded file contains only the rows matching
   the filters. Do the same on the "Payouts" tab (the export now has
   a Delivery column instead of a period).
9. Try the permission rules: sign in as an admin whose role has no
   finance permissions (a Dispatch Manager as seeded). The lists are
   still visible, but the adjustment form, the record-earnings forms
   and the payout actions are all hidden with a plain note naming
   the missing permission. Sign in as a Finance Manager: the finance
   forms are available and refunds/reversals work on paid out
   payouts, but the Approve payout / Mark paid out buttons are not
   shown — a Finance Manager has `payouts.process` but not
   `payouts.approve`, and the page says so plainly.
10. In the Supabase dashboard Table Editor, check that
    `driver_earnings` rows are append-only except for the payout
    link (only `payout_id` may change — try editing an amount on a
    row and it is refused), that every action above wrote one row in
    `audit_logs` (`earnings.record`, `earnings.adjust`,
    `delivery.approve`, `payouts.approve`, `payouts.paid_out`,
    `payouts.failed`, `payouts.refund`, `payouts.reverse`), and
    that no payment provider is integrated anywhere.

## What Stage 10 built

Offers and notifications management — admin side only, on the
existing schema. **No new migration was needed and none was
applied.** The `driver_offers`, `offer_eligibility`,
`offer_responses` and `notifications` tables already existed
(migration 0001) and the driver side already read them (Stage 4),
so Stage 10 only writes the rows the driver side already expects.
The driver side is unchanged.

- **Offers** (`/admin/offers`, `src/lib/offersData.ts`,
  `src/pages/admin/Offers.tsx`) — create offers with title,
  description, reward, start / end dates, and eligibility: individual
  approved drivers, or all approved drivers. The schema has no
  driver-group table, so no grouping system was invented — "all
  approved drivers" is a filter on the existing driver status.
  Publish modes: publish now (status 'active', starts now), schedule
  (status 'active' with a future starts_at — the driver side filters
  it out until that time, so there is no separate scheduled state),
  or save as a draft. Status moves, each permission-gated with
  `requirePermission('offers.manage')` FIRST and one audit row each:
  `offer.publish` (draft/paused → active), `offer.pause` (active →
  paused), `offer.cancel` (draft/paused/active → cancelled),
  `offer.expire` (active/paused → expired). Publishing refuses in
  plain language when the offer has no eligible drivers or its end
  date has already passed. Only drafts can be edited
  (`offer.update`); once published, an offer's terms are fixed so a
  driver is never shown one reward and paid another — change who
  sees it with eligibility instead (`offer.eligibility`, which
  replaces the eligible-driver list; drivers removed stop seeing the
  offer, their past responses stay on record), or cancel it and
  create a new one. Every offer card shows eligible / accepted /
  declined / waiting-for-an-answer counts and expands to a
  per-driver response table (name, answer, when, eligibility
  reason). An offer whose end date has passed is shown as "Ended"
  until an admin marks it expired — the driver side already hides it
  in that state, so this is a label and a cleanup action, not a
  visibility change.
- **Offer visibility, exactly as the driver side reads it** — a
  driver sees an offer only when status is 'active', an
  `offer_eligibility` row marks them eligible, and now falls inside
  starts_at / ends_at (`loadOffers` in `driverData.ts`). Draft,
  paused, cancelled and expired offers are never visible. Offers
  stay separate from assignments: creating or publishing an offer
  never assigns a delivery and never broadcasts work.
- **Notifications** (`/admin/notifications`,
  `src/pages/admin/Notifications.tsx`) — send a targeted in-app
  notification to individual approved drivers or to all approved
  drivers, optionally linked to an offer (`related_offer_id`), and
  list sent notifications with recipient, read / unread state and
  read time exactly as the driver side records it (`is_read` /
  `read_at`). One row per recipient, channel always 'in_app'. A sent
  notification can be withdrawn (soft delete — sets `deleted_at`,
  audit `notification.withdraw`); drivers stop seeing it and the
  row is kept for the record. **In-app first, email copy second**
  — after the rows are saved, a copy is also sent by email (see
  "Email notifications (Resend)" below). No SMS is sent anywhere.
  Sending (`notification.send`) and withdrawing need
  `notifications.manage`.
- **Offer notifications** — from an active offer, "Notify eligible
  drivers" sends one in-app notification per eligible driver
  (`New offer: <title>`, linked to the offer with
  `related_offer_id`), plus the email copy. Drivers already notified
  about that offer are skipped, so a second send only reaches
  drivers added since the first. Needs `notifications.manage`.
- **Money** — the reward is typed in dollars, parsed with
  `parseMoneyInput` from `financeData.ts` (integer cents; a reward
  must be above $0.00), and stored with `fromCents` — no
  floating-point money math anywhere.
- **Permissions and audit — what is and is not enforced in the
  database.** `offers.manage` IS enforced by RLS: the
  `driver_offers_write_admin` and `offer_eligibility_write_admin`
  policies (0002) require `has_permission('offers.manage')`, and
  every offer write here also checks it first via
  `requirePermission()`. `notifications.manage` is NOT enforced by
  RLS: the `notifications_insert_admin` policy (0002) checks only
  `is_admin()`, so any admin could insert a notification at the
  database layer. Stage 10 enforces it in the UI / data layer only
  (the send controls are hidden without it and `sendNotification` /
  `withdrawNotification` / `notifyOfferDrivers` refuse first) — do
  not claim backend enforcement for it. Admins without a permission
  see the lists but get a plain note naming the missing permission
  instead of the write controls, following the Stage 9 pattern.
  Every write writes one audit row (`offer.create`, `offer.update`,
  `offer.publish`, `offer.pause`, `offer.cancel`, `offer.expire`,
  `offer.eligibility`, `notification.send`,
  `notification.withdraw`); if the audit write fails after the
  change saved, the function throws the established "saved but NOT
  recorded" error. `offer_responses` are never written from the
  admin side — drivers answer offers themselves.
- **Admin dashboard** — two new counts from `loadAdminDashboard()`
  (`activeOffersCount`, `notificationsSentCount`), shown as stat
  tiles and on the Offers / Notifications link cards, which are now
  live links instead of "Coming in Stage 10". The driver workspace
  offers / notifications sections are unchanged (they already read
  these rows); the workspace empty state now links to
  `/admin/offers` instead of saying offer management is Stage 10.

### Manual test plan for Ann (Stage 10)

No test accounts or test data exist, so do this with a real admin
account and a real approved driver (the same driver account you
sign in with on the Driver Portal side to check what the driver
sees). The first admin is created as described in "First admin"
below; the driver must already be approved.

1. Sign in as a Super Admin and open `/admin/offers`. It says "No
   offers yet."
2. Create an offer as a draft (title, reward e.g. 12.50, all
   approved drivers). It appears as Draft and the driver does NOT
   see it under Driver Portal → Offers.
3. Open the draft, edit the reward, save. Publish it. The driver
   now sees it under Offers with the reward. Accept it as the
   driver; back on `/admin/offers`, expand the offer — the driver
   shows as Accepted with the time.
4. Create a second offer with "Schedule for a start date" set to
   tomorrow. It is Active but the driver does NOT see it yet.
5. From the active offer, use "Notify eligible drivers in the app".
   The driver sees a notification titled "New offer: …" under
   Notifications. Send it again — it refuses, saying every eligible
   driver has already been notified.
6. Pause the first offer. The driver stops seeing it. Publish it
   again from Paused — it reappears.
7. Open `/admin/notifications`. Send a notification to one driver
   only, with a message. It appears in the sent list as Unread; the
   driver sees it, marks it read, and the admin list changes to
   Read. Withdraw it — the driver stops seeing it.
8. Try the permission rules: sign in as an admin whose role has no
   `offers.manage` / `notifications.manage` (a Dispatch Manager as
   seeded has neither). The lists are still visible, but the create
   / publish / send controls are hidden with a plain note naming the
   missing permission. Sign in as a Super Admin: everything is
   available.
9. In the Supabase dashboard Table Editor, check that every action
   above wrote one row in `audit_logs` (`offer.create`,
   `offer.update`, `offer.publish`, `offer.pause`,
   `offer.eligibility`, `notification.send`,
   `notification.withdraw`). No SMS is sent anywhere; email copies
   are covered by the Resend test below.

## What Stage 11 built

Support and reporting — admin side only, on the existing schema.
**No new migration was needed for the support and reporting
features themselves, and none was applied.** The
`support_tickets` and `support_messages` tables already existed
(migration 0001) and the driver side already read/wrote them
(Stage 4), so Stage 11 only writes the rows the driver side
already expects. The driver side is unchanged. One migration file
was written but NOT applied — see "Internal notes (migration 0008,
not applied)" below.

- **Support list** (`/admin/support`, `src/lib/supportData.ts`,
  `src/pages/admin/Support.tsx`) — all tickets, newest first
  (first 200), with search (subject, driver name/email, category)
  and a status filter. Each row shows the driver (linked to their
  workspace), category, status badge, assignee, message count and
  last activity. Honest empty states: "No support tickets yet" with
  no tickets, "No tickets match that search" with a filter that
  matches nothing. Reading tickets needs no permission — any admin
  may read them (RLS allows admin select); the write controls are
  gated separately.
- **Ticket detail** (`/admin/support/:id`,
  `src/pages/admin/SupportDetail.tsx`) — the ticket with its full
  message thread in order (driver messages and admin replies, each
  labelled "Driver" / "Support" with the author's name and time),
  driver link, opened / last-updated times, assignee, and the audit
  history for the ticket. Replying writes a `support_messages` row
  with `sender_id` = the admin's Auth user id — the exact row the
  driver side already reads, so the reply appears on the driver's
  Support page as a "Support" message. Status change covers all
  five `ticket_status` values (`open`, `in_progress`,
  `waiting_on_driver`, `resolved`, `closed`); the `updated_at`
  trigger (0004) moves `updated_at` on the same update. A
  delivery-linked problem is recorded in the subject/body — there
  is no delivery link on the ticket, and tickets carry no file
  attachments by design (the proof / driver-documents buckets are
  not misused for them).
- **Assignment** — a ticket is assigned to a staff member, who is
  an admin user from the existing `admin_roles` data
  (`loadActiveAdmins`); there is no separate staff table.
  `support_tickets.assigned_to` already existed (0001, references
  `profiles`), so no migration was needed. Assign or unassign;
  `assigned_to` is shown on the list and the detail page.
- **Internal notes (migration 0008, NOT applied).** The applied
  schema has NO column or table for admin-only notes, and writing a
  note into `support_messages` would show it to the driver — so
  Stage 11 does not fake it. Migration
  `supabase/migrations/0008_support_internal_notes.sql` (written,
  NOT applied — it needs Ann's direction to apply) adds an
  append-only `support_ticket_notes` table (ticket, author, body,
  created_at) with admin-only RLS for select and insert and no
  UPDATE/DELETE policy, so drivers cannot read, write or even list
  notes. The data layer (`loadTicketNotes` / `addTicketNote` in
  `supportData.ts`) and the detail page already support notes: when
  the table does not exist yet the section says so plainly
  ("Internal notes are not available yet — migration 0008 has not
  been applied") instead of failing or writing the note somewhere
  the driver can see, and adding a note refuses in plain language
  until the migration is applied. The row type is in
  `src/lib/database.types.ts`, marked as pending application.
- **Reports** (`/admin/reports`, `src/pages/admin/Reports.tsx`,
  `loadReportData` in `supportData.ts`) — driver operations
  (drivers by status, new drivers in range), delivery operations
  (deliveries by status, new deliveries in range, deliveries &
  earnings over time per day / per week), financial operations
  (earnings in range, earnings by type, payouts by status with
  counts and amounts), offers & notifications (offers by status,
  driver responses, notifications sent in range), support (tickets
  by status and category, open / in-progress count) and admin
  activity (audit actions by action name, most frequent first, plus
  the 10 most recent audit rows). Date-range filters: Last 7 / 30 /
  90 days, All time, or custom from/to dates. Driver, delivery and
  offer status breakdowns are current totals (a status is a "now"
  fact); the payout breakdown covers payouts created in the range,
  grouped by current status, so it adds up to the "Payouts in
  range" total. "In range" counts, money totals, the time series
  and audit activity follow the range. Charts are the same plain CSS bars as the admin dashboard
  (`StatusBars`, now exported from `Dashboard.tsx`) — no charts
  library. CSV export reuses the `downloadCsv` pattern from
  `financeData.ts` (drivers, deliveries, financial operations,
  offers, tickets, admin activity — one file per section). Every
  figure is computed live from the real tables; money is summed in
  integer cents (`toCents` / `fromCents`). Empty tables produce
  zeros and honest empty states, never invented numbers.
- **Permissions and audit — what is and is not enforced in the
  database.** `support.manage` and `reports.view` are NOT enforced
  by RLS — no policy references them. The RLS policies on
  `support_tickets` / `support_messages` (0002) check `is_admin()`
  only, verbatim:

  ```sql
  create policy "support_tickets_update_admin"
    on public.support_tickets for update
    using (public.is_admin())
    with check (public.is_admin());

  create policy "support_messages_insert_participant_or_admin"
    on public.support_messages for insert
    with check (
      public.is_admin()
      or (
        sender_id = auth.uid()
        and exists (
          select 1 from public.support_tickets t
          where t.id = ticket_id and public.is_driver_owner(t.driver_id)
        )
      )
    );
  ```

  So any admin could reply to or change a ticket at the database
  layer. Stage 11 enforces `support.manage` in the UI / data layer
  only: every write (`replyToTicket`, `changeTicketStatus`,
  `assignTicket`, `addTicketNote`) checks it FIRST via
  `requirePermission()` and refuses in plain language, and the
  write controls are hidden without it (the ticket lists stay
  visible). `reports.view` gates the whole Reports page — without
  it the page explains the missing permission instead of loading
  figures. Do not claim backend enforcement for either. Every
  support write writes one audit row (`support.reply`,
  `support.status_change`, `support.assign`, `support.note_add`);
  if the audit write fails after the change saved, the function
  throws the established "saved but NOT recorded" error.
  `support_messages` rows from drivers are never written from the
  admin side — drivers reply themselves.
- **Admin dashboard** — one new count from `loadAdminDashboard()`
  (`openTicketsCount`: tickets open or in progress), shown as a
  stat tile, and the Support / Reports link cards are now live
  links instead of "Coming in Stage 11".

### Manual test plan for Ann (Stage 11)

No test accounts or test data exist, so do this with a real admin
account and a real driver who has opened a ticket (the same driver
account you sign in with on the Driver Portal side to check what
the driver sees). The first admin is created as described in
"First admin" below; the driver must already exist.

1. As the driver, open Driver Portal → Support and create a ticket
   (subject, category Delivery, describe a problem). It appears
   under "Your tickets" as Open.
2. Sign in as a Super Admin and open `/admin/support`. The ticket
   is listed with the driver, category, Open status, "Unassigned"
   and 1 message. The dashboard shows 1 open ticket.
3. Open the ticket. The driver's first message is shown, labelled
   "Driver" with their name and time. Reply as the admin. Back on
   the driver side, the reply appears as a "Support" message.
4. Change the status to In progress, then to Waiting on driver,
   then Resolved. Each change is recorded — check the History
   section on the ticket and `audit_logs` in the Supabase dashboard
   (`support.reply`, `support.status_change`).
5. Assign the ticket to another admin (pick from the dropdown of
   active admins). The list now shows the assignee. Unassign it —
   it shows "Unassigned" again.
6. Internal notes: the notes section says migration 0008 has not
   been applied yet, and adding a note refuses plainly. Nothing
   about the note appears in the conversation the driver sees.
   (After migration 0008 is applied: add a note, check it appears
   under Internal notes for admins, and check the driver still
   cannot see it on their Support page.)
7. Open `/admin/reports`. With no data yet it shows zeros and
   "No drivers yet" / "No deliveries yet" / "No tickets yet" —
   nothing invented. Change the range to Last 7 days / All time
   and pick custom from/to dates; the "in range" counts follow the
   range. Download the drivers-by-status and tickets-by-status
   CSVs and open them — they list the live counts.
8. Try the permission rules: sign in as an admin whose role has no
   `support.manage` (a Dispatch Manager as seeded has none). The
   ticket list and detail are still visible, but the reply box,
   status change and assignment controls are hidden with a plain
   note naming the missing permission. Sign in as an admin with no
   `reports.view` (no seeded role lacks it — revoke it from a role
   on the Roles page first, then restore it): `/admin/reports`
   explains the missing permission instead of loading figures.
   Sign in as a Super Admin: everything is available.
9. In the Supabase dashboard Table Editor, check that every action
   above wrote one row in `audit_logs` (`support.reply`,
   `support.status_change`, `support.assign`, and `support.note_add`
   once migration 0008 is applied).

## Email notifications (Resend)

> **Change 2026-12-07: Mailjet is gone — the provider is now
> Resend.** Mailjet was never usable: it blocked the account
> because a business could not be verified (Toggle Driver is a
> proposal). The function was rewritten to send through Resend
> and deployed 2026-12-07 (commit 42454d5, Vercel deployment
> dpl_AzmfG1iv7iWEjKDw9kvnAK2rMNei, READY). The old Mailjet
> setup steps below are superseded — do not follow them. The
> `MAILJET_*` Vercel env vars are still set and are to be removed
> once the Resend swap has been tested live.

An addition to Stage 10's notifications — not a new numbered stage,
and no migration was needed or applied. Every admin notification is
in-app first: the notification rows are saved and audited exactly as
before, and only then is a copy sent by email. The in-app
notification is the source of truth — an email failure never fails
the notification send and is never reported as sent.

### How it works

- **Client** (`src/lib/emailNotifications.ts`) — after the in-app
  rows are saved, `sendNotification()` and `notifyOfferDrivers()` in
  `src/lib/offersData.ts` call `sendNotificationEmail()` with the
  recipients' emails (from `profiles.email`, the same source the
  admin list already shows) and the notification title/body. The
  helper gets the current Supabase session access token and sends it
  as the Bearer token; with no session it skips the email call
  silently. It never throws — every failure comes back as a result
  the page shows plainly. Email content: subject is the notification
  title prefixed with "Toggle Driver" (`Toggle Driver: <title>`), the
  text is the message plus a one-line footer saying it is from Toggle
  Driver and to open the Driver Portal for details, and the HTML
  part carries the same content. No tracking pixels, no marketing
  copy, no links except the live site URL.
- **Serverless function** (`api/send-notification-email.ts`, Vercel
  auto-detects `api/` functions for Vite projects) — accepts POST
  with `{ recipients: [{ email, name? }], subject, text, html? }`
  (at most 50 recipients per call; every email is validated, subject
  and text must be non-empty, bad input gets 400). It verifies the
  caller before sending anything: the Bearer token is checked with
  `GET {SUPABASE_URL}/auth/v1/user` (apikey header = the anon key),
  then the caller is confirmed as an admin with
  `POST {SUPABASE_URL}/rest/v1/rpc/is_admin` (same headers, empty
  JSON body — `is_admin()` takes no arguments and is the same check
  the admin data layer builds on). Bad/missing token → 401,
  non-admin → 403. It then calls Resend
  (`POST https://api.resend.com/emails`, `Authorization: Bearer
  <RESEND_API_KEY>`), **one message per recipient** — one Resend
  call each, sent in parallel via `Promise.allSettled`, so each
  recipient counts once against the quota. It answers
  `{ sent, failed: [{ email, reason }] }` on partial success.
  Provider errors are mapped to plain messages (an unverified
  domain is checked first, because it can also surface as a 403;
  quota → "daily email limit reached"); keys, secrets and raw
  provider error bodies are never in a response.
- **Keys live only in Vercel env vars** — `RESEND_API_KEY`
  (required), `RESEND_FROM_EMAIL` (optional, defaults to
  `notifications@toggledriver.delivery`), `RESEND_FROM_NAME`
  (optional, defaults to "Toggle Driver"). No key is in any file, in
  the frontend `.env`, or in this doc. The function also reads the
  Supabase URL / anon key from the Vercel env vars already set for
  the site (`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`).
- **When it isn't configured** — if `RESEND_API_KEY` is missing,
  the function answers 503 `{ error: "not_configured" }` and the
  admin sees "Email isn't set up yet — the in-app notification was
  saved." Nothing crashes and no email is attempted.
- **UI feedback** — success → "Email sent to N drivers";
  `not_configured` → the "isn't set up yet" note above; any other
  failure → a plain warning with the reason. Withdrawing a
  notification sends no email (there is nothing to withdraw by
  email — the driver just stops seeing the in-app row).
- **Decision emails** (KYC and waitlist, 2026-12-08) — the same
  function and the same never-throws contract, but a different
  sender: `sendDecisionEmail()` in `src/lib/emailNotifications.ts`
  posts an exact subject (no "Toggle Driver: " prefix) with the
  decision paragraphs and a sign-in link
  (`https://toggledriver.delivery/login`). `sendKycDecisionEmail()`
  (`src/lib/kycData.ts`) covers all three KYC decisions —
  approved ("Your Toggle Driver application was approved — you're
  on the waitlist"), rejected ("Update on your Toggle Driver
  application"), needs-info ("We need more information for your
  Toggle Driver application") — and `sendWaitlistRemovalEmail()`
  (`src/lib/adminData.ts`) covers removal from the waitlist
  ("You're in — welcome to Toggle Driver"). Both are called AFTER
  the decision is saved, both take the recipient from
  `profiles.email`, and both report their outcome next to the
  admin's success message. The pages that promise these emails —
  the review page ("We'll send you an email when we're done
  reviewing your submission") and the waitlist page ("We'll notify
  you as soon as a spot opens") — now tell the truth.

### Free-plan limits (honest)

- Resend free plan: 3,000 emails/month, $0, no credit card.
  Sending from the verified domain `toggledriver.delivery`
  (verified in Resend 2026-12-07 — DKIM, MX, SPF and CNAME all
  verified). Emails come **from `notifications@toggledriver.delivery`**
  by default; set `RESEND_FROM_EMAIL` to change it.
- A send to 50 drivers uses 50 of that month's allowance.

### Setup (done 2026-12-07 — kept for the record)

1. Domain `toggledriver.delivery` bought on Namecheap and added in
   Resend; the four DNS records (DKIM TXT `resend._domainkey`, MX
   `send` → `feedback-smtp.us-east-1.amazonses.com`, SPF TXT
   `send`, CNAME `rsend`) were added in Namecheap and verified in
   Resend.
2. Ann added `RESEND_API_KEY` herself in the Vercel dashboard
   (project toggledriver → Settings → Environment Variables,
   Production). **Never paste the key in chat, in an email, or
   into a doc.** A sending-only Resend key is enough for the
   function; the stored full-access key cannot be read back out
   of the vault.
3. Deploy so the new env var takes effect (a push to main
   auto-deploys; or Redeploy in the Vercel dashboard).
4. Test: send a notification to herself first (as the only
   recipient) and confirm the email arrives. Then send to one real
   driver and confirm. Only then use it for all drivers. The
   2026-12-07 live test (one notification to the TEST driver
   only) confirmed "Email sent to 1 driver" on the page and the
   email arrived from `notifications@toggledriver.delivery`.

### Manual test (Ann runs this herself)

1. Before setup: send a notification. It saves in-app and the page
   says "Email isn't set up yet — the in-app notification was
   saved." No email is sent and nothing breaks.
2. After setup: send a notification to yourself only. The page says
   "Email sent to 1 driver" and the email arrives from
   `notifications@toggledriver.delivery` with subject
   "Toggle Driver: <title>".
3. Send an offer notification from an active offer. The driver gets
   the in-app notification and the email copy with the same title
   and message.
4. Sign out and try the function directly (no token) — it answers
   401 and sends nothing. A signed-in non-admin gets 403.

### Cleanup still owed

Remove the old `MAILJET_*` Vercel env vars (`MAILJET_API_KEY`,
`MAILJET_SECRET_KEY`, `MAILJET_FROM_EMAIL`, `MAILJET_FROM_NAME`)
once the Resend swap has been tested live. Stale Mailjet mentions
remain in `src/lib/emailNotifications.ts` comments — update them
when the swap is confirmed, and check for any other remaining
Mailjet references in the codebase before removing the vars.

## What Stage 8 built

Tracking and proof of delivery: the tracking list, a per-delivery
timeline, admin-side proof viewing, and auditable corrections — all
on the existing schema. **No migration was needed or applied for
Stage 8**: `delivery_events` already carries `is_correction`,
`corrects_event_id`, `correction_reason` and `corrected_by`
(migration 0001), and its append-only RLS (0002) already allows
admins to SELECT all events and INSERT new ones, with no UPDATE or
DELETE policy for anyone. All data access goes through the new
`src/lib/trackingData.ts`; the pages are
`src/pages/admin/Tracking.tsx` (replaces the Stage 7 placeholder)
and `src/pages/admin/TrackingDetail.tsx` (new route
`/admin/tracking/:id`, linked from the tracking list and from the
delivery detail page). The detail page also carries the delivery
approval action added by the payout rework (see "What Stage 9
built"): for a delivered delivery, an admin with `payouts.process`
can approve it there, which creates its payout under review. Pages
load with `src/hooks/useLiveData.ts`
and show a plain loading state, a plain-language error (never a raw
Supabase error dump — see `friendlyError` in `src/lib/format.ts`),
or an honest empty state. There is no live GPS and no driver
position anywhere in Stage 8 — location tracking is a future phase
(brief section 6), and drivers do not record location; if an event
row ever carries latitude/longitude they are shown as plain numbers
only. (Maps for pickup and destination were added after Stage 8 —
see "Maps" below; Stage 8 itself shipped with no map.)

- **Data layer** — `src/lib/trackingData.ts`:
  `IN_PROGRESS_STATUSES` / `RECENTLY_FINISHED_STATUSES` /
  `TRACKED_STATUSES`, `eventTypeLabel`, `proofStepLabel`,
  `deriveProofStatus`, `listTracking`, `loadDeliveryTimeline`,
  `createCorrection`. Tables are queried separately and joined in
  code, as in Stages 4–7. Proof viewing reuses
  `createProofViewUrl` from `src/lib/driverData.ts` (Stage 4) — a
  fresh 60-second signed URL generated on demand; no public or
  permanent URL is ever rendered or stored.
- **Tracking list** (`/admin/tracking`) — deliveries currently in
  progress (status `assigned`, `accepted`, `en_route_to_pickup`,
  `arrived_at_pickup`, `picked_up`, `in_transit`,
  `arrived_at_destination`) plus recently delivered / failed ones,
  newest first, first 100. Each row shows the reference, current
  status, assigned driver (from the newest assignment row), the last
  event with its time, and proof status — Uploaded (at least one
  proof photo on file), Pending (past pickup with no proof photo
  yet), or Not yet due (before pickup). Search by reference /
  address / contact / driver name, filter by status and created
  date, client-side on the loaded page — same pattern as
  `listDeliveries`. Empty states: "No deliveries in progress or
  recently finished — deliveries appear here once they are assigned
  to a driver." unfiltered, "No deliveries match this search."
  filtered. The page says plainly that this is the event record,
  not a live map.
- **Delivery timeline** (`/admin/tracking/:id`) — the full
  `delivery_events` history in chronological order: every event with
  timestamp, event type, status after, who recorded it (driver name
  or admin name, resolved via `driver_profiles` → `profiles`), and
  note. Read-only: original events are never edited or deleted from
  this UI. An original event that has a correction is shown visibly
  marked ("Corrected — see correction below") alongside its
  correction row, which shows the admin, the reason, the corrected
  details and the timestamp. A "Corrections" summary section lists
  every correction row for the delivery.
- **Proof of delivery viewing** — on the timeline page, the
  delivery's proof rows with file name, who uploaded it and when,
  and the derived step label. The step is derived from the nearest
  preceding delivery event by time: event type `picked_up` →
  "Pickup proof", `delivered` → "Delivery proof"; any other
  preceding event, or no preceding event, is labelled plainly as
  "Proof" — a step is never invented the record cannot support
  (`proof_of_delivery` has no step column). The "View photo" button
  generates a fresh 60-second signed URL on demand and opens it in
  a new tab.
- **Auditable corrections** — `createCorrection` corrects one
  original event. A correction is a NEW `delivery_events` row with
  `is_correction = true`, `corrects_event_id` = the original event,
  `correction_reason` (required, admin-entered), `corrected_by` =
  the signed-in admin, `event_type` = the corrected event type,
  `status_after` = the corrected status, and `note` = the corrected
  note (assignment and driver are copied from the original event so
  the timeline attribution stays). The original event row is NEVER
  touched — `delivery_events` is append-only in RLS, so an UPDATE
  could not happen even by mistake. One audit row
  (`tracking.correct`, target `delivery_events`, target id = the new
  correction row, previous value = the original event type / status
  / note, new value = the corrected values + the corrected event
  id, reason = the admin's reason); if the audit write fails after
  the correction insert, the error says the change was saved but NOT
  recorded (`auditFailedError`, Stage 5 pattern). Correcting a
  correction row itself is refused in plain language — correct the
  original event instead, and a new correction replaces it in the
  timeline. The correction form and the page copy state the scope
  limits (see below).
- **Correction scope limits (what a correction does NOT do)** —
  stated in the correction form copy, the timeline page copy, and
  here:
  - A correction fixes the EVENT RECORD only. It does NOT move
    `deliveries.status`. A delivery whose status needs to change is
    moved from Delivery Management (Stage 6).
  - A correction cannot fix an event's timestamp. `created_at` is
    set by the server when the row is written; the correction row
    carries its own new timestamp and the original event keeps its
    own time. A correction can fix the event type, the status after,
    and the note.
- **Permissions + audit** — corrections require `tracking.manage`,
  checked via `requirePermission()` FIRST (Stage 5 pattern), so a
  missing permission fails fast in plain language naming it; the
  correction controls are hidden from admins without it and a note
  names the missing permission. `tracking.manage` is UI / data-layer
  only — no RLS policy references it (same as `support.manage`,
  `notifications.manage`, `reports.view`). As seeded in Stage 5,
  Super Admin, Operations Manager and Dispatch Manager have it.
  Viewing the tracking list and timeline needs no permission — every
  admin can read them. Every correction writes an audit row (above);
  the audit log shows `tracking.correct` rows.
- **Dispatch link updated** — the Stage 7 reassign refusal now says
  a delivery in progress needs a tracking correction and points at
  Tracking for the delivery, instead of saying Stage 8 is coming.
  The delivery detail page now links to its tracking timeline
  ("View tracking timeline").

### Manual test steps (Ann runs these herself — Stage 8)

1. Sign in as an admin. Open Tracking (`/admin/tracking`): with no
   deliveries assigned yet it shows "No deliveries in progress or
   recently finished — deliveries appear here once they are assigned
   to a driver."
2. Create a delivery, send it to the dispatch queue, assign it to an
   approved driver, and have the driver accept and log progress
   (Driver Portal → Assignments: Head to pickup, Arrived at pickup,
   Picked up). Back in Tracking, the delivery appears under "In
   progress" with its driver, the last event ("Picked up") and its
   time, and proof status "Pending" (past pickup, no proof yet).
3. Have the driver upload a pickup photo (Assignments → proof
   upload). In Tracking the proof status becomes "Uploaded"; on the
   timeline (`/admin/tracking/:id` from the list, or "View tracking
   timeline" on the delivery detail page) the proof row shows the
   file name, the driver, the time, and the step "Pickup proof".
   Click "View photo": the photo opens in a new tab through a link
   that stops working after 60 seconds.
4. On the timeline, check the events are in chronological order with
   the driver name, event type, status after and note on each. Click
   "Correct this event" on the "Arrived at pickup" event (or any
   original event): the form pre-fills the event's own values and
   says a correction cannot change the timestamp and does not move
   the delivery status. Change the status after and the note, enter
   a reason (required) and save. The original event is still there,
   marked "Corrected — see correction below", the new correction row
   shows the admin, the reason and the corrected details, and the
   "Corrections" section lists it. In the Supabase dashboard Table
   Editor, check the original `delivery_events` row is unchanged and
   a new row exists with `is_correction = true`,
   `corrects_event_id` = the original id and the reason; check
   `audit_logs` for the `tracking.correct` row; check the
   `deliveries` row status did NOT change.
5. Try the permission rule: sign in as an admin whose role has no
   `tracking.manage` (a Driver Support admin as seeded). The
   tracking list and timeline are visible, but the "Correct this
   event" buttons are hidden and a note names the missing
   `tracking.manage` permission.
6. Try the refusal: save a correction with no reason — it is refused
   with "A reason is required to correct a tracking record." and
   nothing is written.
7. Have the driver finish the delivery (On the way → Arrived at
   destination → Delivered, with a delivery photo). The delivery
   moves to "Recently delivered / failed" in Tracking with proof
   status "Uploaded" and the delivery proof labelled "Delivery
   proof".

## Maps (Leaflet + OpenStreetMap — added after Stage 8)

Ann approved maps on both the driver and admin sides, on the free
Leaflet + OpenStreetMap stack only: no API key, no account, no
payment, no Google Maps and no other paid provider.

- **What a map shows** — the pickup and destination of one
  delivery: a blue "P" pin and a blue "D" pin with a straight route
  line between them, fitted to both pins. That is all a map shows.
  There is **no live driver position, no live GPS tracking and no
  route navigation / turn-by-turn** — none of those exist, and
  location tracking stays a future phase (brief section 6).
- **Where maps are** — Driver Home (`/driver`, map-first like the
  real site's dashboard), every assignment card that has delivery
  details (`/driver/assignments`), the delivery detail page
  (`/admin/deliveries/:id`) and the tracking detail page
  (`/admin/tracking/:id`). The tracking **list** stays a list: no
  per-row maps.
- **Driver Home behaviour** — with an active delivery (accepted,
  not finished) the map shows that delivery's pickup and
  destination; otherwise it shows the first assignment waiting for
  an answer. With neither, it shows the driver's service area
  (their zone, e.g. "Riverside, Illinois, USA") and a note that no
  delivery is active yet; if even the zone cannot be placed, it
  shows a neutral US view with the same note.
- **Shared component** — `src/components/MapView.tsx`: plain
  Leaflet inside a React component (no react-leaflet — the direct
  integration is smaller and does the job). It imports Leaflet's CSS
  so the map renders correctly, uses blue `#0071CE` pins and route
  line, shows the required OpenStreetMap attribution ("© OpenStreetMap
  contributors") on every map, fits the 480px driver shell, and
  removes the Leaflet instance on unmount so changing routes never
  leaks a map. Scroll-wheel zoom is off (the page scrolls instead).
- **Geocoding** — `src/lib/geocode.ts`: deliveries store pickup /
  destination as TEXT addresses, not coordinates, so addresses are
  geocoded client-side with OpenStreetMap Nominatim (free,
  fair-use). Requests are queued at most one per second (Nominatim's
  rule) and results are cached in memory for the session, so the same
  address is never geocoded twice. No key or token is involved; the
  browser sends the site as the Referer automatically. Nominatim is a
  shared public service, so it can be slow or briefly unavailable,
  and it can only place addresses OpenStreetMap knows.
- **Graceful failure** — if an address cannot be placed, the map is
  never rendered half-broken: MapView shows the addresses as text
  with "Map not available for this address — showing addresses
  instead" and the page keeps working. A failed lookup never throws.
- **No migration, no stored coordinates** — storing coordinates was
  considered and is NOT needed: client-side geocoding with a
  session cache is enough at this scale, and no `0007` migration was
  written or applied. If the delivery volume ever makes repeated
  Nominatim lookups a problem, the decision to revisit is: add
  `pickup_lat / pickup_lng / destination_lat / destination_lng`
  columns to `deliveries` and fill them once at creation time
  (proposed, not started — needs Ann's approval first).
- **No new backend** — no table, RLS policy or storage change was
  needed for maps. The only dependency added is `leaflet`
  (+ `@types/leaflet` as a dev dependency).

### Manual test steps (Ann runs these herself — Maps)

1. Sign in as an admin and create a delivery with real street
   addresses (for example a pickup and a destination in Riverside,
   Illinois). Open the delivery detail page
   (`/admin/deliveries/:id`): a map shows a blue "P" pin at the
   pickup and a blue "D" pin at the destination with a line between
   them, and "© OpenStreetMap contributors" at the bottom of the
   map. Click a pin: its address shows.
2. Send the delivery to the dispatch queue, assign it to an approved
   driver, and sign in as that driver. On Driver Home (`/driver`)
   the map at the top shows the same pickup and destination. On
   Assignments (`/driver/assignments`) the card for that delivery
   shows the same map.
3. Back as an admin, open Tracking (`/admin/tracking`) and open the
   delivery: the list itself has no maps, but the timeline page
   (`/admin/tracking/:id`) shows the pickup and destination map
   above the timeline, with a note that it is not a live driver
   position.
4. Try the fallback: create a delivery with a made-up address that
   cannot be found (for example "123 Nowhere Street, Imaginary
   Town"). Its detail pages show the addresses as text with "Map not
   available for this address — showing addresses instead" and no
   broken or blank map, and the rest of the page works normally.
5. Try the empty state: sign in as a driver with no active delivery
   and no assignment waiting. Driver Home shows the service-area map
   with "No delivery is active yet — the map will show your next
   pickup and destination here."

## What Stage 7 built

Manual dispatch: the dispatch queue, review → select one driver →
assign, monitor driver responses, and reassign — with no automatic
matching, no ranking, no broadcasting and no auto-assignment of any
kind. All data access goes through the new `src/lib/dispatchData.ts`;
the page is `src/pages/admin/Dispatch.tsx` (it replaces the Stage 6
placeholder); the Delivery Detail assignment section now links to
`/admin/dispatch` instead of saying assignment happens in a future
stage. Pages load with `src/hooks/useLiveData.ts` and show a plain
loading state, a plain-language error (never a raw Supabase error
dump — see `friendlyError` in `src/lib/format.ts`), or an honest
empty state.

- **Data layer** — `src/lib/dispatchData.ts`:
  `assignmentStatusLabel`, `vehicleLabel`, `loadDispatchQueue`
  (queue sections + search / section / priority filter, client-side
  on the loaded page — same pattern as `listDeliveries`),
  `loadEligibleDrivers`, `loadAssignmentHistory`,
  `assignDelivery`, `reassignDelivery`. Tables are queried
  separately and joined in code, as in Stages 4–6.
- **The queue, and where its sections come from** — nothing syncs
  `deliveries.status` automatically, so the queue is derived from
  delivery status + the latest assignment status (the assignment
  row is the live source of truth for driver responses):
  - "Waiting for a driver": status `pending` or
    `awaiting_assignment` with no live assignment, PLUS status
    `assigned` whose latest assignment is `declined` (labelled
    "Declined — needs a new driver"). A declined offer returns the
    delivery to the queue in the UI sense; the delivery row stays
    `assigned` until proposed migration 0006 is applied, and the
    declined assignment row is kept, never deleted.
  - "Awaiting driver response": status `assigned` with latest
    assignment `offered` — driver name, assigned time, and how long
    it has been waiting.
  - "Accepted / in progress": latest assignment `accepted`
    (delivery status `assigned`, `accepted` or further along) —
    driver name and accepted time.
  - Each queue item shows reference, pickup / destination,
    scheduled pickup, priority, fee and driver pay. Delivered /
    failed / cancelled deliveries are not in the queue.
- **Review → select driver → assign** — from a queue item the admin
  reviews the full delivery (reused `loadDelivery` data: addresses,
  items, schedule, fee, pay, special handling, admin notes) and the
  full assignment history, then chooses ONE driver from the eligible
  list: `driver_profiles` with status `approved` ONLY, listed
  alphabetically by name (a neutral presentation order, not a
  ranking). For each driver: name and email, primary vehicle
  (`driver_vehicles`, `is_primary`), service area and current
  availability from `driver_availability` (`is_online`,
  `available_from` / `available_until`, `service_area`) — view-only
  — plus a count of their currently active assignments
  (`offered` / `accepted`) so the admin can judge load. No driver
  is pre-selected and none is recommended. The admin confirms
  explicitly in a confirm step naming the chosen driver, the
  delivery reference and the driver pay.
  - `assignDelivery` checks BOTH permissions first (see the Stage 7
    permission note below) and refuses in plain language naming the
    missing one. It inserts the `delivery_assignments` row (status
    `offered`, `assigned_by` = the signed-in admin, `assigned_at` =
    now, `reassignment_reason` null, `previous_assignment_id`
    null), then moves the delivery status: `awaiting_assignment` →
    `assigned`, or `pending` → `awaiting_assignment` → `assigned`
    (both moves are allowed by the 0004 trigger). A delivery that
    is already `assigned` after a decline needs no status move. If
    the assignment insert fails, nothing else happened and the
    delivery stays in the queue; the error says so plainly.
  - It then inserts an in-app notification for the driver
    (`notifications`: `user_id` = the driver's Auth user id from
    `driver_profiles.user_id`, title and body naming the delivery
    reference, pickup address and driver pay, channel `in_app`,
    `related_delivery_id`). If the notification insert fails, the
    error says the driver was assigned but NOT notified — it is
    never silently skipped.
  - One audit row (`dispatch.assign`, target
    `delivery_assignments`, target id = the new assignment id, new
    value with delivery reference + driver name + pay, reason = the
    admin's note); if the audit write fails, the error says the
    change was saved but NOT recorded.
- **Monitor responses** — the dispatch view shows each assignment's
  state (awaiting response / accepted / declined) with `assigned_at`
  and `responded_at` timestamps, and the review panel shows the full
  assignment history per delivery (all assignment rows, newest
  first, with driver, status, admin responsible and reason).
- **Reassignment** — `reassignDelivery` reassigns to a different
  approved driver with a reason (required). Allowed only when the
  latest assignment is `offered` or `accepted` AND the delivery
  status is `assigned` — the state the system actually produces,
  since a driver accepting does not move the delivery row. If the
  delivery status has moved beyond `assigned` (`accepted`,
  `en_route_to_pickup`, …), it refuses in plain language: the
  delivery is already underway and reassigning it needs a tracking
  correction (Stage 8, built — see "What Stage 8 built" above).
  Reassignment PRESERVES history: the old
  assignment row is updated to status `reassigned` (with the reason
  on the old row), then a NEW assignment row is inserted with status
  `offered`, `previous_assignment_id` = the old assignment id and
  the same reason. Nothing is deleted or silently overwritten. The
  NEW driver is notified in-app and the PREVIOUS driver is notified
  in-app that the assignment was moved to another driver. One audit
  row (`dispatch.reassign`). The delivery status stays `assigned`.
  Reassign also needs both permissions (see below).
- **Stage 7 permission note (known limitation)** — assigning and
  reassigning need BOTH `dispatch.assign` (the assignment insert /
  update) AND `deliveries.manage` (the delivery status move, and
  for consistency on reassign, which touches the delivery's
  assignment state). RLS enforces each half separately (0002:
  `delivery_assignments` writes need `dispatch.assign`,
  `deliveries` writes need `deliveries.manage`), and the data layer
  checks both via `requirePermission` before touching a row, so a
  missing permission fails fast in plain language naming it. As
  seeded in Stage 5, `super_admin` and `operations_manager` have
  both, but `dispatch_manager` has `dispatch.assign` only — so a
  pure Dispatch Manager as seeded CANNOT assign or reassign today:
  they see the queue and a note naming the missing
  `deliveries.manage` permission, and the assign / reassign
  controls are hidden from them. To let Dispatch Managers assign, a
  Super Admin can grant `deliveries.manage` to the
  `dispatch_manager` role on the Roles & Permissions page, or the
  role matrix can be changed in a later stage. The proposed
  migration 0006 (below) also removes the status-move half of the
  problem server-side, but the client-side both-permissions check
  stays until that change is deliberately made.
- **Proposed migration 0006 — NOT applied** —
  `supabase/migrations/0006_dispatch_status_sync.sql` is headed
  PROPOSED / NOT YET APPLIED (same header format as 0005) and must
  NOT be run without Ann's approval. It contains (a) a replacement
  `validate_delivery_status_transition()` adding exactly two
  transitions — `assigned` → `awaiting_assignment` (a declined
  offer returns the delivery to the queue) and `accepted` →
  `assigned` (reassign after acceptance) — and (b) a sync trigger
  on `delivery_assignments` (AFTER INSERT OR UPDATE): a new
  `offered` assignment on an `awaiting_assignment` delivery sets
  it to `assigned`; an update to `accepted` on an `assigned`
  delivery sets it to `accepted`; an update to `declined` on an
  `assigned` delivery sets it to `awaiting_assignment`;
  `reassigned` / `completed` / `cancelled` updates change nothing.
  The sync function is SECURITY DEFINER (like `audit_action` in
  0004) so its `deliveries` UPDATE bypasses RLS — a Dispatch
  Manager without `deliveries.manage` can still have the status
  synced when they assign — and its own delivery updates pass the
  extended validate trigger from part (a). It parses cleanly with
  `pglast` (5 statements). Once applied it unlocks automatic
  return-to-queue on decline, automatic accepted sync, and reassign
  from an `accepted` delivery status; the Stage 7 client code works
  fully without it and needs no change when it is applied.
- **Dispatch page** (`/admin/dispatch`) — search row (reference /
  address / contact / driver name, section, priority), the three
  sections with counts, and the review panel (delivery summary,
  assignment history, eligible-driver radio list, note / reason
  field, explicit confirm step). Empty states: "The dispatch queue
  is empty — send a delivery to the dispatch queue from Delivery
  Management to start." unfiltered, "No deliveries match this
  search." filtered, and one honest empty line per section.

### Manual test steps (Ann runs these herself — Stage 7)

1. Sign in as an admin with BOTH the `dispatch.assign` and
   `deliveries.manage` permissions (a Super Admin has both). Open
   Dispatch (`/admin/dispatch`): with no deliveries in the queue it
   shows "The dispatch queue is empty — send a delivery to the
   dispatch queue from Delivery Management to start."
2. In Delivery Management, create a delivery and click "Send to
   dispatch queue". Back in Dispatch, it appears under "Waiting for
   a driver" with its reference, addresses, scheduled pickup,
   priority, fee and driver pay.
3. Click "Review & assign". The panel shows the full delivery, an
   empty assignment history ("No assignments yet"), and the eligible
   driver list — only approved drivers, each with vehicle, service
   area, availability and active-assignment count, none selected.
   Pick one driver, add a note, click "Review assignment", then
   "Confirm assignment". The delivery moves to "Awaiting driver
   response" with the driver name and assigned time.
4. In the Supabase dashboard Table Editor, check the
   `delivery_assignments` row exists with status `offered` and the
   `deliveries` row is now `assigned`; check `notifications` for
   the in-app notification to that driver naming the reference,
   pickup address and pay; check `audit_logs` for the
   `dispatch.assign` row.
5. Sign in as that driver (Driver Portal → Assignments) and decline
   the offer. Back in Dispatch, the delivery is under "Waiting for
   a driver" labelled "Declined — needs a new driver", and the
   delivery row is still `assigned` (this is expected until
   migration 0006 is applied). The assignment history shows the
   declined row with its response time.
6. Assign the same delivery to a different driver from the queue
   (the confirm step names the new driver). It moves back to
   "Awaiting driver response"; the history now has two rows, newest
   first.
7. With the offer still open, click "Review & reassign", pick a
   third driver, enter a reason (required) and confirm. The history
   shows the first offer as `reassigned` with the reason and the
   new offer as `offered` pointing back at it; both the new driver
   and the previous driver have a notification in `notifications`;
   `audit_logs` has a `dispatch.reassign` row. The delivery status
   stays `assigned`.
8. Try the permission rule: sign in as an admin whose role has only
   `dispatch.assign` (a Dispatch Manager as seeded). The queue is
   visible, but the assign / reassign controls are hidden and a
   note names the missing `deliveries.manage` permission.
9. Try the refusal: with a delivery whose driver has accepted (or
   further along), reassigning is refused in plain language saying
   the delivery is already underway and needs a tracking correction
   (Stage 8, built — see Tracking) — no reassignment row is created.

## What Stage 6 built

Admin-side delivery management: create, list, edit, cancel and move
deliveries to the dispatch queue. All data access goes through the new
`src/lib/deliveryData.ts`; the pages (`Deliveries`, `DeliveryNew`,
`DeliveryDetail`) load with `src/hooks/useLiveData.ts` and show a plain
loading state, a plain-language error (never a raw Supabase error dump
— see `friendlyError` in `src/lib/format.ts`), or an honest empty
state. The shared form fields live in
`src/components/DeliveryForm.tsx` so the create and edit forms collect
exactly the same fields.

- **Data layer** — `src/lib/deliveryData.ts`:
  `DELIVERY_STATUS_TRANSITIONS` (mirrors the 0004 trigger map below),
  `generateReferenceNumber`, `validateDeliveryInput`, `createDelivery`,
  `listDeliveries` (search by reference / address / contact name,
  filter by status, priority and created date, client-side on the
  loaded page — same pattern as `listDrivers`), `loadDelivery`,
  `updateDelivery`, `changeDeliveryStatus`, `cancelDelivery`,
  `emptyDeliveryForm`. Tables are queried separately and joined in
  code, as in Stages 4–5.
- **Reference numbers** — generated on create, format
  `DLV-YYYYMMDD-XXXX` where `XXXX` is 4 random uppercase letters /
  digits (e.g. `DLV-20261201-7K3P`). The reference is unique
  (`reference_number` unique constraint); a collision retries the
  whole insert up to 3 times with a fresh reference. The admin never
  enters a reference number.
- **Create flow** — `createDelivery` requires `deliveries.manage`,
  validates (pickup and destination addresses required; at least one
  item, each with a description and a quantity that is a whole number
  of 1 or more; fees blank = 0, otherwise numbers of 0 or more;
  scheduled delivery not before scheduled pickup), inserts the
  delivery (`status` `pending`, `created_by` = the signed-in admin)
  and its items. If the items insert fails, the just-created delivery
  row is deleted again and the error says the delivery was not
  created. One audit row (`delivery.create`, target `deliveries`,
  new value with reference number, status `pending`, priority and both
  addresses); if the audit write fails, the error says the change was
  saved but NOT recorded.
- **Edit flow** — `updateDelivery` requires `deliveries.manage`,
  fetches the current row and items, validates, writes only the scalar
  fields that changed, then syncs items (rows removed from the form
  are deleted, changed rows updated, new rows inserted). One audit row
  (`delivery.update`) holds the changed scalar fields plus an items
  summary (`added` / `updated` / `removed`) when the items changed;
  when nothing changed, no audit row is written. If the delivery
  update succeeds but the items sync fails, the error says the details
  were saved but the items list could not be fully saved, and the
  detail page reloads to show the true state.
- **Status actions** — `changeDeliveryStatus` requires
  `deliveries.manage`, checks the requested move against
  `DELIVERY_STATUS_TRANSITIONS` and refuses in plain language before
  touching the row; one audit row (`delivery.status_change`) with the
  previous / new status and the reason. `cancelDelivery` requires a
  reason and calls `changeDeliveryStatus` with `cancelled`. The UI
  offers, from `pending`: "Send to dispatch queue" (→
  `awaiting_assignment`) and "Cancel delivery"; from
  `awaiting_assignment`, `assigned`, `accepted`, `en_route_to_pickup`
  and `arrived_at_pickup`: "Cancel delivery" only; from `picked_up`,
  `in_transit` and `arrived_at_destination` no admin status actions
  are offered (those moves are driver-side); from `delivered`,
  `failed` and `cancelled` the delivery is closed and no actions are
  offered. No assign / reassign or dispatch action exists here —
  assignment is Dispatch (Stage 7).
- **Status-transition map (as implemented)** — pending →
  awaiting_assignment / cancelled; awaiting_assignment → assigned /
  cancelled; assigned → accepted / cancelled; accepted →
  en_route_to_pickup / cancelled; en_route_to_pickup →
  arrived_at_pickup / cancelled; arrived_at_pickup → picked_up /
  cancelled; picked_up → in_transit / failed; in_transit →
  arrived_at_destination / failed; arrived_at_destination → delivered
  / failed; delivered / failed / cancelled are terminal. This mirrors
  `validate_delivery_status_transition()` (0004); the trigger is the
  final enforcement and a rejected write is surfaced in plain
  language.
- **Permission behaviour** — `deliveries.manage` is enforced by RLS
  (0002) on deliveries / delivery_items INSERT / UPDATE / DELETE, and
  every write in `deliveryData.ts` also calls
  `requirePermission('deliveries.manage')` first so a missing
  permission fails fast in plain language. The "New delivery" button,
  the edit form and the status actions are only shown to admins who
  have the permission; other admins see a note saying which permission
  is needed. Reads need an active `admin_roles` row, as for all admin
  pages.
- **Read-only assignment display** — the detail page lists a
  delivery's assignments (driver name, assignment status, assigned
  date, resolved via `driver_profiles` → `profiles`) with a link to
  Dispatch; when there are none it says "Not assigned yet" with the
  same link. Assignments are never created or changed here —
  assigning and reassigning live in Dispatch (Stage 7, built — see
  "What Stage 7 built" above).
- **List page** (`/admin/deliveries`) — search row (reference /
  address / contact name, status, priority, created date), a status
  counts line computed from the loaded page, and a table (reference
  with item count, pickup and destination addresses with contact
  names, priority, fee, driver pay, status badge, created date).
  Empty states: "No deliveries yet — create the first delivery to
  start the dispatch queue." unfiltered, "No deliveries match this
  search." filtered.
- **Detail page** (`/admin/deliveries/:id`) — header (reference,
  status badge, priority, created date, created-by name), read-only
  pickup / destination / items / schedule & pay sections, the
  read-only assignment section, the status actions card, an edit form
  with the same fields as the creation form (prefilled, including
  editable items rows), and the audit trail for that delivery only.
- **Status badges** — `DeliveryStatusBadge` in
  `src/components/StatusBadge.tsx`: pending / awaiting_assignment use
  the `pending` tone, the in-progress statuses use `under_review`,
  delivered uses `approved`, failed / cancelled use `rejected`.
  Labels come from `deliveryStatusLabel` in `src/lib/adminData.ts`.

### Manual test steps (Ann runs these herself — Stage 6)

1. Sign in as an admin with the `deliveries.manage` permission (a
   Super Admin has it). Open Delivery Management (`/admin/deliveries`):
   with no deliveries yet it shows "No deliveries yet — create the
   first delivery to start the dispatch queue."
2. Click "New delivery", fill in pickup and destination addresses, add
   two items, set a priority, a scheduled pickup and delivery time, a
   fee and a driver pay, and save. You land on the new delivery's
   detail page; its status is Pending and its reference looks like
   `DLV-20261201-7K3P`.
3. In the Supabase dashboard Table Editor, check the `deliveries` row
   exists with that reference and status `pending`, and that two
   `delivery_items` rows exist for it. Back in the list, the delivery
   appears with its fee, driver pay and "Pending (1)" in the counts
   line; search for part of its reference finds it.
4. On the detail page, click "Edit delivery", change the destination
   address and one item quantity, add a third item, and save. The page
   shows the new values, and the audit trail shows a `delivery.update`
   row with the changed fields and an items summary.
5. Click "Send to dispatch queue" and confirm. The status becomes
   Awaiting assignment and a `delivery.status_change` audit row
   appears.
6. Create a second delivery, open it, click "Cancel delivery", enter a
   reason and confirm. Its status becomes Cancelled, the audit row
   carries the reason, and the detail page shows no further actions
   ("closed").
7. Try the validation: create a delivery with no destination address,
   an item with no description, a quantity of 0, or a scheduled
   delivery before the scheduled pickup — each is refused with a
   plain-language message and nothing is saved.
8. In the Supabase dashboard, check `audit_logs` for the
   `delivery.create`, `delivery.update`, `delivery.status_change`
   rows (the cancel is a `delivery.status_change` to `cancelled`).

## What Stage 5 built

The Super Admin Control Center foundation: admin guard, dashboard,
driver management and workspace, roles and permissions, and audit
logs. All admin access goes through `src/lib/adminData.ts`; admin
pages load with `src/hooks/useLiveData.ts` and show a plain loading
state, a plain-language error (never a raw Supabase error dump — see
`friendlyError` in `src/lib/format.ts`), or an honest empty state.

- **Admin auth guard** — `src/components/RequireAdmin.tsx` wraps all
  `/admin/*` routes. "Loading…" while the session or the admin roles
  are being checked, redirect to `/login` when signed out, and a plain
  "Admin access only" page (link to `/driver`, sign-out button, no
  redirect loop) for a signed-in user with no active `admin_roles`
  row. `src/hooks/useAdmin.ts` loads the signed-in user's active roles
  and permissions once per session (cached per user id) and exposes
  `isAdmin`, `roles`, `permissions`, `hasPermission(perm)`,
  `adminLoading`. The topbar in `src/layouts/AdminLayout.tsx` shows
  the signed-in admin's name/email and role label(s) plus a working
  sign-out button; the "Stage 1 — placeholder shell" note is gone.
- **Admin data layer** — `src/lib/adminData.ts`:
  `loadAdminRolesAndPermissions`, `loadAdminDashboard`,
  `listDrivers` (search by name/email, filter by status, client-side
  on the loaded page — server-side search is a later refinement),
  `loadDriverWorkspace`, `reviewDriver`, `reviewDocument`,
  `updateDriverContact`, `loadRolesAndPermissions`,
  `loadActiveAdmins`, `findProfileByEmail`, `grantRole`, `revokeRole`,
  `setRolePermission`, `seedDefaultRolePermissions`,
  `loadAuditLogs`, `loadAuditActionNames`, `signedDocumentUrl`
  (60-second signed URL, same pattern as Stages 3–4). Tables are
  queried separately and joined in code, as in Stage 4.
- **Admin Dashboard** (`/admin`) — live counts: drivers by status,
  deliveries by status, total earnings (summed in code), total and
  under-review payouts, recent activity (latest 10 audit rows with actor
  names, latest drivers and deliveries). Simple CSS bar charts (plain
  div bars — no chart dependency). Link cards to Drivers, Audit Logs,
  and the later-stage sections, labelled with their stage.
- **Driver Management** (`/admin/drivers`) — table of drivers (name,
  email, phone, city, status badge, applied date), search, status
  filter, newest first, "Needs review" marker for pending /
  under_review. Each row links to the workspace. Approve / reject /
  suspend are NOT on the list — they live on the detail page, with
  reasons and an audit row.
- **Driver workspace** (`/admin/drivers/:id`) — header (name, email,
  phone, status, dates, approved-by name), actions card (Approve /
  Reject / Suspend / Reactivate / Deactivate as applicable to the
  current status, each with a reason form — reason required for
  reject/suspend/deactivate), contact & licence display with an edit
  form for permitted fields only (never status fields), documents with
  signed-URL view and per-document approve/reject (reject needs a
  note), vehicles, availability, deliveries & assignments summary,
  earnings totals + payout list, offers & responses, notifications,
  support tickets with messages, and the audit trail for that driver.
  Everything is read-only except the actions, the contact form and
  document review. There is no impersonation anywhere — no "sign in
  as driver" or "view as driver" action.
- **Roles & Permissions** (`/admin/roles`) — the six roles with display
  names and their current permissions (toggle to add/remove, gated by
  roles.manage), a "Set up default permissions" button when a role has
  none seeded, current admins with granted date / granted-by and a
  Revoke button, and a grant form (email + role). Only a Super Admin
  may grant or revoke the super_admin role itself. Revoking sets
  `is_active = false` — rows are never deleted.
- **Audit Logs** (`/admin/audit-logs`) — read-only table, newest
  first: time, actor (name/email), action, target type + short id,
  previous → new values, reason. Filters: text search, action type,
  date-from / date-to. First 100 matching rows, with a note saying so.
- **Support and Reports were placeholders for Stage 11 and are
  built in Stage 11** (see "What Stage 11 built" above). Offers
  and Notifications were placeholders in Stage 9 and are built in
  Stage 10 (see "What Stage 10 built" above), Earnings was a
  placeholder in Stage 8 and is built in Stage 9 (see "What Stage 9
  built" above), Dispatch was a placeholder in Stage 6 and is built
  in Stage 7, Tracking was a placeholder in Stage 7 and is built in
  Stage 8 (see "What Stage 8 built" above), and Deliveries was a
  placeholder in Stage 5 and is built in Stage 6.

### Roles & permissions matrix (as implemented)

| Role | Permissions |
|---|---|
| Super Admin | drivers.approve, deliveries.manage, dispatch.assign, earnings.manage, earnings.adjust, payouts.process, payouts.approve, offers.manage, roles.manage, support.manage, notifications.manage, tracking.manage, reports.view, kyc.approve, kyc.view |
| Operations Manager | drivers.approve, deliveries.manage, dispatch.assign, tracking.manage, support.manage, reports.view, kyc.view |
| Dispatch Manager | dispatch.assign, tracking.manage, reports.view |
| Driver Support | support.manage, reports.view, kyc.view |
| Finance Manager | earnings.manage, earnings.adjust, payouts.process, reports.view |
| Compliance Manager | drivers.approve, reports.view, kyc.view |

`kyc.approve` (Super Admin only — decide KYC reviews, see a full
SSN) and `kyc.view` (read-only masked review) were added with the
KYC feature; see "KYC — identity verification (admin side)" above.

`seedDefaultRolePermissions()` inserts the matrix rows for roles that
have none seeded yet and skips rows that already exist, so it is safe
to run after the first-admin SQL below already seeded super_admin. It
writes a single audit row per call (`roles.seed_defaults`).

### The drivers.approve enforcement — applied live in Stage 6

**RLS enforces `drivers.approve` NOWHERE.** Any admin (any active
`admin_roles` row) can update `driver_profiles` approval fields and
`driver_documents` review fields at the database layer, because
`guard_driver_profile_approval()` and `guard_document_review()`
(0004) only check `is_admin()`. Stage 5 enforces `drivers.approve`
in the client data layer only: `reviewDriver()` and
`reviewDocument()` in `src/lib/adminData.ts` call
`supabase.rpc('has_permission', { perm: 'drivers.approve' })` before
touching a row and refuse in plain language when the caller lacks it,
and the UI disables the actions with a note when the permission is
missing. That stops an honest admin using the Control Center — it does
not stop anyone calling the API directly.

**Applied live 2026-12-01:** `supabase/migrations/0005_admin_permission_guards.sql`
was applied to the live database (verified by the parent agent) and
adds two trigger guards
(`guard_driver_profile_approval_permission`,
`guard_document_review_permission`) that require
`has_permission('drivers.approve')` server-side for approval-field and
review-outcome changes. `drivers.approve` is therefore now enforced in
the database as well as in the client data layer. To re-verify, sign in
with a non-Super-Admin admin account that has no drivers.approve
permission: approving a driver must fail with the
"requires the drivers.approve permission" error.

Note the same class of gap does NOT apply to the other named
permissions: `deliveries.manage`, `dispatch.assign`,
`earnings.manage`, `earnings.adjust`, `payouts.process`,
`offers.manage` and `roles.manage` are enforced by RLS policies
(0002) on the relevant writes. `support.manage`,
`notifications.manage`, `tracking.manage` and `reports.view` are not
referenced by any RLS policy — they are enforced in the admin UI /
data layer only for now, and the Roles page says so next to each one.

### Audit behaviour (Stage 5)

Every sensitive admin action writes one audit row via
`supabase.rpc('audit_action', ...)` (0004), which inserts with
`actor_id = auth.uid()` server-side. Action names:
`driver.approve` / `driver.reject` / `driver.suspend` /
`driver.reactivate` / `driver.deactivate`, `document.approve` /
`document.reject`, `driver.contact_update`, `role.grant` /
`role.revoke`, `role.permission.add` / `role.permission.remove`,
`roles.seed_defaults`. `previous_value` / `new_value` hold JSON of
the changed fields (e.g. `{status: "pending"}` → `{status:
"approved"}`). A deactivation reason has no column — it lives only in
the audit row's `reason`. If the audit write fails after the update
succeeded, the function throws an error saying the change was saved
but NOT recorded, so an action is never silently unrecorded.

### Driver action rules (Stage 5)

- Approve: from pending / under_review / rejected only. Sets status
  `approved`, `approved_at` = now, `approved_by` = admin id, clears
  rejection/suspension reasons. `approved_at` is set in the same
  update because the check constraint requires it when status =
  `approved`.
- Reject: from pending / under_review only. Reason required.
- Suspend: from approved only. Sets `suspended_at` = now. Reason
  required.
- Reactivate: from suspended only. Status becomes `approved` when
  `approved_at` is set, otherwise `under_review`; clears
  suspended_at / suspension_reason.
- Deactivate: from any status except deactivated. Reason required,
  recorded in the audit row only.
- Document approve/reject: sets reviewed_by / reviewed_at; reject
  requires a note (stored as review_note).

## What Stage 4 built

The Driver Portal now runs on live Supabase data. `src/data/sample.ts`
and `src/components/TripCard.tsx` were deleted — no sample data remains
in the portal. All live access goes through `src/lib/driverData.ts`
(plus the Stage 3 `src/lib/driverProfile.ts` for onboarding/profile
rows); pages load with `src/hooks/useLiveData.ts` and show a plain
loading state, a plain-language error (never a raw Supabase error dump —
see `friendlyError` in `src/lib/format.ts`), or an honest empty state.

### Per-screen table map

| Screen | Reads | Writes |
|---|---|---|
| Dashboard (`/driver`) | `delivery_assignments` + `deliveries` + `delivery_items` + `delivery_events` (via `loadAssignments`), `driver_offers` + `offer_eligibility` + `offer_responses`, `driver_earnings`, `payouts`, `notifications` | `offer_responses` (accept/decline on the next offer), `driver_availability.is_online` (TOGGLE NOW toggle) |
| Assignments (`/driver/assignments`) | `delivery_assignments` + `deliveries` + `delivery_items` + `delivery_events` | `delivery_assignments` status accept/decline; `delivery_events` INSERT (workflow steps); `proof_of_delivery` INSERT + `proof-of-delivery` bucket upload; `support_tickets` + `support_messages` (problem reports) |
| Active delivery workflow | `delivery_events` (latest event = current step) | `delivery_events` INSERT only — never `deliveries.status` (see below) |
| History (`/driver/history`) | `delivery_assignments` + `deliveries` + `delivery_events` | — |
| Earnings (`/driver/earnings`) | `driver_earnings`, `earnings_adjustments`, `payouts` | — (read-only; no driver write policy exists) |
| Payouts (`/driver/payouts`) | `payouts`, `payout_transactions`, `driver_earnings` (available balance) | — (read-only; no driver write policy exists) |
| Offers (`/driver/offers`) | `driver_offers` (active + eligible), `offer_eligibility`, `offer_responses` | `offer_responses` upsert accept/decline |
| Notifications (`/driver/notifications`) | `notifications` (own, `channel = 'in_app'`) | `notifications` `is_read` / `read_at` only |
| Profile (`/driver/profile`) | `profiles`, `driver_profiles`, `driver_documents`, `driver_vehicles`, `driver_availability` | `profiles` (name/phone), `driver_profiles` (contact/licence fields only), `driver_vehicles` (CRUD), `driver_documents` re-upload (file fields only), `driver_availability` upsert, password via Supabase Auth `updateUser` |
| Support (`/driver/support`) | `support_tickets`, `support_messages` | `support_tickets` INSERT, `support_messages` INSERT (sender = own auth id) |
| Availability | `driver_availability` | `driver_availability` upsert (`is_online`, `available_from`/`available_until`, `service_area`) |

### RLS design decisions (forced by 0002_rls.sql / 0004_functions.sql)

- **Delivery progress is `delivery_events`, never `deliveries.status`.**
  Drivers have NO update/insert policy on `deliveries`, so the portal
  never attempts `deliveries.status`. Each workflow step inserts a
  `delivery_events` row (`event_type` and `status_after` set to the next
  step), and the UI derives the current step from the latest event for
  that assignment (`stepIndexForEvent` in `src/lib/driverData.ts`).
  Steps follow the valid sequence in
  `validate_delivery_status_transition()` (0004): accepted →
  en_route_to_pickup → arrived_at_pickup → picked_up → in_transit →
  arrived_at_destination → delivered; `failed` is allowed from
  picked_up / in_transit / arrived_at_destination; `cancelled` is
  admin-side only and never appears in the portal. The
  `deliveries.status` column is moved by admins / server-side code in
  later stages.
- **Assignment answers are status-only.** Accept/decline updates only
  `delivery_assignments.status` (+ `responded_at`); the RLS policy and
  `guard_assignment_response()` block changing any other column, and
  there is no driver INSERT policy, so a driver can never self-assign.
- **Earnings and payouts are read-only.** No driver write policy exists
  on `driver_earnings`, `earnings_adjustments`, `payouts` or
  `payout_transactions`; the pages never attempt a write. "Available"
  means earnings with no `payout_id`, plus adjustments (which are not
  linked to a payout).
- **Notifications are read-flag-only.** Updates send only `is_read` /
  `read_at`; `guard_notification_content()` blocks title/body changes.
- **Problem reports are support tickets linked by reference number.**
  `support_tickets` has no delivery column, so a problem on an
  assignment is recorded as a ticket with subject `Problem with
  delivery <reference_number>` and category `delivery`, with the
  problem in the first message (`reportAssignmentProblem`).
- **Declined / cancelled / reassigned assignments lose delivery
  visibility.** `is_assigned_driver()` only covers assignments in
  `offered` / `accepted` / `completed`, so once an assignment leaves
  those states its delivery row is hidden by RLS. The Assignments page
  shows those rows without delivery details, and History only counts
  completed assignments and delivered/failed events.
- **Payout-account details** live in `driver_payout_accounts`
  (migration 0007, PROPOSED, not yet applied): the driver enters
  bank name, account holder, account and routing numbers at the
  KYC step of onboarding and edits them from their Profile. The
  Payouts page shows the delivery reference and amount for each
  payout; the full account number and the routing number are never
  displayed anywhere (bank name + last 4 digits only).
- **No support-attachment storage exists.** The schema has no
  support-attachments bucket or table, so tickets cannot carry file
  attachments yet. The ticket form asks the driver to describe the
  problem in the message. Adding attachments needs a bucket/table in a
  later stage — do not misuse the `proof-of-delivery` or
  `driver-documents` buckets for it.
- **Availability never triggers automatic assignment.** Setting
  `is_online` (TOGGLE NOW toggle, Profile → Availability) only records
  that the driver is free to be offered work. Assignments are created
  manually by dispatch (Stage 5+). This is stated in the UI, in a code
  comment in `src/lib/driverData.ts`, and here.
- **Joined data is loaded with separate queries and joined in code**
  (`loadAssignments`, `loadPayouts`, `loadSupportTickets`). The typed
  client declares no embedded relations, so a single nested select
  would not type-check; separate queries also keep every query scoped
  to the signed-in driver's ids.

### Empty-state behaviour

With no admin and no deliveries created yet, an empty portal is the
CORRECT result. Every screen shows an honest empty state instead of
invented data, for example "No deliveries yet — new assignments will
appear here once dispatch assigns one" (Assignments), "No earnings yet
— earnings appear here once you complete a delivery" (Earnings), and
"No open offers right now" (Offers / Dashboard). Earnings charts show
$0.00 bars for days with no earnings.

### Manual test steps (Ann runs these herself — Stage 4)

These need an admin to exist first (see "First admin" below) and a
delivery assigned to Ann's driver, because drivers cannot create
deliveries or assign themselves. Until then, the expected result is
the empty states above.

1. Sign in as Ann; the dashboard shows $0.00 today, 0 open offers, 0
   active deliveries, and "No open offers right now".
2. In the Supabase dashboard, create an admin (SQL below), then create
   a delivery and an assignment for Ann's `driver_profiles` row (status
   `offered`), plus an active `driver_offers` row with an
   `offer_eligibility` row for her.
3. Reload the portal: the dashboard shows 1 open offer and 1 assignment
   awaiting an answer; Assignments shows the delivery with pickup /
   destination addresses, contacts, items and instructions.
4. Accept the assignment; the workflow stepper appears. Step through
   Head to pickup → Arrived at pickup → Picked up → On the way →
   Arrived at destination → Mark delivered, checking after each step
   that a `delivery_events` row was inserted and `deliveries.status`
   did NOT change (it stays as the admin left it).
5. Upload a photo at the Picked up and Delivered steps; check the file
   lands in the private `proof-of-delivery` bucket under
   `<her-user-id>/` and a `proof_of_delivery` row exists.
6. Decline a second offered assignment; its delivery details disappear
   from the card (RLS) and it moves to "Declined or reassigned".
7. Report a problem on an in-progress assignment; check a support ticket
   appears on the Support page with the delivery reference in its
   subject, and replying to it adds a message.
8. Accept an offer on the Offers page; check an `offer_responses` row
   with status `accepted` exists.
9. Mark a notification read and mark all read; check `is_read` /
   `read_at` change and the sidebar badge count drops.
10. On Profile, change the phone, add a vehicle, re-upload a document,
    set availability (online + service area), and change the password;
    check each save lands in its table and the TOGGLE NOW toggle on the
    dashboard reflects the saved online state after reload.
11. Check Earnings and Payouts still show empty states (no earnings or
    payouts exist until the operations team creates them — drivers
    cannot create them).

## What Stage 3 built

Real Supabase Auth and driver onboarding, on top of the Stage 2
foundation. The Driver Portal dashboard now runs on live data — see
"What Stage 4 built" above.

- **Auth screens** — `src/pages/Login.tsx` (`signInWithPassword`),
  `src/pages/Register.tsx` (`signUp` with `first_name`, `last_name`,
  `phone`, `city`, `zone`, `vehicle_type` in user metadata and
  `emailRedirectTo` back to `/login`), `src/pages/ForgotPassword.tsx`
  (`resetPasswordForEmail`, redirect to `/reset-password`) and
  `src/pages/ResetPassword.tsx` (`updateUser`; the recovery session is
  picked up from the URL automatically). Sign-up shows a "Check your
  inbox" state and never navigates to the portal before the email is
  confirmed; an already-registered email gets a clear message with a
  link to `/login`.
- **Session state** — `src/state/driver.tsx` derives `signedIn` from
  the real Supabase session (`getSession()` on mount +
  `onAuthStateChange` for `SIGNED_IN` / `SIGNED_OUT` /
  `TOKEN_REFRESHED`). `signOut()` calls the real Supabase sign-out.
  `setDriver()` only updates the local display profile now — it no
  longer signs anyone in. After sign-in the display info (name, phone,
  city, zone, vehicle) is loaded best-effort from `profiles` +
  `driver_profiles` + the primary `driver_vehicles` row.
- **Route protection** — `src/components/RequireAuth.tsx` wraps all
  `/driver/*` routes: "Loading…" while the session is being checked,
  redirect to `/login` when signed out. `/admin` routes are untouched.
- **Client-side profile creation** — `src/lib/driverProfile.ts`
  `ensureDriverProfile(user)` upserts `profiles` (id = auth user id,
  email + names + phone from user metadata) and `driver_profiles`
  (user_id = auth user id), called from the auth-state handler on
  sign-in. This is the reliable route chosen for Stage 3: it needs no
  privileged database access and no trigger migration, and the upserts
  are idempotent so re-running on every sign-in is safe. A database
  trigger was deliberately **not** written.
- **KYC application** — `src/pages/driver/KycApplication.tsx`
  (`/driver/kyc`), eight steps with a visible step indicator:
  Personal, Address, Driving licence, Documents, Vehicle, Payment
  details, Identity verification, Review & submit. Each step's
  Continue saves that step (upsert/update on `profiles` /
  `driver_profiles` / `driver_vehicles`), so an incomplete
  application can be resumed; on mount existing rows pre-fill the
  form. Field-level validation in plain language (state exactly 2
  letters, year 1990–2100, licence
  expiry a future date, phone at least 7 digits).
- **Document uploads** — step 4 of onboarding, via
  `uploadDriverDocument()` in `src/lib/driverProfile.ts`. Client-side
  validation before upload (MIME `application/pdf`, `image/jpeg` or
  `image/png`; size ≤ 10 MB). Path:
  `<auth-user-uuid>/<document-type>-<timestamp>-<sanitised-file-name>`
  in the private `driver-documents` bucket (upsert, so re-upload
  replaces). One `driver_documents` row per document type: a re-upload
  updates the existing row's file fields only — `status` is never reset
  by the client, because `guard_document_review()` blocks non-admins
  from changing a review outcome. Files are shown only via
  `createSignedUrl` (60 seconds); never a public URL.
- **Application status** — `src/pages/driver/ApplicationStatus.tsx`
  (`/driver/application`), fed by `loadApplicationSummary()` /
  `computeApplicationStatus()` and the `useApplicationStatus()` hook
  (also used for the dashboard banner and the sidebar nav). Mapping:
  - `under_review` → "Under Review"
  - `approved` → "Approved"
  - `rejected` → "Rejected" (shows `rejection_reason` when present)
  - `suspended` → "Suspended" (shows `suspension_reason` when present)
  - `pending` + every required item present → "Submitted"
  - otherwise → "Incomplete", with the list of what is still missing
    and a button back to onboarding

  Required items for "Submitted": first/last name, phone, date of
  birth, address line 1, city, state, postal code, licence number,
  licence expiry, a `drivers_licence` document row, and a primary
  vehicle. The submit button never attempts to change
  `driver_profiles.status` — the RLS trigger forbids drivers from
  changing their own approval status, so it stays `pending` until an
  admin acts (Stage 5+). A short plain-language line under each status
  explains what it means and what happens next.
- **Sign-out** — the DashboardLayout log-out button and the Profile
  page log-out both use the rewired `useDriver().signOut()` and go to
  `/login`. No page still uses the old front-end-only sign-in.

### Manual test steps (Ann runs these herself)

1. Open the site, go to Sign up, register with her own email and a
   password; confirm the confirmation email arrives and click its link.
2. Sign in with that email/password; she should land on onboarding (or
   the dashboard with the onboarding banner).
3. Complete onboarding across the steps, upload a licence file, submit;
   check `/driver/application` shows Submitted.
4. In the Supabase dashboard Table Editor, check a `profiles` row and
   a `driver_profiles` row exist for her user, and a
   `driver_documents` row for the licence; in Storage, the file is
   under `driver-documents/<her-user-id>/` and the bucket is private.
5. Sign out and back in; the session persists across reloads. Use
   Forgot password once to confirm the reset email arrives.

## What Stage 2 built

- `src/lib/supabase.ts` — the typed Supabase client, built from
  `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`. It throws a clear error
  if either variable is missing, so a misconfigured deploy cannot pretend
  to work. Session handling is configured here: sessions persist across
  reloads, tokens auto-refresh, and email-verification / password-recovery
  links are picked up from the URL (`detectSessionInUrl`).
- `src/lib/database.types.ts` — TypeScript row types for all 23 tables,
  mirroring the migrations.
- `supabase/migrations/0001_init.sql` — schema: 23 tables, enums,
  foreign keys, indexes, constraints. Money is `numeric(12,2)`.
- `supabase/migrations/0002_rls.sql` — Row Level Security on every
  protected table, plus the `is_admin()` / `has_permission()` /
  `is_driver_owner()` / `is_assigned_driver()` helpers.
- `supabase/migrations/0003_storage.sql` — two private buckets with
  access policies (signed URLs only, never public).
- `supabase/migrations/0004_functions.sql` — `updated_at` triggers,
  delivery status-transition validation, column-level guards RLS cannot
  express, and the `audit_action()` helper.
- `main.tsx` runs a harmless auth session check in dev mode only and
  logs `[Supabase] ...` to the console. Stage 3 reads real data for
  auth and onboarding (`profiles`, `driver_profiles`,
  `driver_documents`, `driver_vehicles`); Stage 4 reads/writes the
  delivery, earnings, payout, offer, notification, support and
  availability tables (see "What Stage 4 built" above).

## Environment variables

Copy `.env.example` to `.env` and fill in the project's values:

```bash
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-publishable-key>
```

- The publishable (anon) key is **public by design** — it ships in
  frontend code — but it still lives **only** in the local `.env`, which
  is gitignored. Never commit `.env`, and never paste the key into a doc,
  the README, or chat history.
- There is **no service-role key** in this project and none is needed for
  Stage 2. Never put a service-role key in frontend code. If a later
  stage needs privileged server-side work, it goes in Supabase Edge
  Functions (Stage 3+), never in `src/`.
- Email (Mailjet) uses four **Vercel-only** env vars —
  `MAILJET_API_KEY`, `MAILJET_SECRET_KEY`, `MAILJET_FROM_EMAIL`,
  `MAILJET_FROM_NAME` — read by `api/send-notification-email.ts`.
  They are set in Vercel (production + preview), never in the local
  `.env` and never in frontend code. Until they are set, the function
  answers `not_configured` and notifications stay in-app only (see
  "Email notifications (Mailjet)" above).
- Note: a secret key stored as the `custom.supabase` connector is the new
  opaque `sb_secret_` format, **not** a JWT, and it does not work as a
  Bearer token for the service-key API (verified 2026-12-01: Auth Admin
  returns 403 `bad_jwt`, Storage returns 400 `Invalid Compact JWS`). Do
  not depend on the service-key API for any Stage 2 step — buckets are
  created by the migration SQL, and privileged operations wait for Edge
  Functions in later stages.

## Applying the migrations (reference — already applied live)

The migrations **are applied live** as of 2026-12-01: all 23 tables,
RLS on every protected table, and both private buckets
(`driver-documents`, `proof-of-delivery`) were verified live by the
parent agent. The steps below are kept only as the reference for
re-applying (for example on a fresh project).

A direct database connection was tried on 2026-12-01 (psycopg to the
project's Postgres host, port 5432) and **failed before authentication**:
the sandbox egress proxy intercepts direct database connections and
refuses them — "Database connections is turned off for this assistant. To
allow it, ask the user to open Muse settings -> Permissions -> Direct
network protocols and switch databases from Deny to Ask." The password
was never the problem; the connection never reached Postgres. After that
permission was changed to Ask, the migrations were applied directly and
verified live. Do not retry the direct connection with a different
password — it will fail the same way unless the permission is Ask.

Exact steps:

1. Open the Supabase dashboard for the project, go to **SQL Editor**.
2. Open `supabase/migrations/0001_init.sql`, copy its whole contents,
   paste into a new query, and press **Run**. It must report success
   (it creates 23 tables).
3. Repeat for `0002_rls.sql`, then `0003_storage.sql`, then
   `0004_functions.sql` — **in numeric order**. Each file starts with
   `begin;` and ends with `commit;`, so a failure rolls its own file back.
4. Verify: in **Table Editor** you should see `profiles`,
   `driver_profiles`, `deliveries`, `delivery_assignments`,
   `driver_earnings`, `payouts`, `audit_logs`, and the rest; in
   **Storage** you should see the `driver-documents` and
   `proof-of-delivery` buckets, both marked private.
5. If any file fails, stop, copy the exact error text, and do not run the
   later files — the order matters (RLS references the tables, storage
   references the RLS helpers).

Do **not** run these files with `psql` against the live database unless
you have the database password; the dashboard SQL editor is the supported
route for this project.

**Later migrations (0005–0016).** 0005, 0006 and 0007 were applied live
on 2026-12-01/02 (verified live 2026-12-02) even though their file
headers still say "PROPOSED / NOT YET APPLIED" — those headers are
stale, do not re-run them blindly. **0008–0016 are NOT applied live**
(see "Stage 12 fixes" at the top of this file): apply them in numeric
order in the SQL editor, in the same way as above, then deploy the
code. Each file starts with `begin;` and ends with `commit;`.

## First admin (after the migrations are applied)

Admin access is role-based, not a flag on a profile. Until an admin row
exists, nobody can use the admin policies — that is intentional. To make
the first admin, after that person has registered and signed in once
(Stage 3), run this in the SQL Editor, replacing the UUID with their
Supabase Auth user id (find it in **Authentication → Users**):

```sql
insert into public.admin_roles (user_id, role_name, is_active)
values ('<auth-user-uuid>', 'super_admin', true);

insert into public.admin_permissions (role_name, permission)
values
  ('super_admin', 'drivers.approve'),
  ('super_admin', 'deliveries.manage'),
  ('super_admin', 'dispatch.assign'),
  ('super_admin', 'earnings.manage'),
  ('super_admin', 'earnings.adjust'),
  ('super_admin', 'payouts.process'),
  ('super_admin', 'payouts.approve'),
  ('super_admin', 'offers.manage'),
  ('super_admin', 'roles.manage');
```

After the first super_admin exists, further roles are granted from
the Roles page (`/admin/roles`) — never by hand-editing the database.
The Roles page also has a "Set up default permissions" button that
seeds the full six-role matrix (`seedDefaultRolePermissions()` in
`src/lib/adminData.ts`, idempotent), so the five remaining super_admin
permissions (payouts.approve, support.manage, notifications.manage,
tracking.manage, reports.view) and the other five roles' permissions
are set up from the UI, not from SQL.

## Auth — what Supabase Auth handles, and dashboard settings to confirm

Supabase Auth provides: driver registration, login, password recovery,
email verification, and session management. Stage 3 built the screens
for all of these (`Login`, `Register`, `ForgotPassword`,
`ResetPassword`); the client session handling lives in
`src/lib/supabase.ts`. In the dashboard, confirm under
**Authentication → Providers → Email**:

- **Confirm email** is ON (drivers must verify their email before the
  account is usable).
- **Secure email change** is ON.
- **Password recovery** uses the built-in email link flow; the
  client picks the link up from the URL automatically.
- Under **Authentication → URL Configuration**, the **Site URL** is the
  deployed site address (for local development, `http://localhost:5173`).
  Redirect URLs must list every address the site runs on, or verification
  and recovery links will bounce.

No admin account is created by these migrations, and no administrator may
impersonate a driver — there is no such mechanism anywhere in the schema.

## Row Level Security summary

Enabled on all 23 tables. The rules that matter most:

| Rule | Enforced by |
|---|---|
| Drivers see/update only their own profile, documents, vehicles, availability | RLS policies (`user_id = auth.uid()` / `is_driver_owner()`) |
| Drivers cannot change approval status, rejection/suspension fields | `guard_driver_profile_approval()` trigger (0004) |
| Drivers cannot change their role | `guard_profile_role()` trigger (0004) |
| Drivers cannot change document review outcomes | `guard_document_review()` trigger (0004) |
| Drivers cannot assign themselves deliveries — no driver INSERT policy on `delivery_assignments` | RLS (0002) |
| Assigning / reassigning needs BOTH `dispatch.assign` (assignment writes) AND `deliveries.manage` (delivery status move) — a Dispatch Manager as seeded has only `dispatch.assign` and cannot assign; see "Stage 7 permission note" | Client check in `src/lib/dispatchData.ts` + RLS (0002) |
| Drivers may only accept/decline their own assignment | RLS `WITH CHECK` + `guard_assignment_response()` trigger |
| Drivers cannot change earnings, payouts, or payout transactions — no driver write policy at all | RLS (0002) |
| Drivers see only deliveries they are assigned to | `is_assigned_driver()` |
| Admin reads need an active `admin_roles` row; sensitive writes need a named permission (`deliveries.manage`, `dispatch.assign`, `earnings.manage`, `earnings.adjust`, `payouts.process`, `payouts.approve`, `offers.manage`, `roles.manage`, `drivers.approve`) | `is_admin()` / `has_permission()` |
| `drivers.approve` is NOT enforced by RLS — any admin can approve drivers / review documents at the database layer. Stage 5 enforces it in the client data layer only; migration 0005 is APPLIED LIVE (2026-12-01) and adds server-side trigger guards | Client check in `src/lib/adminData.ts` + trigger guards (0005); see "The drivers.approve enforcement" above |
| `notifications.manage` is NOT enforced by RLS — any admin can insert notifications at the database layer (the insert policy checks `is_admin()` only). Stage 10 enforces it in the client data layer only | Client check in `src/lib/offersData.ts` |
| `support.manage` is NOT enforced by RLS — any admin can reply to or change a ticket at the database layer (the ticket/message policies check `is_admin()` only). Stage 11 enforces it in the client data layer only | Client check in `src/lib/supportData.ts` |
| `reports.view` is NOT enforced by RLS — no policy references it. Stage 11 gates the Reports page in the UI / data layer only | UI gate in `src/pages/admin/Reports.tsx` |
| `offers.manage` IS enforced by RLS — offer and eligibility writes require it | RLS (0002) + client check in `src/lib/offersData.ts` |
| Financial and tracking history is append-only — no UPDATE/DELETE policy on `driver_earnings`, `earnings_adjustments`, `payout_transactions`, `delivery_events`, `audit_logs` (migration 0007 adds ONE exception: an admin with `payouts.process` may set `payout_id` on an earnings row, guarded by a trigger that refuses any other column change) | RLS (0002) + 0007 |
| Delivery status can only move along the workflow in brief section 3; `delivered` / `failed` / `cancelled` are terminal | `validate_delivery_status_transition()` trigger (0004) |
| Tracking corrections are new rows (`is_correction`, `corrects_event_id`, `correction_reason`), never edits | Schema (0001) + append-only RLS |

Note: RLS policies alone cannot compare a row's old and new values, so
the approval-status / role / review-outcome / notification-content guards
live in triggers (0004), not in policies. Both layers are in the
migrations, not only in this document.

## Storage

| Bucket | Contents | Access |
|---|---|---|
| `driver-documents` | Driver verification + vehicle documents (PDF, JPEG, PNG; max 10 MB) | Private. A driver reads/writes only paths starting with their own Auth user id. Admins read/delete all. |
| `proof-of-delivery` | Delivery completion photos / evidence (JPEG, PNG; max 10 MB) | Private. Same owner-path rule. No update policy — evidence is append-only. |

Path convention (enforced by the storage policies): the first folder of
every object path **must** be the uploading user's Supabase Auth id, e.g.
`<auth-user-uuid>/licence.pdf`. Files are never served publicly; the
frontend requests a **signed URL** when it needs to show a file:

```ts
const { data } = await supabase.storage
  .from('driver-documents')
  .createSignedUrl('<auth-user-uuid>/licence.pdf', 60) // 60 seconds
```

## Realtime

The client enables Realtime (assignment notifications, delivery status
changes, dispatch updates — brief section 6). No channel is subscribed to
yet; Stage 7 does not subscribe (dispatch is poll-on-load via
`useLiveData`), and Stage 8 does not subscribe either (tracking is
poll-on-load via `useLiveData`), and Stage 10 does not subscribe
either (offers and notifications are poll-on-load via
`useLiveData`), and RLS still applies to every row a
channel delivers, so a driver never receives another driver's data.
Stage 11 does not subscribe either (support and reports are
poll-on-load via `useLiveData`).

## What is still placeholder (not Stage 11)

- **Stage 12** — testing and deployment. Nothing from Stage 12 is
  built here.
- **Internal notes on support tickets** — migration
  `0008_support_internal_notes.sql` is written but NOT applied;
  until it is, the notes section on a ticket says so plainly and
  adding a note refuses instead of writing the note somewhere the
  driver can see (see "What Stage 11 built").
- **Edge Functions** — none written. Privileged server-side operations
  (approvals, dispatch, earnings, payouts) are specified in the brief
  but built in their own stages.
- **Support ticket attachments** — no bucket/table exists for them yet
  (see Stage 4 RLS decisions above).
- **Payout-account management** — the `driver_payout_accounts`
  table is added by migration 0007 (PROPOSED, not yet applied);
  see "What Stage 9 built" for the KYC payment step and the
  bank-detail security rules.
- **`deliveries.status` progression from the portal** — deliberately
  not built: drivers record progress in `delivery_events` and the
  status column moves admin/server-side in later stages.

## Verifying this stage locally

```bash
npm install
npm run build        # tsc --noEmit && vite build
npm run dev          # open http://localhost:5173; dev console logs "[Supabase] ..."
```

With a real `.env`, the dev console should log
`[Supabase] Connected to Supabase Auth; no active session (signed out).`
for a fresh visitor. The migration files were syntax-checked with
`pglast` (PostgreSQL parser) — all four applied files parse, and
proposed migration `0006_dispatch_status_sync.sql` also parses (5
statements) but is NOT applied (see "What Stage 7 built" above) — and
all four applied files are live (see "Applying the migrations"
above). Migration `0005_admin_permission_guards.sql` is applied live
as of 2026-12-01 (see "The drivers.approve enforcement" above).
