-- Stage 2 migration 0002 — Row Level Security
-- Apply after 0001_init.sql, in the Supabase dashboard SQL editor.
--
-- Model (brief section 6):
-- * Drivers see/update only their own permitted data. They cannot change
--   their approval status, earnings or payouts, or assign themselves
--   deliveries. Column-level protection for approval status / role /
--   notification content is enforced by the triggers in
--   0004_functions.sql, because RLS policies alone cannot compare a
--   row's old and new values.
-- * Admin access is role-based: admin_roles / admin_permissions.
--   Sensitive writes additionally require a named permission
--   (see docs/BACKEND.md for the permission names and how to grant
--   the first admin). Reads for admins use is_admin().
-- * Financial and tracking history is append-only: no UPDATE or DELETE
--   policy exists for driver_earnings, earnings_adjustments,
--   payout_transactions, delivery_events or audit_logs for any client role.
-- * The helper functions are SECURITY DEFINER and run as the table
--   owner, so they bypass RLS and cannot recurse into these policies.

begin;

-- ------------------------------------------------------- helper functions ---

create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.admin_roles
    where user_id = auth.uid() and is_active = true
  );
$$;

create or replace function public.has_permission(perm text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.admin_roles r
    join public.admin_permissions p on p.role_name = r.role_name
    where r.user_id = auth.uid()
      and r.is_active = true
      and p.permission = perm
  );
$$;

-- The driver_profiles.id belonging to the signed-in user, or null.
create or replace function public.own_driver_id()
returns uuid
language sql
security definer
set search_path = public
stable
as $$
  select id from public.driver_profiles where user_id = auth.uid() limit 1;
$$;

-- True when the given driver_profiles.id belongs to the signed-in user.
create or replace function public.is_driver_owner(p_driver_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.driver_profiles
    where id = p_driver_id and user_id = auth.uid()
  );
$$;

-- True when the signed-in user is assigned to the given delivery.
create or replace function public.is_assigned_driver(p_delivery_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.delivery_assignments a
    join public.driver_profiles d on d.id = a.driver_id
    where a.delivery_id = p_delivery_id
      and d.user_id = auth.uid()
      and a.status in ('offered', 'accepted', 'completed')
  );
$$;

-- ------------------------------------------------------------ enable RLS ----

alter table public.profiles enable row level security;
alter table public.driver_profiles enable row level security;
alter table public.driver_documents enable row level security;
alter table public.driver_vehicles enable row level security;
alter table public.driver_availability enable row level security;
alter table public.deliveries enable row level security;
alter table public.delivery_items enable row level security;
alter table public.delivery_assignments enable row level security;
alter table public.delivery_events enable row level security;
alter table public.proof_of_delivery enable row level security;
alter table public.driver_earnings enable row level security;
alter table public.earnings_adjustments enable row level security;
alter table public.payouts enable row level security;
alter table public.payout_transactions enable row level security;
alter table public.driver_offers enable row level security;
alter table public.offer_eligibility enable row level security;
alter table public.offer_responses enable row level security;
alter table public.notifications enable row level security;
alter table public.support_tickets enable row level security;
alter table public.support_messages enable row level security;
alter table public.admin_roles enable row level security;
alter table public.admin_permissions enable row level security;
alter table public.audit_logs enable row level security;

-- ---------------------------------------------------------------- profiles --

create policy "profiles_select_own_or_admin"
  on public.profiles for select
  using (id = auth.uid() or public.is_admin());

-- A new user creates exactly their own profile row (Stage 3 signup).
create policy "profiles_insert_own"
  on public.profiles for insert
  with check (id = auth.uid());

-- Drivers may edit their own contact details. Changing `role` is blocked
-- for non-admins by the trigger in 0004_functions.sql.
create policy "profiles_update_own_or_admin"
  on public.profiles for update
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- --------------------------------------------------------- driver_profiles --

create policy "driver_profiles_select_own_or_admin"
  on public.driver_profiles for select
  using (user_id = auth.uid() or public.is_admin());

create policy "driver_profiles_insert_own"
  on public.driver_profiles for insert
  with check (user_id = auth.uid());

-- Drivers may update their own application details, but approval fields
-- (status, approved_at/by, rejection/suspension fields) are blocked for
-- non-admins by the trigger in 0004_functions.sql.
create policy "driver_profiles_update_own_or_admin"
  on public.driver_profiles for update
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

-- -------------------------------------------------------- driver_documents --

create policy "driver_documents_select_own_or_admin"
  on public.driver_documents for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

create policy "driver_documents_insert_own"
  on public.driver_documents for insert
  with check (public.is_driver_owner(driver_id));

-- Drivers may re-upload (change bucket/path/file) but not their review
-- outcome: status/reviewed_* fields are blocked for non-admins by the
-- trigger in 0004_functions.sql.
create policy "driver_documents_update_own_or_admin"
  on public.driver_documents for update
  using (public.is_driver_owner(driver_id) or public.is_admin())
  with check (public.is_driver_owner(driver_id) or public.is_admin());

-- --------------------------------------------------------- driver_vehicles --

create policy "driver_vehicles_own_all"
  on public.driver_vehicles for all
  using (public.is_driver_owner(driver_id))
  with check (public.is_driver_owner(driver_id));

create policy "driver_vehicles_select_admin"
  on public.driver_vehicles for select
  using (public.is_admin());

-- ------------------------------------------------------ driver_availability --

create policy "driver_availability_own_all"
  on public.driver_availability for all
  using (public.is_driver_owner(driver_id))
  with check (public.is_driver_owner(driver_id));

create policy "driver_availability_select_admin"
  on public.driver_availability for select
  using (public.is_admin());

-- -------------------------------------------------------------- deliveries --

create policy "deliveries_select_admin_or_assigned"
  on public.deliveries for select
  using (
    public.is_admin()
    or public.is_assigned_driver(id)
  );

create policy "deliveries_insert_admin"
  on public.deliveries for insert
  with check (public.has_permission('deliveries.manage'));

create policy "deliveries_update_admin"
  on public.deliveries for update
  using (public.has_permission('deliveries.manage'))
  with check (public.has_permission('deliveries.manage'));

-- No DELETE policy for drivers; admins soft-delete (deleted_at) instead.
create policy "deliveries_delete_admin"
  on public.deliveries for delete
  using (public.has_permission('deliveries.manage'));

-- ----------------------------------------------------------- delivery_items --

create policy "delivery_items_select_admin_or_assigned"
  on public.delivery_items for select
  using (
    public.is_admin()
    or public.is_assigned_driver(delivery_id)
  );

create policy "delivery_items_write_admin"
  on public.delivery_items for all
  using (public.has_permission('deliveries.manage'))
  with check (public.has_permission('deliveries.manage'));

-- ----------------------------------------------------- delivery_assignments --

create policy "delivery_assignments_select_own_or_admin"
  on public.delivery_assignments for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

-- Only admins create assignments. There is deliberately no driver INSERT
-- policy, so a driver can never assign a delivery to themselves.
create policy "delivery_assignments_insert_admin"
  on public.delivery_assignments for insert
  with check (public.has_permission('dispatch.assign'));

-- A driver may only answer their own offer: accept or decline it.
create policy "delivery_assignments_update_driver_response"
  on public.delivery_assignments for update
  using (public.is_driver_owner(driver_id))
  with check (
    public.is_driver_owner(driver_id)
    and status in ('accepted', 'declined')
  );

create policy "delivery_assignments_update_admin"
  on public.delivery_assignments for update
  using (public.has_permission('dispatch.assign'))
  with check (public.has_permission('dispatch.assign'));

-- --------------------------------------------------------- delivery_events --

create policy "delivery_events_select_admin_or_assigned"
  on public.delivery_events for select
  using (
    public.is_admin()
    or public.is_assigned_driver(delivery_id)
    or public.is_driver_owner(driver_id)
  );

-- Drivers log progress on their own assignments; admins log corrections.
create policy "delivery_events_insert_own_or_admin"
  on public.delivery_events for insert
  with check (
    public.is_admin()
    or (
      public.is_driver_owner(driver_id)
      and public.is_assigned_driver(delivery_id)
    )
  );

-- Append-only: no UPDATE or DELETE policy for anyone.

-- -------------------------------------------------------- proof_of_delivery --

create policy "proof_of_delivery_select_own_or_admin"
  on public.proof_of_delivery for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

create policy "proof_of_delivery_insert_own"
  on public.proof_of_delivery for insert
  with check (
    public.is_driver_owner(driver_id)
    and public.is_assigned_driver(delivery_id)
  );

-- Append-only: no UPDATE or DELETE policy for anyone.

-- ----------------------------------------------------------- driver_earnings --

create policy "driver_earnings_select_own_or_admin"
  on public.driver_earnings for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

-- Earnings rows are created server-side (Edge Functions, Stage 9).
-- No driver INSERT/UPDATE/DELETE policy exists: drivers cannot change
-- their own earnings. Admins may insert with the earnings permission.
create policy "driver_earnings_insert_admin"
  on public.driver_earnings for insert
  with check (public.has_permission('earnings.manage'));

-- Append-only otherwise: no UPDATE or DELETE policy for anyone.

-- ------------------------------------------------------ earnings_adjustments --

create policy "earnings_adjustments_select_own_or_admin"
  on public.earnings_adjustments for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

create policy "earnings_adjustments_insert_admin"
  on public.earnings_adjustments for insert
  with check (public.has_permission('earnings.adjust'));

-- Append-only: no UPDATE or DELETE policy for anyone.

-- ------------------------------------------------------------------- payouts --

create policy "payouts_select_own_or_admin"
  on public.payouts for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

create policy "payouts_insert_admin"
  on public.payouts for insert
  with check (public.has_permission('payouts.process'));

create policy "payouts_update_admin"
  on public.payouts for update
  using (public.has_permission('payouts.process'))
  with check (public.has_permission('payouts.process'));

-- No DELETE policy: payout history is preserved.

-- ------------------------------------------------------- payout_transactions --

create policy "payout_transactions_select_own_or_admin"
  on public.payout_transactions for select
  using (
    public.is_admin()
    or exists (
      select 1 from public.payouts p
      where p.id = payout_id and public.is_driver_owner(p.driver_id)
    )
  );

create policy "payout_transactions_insert_admin"
  on public.payout_transactions for insert
  with check (public.has_permission('payouts.process'));

-- Append-only: no UPDATE or DELETE policy for anyone.

-- ------------------------------------------------------------ driver_offers --

create policy "driver_offers_select_admin_or_eligible"
  on public.driver_offers for select
  using (
    public.is_admin()
    or (
      status = 'active'
      and exists (
        select 1 from public.offer_eligibility e
        where e.offer_id = id
          and e.eligible = true
          and public.is_driver_owner(e.driver_id)
      )
    )
  );

create policy "driver_offers_write_admin"
  on public.driver_offers for all
  using (public.has_permission('offers.manage'))
  with check (public.has_permission('offers.manage'));

-- --------------------------------------------------------- offer_eligibility --

create policy "offer_eligibility_select_own_or_admin"
  on public.offer_eligibility for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

create policy "offer_eligibility_write_admin"
  on public.offer_eligibility for all
  using (public.has_permission('offers.manage'))
  with check (public.has_permission('offers.manage'));

-- ----------------------------------------------------------- offer_responses --

create policy "offer_responses_select_own_or_admin"
  on public.offer_responses for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

create policy "offer_responses_insert_own"
  on public.offer_responses for insert
  with check (public.is_driver_owner(driver_id));

create policy "offer_responses_update_own"
  on public.offer_responses for update
  using (public.is_driver_owner(driver_id))
  with check (
    public.is_driver_owner(driver_id)
    and status in ('accepted', 'declined')
  );

-- -------------------------------------------------------------- notifications --

create policy "notifications_select_own_or_admin"
  on public.notifications for select
  using (user_id = auth.uid() or public.is_admin());

-- Notifications are created server-side / by admins, never by drivers.
create policy "notifications_insert_admin"
  on public.notifications for insert
  with check (public.is_admin());

-- Drivers may mark their own notifications read. Changing title/body is
-- blocked for non-admins by the trigger in 0004_functions.sql.
create policy "notifications_update_own_or_admin"
  on public.notifications for update
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

-- ------------------------------------------------------------ support_tickets --

create policy "support_tickets_select_own_or_admin"
  on public.support_tickets for select
  using (public.is_driver_owner(driver_id) or public.is_admin());

create policy "support_tickets_insert_own"
  on public.support_tickets for insert
  with check (public.is_driver_owner(driver_id));

create policy "support_tickets_update_admin"
  on public.support_tickets for update
  using (public.is_admin())
  with check (public.is_admin());

-- ----------------------------------------------------------- support_messages --

create policy "support_messages_select_participant_or_admin"
  on public.support_messages for select
  using (
    public.is_admin()
    or sender_id = auth.uid()
    or exists (
      select 1 from public.support_tickets t
      where t.id = ticket_id and public.is_driver_owner(t.driver_id)
    )
  );

create policy "support_messages_insert_participant_or_admin"
  on public.support_messages for insert
  with check (
    public.is_admin()
    or (
      sender_id = auth.uid()
      and exists (
        select 1 from public.support_tickets t
        where t.id = ticket_id and public.is_driver_owner(t.driver_id)
      )
    )
  );

-- ---------------------------------------------------------------- admin_roles --

create policy "admin_roles_select_own_or_admin"
  on public.admin_roles for select
  using (user_id = auth.uid() or public.is_admin());

create policy "admin_roles_write_admin"
  on public.admin_roles for all
  using (public.has_permission('roles.manage'))
  with check (public.has_permission('roles.manage'));

-- ---------------------------------------------------------- admin_permissions --

create policy "admin_permissions_select_admin"
  on public.admin_permissions for select
  using (public.is_admin());

create policy "admin_permissions_write_admin"
  on public.admin_permissions for all
  using (public.has_permission('roles.manage'))
  with check (public.has_permission('roles.manage'));

-- ----------------------------------------------------------------- audit_logs --

create policy "audit_logs_select_admin"
  on public.audit_logs for select
  using (public.is_admin());

-- Any signed-in user may record their own action; actor_id must be them.
-- In practice audit rows are written server-side (triggers / Edge
-- Functions in later stages), not by the browser.
create policy "audit_logs_insert_own_action"
  on public.audit_logs for insert
  with check (actor_id = auth.uid());

-- Append-only: no UPDATE or DELETE policy for anyone.

commit;
