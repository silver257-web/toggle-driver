-- Migration 0019 — admin message on a driver's KYC record.
--
-- NOT APPLIED LIVE — needs the database password + Ann's direction.
-- Apply in the Supabase dashboard SQL editor before deploying the
-- code that depends on it (src/lib/kycData.ts setKycAdminMessage(),
-- the admin KYC review page "Message to driver" section, and the
-- driver home application-status card). Until this migration is
-- applied, that code degrades gracefully:
-- * The driver home card shows the application status without the
--   admin's message (masked_kyc() simply returns no admin_message
--   field, and the client treats a missing value as null).
-- * Saving a message on the admin review page fails with a
--   plain-language "not set up yet" error instead of crashing.
-- * Submitting / resubmitting KYC never touches admin_message, so
--   the KYC form works exactly as before with or without 0019.
--
-- What it changes:
-- * New column public.driver_kyc.admin_message (text, nullable):
--   free text the admin writes for the driver — e.g. "Please
--   upload a clearer photo of your licence". Shown to the driver
--   on their home page next to their application status. It is
--   separate from review_note, which is the reason recorded with
--   a review decision (approve / reject / request more info).
--   The message stays on the record until the admin changes or
--   clears it; a driver resubmit does not clear it (the admin
--   reviews every resubmit and can update the message then).
-- * masked_kyc() now also returns admin_message, so the owning
--   driver and admins with kyc.view / kyc.approve can read it
--   through the existing masked read. The full SSN is still never
--   exposed through this function.
-- * The driver-update guard (guard_kyc_driver_update) now also
--   blocks a non-admin from changing admin_message — only a
--   reviewer may write it, same as the other review fields. An
--   admin with kyc.approve may update it through the existing
--   "driver_kyc_update_reviewer" policy (the guard is a no-op for
--   admins, as before).
--
-- What it does NOT change:
-- * No new permission name: writing the message needs the
--   existing kyc.approve (checked client-side first, then by the
--   RLS policy + guard server-side). Reading it needs the
--   existing masked_kyc() gate (owner, kyc.view or kyc.approve).
-- * No change to the review decisions, the audit rows they write,
--   or the KYC submit flow.

begin;

alter table public.driver_kyc
  add column if not exists admin_message text;

-- Non-admin updates may only (re)submit: the new status must be
-- 'pending', and the review fields — including the admin's message
-- — must stay exactly as they were.
create or replace function public.guard_kyc_driver_update()
returns trigger
language plpgsql
as $$
begin
  if not public.is_admin() then
    if new.status is distinct from 'pending' then
      raise exception 'Only a reviewer can change a KYC decision. Resubmitting sets the status to pending.';
    end if;
    if new.reviewed_by is distinct from old.reviewed_by
      or new.reviewed_at is distinct from old.reviewed_at
      or new.review_note is distinct from old.review_note
      or new.admin_message is distinct from old.admin_message
    then
      raise exception 'Only a reviewer can change KYC review fields.';
    end if;
  end if;
  return new;
end;
$$;

-- Masked read, now also returning the admin's message to the
-- driver. Same gate as before: the owning driver, or an admin
-- with kyc.view or kyc.approve. Never the full SSN.
-- DROP first: CREATE OR REPLACE cannot change a function's return
-- type, and this version adds admin_message to the result.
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
  admin_message text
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
      k.admin_message
    from public.driver_kyc k
    where k.driver_id = p_driver_id;
end;
$$;

revoke execute on function public.masked_kyc(uuid) from anon;
grant execute on function public.masked_kyc(uuid) to authenticated;

commit;
