-- KYC approval gate (migration 0018) — a driver cannot be approved
-- until their identity verification (KYC) is approved.
--
-- *** NOT APPLIED LIVE — needs the database password + Ann's direction ***
--
-- Apply together with migration 0017, BEFORE deploying the code that
-- depends on it (the reviewDriver() gate in src/lib/adminData.ts and
-- the KYC review pages). The client code degrades gracefully while
-- 0017 is unapplied — approvals keep working and the pages say
-- plainly that identity verification is not set up yet — but this
-- migration is what makes the gate hold against a direct API call,
-- so it must be applied before the code ships.
--
-- What it does: extends guard_driver_profile_approval_permission()
-- (migration 0005, applied live 2026-12-01) with one more check, in
-- the same trigger, after the drivers.approve permission check. When
-- a driver_profiles row transitions TO status 'approved', the
-- driver's KYC status in driver_kyc (migration 0017) must be
-- 'approved', or the update is refused with a plain-language error.
-- The check fires ONLY on transitions to 'approved':
-- - already-approved drivers are unaffected (an update that does not
--   move status to 'approved' never reaches the check);
-- - reject / suspend / reactivate-to-under_review / deactivate are
--   unaffected;
-- - reactivation back to 'approved' (a suspended driver with
--   approved_at set) DOES fire the check — the driver was approved
--   before, so their KYC was approved before, unless the KYC row
--   was removed since.
--
-- If migration 0017 has not been applied yet, driver_kyc does not
-- exist. The check guards with to_regclass() and lets the approval
-- through in that case, so applying 0018 on its own never blocks an
-- approval — the same graceful degradation as the client code. (The
-- plpgsql body is only checked against the schema at first
-- execution, not at creation, so creating the function before 0017
-- exists is safe.)
--
-- Verified against migration 0017: driver_kyc.driver_id is the
-- primary key referencing driver_profiles(id), and driver_kyc.status
-- is the kyc_status enum ('not_submitted', 'pending', 'approved',
-- 'rejected', 'needs_info') — so `where driver_id = new.id and
-- status = 'approved'` below reads exactly the right row.
--
-- After applying, verify with a Super Admin: approving a driver
-- whose KYC is pending must fail with "KYC not approved yet —
-- review it first.", and approving a driver whose KYC is approved
-- must succeed. The client check in reviewDriver() refuses first
-- with the same message for an honest admin using the Control
-- Center; this trigger is the backstop for direct API calls.

begin;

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
    -- KYC approval gate (migration 0018): a transition TO 'approved'
    -- requires the driver's KYC status to be 'approved'. Only when
    -- the driver_kyc table exists (migration 0017 applied) — before
    -- that, there is nothing to check and the approval goes through.
    if new.status = 'approved' and old.status is distinct from 'approved' then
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

-- No new trigger is needed: the existing
-- driver_profiles_guard_approval_permission trigger (migration 0005)
-- already calls this function on every driver_profiles update.

commit;
