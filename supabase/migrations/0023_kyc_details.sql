-- Migration 0023 — persist the rebuilt-KYC details.
--
-- *** NOT APPLIED LIVE — file only. Apply it in the Supabase
-- dashboard (SQL editor): paste this whole file and run it. It
-- needs no password in chat. The coordinator's apply script may
-- run it instead. Do NOT wrap the ALTER TYPE line below in
-- begin/commit yourself: ALTER TYPE ... ADD VALUE cannot run
-- inside a transaction block, and this file deliberately keeps it
-- outside the block (same as 0017 and 0022). Run the whole file
-- as one script: the enum value is added first, then the rest
-- runs as one transaction. If the transaction part fails, the
-- 'drivers_licence_back' value stays added to the enum — that is
-- harmless (an unused enum value) and the script can simply be
-- run again.
--
-- What it changes, and why:
-- * The KYC was rebuilt as a 4-step hub (2026-12-08, local only,
--   not deployed yet). Five values the new UI collects had
--   nowhere to live in the database — shell state +
--   sessionStorage only, invisible to the admin:
--     - Step 1: the communications email, the licence's "State
--       issued", the electronic signature, and the NDA acceptance.
--     - Step 4: one signature per document (Background Check
--       Disclosure, California Disclosure, FCRA Summary of
--       Rights, State Notice, Motor Vehicle Record
--       Authorization — the five keys in
--       src/lib/kycDocuments.ts).
--   They now persist on public.driver_kyc as seven new columns
--   (step 2 below).
-- * The back-of-licence photo had no document type either, so
--   only the front photo was stored (as 'drivers_licence' — see
--   the GAP comment in src/pages/driver/kyc/StepIdentity.tsx).
--   'drivers_licence_back' is added to the document_type enum
--   (step 1), and driver_kyc gains licence_back_document_id, a
--   link to that driver_documents row, mirroring
--   id_document_id.
-- * masked_kyc() now also returns the seven new columns, so the
--   owning driver and admins with kyc.view / kyc.approve can
--   read them through the existing masked read. The full SSN is
--   still never exposed through this function, and there is
--   still NO SELECT policy on driver_kyc at all — no policy
--   change in this migration.
-- * New SECURITY DEFINER function save_kyc_details(...): the
--   persistence path for the seven columns (step 4). Step 4's
--   document signatures are collected AFTER Step 3's
--   submit_kyc() runs, so submit_kyc() alone cannot carry them;
--   the Step 4 SUBMIT needs its own save call. The client calls
--   save_kyc_details() (a) right after submit_kyc() in the Step
--   3 submit and (b) at the Step 4 SUBMIT. It updates ONLY the
--   seven new columns, never status or any review field, and a
--   null argument never wipes a value already stored
--   (COALESCE-style). submit_kyc() itself is untouched.
--
-- What it does NOT change:
-- * No per-step admin review and no step-review state: there are
--   no step1_status / step-review columns, no clear_kyc_step1
--   RPC, and no admin-review logic anywhere in this file.
--   Sequential unlocking in the UI is completion-based (a step
--   unlocks when the previous step is filled out), not admin
--   review — the Step 1 under-review box is informational only
--   and never locks anything.
-- * submit_kyc() (0020), decide_kyc() (0021/0022),
--   approve_from_waitlist() (0022), kyc_ssn() and kyc_queue()
--   (0017) are untouched.
-- * The driver-update guard (guard_kyc_driver_update, 0017 as
--   relaxed by 0020) is untouched: save_kyc_details() only ever
--   runs while the row is 'pending' — both client call points
--   run before any decision — and it never changes status or
--   review fields, so the guard passes as written. See the
--   comment on the function for the proof.
-- * No audit row is written by save_kyc_details(): these are the
--   driver's own application details being filled in, not a
--   review action. (Decisions keep their audit rows in
--   decide_kyc().)
--
-- Deploy order: apply this migration BEFORE deploying the client
-- code that calls save_kyc_details() and uploads a back-of-
-- licence photo as 'drivers_licence_back'. Until then the client
-- keeps the new values in shell state / sessionStorage as today
-- and the Step 4 SUBMIT reports the plain "not set up yet"
-- notice when the RPC is missing (PGRST202), exactly like the
-- existing submitKyc() degradation in src/lib/kycData.ts.
-- The client still needs, as a separate change:
-- * a saveKycDetails() wrapper in src/lib/kycData.ts calling
--   this RPC at both points above;
-- * database.types.ts: 'drivers_licence_back' in DocumentType,
--   the seven new fields on DriverKycRow (MaskedKycRow follows
--   automatically — it is DriverKycRow minus ssn / created_at /
--   updated_at), and KycRecord in kycData.ts extended the same
--   way;
-- * StepIdentity.tsx: the back-of-licence picker, storing the
--   photo as a driver_documents row of type
--   'drivers_licence_back' and passing its id as
--   p_licence_back_document_id.

-- 1. New document type for the back-of-licence photo.
--
-- This MUST stay a plain standalone statement: ALTER TYPE ...
-- ADD VALUE cannot run inside a transaction block, inside a DO
-- block, or inside a function. Do not wrap it, and do not add
-- begin/commit around this line.
--
-- IF NOT EXISTS makes a re-run safe: unlike 0022's line, this
-- one does not error when the value is already there.
alter type document_type add value if not exists 'drivers_licence_back';

begin;

-- 2. The seven new columns on driver_kyc. IF NOT EXISTS on each
-- so a re-run is safe.
alter table public.driver_kyc
  add column if not exists comms_email text,
  add column if not exists licence_state_issued text,
  add column if not exists electronic_signature text,
  -- One signature per Step 4 document, keyed by the document key
  -- from src/lib/kycDocuments.ts ('background_check',
  -- 'california', 'fcra', 'state_notice', 'motor_vehicle').
  -- Each value is an object: {"signature": "...", "signed_at":
  -- "..."}. '{}' means no document signed yet.
  add column if not exists document_signatures jsonb not null default '{}'::jsonb,
  add column if not exists nda_accepted boolean not null default false,
  add column if not exists nda_accepted_at timestamptz,
  -- Link to the back-of-licence photo's driver_documents row
  -- (document_type 'drivers_licence_back'), mirroring
  -- id_document_id. SET NULL when that document row is removed.
  add column if not exists licence_back_document_id uuid references public.driver_documents (id) on delete set null;

-- 3. Masked read, now also returning the seven new columns. Same
-- gate as before: the owning driver, or an admin with kyc.view
-- or kyc.approve. Never the full SSN.
-- DROP first: CREATE OR REPLACE cannot change a function's
-- return type, and this version adds columns to the result
-- (same as 0019 did for admin_message).
drop function if exists public.masked_kyc(uuid);
create or replace function public.masked_kyc(p_driver_id uuid)
returns table (
  driver_id uuid,
  status kyc_status,
  ssn_last4 text,
  id_document_id uuid,
  video_path text,
  submitted_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  admin_message text,
  comms_email text,
  licence_state_issued text,
  electronic_signature text,
  document_signatures jsonb,
  nda_accepted boolean,
  nda_accepted_at timestamptz,
  licence_back_document_id uuid
)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if not (
    public.is_driver_owner(p_driver_id)
    or public.has_permission('kyc.view')
    or public.has_permission('kyc.approve')
  ) then
    raise exception 'You do not have permission to view this driver''s identity verification.';
  end if;
  return query
    select
      k.driver_id,
      k.status,
      k.ssn_last4,
      k.id_document_id,
      k.video_path,
      k.submitted_at,
      k.reviewed_by,
      k.reviewed_at,
      k.review_note,
      k.admin_message,
      k.comms_email,
      k.licence_state_issued,
      k.electronic_signature,
      k.document_signatures,
      k.nda_accepted,
      k.nda_accepted_at,
      k.licence_back_document_id
    from public.driver_kyc k
    where k.driver_id = p_driver_id;
end;
$$;

revoke execute on function public.masked_kyc(uuid) from anon;
grant execute on function public.masked_kyc(uuid) to authenticated;

-- 4. Server-side save for the rebuilt-KYC details.
--
-- Why a separate RPC instead of extending submit_kyc(): Step 4's
-- document signatures are collected AFTER Step 3's submit_kyc()
-- runs, so no single submit call can carry them — the Step 4
-- SUBMIT needs its own save call either way. Extending
-- submit_kyc() would still leave Step 4 needing a second call,
-- and would touch a live-tested function (0020) for no gain. A
-- dedicated RPC keeps submit_kyc() untouched and gives the
-- client one idempotent save it can call at both points:
--   (a) right after submit_kyc() in the Step 3 submit, and
--   (b) at the Step 4 SUBMIT.
-- A direct client upsert is not the path: that was already tried
-- and refused with 42501 even though the table policies are as
-- written (0020's note on submitKyc). Like submit_kyc(), this
-- runs as the database owner and re-checks ownership inside.
--
-- Guard-trigger proof (guard_kyc_driver_update, 0017 as relaxed
-- by 0020): a non-admin update may only leave the row at status
-- 'pending' and may never set review fields. This function
--   * requires the row to be 'pending' before it updates
--     anything (plain-language error otherwise), and
--   * never assigns status, reviewed_by, reviewed_at,
--     review_note or admin_message —
-- so new.status is always the old 'pending' and the review
-- fields are untouched. Both client call points run before any
-- decision (after all 4 steps + submit the driver lands on the
-- under-review page; a resubmit after rejected / needs_info goes
-- through submit_kyc() first, which sets the status back to
-- 'pending'). The guard therefore passes as written and needs
-- no change. A call after a decision is refused by this
-- function itself, before the guard is ever reached — that is
-- the safe direction: details cannot be edited once decided.
--
-- COALESCE-style writes: a null argument keeps the value
-- already stored, so a Step 3 call that passes null for the
-- Step 4 signatures never wipes them, and a Step 4 call that
-- passes null for the Step 1 fields never wipes those. There is
-- one deliberate exception: nda_accepted_at is derived, not
-- passed in — it is stamped with now() the first time
-- nda_accepted becomes true, and cleared when nda_accepted
-- becomes false. Passing null for p_licence_back_document_id
-- likewise keeps the stored link; there is no way to clear the
-- link through this call (clearing is not part of the flow —
-- the driver re-uploads instead).
create or replace function public.save_kyc_details(
  p_comms_email text default null,
  p_licence_state_issued text default null,
  p_electronic_signature text default null,
  p_document_signatures jsonb default null,
  p_nda_accepted boolean default null,
  p_licence_back_document_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_driver_id uuid;
  v_status kyc_status;
begin
  -- The caller's own driver row — a caller with no driver
  -- record cannot save anything.
  select id into v_driver_id
  from public.driver_profiles
  where user_id = auth.uid();
  if v_driver_id is null then
    raise exception 'Your driver record is missing.';
  end if;

  -- The KYC row must already exist (submit_kyc() creates it)
  -- and still be awaiting a decision.
  select status into v_status
  from public.driver_kyc
  where driver_id = v_driver_id;
  if v_status is null then
    raise exception 'Submit your identity verification first, then save these details.';
  end if;
  if v_status <> 'pending' then
    raise exception 'Your identity verification has already been decided, so these details can no longer be changed.';
  end if;

  -- The back-of-licence photo must belong to the caller —
  -- same ownership check submit_kyc() does for the ID photo.
  if p_licence_back_document_id is not null
    and not exists (
      select 1 from public.driver_documents
      where id = p_licence_back_document_id and driver_id = v_driver_id
    )
  then
    raise exception 'That back-of-licence photo could not be found. Upload it again from the Identity verification step.';
  end if;

  -- Every signature key must be one of the five Step 4
  -- documents (src/lib/kycDocuments.ts). Each value is an
  -- object {"signature": "...", "signed_at": "..."}.
  if p_document_signatures is not null
    and exists (
      select 1
      from jsonb_object_keys(p_document_signatures) as k
      where k not in (
        'background_check', 'california', 'fcra',
        'state_notice', 'motor_vehicle'
      )
    )
  then
    raise exception 'Unknown document in the signature list.';
  end if;

  update public.driver_kyc
  set comms_email = coalesce(p_comms_email, comms_email),
      licence_state_issued = coalesce(p_licence_state_issued, licence_state_issued),
      electronic_signature = coalesce(p_electronic_signature, electronic_signature),
      -- Merge, don't replace: a partial signature map must never
      -- wipe signatures already stored (the Step 3 call passes
      -- null here, the Step 4 call passes the full map).
      document_signatures = coalesce(document_signatures, '{}'::jsonb) || coalesce(p_document_signatures, '{}'::jsonb),
      nda_accepted = coalesce(p_nda_accepted, nda_accepted),
      nda_accepted_at = case
        when p_nda_accepted is true then coalesce(nda_accepted_at, now())
        when p_nda_accepted is false then null
        else nda_accepted_at
      end,
      licence_back_document_id = coalesce(p_licence_back_document_id, licence_back_document_id)
  where driver_id = v_driver_id;
end;
$$;

revoke execute on function public.save_kyc_details(text, text, text, jsonb, boolean, uuid) from anon;
grant execute on function public.save_kyc_details(text, text, text, jsonb, boolean, uuid) to authenticated;

commit;
