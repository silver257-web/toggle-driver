-- Migration 0027: fix create_admin_driver() Auth token columns (2026-12-09)
--
-- BUG (found 2026-12-09, live): every admin-created driver failed to sign
-- in AND failed password reset, with GoTrue returning HTTP 500
--   "Database error querying schema"
-- (the app shows that sign-in failure as "Incorrect email or password").
-- The RPC's auth.users INSERT omitted confirmation_token, recovery_token,
-- email_change_token_new and email_change. Those four columns have NO
-- database default, so the rows stored NULL — but GoTrue reads them into
-- non-nullable strings, and a NULL breaks its user lookup for sign-in
-- AND recovery. (The other token columns default to '' in the schema, so
-- they were fine.) Only the two RPC-created users had NULLs; every
-- GoTrue-created user and the Dec-2 SQL test accounts store '' or a real
-- token there. Proven live: a GoTrue-created test user signed in fine,
-- a Dec-2 SQL test account signed in fine after a password reset, while
-- the RPC test user and Ann's real driver (florachidera13) both 500'd —
-- with the password hash itself verifying correctly. Phone, identities
-- row, metadata and is_super_admin were all ruled out one by one.
--
-- FIX: the RPC now writes '' for those four columns (GoTrue's own
-- "no token" value), and the backfill below repairs the two existing
-- rows. Also adds a phone-duplicate check: the database refuses a second
-- account with the same phone number (users_phone_key), and that used to
-- surface as the generic form error — now the admin gets a plain message.
--
-- APPLIED LIVE: 2026-12-09 (verified: NULL counts 2,2,2,2 -> 0,0,0,0;
-- sign-in via GoTrue now SUCCEEDS for florachidera13 and the signintest
-- test user; password recovery accepted (HTTP 200) and the reset email
-- arrived; redirect_to https://toggledriver.delivery/reset-password
-- accepted by GoTrue. Test users deleted afterwards.)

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

  -- A phone number is unique across Auth users: the database refuses a
  -- second account with the same number, and that used to surface as the
  -- generic form error. Check it here so the admin gets a plain message.
  if exists (select 1 from auth.users where phone = v_phone) then
    raise exception 'An account already exists for that phone number. Use a different number.';
  end if;

  -- The Auth user, with the password hashed server-side (pgcrypto
  -- crypt with a bcrypt salt — the same hash GoTrue verifies on
  -- sign-in) and the email marked confirmed, so the driver can
  -- sign in at once with no confirmation link. Metadata mirrors
  -- the Register form's keys (first_name, last_name, phone, city,
  -- zone) so the portal reads the new driver exactly like a
  -- self-signed-up one.
  -- NOTE (0027): the four token columns MUST be '' — they have no database
  -- default, and GoTrue reads them into non-nullable strings, so a NULL
  -- breaks its user lookup: sign-in and password reset both fail with
  -- HTTP 500 "Database error querying schema". '' is GoTrue's own
  -- "no token" value (it writes '' when it clears a token).
  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, phone, raw_app_meta_data, raw_user_meta_data,
    is_super_admin, created_at, updated_at,
    confirmation_token, recovery_token,
    email_change_token_new, email_change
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
    now(),
    '', '', '', ''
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

-- Backfill the rows the old RPC created with NULL tokens (verified live
-- 2026-12-09: exactly two rows — the admin-created driver
-- florachidera13 and the signintest test user — had NULLs in all four
-- columns; every other user already stores '' or a real token). '' is
-- GoTrue's own "no token" value, so this only repairs the lookup, it
-- never invents or clears a live token.
update auth.users
set confirmation_token = coalesce(confirmation_token, ''),
    recovery_token = coalesce(recovery_token, ''),
    email_change_token_new = coalesce(email_change_token_new, ''),
    email_change = coalesce(email_change, '')
where confirmation_token is null
   or recovery_token is null
   or email_change_token_new is null
   or email_change is null;

commit;
