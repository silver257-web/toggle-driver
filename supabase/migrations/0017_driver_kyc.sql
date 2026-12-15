-- Migration 0017 — driver identity verification (KYC).
--
-- NOT APPLIED LIVE — needs the database password + Ann's direction.
-- Apply in the Supabase dashboard SQL editor before deploying the
-- code that depends on it (src/lib/kycData.ts, the onboarding
-- "Identity verification" step, src/components/VideoCapture.tsx).
-- Until this migration is applied, that code degrades gracefully:
-- the KYC step shows a plain "Identity verification is not set up
-- yet" state and never crashes (same detection pattern as migration
-- 0008 in src/lib/supportData.ts).
--
-- IMPORTANT — read before applying: the first statement below
-- (ALTER TYPE ... ADD VALUE 'id_photo') CANNOT run inside a
-- transaction block in PostgreSQL, so it sits OUTSIDE the begin/
-- commit block on purpose. Run the whole file as one script in the
-- dashboard SQL editor: the enum value is added first, then the
-- rest runs as one transaction. If the transaction part fails, the
-- 'id_photo' value stays added to the enum — that is harmless (an
-- unused enum value) and the script can simply be run again.
--
-- What it changes:
-- * Adds 'id_photo' to the document_type enum (0001): the
--   government-issued photo ID the driver uploads in the Documents
--   step of onboarding. It is stored as a normal driver_documents
--   row (bucket driver-documents, image only) and linked from
--   driver_kyc.id_document_id.
-- * New table public.driver_kyc, one row per driver: the full SSN,
--   the derived last 4, the link to the ID photo document, the
--   Storage path of the verification video, and the review outcome.
-- * New private Storage bucket 'kyc-videos' (video/mp4, video/webm,
--   50 MB) with the same policy shape as driver-documents (0003):
--   select own-or-admin, insert own (first path folder = the
--   uploader's Auth UUID), update own-or-admin, delete admin-only.
-- * RLS on driver_kyc — deliberately NO SELECT policy on the table
--   at all:
--     - The owning driver may INSERT and UPDATE their own row
--       (submit / resubmit). They may NOT select it: the full SSN
--       must never be readable through a plain table SELECT, not
--       even by the driver themself.
--     - An admin with kyc.approve may UPDATE a row (the review
--       decision). No admin may SELECT the table.
--     - All reads go through the two SECURITY DEFINER functions
--       below, which enforce the permission check inside.
--   A BEFORE UPDATE trigger (guard_kyc_driver_update) is the
--   server-side backstop: a non-admin update may only move the
--   row to status 'pending' and may never touch the review fields
--   (reviewed_by / reviewed_at / review_note) — a driver cannot
--   approve their own KYC with a direct API call, in the same
--   pattern as the 0011 payout guard.
-- * SECURITY DEFINER function kyc_ssn(p_driver_id): returns the
--   FULL SSN, gated inside on has_permission('kyc.approve'). Only
--   a Super Admin (or a role granted kyc.approve) ever sees it.
-- * SECURITY DEFINER function masked_kyc(p_driver_id): returns
--   status, ssn_last4, id_document_id, video_path and the
--   submitted / reviewed fields — never the full SSN. Gated inside
--   on owner OR has_permission('kyc.view') OR
--   has_permission('kyc.approve'). This is what the driver portal
--   and the admin review screen read.
-- * SECURITY DEFINER function kyc_queue(): the admin review queue —
--   every driver with a KYC row, with name and email, ordered
--   pending / needs_info first, then rejected, then approved.
--   Gated inside on has_permission('kyc.view') OR
--   has_permission('kyc.approve'). There is no admin SELECT policy
--   on driver_kyc, so the queue can only be listed through this
--   function.
-- * ssn_last4 is DERIVED server-side: a BEFORE INSERT OR UPDATE
--   trigger sets it from the SSN digits, so the client never has
--   to be trusted to compute it (the client still sends it, but
--   the trigger overwrites it). A CHECK keeps the stored SSN at
--   exactly 9 digits.
--
-- Permissions: 'kyc.view' and 'kyc.approve' are NEW permission
-- names. They must be seeded into admin_permissions (Builder B
-- owns the ROLE_PERMISSION_MATRIX) before the admin review screen
-- can read or decide anything; until then has_permission() returns
-- false and the RPCs refuse with a clear exception. That is the
-- safe direction — nothing leaks while the seed is missing.
--
-- What it does NOT change:
-- * driver_documents, driver_profiles and driver_payout_accounts
--   are untouched. The bank account is NOT re-collected here: the
--   KYC step shows the bank already on file via the existing
--   masked_payout_account() RPC (0012).
-- * No automated face matching anywhere: the video is watched by
--   a human reviewer (see src/components/VideoCapture.tsx).
-- * No DELETE policy on driver_kyc. KYC rows are kept for the
--   audit trail; only the linked document / video files can be
--   removed by an admin through their own buckets.

-- ------------------------------------------------------- enum value -------
-- MUST stay outside the transaction block (see header note).
alter type document_type add value if not exists 'id_photo';

begin;

create type kyc_status as enum (
  'not_submitted', 'pending', 'approved', 'rejected', 'needs_info'
);

create table public.driver_kyc (
  driver_id uuid primary key references public.driver_profiles (id) on delete cascade,
  ssn text not null,
  ssn_last4 text not null,
  id_document_id uuid references public.driver_documents (id) on delete set null,
  video_path text,
  status kyc_status not null default 'not_submitted',
  submitted_at timestamptz,
  reviewed_by uuid references public.profiles (id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint driver_kyc_ssn_nine_digits check (
    length(regexp_replace(ssn, '\D', '', 'g')) = 9
  ),
  constraint driver_kyc_ssn_last4_four_digits check (
    ssn_last4 ~ '^\d{4}$'
  )
);
create index driver_kyc_status_idx on public.driver_kyc (status);

-- Keep updated_at fresh (function from 0004_functions.sql).
create trigger driver_kyc_set_updated_at
  before update on public.driver_kyc
  for each row execute function public.set_updated_at();

-- Derive ssn_last4 from the SSN on every write. The client sends
-- a last4 too, but the database is the authority — a wrong or
-- tampered value never survives the write.
create or replace function public.derive_kyc_ssn_last4()
returns trigger
language plpgsql
as $$
begin
  if new.ssn is not null then
    new.ssn_last4 := right(regexp_replace(new.ssn, '\D', '', 'g'), 4);
  end if;
  return new;
end;
$$;

create trigger driver_kyc_derive_ssn_last4
  before insert or update of ssn on public.driver_kyc
  for each row execute function public.derive_kyc_ssn_last4();

-- Server-side backstop for driver updates (pattern: 0011 payout
-- guard). A non-admin may only (re)submit: the new status must be
-- 'pending', and the review fields must stay exactly as they were.
-- Approving, rejecting or asking for more information requires an
-- admin, and the UPDATE policy below additionally requires
-- has_permission('kyc.approve') for that.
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
    then
      raise exception 'Only a reviewer can change KYC review fields.';
    end if;
  end if;
  return new;
end;
$$;

create trigger driver_kyc_guard_driver_update
  before update on public.driver_kyc
  for each row execute function public.guard_kyc_driver_update();

-- ------------------------------------------------------------------ RLS ---
-- Deliberately NO select policy: nobody reads this table directly.
-- Drivers read their own masked record through masked_kyc(); admins
-- read through masked_kyc() and (Super Admin only) kyc_ssn().
alter table public.driver_kyc enable row level security;

-- The owning driver submits / resubmits their own row.
create policy "driver_kyc_insert_own"
  on public.driver_kyc for insert
  with check (public.is_driver_owner(driver_id));

create policy "driver_kyc_update_own"
  on public.driver_kyc for update
  using (public.is_driver_owner(driver_id))
  with check (public.is_driver_owner(driver_id));

-- A reviewer updates the decision fields. The guard trigger above
-- is the backstop; this policy is the gate.
create policy "driver_kyc_update_reviewer"
  on public.driver_kyc for update
  using (public.has_permission('kyc.approve'))
  with check (public.has_permission('kyc.approve'));

-- ------------------------------------------------- masked + full reads ----
-- Full SSN, Super Admin only. SECURITY DEFINER so it can read the
-- row the caller's own SELECT policy hides; the permission check
-- inside is what authorises the call. Never expose the full SSN
-- through a plain SELECT policy.
create or replace function public.kyc_ssn(p_driver_id uuid)
returns text
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_ssn text;
begin
  if not public.has_permission('kyc.approve') then
    raise exception 'You do not have permission to view this driver''s full identity details.';
  end if;
  select ssn into v_ssn
  from public.driver_kyc
  where driver_id = p_driver_id;
  return v_ssn;
end;
$$;

revoke execute on function public.kyc_ssn(uuid) from anon;
grant execute on function public.kyc_ssn(uuid) to authenticated;

-- Masked read: status, last 4 of the SSN, ID photo link, video path
-- and the submitted / reviewed fields — never the full SSN. The
-- owning driver, or an admin with kyc.view or kyc.approve.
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
  review_note text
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
      k.review_note
    from public.driver_kyc k
    where k.driver_id = p_driver_id;
end;
$$;

revoke execute on function public.masked_kyc(uuid) from anon;
grant execute on function public.masked_kyc(uuid) to authenticated;

-- Admin review queue: every driver with a KYC row, with the name
-- and email from profiles, ordered so work comes first — pending
-- and needs_info (oldest submitted first), then rejected, then
-- approved. No admin SELECT policy exists on driver_kyc, so the
-- queue is only listable through this function.
create or replace function public.kyc_queue()
returns table (
  driver_id uuid,
  first_name text,
  last_name text,
  email text,
  status kyc_status,
  submitted_at timestamptz
)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if not (
    public.has_permission('kyc.view')
    or public.has_permission('kyc.approve')
  ) then
    raise exception 'You do not have permission to view the identity verification queue.';
  end if;
  return query
    select
      k.driver_id,
      p.first_name,
      p.last_name,
      p.email,
      k.status,
      k.submitted_at
    from public.driver_kyc k
    join public.driver_profiles d on d.id = k.driver_id
    join public.profiles p on p.id = d.user_id
    order by
      case k.status
        when 'pending' then 0
        when 'needs_info' then 1
        when 'rejected' then 2
        when 'approved' then 3
        else 4
      end,
      k.submitted_at asc nulls last;
end;
$$;

revoke execute on function public.kyc_queue() from anon;
grant execute on function public.kyc_queue() to authenticated;

-- ------------------------------------------------------------ kyc-videos ---
-- Private bucket for the verification video, same policy shape as
-- driver-documents (0003): first path folder must be the uploader's
-- Auth UUID. Video only, 50 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'kyc-videos',
  'kyc-videos',
  false,
  52428800,
  array['video/mp4', 'video/webm']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "kyc_videos_storage_select_own_or_admin"
  on storage.objects for select
  using (
    bucket_id = 'kyc-videos'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

create policy "kyc_videos_storage_insert_own"
  on storage.objects for insert
  with check (
    bucket_id = 'kyc-videos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Re-upload (replace) of the driver's own video.
create policy "kyc_videos_storage_update_own_or_admin"
  on storage.objects for update
  using (
    bucket_id = 'kyc-videos'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  )
  with check (
    bucket_id = 'kyc-videos'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

-- Only admins remove videos (for example a wrongly uploaded file).
create policy "kyc_videos_storage_delete_admin"
  on storage.objects for delete
  using (
    bucket_id = 'kyc-videos'
    and public.is_admin()
  );

commit;
