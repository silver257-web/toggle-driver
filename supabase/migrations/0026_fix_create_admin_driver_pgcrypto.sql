-- Migration 0026: fix create_admin_driver() password hashing (2026-12-09)
--
-- BUG (found 2026-12-09, live): every admin-created driver failed with the
-- generic form message "Could not create that driver account. Try again."
-- The RPC raised, at the auth.users INSERT:
--   function gen_salt(unknown) does not exist  (pgcode 42883)
-- because the function locks search_path to 'public', while pgcrypto lives
-- in the 'extensions' schema on this project — so crypt() / gen_salt() are
-- invisible inside the function. The 0025 pre-check only verified the
-- extension exists, never that the functions resolve under the RPC's
-- search_path, and the RPC itself was never executed before deploy.
-- (The picture upload worked — Ann's picture landed in the bucket; only
-- the RPC call failed, with and without a picture.)
--
-- FIX: schema-qualify the two calls: extensions.crypt() /
-- extensions.gen_salt(). No other function calls pgcrypto (only 0025's
-- create_admin_driver). No client change: form, validation and the RPC
-- signature are unchanged, so no redeploy is needed — this is DB-only.
--
-- APPLIED LIVE: 2026-12-09 (verified by a rolled-back end-to-end RPC call
-- as Ann's Super Admin session: returned user_id + driver_id, then
-- rolled back, leaving no test rows).

begin;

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
  -- NOTE (0026): crypt/gen_salt MUST be schema-qualified — pgcrypto
  -- lives in the extensions schema, invisible under search_path public.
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

commit;
