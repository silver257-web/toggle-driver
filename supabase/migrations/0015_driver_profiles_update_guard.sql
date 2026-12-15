-- Migration 0015 — driver contact / licence edits require
-- drivers.approve (Stage 12 fix, F2 RLS side).
--
-- NOT APPLIED LIVE. Apply with migrations 0009–0014 and 0016 as one
-- batch, in the Supabase dashboard SQL editor (see docs/BACKEND.md,
-- "Applying the migrations").
--
-- Purpose: updateDriverContact() had no permission check, and RLS
-- allows ANY admin to UPDATE driver_profiles and profiles. Stage 12
-- proved live that a Driver Support admin (no drivers.approve) could
-- change a driver's licence number and phone. The 0005 guards only
-- cover approval / review fields (status, approved_at/by,
-- rejection/suspension, document review), not contact / licence
-- fields. This migration extends the 0005 pattern to those columns.
--
-- What it changes:
-- * New trigger "driver_profiles_guard_contact_permission" (BEFORE
--   UPDATE on public.driver_profiles): changing a contact / licence
--   column — date_of_birth, address_line1, address_line2, city,
--   state, postal_code, licence_number, licence_expiry — requires
--   has_permission('drivers.approve'), UNLESS the caller is the
--   driver the row belongs to (old.user_id = auth.uid(): a driver
--   editing their own application during onboarding stays allowed).
-- * New trigger "profiles_guard_contact_permission" (BEFORE UPDATE
--   on public.profiles): changing first_name, last_name or phone
--   requires has_permission('drivers.approve'), UNLESS the caller
--   is editing their own profile row (old.id = auth.uid()).
--
-- What it does NOT change:
-- * Approval / review fields are NOT re-guarded here — the 0004
--   and 0005 triggers already own them. This guard covers the
--   contact / licence columns only.
-- * background_check_status is NOT covered: it is neither a contact
--   field nor one of the 0005 approval fields. (Flagged for a later
--   decision; see docs/BACKEND.md, Stage 12 fixes.)
-- * The data layer also checks first: updateDriverContact()
--   (src/lib/adminData.ts) now calls requirePermission(
--   'drivers.approve') before touching either table.
-- * The role matrix has no finer-grained driver-edit permission —
--   'drivers.approve' is the permission for driver record edits
--   (Super Admin, Operations Manager and Compliance Manager hold
--   it; Driver Support does not). See ROLE_PERMISSION_MATRIX in
--   src/lib/adminData.ts.

begin;

-- driver_profiles: contact / licence columns.
create or replace function public.guard_driver_profile_contact_permission()
returns trigger
language plpgsql
as $$
begin
  if new.date_of_birth is distinct from old.date_of_birth
    or new.address_line1 is distinct from old.address_line1
    or new.address_line2 is distinct from old.address_line2
    or new.city is distinct from old.city
    or new.state is distinct from old.state
    or new.postal_code is distinct from old.postal_code
    or new.licence_number is distinct from old.licence_number
    or new.licence_expiry is distinct from old.licence_expiry
  then
    -- The driver themself may edit their own application details;
    -- anyone else needs the driver-record permission.
    if old.user_id is distinct from auth.uid()
      and not public.has_permission('drivers.approve')
    then
      raise exception 'Changing a driver''s contact or licence details requires the drivers.approve permission';
    end if;
  end if;
  return new;
end;
$$;

create trigger driver_profiles_guard_contact_permission
  before update on public.driver_profiles
  for each row execute function public.guard_driver_profile_contact_permission();

-- profiles: contact columns (first_name, last_name, phone).
create or replace function public.guard_profile_contact_permission()
returns trigger
language plpgsql
as $$
begin
  if new.first_name is distinct from old.first_name
    or new.last_name is distinct from old.last_name
    or new.phone is distinct from old.phone
  then
    -- Anyone may edit their own profile row; editing someone
    -- else's contact details needs the driver-record permission.
    if old.id is distinct from auth.uid()
      and not public.has_permission('drivers.approve')
    then
      raise exception 'Changing a driver''s contact details requires the drivers.approve permission';
    end if;
  end if;
  return new;
end;
$$;

create trigger profiles_guard_contact_permission
  before update on public.profiles
  for each row execute function public.guard_profile_contact_permission();

commit;
