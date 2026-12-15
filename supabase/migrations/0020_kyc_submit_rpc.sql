-- Migration 0020 — KYC submit hardening.
--
-- NOT APPLIED LIVE — needs the database password (one-time use) or the
-- Supabase dashboard SQL editor. Apply BEFORE deploying any client
-- code that calls submit_kyc(); until then the client keeps using the
-- direct upsert and this migration changes only the guard trigger.
--
-- Two changes:
-- * The resubmit guard (0017) forbade a non-admin driver from
--   changing reviewed_by / reviewed_at AT ALL — including clearing
--   them to null on a resubmit. But submitKyc() clears them on every
--   resubmit (the old decision no longer stands), so a driver who
--   was rejected or asked for more information could never resubmit:
--   the upsert's UPDATE branch always raised 'Only a reviewer can
--   change KYC review fields.' The guard now only forbids SETTING
--   review fields to a value; clearing them to null as part of a
--   resubmit (status -> pending) is allowed. The review note still
--   may never be changed by a driver.
-- * New SECURITY DEFINER function submit_kyc(p_ssn, p_id_document_id,
--   p_video_path): the whole submit in one server-side call. It
--   resolves the caller's own driver_profiles row from auth.uid(),
--   validates the SSN (9 digits), checks the ID photo belongs to
--   that driver, then upserts the driver_kyc row with status
--   'pending'. Because it runs as the database owner, a submit no
--   longer depends on the table's INSERT/UPDATE policies behaving
--   for the caller — the ownership check happens inside the
--   function instead (same pattern as masked_kyc / kyc_queue).
--   The client switch to this RPC is a separate, small change in
--   src/lib/kycData.ts; do it only after this migration is applied
--   live, otherwise submitKyc() degrades to "not set up yet".

begin;

-- 1. Resubmit guard fix (see header).
create or replace function public.guard_kyc_driver_update()
returns trigger
language plpgsql
as $$
begin
  if not public.is_admin() then
    if new.status is distinct from 'pending' then
      raise exception 'Only a reviewer can change a KYC decision. Resubmitting sets the status to pending.';
    end if;
    -- Clearing the review fields (setting them to null) is part of
    -- a resubmit; only SETTING them to a value is forbidden.
    if (new.reviewed_by is not null
        and new.reviewed_by is distinct from old.reviewed_by)
      or (new.reviewed_at is not null
        and new.reviewed_at is distinct from old.reviewed_at)
      or new.review_note is distinct from old.review_note
    then
      raise exception 'Only a reviewer can change KYC review fields.';
    end if;
  end if;
  return new;
end;
$$;

-- 2. Server-side KYC submit.
create or replace function public.submit_kyc(
  p_ssn text,
  p_id_document_id uuid,
  p_video_path text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_driver_id uuid;
  v_ssn text;
begin
  select id into v_driver_id
  from public.driver_profiles
  where user_id = auth.uid();
  if v_driver_id is null then
    raise exception 'Your driver record is missing.';
  end if;

  v_ssn := regexp_replace(p_ssn, '\D', '', 'g');
  if length(v_ssn) <> 9 then
    raise exception 'Enter your 9-digit Social Security number.';
  end if;
  if p_id_document_id is null then
    raise exception 'Upload a photo of your government-issued ID first (Documents step).';
  end if;
  if not exists (
    select 1 from public.driver_documents
    where id = p_id_document_id and driver_id = v_driver_id
  ) then
    raise exception 'That ID photo could not be found. Upload it again from the Documents step.';
  end if;
  if p_video_path is null or p_video_path = '' then
    raise exception 'Record or upload your verification video first.';
  end if;

  insert into public.driver_kyc (
    driver_id, ssn, ssn_last4, id_document_id, video_path,
    status, submitted_at, reviewed_by, reviewed_at
  )
  values (
    v_driver_id, v_ssn, right(v_ssn, 4), p_id_document_id, p_video_path,
    'pending', now(), null, null
  )
  on conflict (driver_id) do update
    set ssn = excluded.ssn,
        ssn_last4 = excluded.ssn_last4,
        id_document_id = excluded.id_document_id,
        video_path = excluded.video_path,
        status = 'pending',
        submitted_at = excluded.submitted_at,
        reviewed_by = null,
        reviewed_at = null;
end;
$$;

revoke execute on function public.submit_kyc(text, uuid, text) from anon;
grant execute on function public.submit_kyc(text, uuid, text) to authenticated;

commit;
