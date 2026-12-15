-- Stage 5 follow-up migration 0005 — admin permission trigger guards
--
-- *** PROPOSED / NOT YET APPLIED — DO NOT RUN YET. ***
--
-- Why this file exists: RLS enforces the drivers.approve permission
-- NOWHERE. Any admin (any active admin_roles row) can update
-- driver_profiles approval fields and driver_documents review fields
-- at the database layer, because guard_driver_profile_approval() and
-- guard_document_review() (0004_functions.sql) only check is_admin().
-- Stage 5 enforces drivers.approve in the client data layer instead
-- (src/lib/adminData.ts reviewDriver() / reviewDocument() check
-- has_permission('drivers.approve') via rpc before touching a row),
-- but a client-side check can be bypassed by anyone calling the API
-- directly. This migration closes that gap server-side.
--
-- When to apply: after Ann approves it, in the Supabase dashboard SQL
-- editor, in the same way as migrations 0001–0004 (see
-- docs/BACKEND.md, "Applying the migrations"). It only ADDS two
-- trigger guards; it does not change any table, policy or existing
-- trigger, and it does not touch the roles.manage enforcement (that
-- permission is already enforced by RLS on admin_roles /
-- admin_permissions writes, so no trigger is needed there).
--
-- After applying, verify with a non-Super-Admin admin account that
-- has no drivers.approve permission: approving a driver from the
-- Admin Control Center must fail with the "requires the
-- drivers.approve permission" error, and the client check in
-- src/lib/adminData.ts will keep refusing first with its plain-language
-- message.

begin;

-- Drivers: approval-field changes (status / approved_at / approved_by /
-- rejection / suspension fields) now require has_permission('drivers.approve'),
-- not just is_admin(). Non-admins are still blocked by the existing
-- guard_driver_profile_approval() trigger; this guard only tightens
-- what admins may do.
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
  then
    if not public.has_permission('drivers.approve') then
      raise exception 'Approving, rejecting, suspending, reactivating or deactivating a driver requires the drivers.approve permission';
    end if;
  end if;
  return new;
end;
$$;

create trigger driver_profiles_guard_approval_permission
  before update on public.driver_profiles
  for each row execute function public.guard_driver_profile_approval_permission();

-- Documents: review-outcome changes (status / reviewed_by / reviewed_at /
-- review_note) now require has_permission('drivers.approve') as well.
create or replace function public.guard_document_review_permission()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status
    or new.reviewed_by is distinct from old.reviewed_by
    or new.reviewed_at is distinct from old.reviewed_at
    or new.review_note is distinct from old.review_note
  then
    if not public.has_permission('drivers.approve') then
      raise exception 'Reviewing a driver document requires the drivers.approve permission';
    end if;
  end if;
  return new;
end;
$$;

create trigger driver_documents_guard_review_permission
  before update on public.driver_documents
  for each row execute function public.guard_document_review_permission();

commit;
