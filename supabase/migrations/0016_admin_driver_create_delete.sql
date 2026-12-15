-- Migration 0016 — admin create / delete of driver records
-- (Stage 12 fix, F3).
--
-- NOT APPLIED LIVE. Apply with migrations 0009–0015 as one batch,
-- in the Supabase dashboard SQL editor (see docs/BACKEND.md,
-- "Applying the migrations").
--
-- Purpose: there was no supported admin path to create or delete a
-- driver account. Stage 12 proved live that an admin INSERT into
-- driver_profiles is refused by RLS (no admin INSERT policy), and
-- the brief (§2B) requires create/delete in the Control Center.
--
-- What it changes:
-- * driver_profiles gains a deleted_at timestamptz column (soft
--   delete, same convention as deliveries / notifications /
--   support_tickets in 0001). Soft-deleted drivers are excluded
--   from the admin driver list by default (see listDrivers in
--   src/lib/adminData.ts).
-- * New policy "driver_profiles_insert_admin": an admin with
--   has_permission('drivers.approve') may INSERT a driver_profiles
--   row. This is what createDriverAccount() uses for a driver whose
--   Auth user already exists (the driver signed up, or an operator
--   created the Auth user in the Supabase dashboard). It does NOT
--   create an Auth user or a profiles row: profiles.id references
--   auth.users(id), so a profiles row can only exist for a real
--   Auth user, and the Auth Admin API cannot be called from client
--   code (see the F3 note in docs/BACKEND.md for the two-step flow).
-- * New policy "driver_profiles_delete_admin_no_history": an admin
--   with has_permission('drivers.approve') may hard-DELETE a
--   driver_profiles row ONLY when the driver has no linked
--   operational history — no assignments, no earnings, no payouts,
--   no support tickets and no offer responses. The same no-history
--   rule is checked in client code first (deleteDriverAccount in
--   src/lib/adminData.ts); the policy is the server-side backstop.
--
-- What it does NOT change:
-- * No profiles INSERT / DELETE policy is added: admins cannot
--   invent a profiles row (it needs an Auth user) and cannot delete
--   one from the client. Removing the Auth user itself is a
--   dashboard operation (Supabase dashboard → Authentication →
--   Users → delete), which cascade-deletes the profiles row and,
--   through it, the driver_profiles row.
-- * Drivers with linked history can only be soft-deleted
--   (deleted_at + status 'deactivated' via deleteDriverAccount):
--   hard-deleting them would cascade-delete earnings, payouts,
--   assignments and tickets the brief requires retained.
-- * The owner INSERT policy ("driver_profiles_insert_own") and the
--   approval guards (0004/0005) are untouched. Drivers cannot set
--   deleted_at on their own row: no driver policy covers it and no
--   driver client path offers it.
-- * No other table gains a policy here.

begin;

alter table public.driver_profiles
  add column if not exists deleted_at timestamptz;

-- Admins with the driver-record permission may create a
-- driver_profiles row (for a driver whose Auth user already exists).
create policy "driver_profiles_insert_admin"
  on public.driver_profiles for insert
  with check (public.has_permission('drivers.approve'));

-- Hard delete is only possible when the driver has no linked
-- operational history. With history, use the soft delete
-- (deleted_at + deactivated) instead — see deleteDriverAccount().
create policy "driver_profiles_delete_admin_no_history"
  on public.driver_profiles for delete
  using (
    public.has_permission('drivers.approve')
    and not exists (
      select 1 from public.delivery_assignments a
      where a.driver_id = public.driver_profiles.id
    )
    and not exists (
      select 1 from public.driver_earnings e
      where e.driver_id = public.driver_profiles.id
    )
    and not exists (
      select 1 from public.payouts p
      where p.driver_id = public.driver_profiles.id
    )
    and not exists (
      select 1 from public.support_tickets t
      where t.driver_id = public.driver_profiles.id
    )
    and not exists (
      select 1 from public.offer_responses r
      where r.driver_id = public.driver_profiles.id
    )
  );

commit;
