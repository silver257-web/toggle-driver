-- Migration 0028 — persist the in-progress KYC form draft in the
-- database, so closing the tab never loses it on any phone.
--
-- What it changes, and why:
-- * The 4-step KYC form remembers its in-progress state (the
--   typed-but-not-yet-saved form fields, the communications
--   email, licence "State issued", electronic signature, NDA
--   acceptance, Step 4 document signatures, the SSN-entered
--   flag, each step's sub-screen, and the uploaded video path)
--   in the browser's local storage, so a page reload — opening
--   the camera/photo picker commonly kills and reloads the page
--   on a phone — restores everything. That works on phones whose
--   browser keeps local storage. Some do not: budget Android
--   phones and browsers set to clear site data (seen live on an
--   Infinix phone running Edge, 2026-12-11) wipe local storage
--   when the tab closes, so the form restarted from scratch —
--   only the screens already saved to the database with NEXT
--   survived.
-- * This migration adds one column, driver_profiles.kyc_draft
--   (jsonb), holding that same in-progress state server-side.
--   The client mirrors the remembered state into it (debounced)
--   as the driver types, and on load falls back to it whenever
--   local storage has nothing — so closing the tab, switching
--   browsers, or switching phones no longer loses the form.
--   Local storage stays as the instant on-device copy; the
--   database draft is the durable backstop. The draft is
--   cleared at the Step 4 SUBMIT, when the submitted record
--   (driver_kyc) becomes the source of truth.
-- * The draft NEVER contains the SSN value or the bank account /
--   routing numbers — the same exclusions as local storage.
--   Those stay in memory only until their save points
--   (submit_kyc() at Step 3, the payout account at the Payment
--   screen), exactly as before.
--
-- What it does NOT change:
-- * No RLS or guard change: driver_profiles already allows the
--   owning driver (and admins) to select/update the row
--   (0002), and the update guards (0004/0005/0015) cover only
--   approval/review/contact columns — kyc_draft is none of
--   those, so the driver can write their own draft directly,
--   the same way the per-screen NEXT saves already write
--   address/licence columns.
-- * driver_kyc, submit_kyc(), save_kyc_details(), decide_kyc(),
--   masked_kyc() and the admin review flow are untouched. The
--   draft is a client persistence aid only; nothing reads it
--   except the driver's own KYC form on load.
-- * No audit row: this is the driver's own in-progress typing,
--   not a review action.
--
-- Deploy order: either order is safe. The client treats the
-- draft as best-effort — until this column exists, its draft
-- read/write fail quietly and the form behaves exactly as today
-- (local storage only). Apply this migration to switch the
-- database backstop on.

begin;

alter table public.driver_profiles
  add column if not exists kyc_draft jsonb;

comment on column public.driver_profiles.kyc_draft is
  'In-progress KYC form draft (migration 0028): the pre-submit form state mirrored server-side so closing the tab never loses it on phones whose browser clears local storage. Never contains the SSN value or bank account/routing numbers. Cleared at the Step 4 SUBMIT.';

commit;
