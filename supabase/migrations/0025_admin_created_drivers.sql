-- Migration 0025 — admin-created drivers skip KYC.
--
-- APPLIED LIVE 2026-12-09 (verified: kyc_exempt + profile_picture_path
-- columns, create_admin_driver RPC SECURITY DEFINER with drivers.approve
-- check + bcrypt hash + duplicate-email refusal + driver.create audit,
-- driver-profile-pictures bucket private 10MB JPEG/PNG, guard mentions
-- kyc_exempt; driver_profiles rows unchanged at 11). Apply BEFORE
-- deploying the client code that calls create_admin_driver() — done.
--
-- What Ann asked for (2026-12-09): a driver created by a Super
-- Admin from the Control Center does NOT do KYC and goes straight
-- to the Driver Portal. The admin only adds first name, last name,
-- email, phone, zip code, location, profile picture and a password
-- (the password is set by the admin on the form — it is never
-- emailed and never stored in plain text).
--
-- What it changes:
-- * driver_profiles gains kyc_exempt (boolean, default false) and
--   profile_picture_path (text, nullable — storage path in the new
--   driver-profile-pictures bucket).
-- * guard_driver_profile_approval_permission() (0005, extended by
--   0018) is rewritten: changing kyc_exempt or profile_picture_path
--   now requires drivers.approve (a driver cannot exempt themself
--   or repoint their own picture through a direct API call), and
--   the 0018 KYC gate is skipped when the row is kyc_exempt — so a
--   suspended exempt driver can be re-approved, and the RPC below
--   is not the only path that can hold an approved exempt driver.
--   (The RPC inserts the row directly as 'approved', which does
--   not fire this UPDATE trigger at all; the guard change is the
--   backstop for later UPDATE transitions.)
-- * New private storage bucket 'driver-profile-pictures' (10 MB,
--   JPEG/PNG only). Admins may insert / update / delete; anyone
--   may read only their own folder (first folder = the driver's
--   Auth id) or as an admin.
-- * New SECURITY DEFINER function create_admin_driver(...): the
--   whole account creation in one call, same pattern as
--   decide_kyc() (0021) and set_kyc_admin_message() (0024). It
--   checks has_permission('drivers.approve') inside, validates
--   the inputs (including password length 6+, mirroring the
--   Register form), refuses an email that already has an account,
--   then atomically: creates the auth.users row with the password
--   hashed by pgcrypto crypt() with a bcrypt salt (the plain
--   password is never stored, logged or put in an audit row),
--   marks the email confirmed so the driver can sign in at once,
--   creates the profiles row and the driver_profiles row with
--   status 'approved', approved_at/approved_by set,
--   kyc_exempt = true, city = location and postal_code set, and
--   writes one 'driver.create' audit row. Returns
--   {"user_id", "driver_id", "email"} so the caller can confirm
--   the account landed and link to the new driver record.
--
-- What it does NOT change:
-- * The self-signup + KYC flow is untouched: a driver who signs
--   up through Register still has kyc_exempt = false, still does
--   the 4-step KYC, still waits for KYC approval + the waitlist.
-- * The driver gate (RequireDriverAccess / driverAccess) needs no
--   change: it returns 'accepted' for status 'approved' without
--   re-checking KYC, so an approved exempt driver goes straight
--   to /driver Home and never sees the KYC hub, the under-review
--   page or the waitlist.
-- * No new permission name: creating a driver needs the existing
--   drivers.approve (checked client-side first, then server-side
--   inside the function).
-- * The old createDriverAccount() client flow (account must exist
--   first, driver still does KYC) is replaced by the RPC; the
--   client code is updated with this migration.

begin;

alter table public.driver_profiles
  add column if not exists kyc_exempt boolean not null default false;

alter table public.driver_profiles
  add column if not exists profile_picture_path text;

-- 1. Guard: kyc_exempt / profile_picture_path changes need
-- drivers.approve, and the 0018 KYC gate is skipped for exempt
-- drivers. (Same function 0005 created and 0018 extended; the
-- existing driver_profiles_guard_approval_permission trigger
-- already calls it on every driver_profiles update.)
create or replace function public.guard_driver_profile_approval_permission()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status
    or new.approved_at is distinct from old.approved_at
    or new.approved_by is distinct from old.approved_by
    or new.rejection_reason is distinct from old.rejection_reason
    or new.suspended_at is distinct from old.suspended_at
    or new.suspension_reason is distinct from old.suspension_reason
    or new.kyc_exempt is distinct from old.kyc_exempt
    or new.profile_picture_path is distinct from old.profile_picture_path
  then
    if not public.has_permission('drivers.approve') then
      raise exception 'Approving, rejecting, suspending, reactivating or deactivating a driver requires the drivers.approve permission';
    end if;
    -- KYC approval gate (migration 0018): a transition TO 'approved'
    -- requires the driver's KYC status to be 'approved' — unless
    -- the driver is exempt (created by an admin, migration 0025),
    -- in which case there is no KYC to check. Only when the
    -- driver_kyc table exists (migration 0017 applied) — before
    -- that, there is nothing to check and the approval goes through.
    if new.status = 'approved'
      and old.status is distinct from 'approved'
      and not coalesce(new.kyc_exempt, false)
    then
      if to_regclass('public.driver_kyc') is not null then
        if not exists (
          select 1
          from public.driver_kyc
          where driver_id = new.id
            and status = 'approved'
        ) then
          raise exception 'KYC not approved yet — review it first.';
        end if;
      end if;
    end if;
  end if;
  return new;
end;
$$;

-- 2. Private bucket for admin-uploaded driver profile pictures.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'driver-profile-pictures',
    'driver-profile-pictures',
    false,
    10485760,
    array['image/jpeg', 'image/png']
  )
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Drop-then-create so re-running this migration is safe (there is
-- no CREATE POLICY IF NOT EXISTS).
drop policy if exists "driver_profile_pictures_select_own_or_admin"
  on storage.objects;
create policy "driver_profile_pictures_select_own_or_admin"
  on storage.objects for select
  using (
    bucket_id = 'driver-profile-pictures'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

drop policy if exists "driver_profile_pictures_insert_admin"
  on storage.objects;
create policy "driver_profile_pictures_insert_admin"
  on storage.objects for insert
  with check (
    bucket_id = 'driver-profile-pictures'
    and public.is_admin()
  );

drop policy if exists "driver_profile_pictures_update_admin"
  on storage.objects;
create policy "driver_profile_pictures_update_admin"
  on storage.objects for update
  using (
    bucket_id = 'driver-profile-pictures'
    and public.is_admin()
  )
  with check (
    bucket_id = 'driver-profile-pictures'
    and public.is_admin()
  );

drop policy if exists "driver_profile_pictures_delete_admin"
  on storage.objects;
create policy "driver_profile_pictures_delete_admin"
  on storage.objects for delete
  using (
    bucket_id = 'driver-profile-pictures'
    and public.is_admin()
  );

-- 3. Server-side admin driver creation.
create or replace function public.create_admin_driver(
  p_user_id uuid,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text,
  p_postal_code text,
  p_location text,
  p_profile_picture_path text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_first_name text := btrim(coalesce(p_first_name, ''));
  v_last_name text := btrim(coalesce(p_last_name, ''));
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_postal_code text := btrim(coalesce(p_postal_code, ''));
  v_location text := btrim(coalesce(p_location, ''));
  v_picture_path text := nullif(btrim(coalesce(p_profile_picture_path, '')), '');
  v_driver_id uuid;
begin
  if not public.has_permission('drivers.approve') then
    raise exception 'Creating a driver account requires the drivers.approve permission. Ask a Super Admin to grant it to your role.';
  end if;

  -- Input validation mirrors the admin form (and the Register
  -- form's 6+ character password rule). The plain password is
  -- only ever passed to crypt() below — it is never stored,
  -- logged or written to an audit row.
  if v_first_name = '' or v_last_name = '' then
    raise exception 'Enter the driver’s first and last name.';
  end if;
  if v_email = '' or v_email not like '%@%' then
    raise exception 'Enter a valid email address.';
  end if;
  if v_phone is null then
    raise exception 'Enter the driver’s mobile phone number.';
  end if;
  if v_postal_code = '' then
    raise exception 'Enter the driver’s zip code.';
  end if;
  if v_location = '' then
    raise exception 'Enter the driver’s location.';
  end if;
  if p_password is null or char_length(p_password) < 6 then
    raise exception 'Choose a password of 6 or more characters.';
  end if;

  -- No duplicate accounts: an Auth user or a profiles row with
  -- this email already means the driver exists — open their
  -- record instead of creating a second one.
  if exists (select 1 from auth.users where lower(email) = v_email) then
    raise exception 'An account already exists for that email. Open the existing driver record instead.';
  end if;
  if exists (select 1 from public.profiles where lower(email) = v_email) then
    raise exception 'An account already exists for that email. Open the existing driver record instead.';
  end if;
  if exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'That account could not be created. Try again.';
  end if;

  -- The Auth user, with the password hashed server-side (pgcrypto
  -- crypt with a bcrypt salt — the same hash GoTrue verifies on
  -- sign-in) and the email marked confirmed, so the driver can
  -- sign in at once with no confirmation link. Metadata mirrors
  -- the Register form's keys (first_name, last_name, phone, city,
  -- zone) so the portal reads the new driver exactly like a
  -- self-signed-up one.
  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, phone, raw_app_meta_data, raw_user_meta_data,
    is_super_admin, created_at, updated_at
  ) values (
    p_user_id,
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    v_email,
    -- NOTE (0026): crypt/gen_salt MUST be schema-qualified — pgcrypto
    -- lives in the extensions schema, invisible under search_path public.
    -- The unqualified call failed live with "function gen_salt(unknown)
    -- does not exist" (42883) on every admin-created driver until 0026.
    extensions.crypt(p_password, extensions.gen_salt('bf')),
    now(),
    v_phone,
    '{"provider": "email", "providers": ["email"]}'::jsonb,
    jsonb_build_object(
      'first_name', v_first_name,
      'last_name', v_last_name,
      'phone', v_phone,
      'city', v_location,
      'zone', v_location
    ),
    false,
    now(),
    now()
  );

  insert into public.profiles (id, email, first_name, last_name, phone, role)
  values (p_user_id, v_email, v_first_name, v_last_name, v_phone, 'driver');

  -- Approved from the start and exempt from KYC: the driver goes
  -- straight to the portal. The INSERT does not fire the UPDATE
  -- guard trigger, and the 0018 gate is skipped for exempt rows
  -- anyway (see the guard rewrite above).
  insert into public.driver_profiles (
    user_id, status, approved_at, approved_by,
    city, postal_code, kyc_exempt, profile_picture_path
  ) values (
    p_user_id, 'approved', now(), auth.uid(),
    v_location, v_postal_code, true, v_picture_path
  )
  returning id into v_driver_id;

  perform public.audit_action(
    'driver.create',
    'driver_profiles',
    v_driver_id,
    null,
    jsonb_build_object(
      'user_id', p_user_id,
      'email', v_email,
      'status', 'approved',
      'kyc_exempt', true
    ),
    null
  );

  return jsonb_build_object(
    'user_id', p_user_id,
    'driver_id', v_driver_id,
    'email', v_email
  );
end;
$$;

revoke execute on function public.create_admin_driver(uuid, text, text, text, text, text, text, text, text) from anon;
grant execute on function public.create_admin_driver(uuid, text, text, text, text, text, text, text, text) to authenticated;

commit;
