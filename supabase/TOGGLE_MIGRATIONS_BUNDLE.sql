-- Toggle Driver migration bundle 0001-0029 (apply in order, new Supabase project only)

-- ===== supabase/migrations/0001_init.sql =====
-- Stage 2 migration 0001 — core schema
-- Toggle Driver platform: driver and delivery operations only.
-- No customer or merchant tables. No native-app tables.
--
-- Apply in the Supabase dashboard SQL editor (see docs/BACKEND.md).
-- This file creates tables, enums, constraints and indexes only.
-- Row Level Security lives in 0002_rls.sql, storage in 0003_storage.sql,
-- triggers/functions in 0004_functions.sql. Apply in numeric order.
--
-- Conventions:
-- * Money is numeric(12,2), never float.
-- * Every table has created_at; mutable tables also have updated_at
--   (maintained by the trigger in 0004_functions.sql).
-- * Financial and tracking history is append-only: driver_earnings,
--   earnings_adjustments, payout_transactions, delivery_events and
--   audit_logs have no UPDATE/DELETE path in the RLS policies.
--   Corrections are new rows (see delivery_events.is_correction and
--   earnings_adjustments), never silent overwrites.
-- * Soft delete (deleted_at) where records must be retained:
--   deliveries, notifications, support_tickets.

begin;

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------- enums ---

create type driver_status as enum (
  'pending', 'under_review', 'approved', 'rejected', 'suspended', 'deactivated'
);

create type document_type as enum (
  'drivers_licence', 'vehicle_registration', 'vehicle_insurance',
  'proof_of_address', 'background_check', 'other'
);

create type document_status as enum (
  'pending', 'under_review', 'approved', 'rejected', 'expired'
);

create type delivery_status as enum (
  'pending', 'awaiting_assignment', 'assigned', 'accepted',
  'en_route_to_pickup', 'arrived_at_pickup', 'picked_up', 'in_transit',
  'arrived_at_destination', 'delivered', 'failed', 'cancelled'
);

create type assignment_status as enum (
  'offered', 'accepted', 'declined', 'reassigned', 'completed', 'cancelled'
);

create type payout_status as enum (
  'pending', 'processing', 'paid', 'failed', 'cancelled'
);

create type offer_status as enum (
  'draft', 'active', 'paused', 'expired', 'cancelled'
);

create type offer_response_status as enum (
  'pending', 'accepted', 'declined', 'expired'
);

create type ticket_status as enum (
  'open', 'in_progress', 'waiting_on_driver', 'resolved', 'closed'
);

create type notification_channel as enum ('in_app', 'email', 'sms');

create type earning_type as enum (
  'delivery', 'tip', 'bonus', 'incentive', 'adjustment'
);

-- -------------------------------------------------------------- profiles ---

-- One row per Supabase Auth user. role is the coarse application role;
-- fine-grained admin permissions live in admin_roles/admin_permissions
-- and are enforced by RLS + server-side checks, never by this column alone.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  first_name text,
  last_name text,
  phone text,
  role text not null default 'driver'
    check (role in ('driver', 'admin', 'operations')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- -------------------------------------------------------- driver profiles ---

create table public.driver_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles (id) on delete cascade,
  status driver_status not null default 'pending',
  date_of_birth date,
  address_line1 text,
  address_line2 text,
  city text,
  state text check (state is null or char_length(state) = 2),
  postal_code text,
  licence_number text,
  licence_expiry date,
  background_check_status text,
  approved_at timestamptz,
  approved_by uuid references public.profiles (id) on delete set null,
  rejection_reason text,
  suspended_at timestamptz,
  suspension_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint driver_status_fields_check check (
    (status <> 'approved' or approved_at is not null) = true
  )
);
create index driver_profiles_user_id_idx on public.driver_profiles (user_id);
create index driver_profiles_status_idx on public.driver_profiles (status);

create table public.driver_documents (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  document_type document_type not null,
  storage_bucket text not null,
  storage_path text not null,
  file_name text,
  status document_status not null default 'pending',
  reviewed_by uuid references public.profiles (id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index driver_documents_driver_id_idx on public.driver_documents (driver_id);
create index driver_documents_status_idx on public.driver_documents (status);

create table public.driver_vehicles (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  vehicle_type text not null,
  make text,
  model text,
  year integer check (year is null or (year >= 1990 and year <= 2100)),
  colour text,
  licence_plate text,
  is_primary boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index driver_vehicles_driver_id_idx on public.driver_vehicles (driver_id);

-- One current availability row per driver.
create table public.driver_availability (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null unique references public.driver_profiles (id) on delete cascade,
  is_online boolean not null default false,
  available_from timestamptz,
  available_until timestamptz,
  service_area text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- -------------------------------------------------------------- deliveries ---

create table public.deliveries (
  id uuid primary key default gen_random_uuid(),
  reference_number text not null unique,
  status delivery_status not null default 'pending',
  priority text not null default 'standard'
    check (priority in ('standard', 'express', 'urgent')),
  pickup_contact_name text,
  pickup_contact_phone text,
  pickup_address text not null,
  pickup_instructions text,
  destination_contact_name text,
  destination_contact_phone text,
  destination_address text not null,
  delivery_instructions text,
  special_handling text,
  scheduled_pickup_at timestamptz,
  scheduled_delivery_at timestamptz,
  delivery_fee numeric(12, 2) not null default 0 check (delivery_fee >= 0),
  driver_compensation numeric(12, 2) not null default 0 check (driver_compensation >= 0),
  admin_notes text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index deliveries_status_idx on public.deliveries (status);
create index deliveries_created_at_idx on public.deliveries (created_at desc);
create index deliveries_created_by_idx on public.deliveries (created_by);

create table public.delivery_items (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries (id) on delete cascade,
  description text not null,
  quantity integer not null default 1 check (quantity > 0),
  special_handling text,
  created_at timestamptz not null default now()
);
create index delivery_items_delivery_id_idx on public.delivery_items (delivery_id);

-- Manual dispatch only: assignments are created by an administrator,
-- never by automatic matching or broadcasting (see brief section 2E).
-- Reassignment preserves history: the old row stays with status
-- 'reassigned' and the new row points back via previous_assignment_id.
create table public.delivery_assignments (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries (id) on delete cascade,
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  status assignment_status not null default 'offered',
  assigned_by uuid references public.profiles (id) on delete set null,
  assigned_at timestamptz not null default now(),
  responded_at timestamptz,
  reassignment_reason text,
  previous_assignment_id uuid references public.delivery_assignments (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index delivery_assignments_delivery_id_idx on public.delivery_assignments (delivery_id);
create index delivery_assignments_driver_id_idx on public.delivery_assignments (driver_id);
create index delivery_assignments_status_idx on public.delivery_assignments (status);

-- Append-only tracking history. Corrections are new rows with
-- is_correction = true pointing at the row they correct; the original
-- row is never edited or deleted.
create table public.delivery_events (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries (id) on delete cascade,
  assignment_id uuid references public.delivery_assignments (id) on delete set null,
  driver_id uuid references public.driver_profiles (id) on delete set null,
  event_type text not null,
  status_after delivery_status,
  latitude numeric(9, 6),
  longitude numeric(9, 6),
  note text,
  is_correction boolean not null default false,
  corrects_event_id uuid references public.delivery_events (id) on delete set null,
  correction_reason text,
  corrected_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index delivery_events_delivery_id_idx on public.delivery_events (delivery_id, created_at);
create index delivery_events_driver_id_idx on public.delivery_events (driver_id);

create table public.proof_of_delivery (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries (id) on delete cascade,
  assignment_id uuid references public.delivery_assignments (id) on delete set null,
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  storage_bucket text not null,
  storage_path text not null,
  file_name text,
  notes text,
  submitted_at timestamptz not null default now()
);
create index proof_of_delivery_delivery_id_idx on public.proof_of_delivery (delivery_id);
create index proof_of_delivery_driver_id_idx on public.proof_of_delivery (driver_id);

-- --------------------------------------------------------------- earnings ---

create table public.payouts (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  amount numeric(12, 2) not null check (amount >= 0),
  status payout_status not null default 'pending',
  period_start date,
  period_end date,
  processed_by uuid references public.profiles (id) on delete set null,
  processed_at timestamptz,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payouts_driver_id_idx on public.payouts (driver_id, created_at desc);
create index payouts_status_idx on public.payouts (status);

create table public.payout_transactions (
  id uuid primary key default gen_random_uuid(),
  payout_id uuid not null references public.payouts (id) on delete cascade,
  transaction_type text not null,
  amount numeric(12, 2) not null,
  reference text,
  created_at timestamptz not null default now()
);
create index payout_transactions_payout_id_idx on public.payout_transactions (payout_id);

-- Append-only. A payout links earnings via payout_id once included;
-- corrections go through earnings_adjustments, never by editing a row.
create table public.driver_earnings (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  delivery_id uuid references public.deliveries (id) on delete set null,
  assignment_id uuid references public.delivery_assignments (id) on delete set null,
  amount numeric(12, 2) not null check (amount >= 0),
  earning_type earning_type not null default 'delivery',
  description text,
  payout_id uuid references public.payouts (id) on delete set null,
  created_at timestamptz not null default now()
);
create index driver_earnings_driver_id_idx on public.driver_earnings (driver_id, created_at desc);
create index driver_earnings_payout_id_idx on public.driver_earnings (payout_id);

create table public.earnings_adjustments (
  id uuid primary key default gen_random_uuid(),
  earning_id uuid references public.driver_earnings (id) on delete set null,
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  amount numeric(12, 2) not null,
  reason text not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index earnings_adjustments_driver_id_idx on public.earnings_adjustments (driver_id);



-- -------------------------------------------------------- offers & notify ---

create table public.driver_offers (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  incentive_amount numeric(12, 2) not null default 0 check (incentive_amount >= 0),
  status offer_status not null default 'draft',
  starts_at timestamptz,
  ends_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index driver_offers_status_idx on public.driver_offers (status);

create table public.offer_eligibility (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references public.driver_offers (id) on delete cascade,
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  eligible boolean not null default true,
  reason text,
  created_at timestamptz not null default now(),
  constraint offer_eligibility_unique unique (offer_id, driver_id)
);
create index offer_eligibility_driver_id_idx on public.offer_eligibility (driver_id);

create table public.offer_responses (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references public.driver_offers (id) on delete cascade,
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  status offer_response_status not null default 'pending',
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint offer_responses_unique unique (offer_id, driver_id)
);
create index offer_responses_driver_id_idx on public.offer_responses (driver_id);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  body text,
  channel notification_channel not null default 'in_app',
  related_delivery_id uuid references public.deliveries (id) on delete set null,
  related_offer_id uuid references public.driver_offers (id) on delete set null,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index notifications_user_id_idx on public.notifications (user_id, created_at desc);

-- -------------------------------------------------------------- support -----

create table public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles (id) on delete cascade,
  subject text not null,
  category text,
  status ticket_status not null default 'open',
  assigned_to uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index support_tickets_driver_id_idx on public.support_tickets (driver_id);
create index support_tickets_status_idx on public.support_tickets (status);

create table public.support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);
create index support_messages_ticket_id_idx on public.support_messages (ticket_id, created_at);

-- ------------------------------------------------------- roles & audit -----

-- Fine-grained admin roles. An admin is a profile with at least one
-- active row here. Permissions are strings such as
-- 'drivers.approve', 'deliveries.create', 'dispatch.assign',
-- 'earnings.adjust', 'payouts.process', 'offers.manage'.
create table public.admin_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  role_name text not null,
  is_active boolean not null default true,
  granted_by uuid references public.profiles (id) on delete set null,
  granted_at timestamptz not null default now(),
  constraint admin_roles_unique unique (user_id, role_name)
);
create index admin_roles_user_id_idx on public.admin_roles (user_id);

create table public.admin_permissions (
  id uuid primary key default gen_random_uuid(),
  role_name text not null,
  permission text not null,
  created_at timestamptz not null default now(),
  constraint admin_permissions_unique unique (role_name, permission)
);
create index admin_permissions_role_idx on public.admin_permissions (role_name);

-- Append-only audit trail (brief section 2N). High-impact actions —
-- suspensions, reassignments, financial adjustments, document
-- verification, tracking corrections — must write a row here.
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null,
  target_type text,
  target_id uuid,
  previous_value jsonb,
  new_value jsonb,
  reason text,
  created_at timestamptz not null default now()
);
create index audit_logs_actor_id_idx on public.audit_logs (actor_id, created_at desc);
create index audit_logs_target_idx on public.audit_logs (target_type, target_id);

commit;

-- ===== supabase/migrations/0002_rls.sql =====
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

-- ===== supabase/migrations/0003_storage.sql =====
-- Stage 2 migration 0003 — private Storage buckets
-- Apply after 0002_rls.sql, in the Supabase dashboard SQL editor.
--
-- Both buckets are PRIVATE. Nothing here is publicly readable.
-- Files are fetched with signed URLs (see docs/BACKEND.md).
--
-- Path convention (enforced by the policies below):
--   <auth-user-uuid>/<anything>
-- The first folder of every object path must be the uploading user's
-- Supabase Auth id. A driver can therefore only ever reach their own
-- files; admins can read everything in the bucket.
--
-- Buckets:
-- * driver-documents   — driver verification + vehicle documents
-- * proof-of-delivery  — delivery completion photographs / evidence

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'driver-documents',
    'driver-documents',
    false,
    10485760,
    array['application/pdf', 'image/jpeg', 'image/png']
  ),
  (
    'proof-of-delivery',
    'proof-of-delivery',
    false,
    10485760,
    array['image/jpeg', 'image/png']
  )
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------- driver-documents --

create policy "driver_documents_storage_select_own_or_admin"
  on storage.objects for select
  using (
    bucket_id = 'driver-documents'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

create policy "driver_documents_storage_insert_own"
  on storage.objects for insert
  with check (
    bucket_id = 'driver-documents'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Re-upload (replace) of the driver's own document.
create policy "driver_documents_storage_update_own_or_admin"
  on storage.objects for update
  using (
    bucket_id = 'driver-documents'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  )
  with check (
    bucket_id = 'driver-documents'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

-- Only admins remove documents (for example a wrongly uploaded file).
create policy "driver_documents_storage_delete_admin"
  on storage.objects for delete
  using (
    bucket_id = 'driver-documents'
    and public.is_admin()
  );

-- ---------------------------------------------------------- proof-of-delivery --

create policy "proof_of_delivery_storage_select_own_or_admin"
  on storage.objects for select
  using (
    bucket_id = 'proof-of-delivery'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

create policy "proof_of_delivery_storage_insert_own"
  on storage.objects for insert
  with check (
    bucket_id = 'proof-of-delivery'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Only admins remove delivery evidence (moderation / correction).
create policy "proof_of_delivery_storage_delete_admin"
  on storage.objects for delete
  using (
    bucket_id = 'proof-of-delivery'
    and public.is_admin()
  );

-- No UPDATE policy on proof-of-delivery objects: evidence is append-only,
-- matching the append-only proof_of_delivery table (0001_init.sql).

commit;

-- ===== supabase/migrations/0004_functions.sql =====
-- Stage 2 migration 0004 — functions and triggers
-- Apply after 0003_storage.sql, in the Supabase dashboard SQL editor.
--
-- * updated_at maintenance on every mutable table.
-- * Delivery status transition validation (brief section 3): a delivery
--   may only move along the defined workflow, and cancelled/delivered/
--   failed are terminal.
-- * Column-level guards RLS cannot express: non-admins may not change
--   approval status / review outcomes / roles / notification content /
--   assignment ownership. Admins (is_admin()) bypass these guards.
-- * Audit helper: audit_action() lets server-side code and later
--   triggers record an audit_logs row in one call.

begin;

-- ------------------------------------------------------------- updated_at ----

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger driver_profiles_set_updated_at
  before update on public.driver_profiles
  for each row execute function public.set_updated_at();
create trigger driver_documents_set_updated_at
  before update on public.driver_documents
  for each row execute function public.set_updated_at();
create trigger driver_vehicles_set_updated_at
  before update on public.driver_vehicles
  for each row execute function public.set_updated_at();
create trigger driver_availability_set_updated_at
  before update on public.driver_availability
  for each row execute function public.set_updated_at();
create trigger deliveries_set_updated_at
  before update on public.deliveries
  for each row execute function public.set_updated_at();
create trigger delivery_assignments_set_updated_at
  before update on public.delivery_assignments
  for each row execute function public.set_updated_at();
create trigger payouts_set_updated_at
  before update on public.payouts
  for each row execute function public.set_updated_at();
create trigger driver_offers_set_updated_at
  before update on public.driver_offers
  for each row execute function public.set_updated_at();
create trigger offer_responses_set_updated_at
  before update on public.offer_responses
  for each row execute function public.set_updated_at();
create trigger support_tickets_set_updated_at
  before update on public.support_tickets
  for each row execute function public.set_updated_at();

-- -------------------------------------------------- delivery status workflow --

-- Valid next statuses for each current status (brief section 3).
-- Terminal states (delivered, failed, cancelled) have no outgoing move.
create or replace function public.validate_delivery_status_transition()
returns trigger
language plpgsql
as $$
declare
  allowed boolean := false;
begin
  if old.status = new.status then
    return new;
  end if;

  allowed := case old.status
    when 'pending' then new.status in ('awaiting_assignment', 'cancelled')
    when 'awaiting_assignment' then new.status in ('assigned', 'cancelled')
    when 'assigned' then new.status in ('accepted', 'cancelled')
    when 'accepted' then new.status in ('en_route_to_pickup', 'cancelled')
    when 'en_route_to_pickup' then new.status in ('arrived_at_pickup', 'cancelled')
    when 'arrived_at_pickup' then new.status in ('picked_up', 'cancelled')
    when 'picked_up' then new.status in ('in_transit', 'failed')
    when 'in_transit' then new.status in ('arrived_at_destination', 'failed')
    when 'arrived_at_destination' then new.status in ('delivered', 'failed')
    else false
  end;

  if not allowed then
    raise exception 'Invalid delivery status transition: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

create trigger deliveries_validate_status_transition
  before update of status on public.deliveries
  for each row execute function public.validate_delivery_status_transition();

-- ------------------------------------------------------- column-level guards --

-- Drivers may not change their own approval outcome. Admins may.
create or replace function public.guard_driver_profile_approval()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.status is distinct from old.status
    or new.approved_at is distinct from old.approved_at
    or new.approved_by is distinct from old.approved_by
    or new.rejection_reason is distinct from old.rejection_reason
    or new.suspended_at is distinct from old.suspended_at
    or new.suspension_reason is distinct from old.suspension_reason
  then
    raise exception 'Only an administrator may change driver approval status';
  end if;
  return new;
end;
$$;

create trigger driver_profiles_guard_approval
  before update on public.driver_profiles
  for each row execute function public.guard_driver_profile_approval();

-- Only admins may change the application role on a profile.
create or replace function public.guard_profile_role()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.role is distinct from old.role then
    raise exception 'Only an administrator may change a user role';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_role
  before update on public.profiles
  for each row execute function public.guard_profile_role();

-- Drivers may not change a document's review outcome, only re-upload it.
create or replace function public.guard_document_review()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.status is distinct from old.status
    or new.reviewed_by is distinct from old.reviewed_by
    or new.reviewed_at is distinct from old.reviewed_at
    or new.review_note is distinct from old.review_note
  then
    raise exception 'Only an administrator may change a document review outcome';
  end if;
  return new;
end;
$$;

create trigger driver_documents_guard_review
  before update on public.driver_documents
  for each row execute function public.guard_document_review();

-- Drivers answering an assignment may only change its response fields.
create or replace function public.guard_assignment_response()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.delivery_id is distinct from old.delivery_id
    or new.driver_id is distinct from old.driver_id
    or new.assigned_by is distinct from old.assigned_by
    or new.assigned_at is distinct from old.assigned_at
    or new.reassignment_reason is distinct from old.reassignment_reason
    or new.previous_assignment_id is distinct from old.previous_assignment_id
  then
    raise exception 'Drivers may only accept or decline their own assignment';
  end if;
  return new;
end;
$$;

create trigger delivery_assignments_guard_response
  before update on public.delivery_assignments
  for each row execute function public.guard_assignment_response();

-- Drivers may only mark their own notifications read, not rewrite them.
create or replace function public.guard_notification_content()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.user_id is distinct from old.user_id
    or new.title is distinct from old.title
    or new.body is distinct from old.body
    or new.channel is distinct from old.channel
    or new.related_delivery_id is distinct from old.related_delivery_id
    or new.related_offer_id is distinct from old.related_offer_id
  then
    raise exception 'Only an administrator may change notification content';
  end if;
  return new;
end;
$$;

create trigger notifications_guard_content
  before update on public.notifications
  for each row execute function public.guard_notification_content();

-- ------------------------------------------------------------- audit helper --

create or replace function public.audit_action(
  p_action text,
  p_target_type text,
  p_target_id uuid,
  p_previous_value jsonb,
  p_new_value jsonb,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.audit_logs
    (actor_id, action, target_type, target_id, previous_value, new_value, reason)
  values
    (auth.uid(), p_action, p_target_type, p_target_id, p_previous_value, p_new_value, p_reason)
  returning id into v_id;
  return v_id;
end;
$$;

commit;

-- ===== supabase/migrations/0005_admin_permission_guards.sql =====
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

-- ===== supabase/migrations/0006_dispatch_status_sync.sql =====
-- Stage 7 proposal — migration 0006_dispatch_status_sync.sql
--
-- *** PROPOSED / NOT YET APPLIED — DO NOT RUN YET. ***
--
-- Why this file exists: today NOTHING syncs deliveries.status
-- automatically. A driver accepting or declining an offer only
-- updates their delivery_assignments row; the delivery row stays
-- 'assigned' until an admin moves it, and there is no path back from
-- 'assigned' to 'awaiting_assignment' at all. Stage 7 works fully
-- without this migration — the Dispatch page derives the queue from
-- the latest assignment status, a declined offer shows the delivery
-- as "Declined — needs a new driver" in the UI sense, and
-- reassigning from an 'assigned' delivery works — but the delivery
-- row itself does not reflect what the driver did.
--
-- What this migration unlocks once applied:
--
-- * Automatic return-to-queue on decline: when a driver declines
--   their offer, the delivery moves assigned → awaiting_assignment,
--   so the delivery row itself is back in the queue state instead of
--   only looking that way in the Dispatch page.
-- * Automatic accepted sync: when a driver accepts, the delivery
--   moves assigned → accepted, so the delivery row matches the
--   assignment.
-- * Reassign from an 'accepted' delivery status: the extended
--   transition map adds accepted → assigned, so a delivery whose
--   driver accepted can be reassigned (the Stage 7 client rule that
--   refuses reassigning past 'assigned' can then be relaxed to
--   'accepted' as well — see docs/BACKEND.md, "What Stage 7 built").
-- * The sync trigger also moves awaiting_assignment → assigned when
--   a new 'offered' assignment is inserted, so the status move in
--   assignDelivery() becomes a safety net rather than the only path.
--
-- When to apply: after Ann approves it, in the Supabase dashboard SQL
-- editor, in the same way as migrations 0001–0004 (see
-- docs/BACKEND.md, "Applying the migrations"). Both parts ship in
-- this one file and must be applied together: the sync trigger's own
-- delivery updates (assigned → awaiting_assignment) only pass the
-- EXTENDED validate trigger in part (a). It changes no table, no
-- policy and no existing trigger other than replacing
-- validate_delivery_status_transition(); it does not touch the
-- drivers.approve guards from 0005.
--
-- After applying, verify from the Dispatch page with a test driver
-- account: decline an offer and confirm the delivery row is
-- 'awaiting_assignment'; accept an offer and confirm the delivery
-- row is 'accepted'. The Stage 7 client code needs no change to keep
-- working — it derives the queue from assignment status either way.

begin;

-- (a) Extended status transitions: exactly two additions over the
-- 0004 map — assigned → awaiting_assignment (a declined offer
-- returns the delivery to the queue) and accepted → assigned
-- (reassign after acceptance). Every other transition is unchanged.
create or replace function public.validate_delivery_status_transition()
returns trigger
language plpgsql
as $$
declare
  allowed boolean := false;
begin
  if old.status = new.status then
    return new;
  end if;

  allowed := case old.status
    when 'pending' then new.status in ('awaiting_assignment', 'cancelled')
    when 'awaiting_assignment' then new.status in ('assigned', 'cancelled')
    when 'assigned' then new.status in ('accepted', 'awaiting_assignment', 'cancelled')
    when 'accepted' then new.status in ('assigned', 'en_route_to_pickup', 'cancelled')
    when 'en_route_to_pickup' then new.status in ('arrived_at_pickup', 'cancelled')
    when 'arrived_at_pickup' then new.status in ('picked_up', 'cancelled')
    when 'picked_up' then new.status in ('in_transit', 'failed')
    when 'in_transit' then new.status in ('arrived_at_destination', 'failed')
    when 'arrived_at_destination' then new.status in ('delivered', 'failed')
    else false
  end;

  if not allowed then
    raise exception 'Invalid delivery status transition: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

-- (b) Sync deliveries.status from assignment changes.
--
-- SECURITY DEFINER: the trigger runs the deliveries UPDATE as the
-- function owner, bypassing RLS — a Dispatch Manager has
-- dispatch.assign (which the assignment write needs) but NOT
-- deliveries.manage (which a direct deliveries UPDATE needs), and
-- the sync must still happen when they assign. The function only
-- ever moves a delivery along the three transitions listed below;
-- it never writes any other column.
--
-- The trigger's own delivery updates pass the EXTENDED validate
-- trigger from part (a): awaiting_assignment → assigned and
-- assigned → accepted were already allowed, and assigned →
-- awaiting_assignment is one of the two new transitions.
create or replace function public.sync_delivery_status_from_assignment()
returns trigger
language plpgsql
security definer
as $$
declare
  v_status public.delivery_status;
begin
  -- A new offer moves a queued delivery to 'assigned'. A new offer
  -- on a delivery that is already 'assigned' (a reassignment) needs
  -- no move.
  if TG_OP = 'INSERT' then
    if new.status = 'offered' then
      select status into v_status
        from public.deliveries
        where id = new.delivery_id;
      if v_status = 'awaiting_assignment' then
        update public.deliveries
          set status = 'assigned'
          where id = new.delivery_id;
      end if;
    end if;
    return new;
  end if;

  -- UPDATE: only a real status change can move the delivery.
  if new.status is not distinct from old.status then
    return new;
  end if;

  if new.status = 'accepted' then
    select status into v_status
      from public.deliveries
      where id = new.delivery_id;
    if v_status = 'assigned' then
      update public.deliveries
        set status = 'accepted'
        where id = new.delivery_id;
    end if;
  elsif new.status = 'declined' then
    select status into v_status
      from public.deliveries
      where id = new.delivery_id;
    if v_status = 'assigned' then
      update public.deliveries
        set status = 'awaiting_assignment'
        where id = new.delivery_id;
    end if;
  end if;
  -- 'reassigned' / 'completed' / 'cancelled' updates change nothing
  -- on the delivery row.
  return new;
end;
$$;

create trigger delivery_assignments_sync_delivery_status
  after insert or update on public.delivery_assignments
  for each row execute function public.sync_delivery_status_from_assignment();

commit;

-- ===== supabase/migrations/0007_driver_payout_accounts.sql =====
-- Payout rework proposal — migration 0007_driver_payout_accounts.sql
--
-- *** PROPOSED / NOT YET APPLIED — DO NOT RUN YET. ***
--
-- Why this file exists: payouts are now PER DELIVERY (Ann's
-- correction, 2026-12-01), with exactly three states — under_review,
-- processing, paid_out — and each driver enters their bank and
-- payment information at the KYC step of onboarding. None of that
-- fits the schema as it stands:
--
-- * There is no table for the bank / payment details. The
--   onboarding "Payment details" step and the Profile payment
--   section save to driver_payout_accounts, which does not exist
--   yet — until this migration is applied they show a plain-language
--   notice ("Payment details can't be saved yet — the payout setup
--   hasn't been applied") and never block the application.
-- * payout_status still has the old five values (pending,
--   processing, paid, failed, cancelled). The code already writes
--   'under_review', so approving a delivery fails at the database
--   until the enum is changed — approveDelivery() reports that in
--   plain language instead of crashing.
-- * payouts has no delivery_id column, so a payout's delivery is
--   resolved through its linked earnings rows. driver_earnings has
--   no admin UPDATE policy at all (append-only), so the payout_id
--   link step of approveDelivery() fails at RLS until section (e)
--   below adds one.
--
-- What this migration unlocks once applied:
--
-- * (a) + (b) The driver_payout_accounts table with RLS: drivers
--   read/write only their own row; admins with payouts.process may
--   read it (to pay the driver). No DELETE policy.
-- * (c) The payout_status enum becomes exactly ('under_review',
--   'processing', 'paid_out'), by renaming the two values that
--   map ('pending' → 'under_review', 'paid' → 'paid_out') and
--   dropping the two that do not ('failed', 'cancelled'). The live
--   database currently has no payouts at all, so the guard in (c)
--   should pass — but if any payout row still has status 'failed'
--   or 'cancelled' when this runs, it raises a clear exception and
--   nothing changes, because those states have no mapping in the
--   new model.
-- * (d) payouts.delivery_id, backfilled from the linked earnings,
--   so a payout's delivery is a direct link instead of a lookup.
-- * (e) An admin UPDATE policy on driver_earnings plus a trigger
--   guard, so approving a delivery can set payout_id on its
--   earnings rows — and ONLY payout_id. No other column of an
--   earnings row may ever be changed; earnings stay append-only
--   in every other respect.
--
-- When to apply: after Ann approves it, in the Supabase dashboard
-- SQL editor, in the same way as migrations 0001–0004 (see
-- docs/BACKEND.md, "Applying the migrations"). Run the whole file
-- top to bottom: the DROP VALUE statements at the end MUST run
-- outside a transaction (PostgreSQL forbids DROP VALUE inside one),
-- so they sit after the final commit.
--
-- After applying, verify:
-- * Onboarding → Payment details step saves, and the Profile
--   payment section shows the bank name + last 4 digits only.
-- * Approve a delivered delivery (with earnings recorded) from its
--   proof-review page: one payout appears under review with the
--   delivery's reference, and its earnings rows carry its payout_id.
-- * A Super Admin can approve it and mark it paid out; a Finance
--   Manager (payouts.process, no payouts.approve) cannot.

begin;

-- ------------------------------------------------- (a) payout accounts ---

create table public.driver_payout_accounts (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null unique references public.driver_profiles (id) on delete cascade,
  bank_name text not null,
  account_holder_name text not null,
  account_number text not null,
  routing_number text not null,
  payment_method text not null default 'bank_transfer'
    check (payment_method in ('bank_transfer')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index driver_payout_accounts_driver_id_idx
  on public.driver_payout_accounts (driver_id);

create trigger driver_payout_accounts_set_updated_at
  before update on public.driver_payout_accounts
  for each row execute function public.set_updated_at();

-- ------------------------------------------------------------- (b) RLS ---

alter table public.driver_payout_accounts enable row level security;

-- Drivers read their own row; admins with payouts.process may read
-- it (they need the bank name + last 4 to pay the driver).
create policy "driver_payout_accounts_select_own_or_admin"
  on public.driver_payout_accounts for select
  using (
    public.is_driver_owner(driver_id)
    or public.has_permission('payouts.process')
  );

-- Drivers insert and update only their own row.
create policy "driver_payout_accounts_insert_own"
  on public.driver_payout_accounts for insert
  with check (public.is_driver_owner(driver_id));

create policy "driver_payout_accounts_update_own"
  on public.driver_payout_accounts for update
  using (public.is_driver_owner(driver_id))
  with check (public.is_driver_owner(driver_id));

-- No DELETE policy: payout-account history is preserved.

-- --------------------------------------------------- (c) payout states ---
--
-- The rename approach (chosen over ADD VALUE + UPDATE): renaming an
-- enum value renames it everywhere at once — existing rows, and the
-- column default — with no row updates to write. 'pending' becomes
-- 'under_review' and 'paid' becomes 'paid_out'; 'processing' is
-- unchanged. That leaves exactly ('under_review', 'processing',
-- 'paid_out') once 'failed' and 'cancelled' are dropped below.

alter type public.payout_status rename value 'pending' to 'under_review';
alter type public.payout_status rename value 'paid' to 'paid_out';

-- The column default followed the rename automatically; set it
-- explicitly so the intent is visible in the schema.
alter table public.payouts
  alter column status set default 'under_review';

-- Guard: 'failed' and 'cancelled' have no mapping in the new model.
-- If any payout row still has one of those statuses, stop here with
-- a clear error and change nothing — those payouts need a human
-- decision first (the live database currently has no payouts, so
-- this should pass).
do $$
begin
  if exists (
    select 1 from public.payouts
    where status in ('failed', 'cancelled')
  ) then
    raise exception
      'Cannot apply migration 0007: % payout row(s) still have status failed or cancelled, which have no mapping in the new three-state model (under_review, processing, paid_out). Resolve those payouts first, then run this migration again.',
      (select count(*) from public.payouts where status in ('failed', 'cancelled'));
  end if;
end;
$$;

-- ------------------------------------------------ (d) payouts.delivery_id ---

alter table public.payouts
  add column delivery_id uuid references public.deliveries (id) on delete set null;
create index payouts_delivery_id_idx on public.payouts (delivery_id);

-- Backfill from the linked earnings: each payout's delivery is the
-- delivery of its first linked earnings row.
update public.payouts p
  set delivery_id = (
    select e.delivery_id
    from public.driver_earnings e
    where e.payout_id = p.id
      and e.delivery_id is not null
    limit 1
  )
  where p.delivery_id is null;

-- ------------------------------------------- (e) earnings payout link ---
--
-- Approving a delivery sets payout_id on its earnings rows — the
-- per-delivery link. driver_earnings is append-only in RLS (no
-- UPDATE policy), so this policy + trigger are what make that step
-- possible, and the trigger is what keeps earnings append-only in
-- every other respect: an update that touches any column other than
-- payout_id is refused.

create policy "driver_earnings_update_payout_link_admin"
  on public.driver_earnings for update
  using (public.has_permission('payouts.process'))
  with check (public.has_permission('payouts.process'));

create or replace function public.guard_driver_earnings_payout_link()
returns trigger
language plpgsql
as $$
begin
  if new.id is distinct from old.id
    or new.driver_id is distinct from old.driver_id
    or new.delivery_id is distinct from old.delivery_id
    or new.assignment_id is distinct from old.assignment_id
    or new.amount is distinct from old.amount
    or new.earning_type is distinct from old.earning_type
    or new.description is distinct from old.description
    or new.created_at is distinct from old.created_at
  then
    raise exception 'Only the payout link (payout_id) on an earnings row may be changed — earnings rows are append-only';
  end if;
  return new;
end;
$$;

create trigger driver_earnings_guard_payout_link
  before update on public.driver_earnings
  for each row execute function public.guard_driver_earnings_payout_link();

commit;

-- ------------------------------------------------- drop the old values ---
--
-- ALTER TYPE ... DROP VALUE cannot run inside a transaction block,
-- so these two statements run here, after the commit above. The
-- guard in section (c) already verified no payout row uses either
-- value, so dropping them only removes the values from the enum.

alter type public.payout_status drop value 'failed';
alter type public.payout_status drop value 'cancelled';

-- ===== supabase/migrations/0008_support_internal_notes.sql =====
-- Migration 0008 — admin-only internal notes on support tickets.
--
-- NOT APPLIED LIVE. Do not apply without Ann's direction.
--
-- The gap: support_tickets / support_messages (0001) have nowhere to
-- hold notes that admins can see but drivers cannot. Writing a note
-- into support_messages would show it to the driver, so Stage 11
-- adds a separate table instead. The client (src/lib/supportData.ts)
-- detects the missing table and reports it instead of failing.
--
-- RLS: admins only, for select and insert. There is no UPDATE or
-- DELETE policy — notes are append-only, like the audit log. Drivers
-- have no policy at all on this table, so they cannot read, write or
-- even list notes.

begin;

create table public.support_ticket_notes (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);
create index support_ticket_notes_ticket_id_idx
  on public.support_ticket_notes (ticket_id, created_at);

alter table public.support_ticket_notes enable row level security;

create policy "support_ticket_notes_select_admin"
  on public.support_ticket_notes for select
  using (public.is_admin());

create policy "support_ticket_notes_insert_admin"
  on public.support_ticket_notes for insert
  with check (public.is_admin() and author_id = auth.uid());

commit;

-- ===== supabase/migrations/0009_contact_messages.sql =====
-- Migration 0009 — public Contact form messages (Stage 12 fix, F1).
--
-- NOT APPLIED LIVE. Apply with migrations 0010–0016 as one batch,
-- in the Supabase dashboard SQL editor (see docs/BACKEND.md,
-- "Applying the migrations").
--
-- Purpose: the public Contact form (src/pages/Contact.tsx) currently
-- only sets local state and tells the visitor "Thanks — your message
-- has been received", while the message itself is discarded — there
-- is no table and no endpoint for it (Stage 12 live test F1.1/F1.2).
-- This migration adds the table the form submits to, so a message is
-- stored where a support admin can act on it.
--
-- What it changes:
-- * New table public.contact_messages: id, name, email, message,
--   created_at, plus is_read (default false) and resolved_at /
--   resolved_by (nullable) for admin triage.
-- * RLS enabled. Policies: anyone (anon or signed-in) may INSERT a
--   message that passes the non-empty / looks-like-an-email checks;
--   only admins (is_admin()) may SELECT or UPDATE rows; there is NO
--   DELETE policy and NO SELECT policy for anon — a visitor can send
--   a message but can never list messages.
--
-- What it does NOT change:
-- * No existing table, policy, trigger or function.
-- * No audit rows are written for a public submission: the submit is
--   unauthenticated, so audit_action() (which records auth.uid())
--   cannot attribute it. Triage actions (mark read / resolve) are
--   audited by the data layer instead (src/lib/contactData.ts).

begin;

create table public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  message text not null,
  is_read boolean not null default false,
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint contact_messages_non_empty_check check (
    length(btrim(name)) > 0
    and length(btrim(email)) > 0
    and position('@' in email) > 1
    and length(btrim(message)) > 0
  )
);
create index contact_messages_created_at_idx
  on public.contact_messages (created_at desc);

alter table public.contact_messages enable row level security;

-- Anyone may send a message (the form is public and unauthenticated).
-- The CHECK constraint above is the only gate: no empty fields, and
-- the email must contain an '@' after the first character.
create policy "contact_messages_insert_anyone"
  on public.contact_messages for insert
  with check (true);

-- Only admins may read or triage messages. No DELETE policy:
-- messages are retained.
create policy "contact_messages_select_admin"
  on public.contact_messages for select
  using (public.is_admin());

create policy "contact_messages_update_admin"
  on public.contact_messages for update
  using (public.is_admin())
  with check (public.is_admin());

commit;

-- ===== supabase/migrations/0010_audit_logs_insert_admin_only.sql =====
-- Migration 0010 — audit log inserts are admin-only (Stage 12 fix, F6).
--
-- NOT APPLIED LIVE. Apply with migrations 0009 and 0011–0016 as one
-- batch, in the Supabase dashboard SQL editor (see docs/BACKEND.md,
-- "Applying the migrations").
--
-- Purpose: the 0002 policy "audit_logs_insert_own_action" only
-- checks actor_id = auth.uid(), so ANY signed-in user could insert
-- arbitrary audit rows. Stage 12 proved it live: a plain driver
-- inserted a forged row (action TEST-fake-audit-probe) that an admin
-- then read as indistinguishable from a real audit row. The forged
-- row pollutes the audit trail the admin relies on.
--
-- What it changes:
-- * DROPS the old policy "audit_logs_insert_own_action".
-- * Adds "audit_logs_insert_admin_only": INSERT is allowed only
--   when is_admin() (the caller holds an active admin_roles row).
--   The service role bypasses RLS anyway, so server-side writers
--   are unaffected.
--
-- What it does NOT change:
-- * audit_action() (0004) keeps working: it is SECURITY DEFINER, so
--   it bypasses RLS and inserts with actor_id = auth.uid()
--   server-side. Every data-layer writeAudit() call goes through
--   it, and every one of those callers is an admin.
-- * Append-only guarantees are untouched: there is still NO UPDATE
--   or DELETE policy on audit_logs for anyone.
-- * The admin SELECT policy ("audit_logs_select_admin") is unchanged.

begin;

drop policy if exists "audit_logs_insert_own_action"
  on public.audit_logs;

-- Only admins may insert audit rows. A driver (or any non-admin
-- signed-in user) can no longer forge audit entries.
create policy "audit_logs_insert_admin_only"
  on public.audit_logs for insert
  with check (public.is_admin());

commit;

-- ===== supabase/migrations/0011_payout_status_guard.sql =====
-- Migration 0011 — payout approve/paid-out transitions require
-- payouts.approve (Stage 12 fix, C9).
--
-- NOT APPLIED LIVE. Apply with migrations 0009–0010 and 0012–0016
-- as one batch, in the Supabase dashboard SQL editor (see
-- docs/BACKEND.md, "Applying the migrations").
--
-- Purpose: the payouts.approve split (Super Admin only) lived only
-- in the client data layer (approvePayout() / markPayoutPaidOut()
-- check requirePermission('payouts.approve') first). The RLS policy
-- on payouts only requires payouts.process for UPDATE, so Stage 12
-- proved live that a Finance Manager could move a payout
-- under_review → processing → paid_out with a direct API call,
-- bypassing the approval — and the payout then had no 'paid' ledger
-- row and no payouts.paid_out audit row, because the app functions
-- that write those never ran. This migration closes that gap
-- server-side, in the same pattern as the 0005 permission guards.
--
-- What it changes:
-- * New trigger "payouts_guard_approve_permission" (BEFORE UPDATE
--   on public.payouts): when the status is being changed TO
--   'processing' or 'paid_out', the caller must have
--   has_permission('payouts.approve'), otherwise the update is
--   refused with a clear exception.
--
-- What it does NOT change:
-- * Refund / reversal paths: they write payout_transactions rows
--   and never change payouts.status, so they are unaffected.
-- * markPayoutFailed (processing → under_review): it moves AWAY
--   from the guarded states, so it is unaffected.
-- * approveDelivery: it INSERTS a payout in 'under_review'; this
--   guard only fires on UPDATE, so creation is unaffected.
-- * The data-layer checks in approvePayout() / markPayoutPaidOut()
--   stay in place — they fail fast in plain language, and this
--   trigger is the server-side backstop behind them.
-- * No RLS policy is changed: payouts UPDATE still requires
--   payouts.process as well, so an approver needs both permissions
--   (Super Admin has both).

begin;

create or replace function public.guard_payout_approve_permission()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status
    and new.status in ('processing', 'paid_out')
  then
    if not public.has_permission('payouts.approve') then
      raise exception 'Approving a payout or marking it paid out requires the payouts.approve permission';
    end if;
  end if;
  return new;
end;
$$;

create trigger payouts_guard_approve_permission
  before update on public.payouts
  for each row execute function public.guard_payout_approve_permission();

commit;

-- ===== supabase/migrations/0012_driver_payout_accounts_masking.sql =====
-- Migration 0012 — bank masking enforced at the database layer
-- (Stage 12 fix, D2.7).
--
-- NOT APPLIED LIVE. Apply with migrations 0009–0011 and 0013–0016
-- as one batch, in the Supabase dashboard SQL editor (see
-- docs/BACKEND.md, "Applying the migrations").
--
-- Purpose: masking was display-layer only. The 0007 policy
-- "driver_payout_accounts_select_own_or_admin" let any admin with
-- payouts.process SELECT the raw table, and Stage 12 proved live
-- that a direct admin REST SELECT returned the FULL account number
-- (10 digits) and routing number (9 digits). The UI masked them,
-- but the API response did not.
--
-- What it changes:
-- * DROPS the broad policy "driver_payout_accounts_select_own_or_admin"
--   and replaces it with "driver_payout_accounts_select_own": only
--   the owning driver may SELECT their row.
-- * Adds SECURITY DEFINER function masked_payout_account(p_driver_id
--   uuid): returns bank_name, account_holder_name and account_last4
--   (last 4 digits only) for one driver. The caller must be the
--   owning driver or an admin with has_permission('payouts.process');
--   anyone else gets a clear exception. Full account / routing
--   numbers never leave the database through this function.
--
-- Who can see what AFTER this migration:
-- * Owning driver: full numbers on their OWN row only, via the
--   owner-only SELECT / INSERT / UPDATE policies (they need the full
--   numbers to enter and edit their payment details). The driver
--   UI still displays bank name + last 4 only (maskAccountNumber).
-- * Admin with payouts.process (Super Admin, Finance Manager): bank
--   name + account holder name + last 4 ONLY, via
--   masked_payout_account(). A direct REST SELECT on the table
--   returns no rows for them.
-- * Any other admin (no payouts.process) and any other driver:
--   nothing — the function refuses them and the table policies
--   return no rows.
-- * The service role bypasses RLS, as before; no service-role code
--   reads this table.
--
-- What it does NOT change:
-- * The table, its columns and the owner INSERT / UPDATE policies.
-- * No DELETE policy is added.
-- * The data layer must be updated with this migration:
--   loadPayoutAccountDisplay() (src/lib/financeData.ts) now calls
--   masked_payout_account() instead of selecting the raw table.
--   Deploy the code in the same window as this migration: between
--   the two, the admin bank display shows nothing (safe direction —
--   no full numbers leak either way).

begin;

drop policy if exists "driver_payout_accounts_select_own_or_admin"
  on public.driver_payout_accounts;

-- Only the owning driver may SELECT their payout-account row.
create policy "driver_payout_accounts_select_own"
  on public.driver_payout_accounts for select
  using (public.is_driver_owner(driver_id));

-- Masked read for admins who need to pay the driver: bank name,
-- account holder name and last 4 digits only. SECURITY DEFINER so
-- it can read the row the caller's own SELECT policy now hides;
-- the permission check inside is what authorises the call.
create or replace function public.masked_payout_account(p_driver_id uuid)
returns table (
  bank_name text,
  account_holder_name text,
  account_last4 text
)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if not (
    public.is_driver_owner(p_driver_id)
    or public.has_permission('payouts.process')
  ) then
    raise exception 'You do not have permission to view this driver''s payment details.';
  end if;
  return query
    select
      a.bank_name,
      a.account_holder_name,
      right(regexp_replace(a.account_number, '\D', '', 'g'), 4)
    from public.driver_payout_accounts a
    where a.driver_id = p_driver_id;
end;
$$;

-- The function itself enforces who may call it (see the check
-- above); anon has no business calling it at all.
revoke execute on function public.masked_payout_account(uuid) from anon;
grant execute on function public.masked_payout_account(uuid) to authenticated;

commit;

-- ===== supabase/migrations/0013_delivery_status_sync.sql =====
-- Migration 0013 — sync deliveries.status from driver progress
-- events (Stage 12 fix, GAP-delivered — highest priority).
--
-- NOT APPLIED LIVE. Apply with migrations 0009–0012 and 0014–0016
-- as one batch, in the Supabase dashboard SQL editor (see
-- docs/BACKEND.md, "Applying the migrations").
--
-- Purpose: NOTHING in the shipped UI could ever make a delivery
-- 'delivered'. Driver progress events (logDeliveryEvent) never moved
-- deliveries.status by design, and no admin control advanced the
-- progress statuses — so listUnrecordedDeliveries,
-- recordDeliveryEarnings and approveDelivery were all unreachable
-- through the UI and the whole earnings → payout chain was dead.
-- The only path was a direct admin API status walk. This migration
-- closes the gap server-side, in the exact pattern of the 0006
-- dispatch sync trigger (SECURITY DEFINER function, AFTER trigger).
--
-- What it changes:
-- * New trigger "delivery_events_sync_delivery_status" (AFTER INSERT
--   on public.delivery_events): when a driver logs a progress event,
--   the delivery's status follows the latest event.
--
-- Transition map (in the comment and in the function):
--   en_route_to_pickup     -> en_route_to_pickup
--   arrived_at_pickup      -> arrived_at_pickup
--   picked_up              -> picked_up
--   in_transit             -> in_transit
--   arrived_at_destination -> arrived_at_destination
--   delivered              -> delivered
--   failed                 -> failed, but ONLY from picked_up /
--                              in_transit / arrived_at_destination
--                              (the 0004/0006 transition map allows
--                              failed from those three steps only).
--   Any other event_type    -> no-op (not a progress event).
--
-- Safety rules (all enforced in the function):
-- * Corrections are no-ops: a row with is_correction = true fixes
--   the event record only and never moves deliveries.status (same
--   scope limit as createCorrection in src/lib/trackingData.ts —
--   an admin moves the delivery from Delivery Management instead).
-- * Never move a terminal delivery: delivered / failed / cancelled
--   never move again.
-- * Never move backwards: the status only advances along the
--   forward chain below. An event for an earlier step than the
--   delivery's current status is ignored.
-- * Only the newest event moves the delivery: if a newer
--   non-correction event already exists for the delivery, this
--   insert is ignored (a late or out-of-order event cannot drag
--   the status backwards).
-- * Skipped steps are walked, not jumped: the function moves the
--   status one allowed step at a time along the forward chain, so
--   every intermediate update passes the validate trigger in
--   0004/0006 (which forbids jumping, e.g. accepted → picked_up).
--   A driver who logs 'picked_up' while the delivery is still
--   'accepted' therefore ends at 'picked_up' via the allowed
--   intermediate steps, not via a rejected jump.
--
-- Forward chain used by the walk (each step is allowed by the
-- 0006-extended validate trigger):
--   pending -> awaiting_assignment -> assigned -> accepted
--   -> en_route_to_pickup -> arrived_at_pickup -> picked_up
--   -> in_transit -> arrived_at_destination -> delivered.
--
-- What it does NOT change:
-- * The 0004/0006 validate trigger is untouched.
-- * The 0006 assignment sync trigger is untouched (accept/decline
--   still move assigned <-> accepted / awaiting_assignment).
-- * The trigger writes no audit rows and no events of its own.
-- * Driver event inserts keep working exactly as before — the
--   trigger only adds the status move. If the status move itself
--   fails, the event insert fails with it (same transaction), so a
--   progress step is never half-recorded.

begin;

create or replace function public.sync_delivery_status_from_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current public.delivery_status;
  v_target public.delivery_status;
  v_next public.delivery_status;
  v_next_ordinal integer := 0;
  v_target_ordinal integer := 0;
  v_steps integer := 0;
begin
  -- Corrections fix the record only; they never move the delivery.
  if coalesce(new.is_correction, false) then
    return new;
  end if;

  -- Derive the target status from the event. status_after is what
  -- logDeliveryEvent() writes (event_type carries the same value);
  -- fall back to event_type when status_after is null.
  v_target := new.status_after;
  if v_target is null then
    v_target := case new.event_type
      when 'en_route_to_pickup' then 'en_route_to_pickup'::public.delivery_status
      when 'arrived_at_pickup' then 'arrived_at_pickup'::public.delivery_status
      when 'picked_up' then 'picked_up'::public.delivery_status
      when 'in_transit' then 'in_transit'::public.delivery_status
      when 'arrived_at_destination' then 'arrived_at_destination'::public.delivery_status
      when 'delivered' then 'delivered'::public.delivery_status
      when 'failed' then 'failed'::public.delivery_status
      else null
    end;
  end if;

  -- Not a progress event: nothing to sync.
  if v_target is null then
    return new;
  end if;

  select status into v_current
    from public.deliveries
    where id = new.delivery_id;
  if v_current is null then
    return new;
  end if;

  -- Never move a terminal delivery.
  if v_current in ('delivered', 'failed', 'cancelled') then
    return new;
  end if;

  -- Only the newest event moves the delivery: a newer
  -- non-correction event already recorded wins over this one.
  if exists (
    select 1
    from public.delivery_events e
    where e.delivery_id = new.delivery_id
      and coalesce(e.is_correction, false) = false
      and e.id <> new.id
      and e.created_at > new.created_at
  ) then
    return new;
  end if;

  -- 'failed' is only allowed from the three in-progress steps the
  -- transition map allows it from. From any earlier step the event
  -- is recorded but the status stays for an admin to move.
  if v_target = 'failed' then
    if v_current in ('picked_up', 'in_transit', 'arrived_at_destination') then
      update public.deliveries
        set status = 'failed'
        where id = new.delivery_id;
    end if;
    return new;
  end if;

  -- Forward-only walk along the allowed chain. Each single step
  -- passes the validate trigger; the loop is bounded so a bad map
  -- can never spin.
  while v_current <> v_target and v_steps < 12 loop
    v_next := case v_current
      when 'pending' then 'awaiting_assignment'::public.delivery_status
      when 'awaiting_assignment' then 'assigned'::public.delivery_status
      when 'assigned' then 'accepted'::public.delivery_status
      when 'accepted' then 'en_route_to_pickup'::public.delivery_status
      when 'en_route_to_pickup' then 'arrived_at_pickup'::public.delivery_status
      when 'arrived_at_pickup' then 'picked_up'::public.delivery_status
      when 'picked_up' then 'in_transit'::public.delivery_status
      when 'in_transit' then 'arrived_at_destination'::public.delivery_status
      when 'arrived_at_destination' then 'delivered'::public.delivery_status
      else null
    end;
    if v_next is null then
      return new;
    end if;
    -- Stop once the walk would pass the target (target is behind
    -- the current status): never move backwards. The ordinals are
    -- computed into variables first — a bare CASE expression is
    -- not a valid IF-condition operand in PL/pgSQL.
    v_next_ordinal := case v_next
      when 'awaiting_assignment' then 1
      when 'assigned' then 2
      when 'accepted' then 3
      when 'en_route_to_pickup' then 4
      when 'arrived_at_pickup' then 5
      when 'picked_up' then 6
      when 'in_transit' then 7
      when 'arrived_at_destination' then 8
      when 'delivered' then 9
      else 0
    end;
    v_target_ordinal := case v_target
      when 'awaiting_assignment' then 1
      when 'assigned' then 2
      when 'accepted' then 3
      when 'en_route_to_pickup' then 4
      when 'arrived_at_pickup' then 5
      when 'picked_up' then 6
      when 'in_transit' then 7
      when 'arrived_at_destination' then 8
      when 'delivered' then 9
      else 0
    end;
    if v_next_ordinal > v_target_ordinal then
      return new;
    end if;
    update public.deliveries
      set status = v_next
      where id = new.delivery_id;
    v_current := v_next;
    v_steps := v_steps + 1;
  end loop;

  return new;
end;
$$;

create trigger delivery_events_sync_delivery_status
  after insert on public.delivery_events
  for each row execute function public.sync_delivery_status_from_event();

commit;

-- ===== supabase/migrations/0014_cancel_propagation.sql =====
-- Migration 0014 — cancellation propagates to assignments and
-- notifications (Stage 12 fix, GAP divergence + item 21).
--
-- NOT APPLIED LIVE. Apply with migrations 0009–0013 and 0015–0016
-- as one batch, in the Supabase dashboard SQL editor (see
-- docs/BACKEND.md, "Applying the migrations").
--
-- Purpose: cancelling a delivery only changed the delivery row.
-- Stage 12 proved live that the driver's Assignments view still
-- showed the cancelled delivery as "In progress" with a working
-- "Head to pickup" action (its assignment row stayed 'accepted'),
-- and the driver still saw the assignment notification for it. The
-- cancel never reached the rows the driver actually sees.
--
-- What it changes:
-- * New trigger "deliveries_propagate_cancellation" (AFTER UPDATE
--   OF status on public.deliveries, only when the status becomes
--   'cancelled'): it (a) marks the delivery's open assignment rows
--   (status 'offered' / 'accepted') as 'cancelled', and (b)
--   withdraws the delivery's pending in-app notifications.
--
-- Details:
-- * (a) Assignments: status → 'cancelled' with reassignment_reason
--   set to the note 'Delivery cancelled'. delivery_assignments has
--   no dedicated cancellation-note column, so the existing reason
--   column carries the note (see also src/lib/deliveryData.ts,
--   which mirrors this in cancelDelivery()). The 0006 assignment
--   sync trigger ignores 'cancelled' assignment updates, so the
--   delivery row is not moved back by this step.
-- * (b) Notifications: rows with related_delivery_id = the delivery,
--   channel 'in_app', deleted_at IS NULL and is_read = false get
--   deleted_at = now() — the same soft-delete mechanism
--   withdrawNotification() uses, and the same filter the driver
--   notification query already applies (deleted_at IS NULL). Already
--   read notifications are left alone: they are history the driver
--   has already seen.
-- * The trigger fires on ANY status change to 'cancelled' — UI
--   cancel, direct API status change, or dashboard SQL — so the
--   propagation cannot be skipped by taking another path.
--
-- What it does NOT change:
-- * No other status change propagates anything: only the move TO
--   'cancelled' fires (WHEN clause).
-- * No rows are hard-deleted. Assignments and notifications are
--   kept with their new state, exactly as the soft-delete
--   conventions in 0001 require.
-- * The data layer mirrors this in cancelDelivery()
--   (src/lib/deliveryData.ts) so the UI path does the same work
--   even before this migration is applied; once applied, the
--   trigger is authoritative and the data-layer step is a no-op.

begin;

create or replace function public.propagate_delivery_cancellation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- (a) Open assignments stop being actionable by the driver.
  update public.delivery_assignments
    set status = 'cancelled',
        reassignment_reason = 'Delivery cancelled'
    where delivery_id = new.id
      and status in ('offered', 'accepted');

  -- (b) Pending in-app notifications for the delivery are withdrawn
  -- (soft-deleted, the mechanism withdrawNotification() uses).
  update public.notifications
    set deleted_at = now()
    where related_delivery_id = new.id
      and channel = 'in_app'
      and deleted_at is null
      and is_read = false;

  return new;
end;
$$;

create trigger deliveries_propagate_cancellation
  after update of status on public.deliveries
  for each row
  when (old.status is distinct from new.status and new.status = 'cancelled')
  execute function public.propagate_delivery_cancellation();

commit;

-- ===== supabase/migrations/0015_driver_profiles_update_guard.sql =====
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

-- ===== supabase/migrations/0016_admin_driver_create_delete.sql =====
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

-- ===== supabase/migrations/0017_driver_kyc.sql =====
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

-- ===== supabase/migrations/0018_kyc_approval_gate.sql =====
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

-- ===== supabase/migrations/0019_kyc_admin_message.sql =====
-- Migration 0019 — admin message on a driver's KYC record.
--
-- NOT APPLIED LIVE — needs the database password + Ann's direction.
-- Apply in the Supabase dashboard SQL editor before deploying the
-- code that depends on it (src/lib/kycData.ts setKycAdminMessage(),
-- the admin KYC review page "Message to driver" section, and the
-- driver home application-status card). Until this migration is
-- applied, that code degrades gracefully:
-- * The driver home card shows the application status without the
--   admin's message (masked_kyc() simply returns no admin_message
--   field, and the client treats a missing value as null).
-- * Saving a message on the admin review page fails with a
--   plain-language "not set up yet" error instead of crashing.
-- * Submitting / resubmitting KYC never touches admin_message, so
--   the KYC form works exactly as before with or without 0019.
--
-- What it changes:
-- * New column public.driver_kyc.admin_message (text, nullable):
--   free text the admin writes for the driver — e.g. "Please
--   upload a clearer photo of your licence". Shown to the driver
--   on their home page next to their application status. It is
--   separate from review_note, which is the reason recorded with
--   a review decision (approve / reject / request more info).
--   The message stays on the record until the admin changes or
--   clears it; a driver resubmit does not clear it (the admin
--   reviews every resubmit and can update the message then).
-- * masked_kyc() now also returns admin_message, so the owning
--   driver and admins with kyc.view / kyc.approve can read it
--   through the existing masked read. The full SSN is still never
--   exposed through this function.
-- * The driver-update guard (guard_kyc_driver_update) now also
--   blocks a non-admin from changing admin_message — only a
--   reviewer may write it, same as the other review fields. An
--   admin with kyc.approve may update it through the existing
--   "driver_kyc_update_reviewer" policy (the guard is a no-op for
--   admins, as before).
--
-- What it does NOT change:
-- * No new permission name: writing the message needs the
--   existing kyc.approve (checked client-side first, then by the
--   RLS policy + guard server-side). Reading it needs the
--   existing masked_kyc() gate (owner, kyc.view or kyc.approve).
-- * No change to the review decisions, the audit rows they write,
--   or the KYC submit flow.

begin;

alter table public.driver_kyc
  add column if not exists admin_message text;

-- Non-admin updates may only (re)submit: the new status must be
-- 'pending', and the review fields — including the admin's message
-- — must stay exactly as they were.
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
      or new.admin_message is distinct from old.admin_message
    then
      raise exception 'Only a reviewer can change KYC review fields.';
    end if;
  end if;
  return new;
end;
$$;

-- Masked read, now also returning the admin's message to the
-- driver. Same gate as before: the owning driver, or an admin
-- with kyc.view or kyc.approve. Never the full SSN.
-- DROP first: CREATE OR REPLACE cannot change a function's return
-- type, and this version adds admin_message to the result.
drop function if exists public.masked_kyc(uuid);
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
  review_note text,
  admin_message text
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
      k.review_note,
      k.admin_message
    from public.driver_kyc k
    where k.driver_id = p_driver_id;
end;
$$;

revoke execute on function public.masked_kyc(uuid) from anon;
grant execute on function public.masked_kyc(uuid) to authenticated;

commit;

-- ===== supabase/migrations/0020_kyc_submit_rpc.sql =====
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

-- ===== supabase/migrations/0021_decide_kyc.sql =====
-- Migration 0021 — KYC decision as a server-side function.
--
-- *** NOT APPLIED LIVE — needs the database password (one-time
-- use) or the Supabase dashboard SQL editor. Apply BEFORE deploying
-- the client code that calls decide_kyc(); until it is applied the
-- client reports "Identity verification decisions are not set up
-- yet — migration 0021 has not been applied to the database."
--
-- Why this exists — the KYC approval could not be completed from
-- the admin panel (reproduced live 2026-12-07, driver jewel
-- gobrum, driver_kyc row stuck at 'pending'):
--
-- * reviewKyc() updated driver_kyc directly through PostgREST.
--   That UPDATE silently changed ZERO rows — no error came back,
--   so the code carried on, wrote a kyc.approve audit row from
--   client-side intended values ("pending → approved", misleading),
--   and then the follow-on driver_profiles update failed migration
--   0018's gate ("a profile may only move to 'approved' once its
--   KYC is approved") because the KYC row was still 'pending'.
--   Proof the KYC update never persisted: the queue (kyc_queue()
--   RPC) and the detail page (masked_kyc() RPC) still showed
--   "Pending review" after every attempt.
--
-- * This is the same class of failure as the Dec 5 KYC-submit
--   problem, fixed by migration 0020: a direct table write that
--   depends on the table's RLS policies behaving for the caller.
--   The fix is the same pattern — move the write into a
--   SECURITY DEFINER function that bypasses RLS and enforces the
--   permission check inside.
--
-- What decide_kyc() does, atomically in one transaction:
-- * Checks has_permission('kyc.approve'), and 'drivers.approve'
--   too when the decision is 'approved' — plain-language errors
--   when the caller lacks either.
-- * Requires a non-empty reason for 'rejected' / 'needs_info'.
-- * Refuses decisions other than 'approved' / 'rejected' /
--   'needs_info' ('pending' / 'not_submitted' are not decisions).
-- * Raises when no driver_kyc row exists for the driver.
-- * When the row already has the decision: 'approved' still
--   makes sure the driver_profiles row is 'approved' (self-healing
--   for the interrupted attempts — jewel gobrum's KYC is already
--   "approved" in the audit log but the profile is not); any
--   other already-decided row raises instead of deciding twice.
-- * Updates driver_kyc (status, reviewed_by = auth.uid(),
--   reviewed_at = now(), review_note) and writes one audit row
--   (kyc.approve / kyc.reject / kyc.request_info) with the old
--   and new status and the reason — never the SSN.
-- * When approving, updates driver_profiles in the same
--   transaction (status 'approved', approved_at = now(),
--   approved_by = auth.uid(), rejection/suspension reasons
--   cleared) and writes one 'driver.approve' audit row — but only
--   when the profile is pending / under_review / rejected; a
--   suspended or deactivated driver is left alone, and an
--   already-approved profile is a no-op.
--
-- Migration 0018's gate trigger still fires on the profile update
-- (triggers fire under SECURITY DEFINER too) and sees the KYC row
-- already set to 'approved' in this same transaction, so it
-- passes. The 0004/0005 permission guards also fire and pass,
-- because auth.uid() is still the caller's JWT user inside a
-- SECURITY DEFINER function.
--
-- Returns json: {"kyc_status": ..., "driver_status": ...} so the
-- caller can confirm both halves landed.

begin;

create or replace function public.decide_kyc(
  p_driver_id uuid,
  p_decision kyc_status,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_status kyc_status;
  v_profile_status text;
  v_new_driver_status text;
  v_action text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not public.has_permission('kyc.approve') then
    raise exception 'You do not have permission to review identity verification. Ask a Super Admin to grant it to your role.';
  end if;
  if p_decision = 'approved' and not public.has_permission('drivers.approve') then
    raise exception 'You do not have the drivers.approve permission. Ask a Super Admin to grant it to your role.';
  end if;

  if p_decision is null or p_decision not in ('approved', 'rejected', 'needs_info') then
    raise exception 'That is not a review decision. Approve, reject, or ask for more information.';
  end if;

  if p_decision = 'rejected' and v_reason is null then
    raise exception 'A reason is required to reject an identity verification.';
  end if;
  if p_decision = 'needs_info' and v_reason is null then
    raise exception 'A reason is required to ask for more information.';
  end if;

  select status into v_old_status
  from public.driver_kyc
  where driver_id = p_driver_id;
  if v_old_status is null then
    raise exception 'No identity verification has been submitted for this driver.';
  end if;

  v_action := case p_decision
    when 'approved' then 'kyc.approve'
    when 'rejected' then 'kyc.reject'
    when 'needs_info' then 'kyc.request_info'
  end;

  if v_old_status = p_decision then
    -- Already decided. Approving again only heals the driver
    -- record (an earlier approval may have been interrupted after
    -- the KYC decision but before the driver approval); any other
    -- repeated decision is refused.
    if p_decision <> 'approved' then
      raise exception 'This identity verification has already been decided.';
    end if;
  else
    update public.driver_kyc
    set status = p_decision,
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = v_reason
    where driver_id = p_driver_id;

    perform public.audit_action(
      v_action,
      'driver_kyc',
      p_driver_id,
      jsonb_build_object('status', v_old_status),
      jsonb_build_object('status', p_decision),
      v_reason
    );
  end if;

  -- The driver profile follows the KYC decision: approving the
  -- KYC approves the driver in the same transaction.
  select status::text into v_profile_status
  from public.driver_profiles
  where id = p_driver_id;

  if p_decision = 'approved'
    and v_profile_status in ('pending', 'under_review', 'rejected')
  then
    update public.driver_profiles
    set status = 'approved',
        approved_at = now(),
        approved_by = auth.uid(),
        rejection_reason = null,
        suspension_reason = null
    where id = p_driver_id;

    perform public.audit_action(
      'driver.approve',
      'driver_profiles',
      p_driver_id,
      jsonb_build_object('status', v_profile_status),
      jsonb_build_object('status', 'approved'),
      null
    );
    v_new_driver_status := 'approved';
  else
    v_new_driver_status := v_profile_status;
  end if;

  return jsonb_build_object(
    'kyc_status', p_decision::text,
    'driver_status', v_new_driver_status
  );
end;
$$;

revoke execute on function public.decide_kyc(uuid, kyc_status, text) from anon;
grant execute on function public.decide_kyc(uuid, kyc_status, text) to authenticated;

commit;

-- ===== supabase/migrations/0022_waitlist.sql =====
-- Migration 0022 — driver waitlist.
--
-- *** NOT APPLIED LIVE — file only. Apply it in the Supabase
-- dashboard (SQL editor): paste this whole file and run it. It
-- needs no password in chat. Do NOT wrap it in begin/commit
-- yourself: the ALTER TYPE below cannot run inside a transaction
-- block, and this file deliberately has none.
--
-- What changes, and why:
-- * Approving a KYC used to approve the driver straight into the
--   portal (migration 0021's decide_kyc()). From now on it puts
--   the driver on a WAITLIST instead: driver_profiles.status
--   becomes 'waitlisted', and the driver sees the "Waitlist" page
--   ("You're parked here for now. We'll notify you as soon as a
--   spot opens.") instead of the portal.
-- * A Super Admin then removes a driver from the waitlist with the
--   new approve_from_waitlist() RPC (called from the "Approve from
--   waitlist" button on the driver record): it flips a waitlisted
--   driver to 'approved', which is what opens the portal.
-- * Existing approved drivers are NOT touched: the migration moves
--   no existing row. Only KYC approvals made after it is applied
--   land on the waitlist.
--
-- Deploy order (safe either way, but this order is cleanest):
-- * Deploy the app code FIRST, then apply this migration. Before
--   the migration, decide_kyc() is still the old version, so KYC
--   approvals keep approving drivers straight into the portal and
--   the waitlist page simply never appears; the admin "Approve
--   from waitlist" button reports plainly that the waitlist setup
--   has not been applied yet. Nothing fails silently.
-- * If the migration is applied BEFORE the code deploys, a newly
--   waitlisted driver briefly sees the old "We're reviewing your
--   info..." page (the old code has no 'waitlisted' case and falls
--   back to under-review) — still Home-only, still no portal
--   access, just the wrong words for a short window. Apply the
--   migration and deploy together, or code first.
--
-- What this file does:
-- * Adds 'waitlisted' to the driver_status enum (plain
--   statement — see the note at step 1 about re-running).
-- * Replaces decide_kyc() (migration 0021): a KYC approval now
--   sets the driver profile to 'waitlisted' (audit action
--   'driver.waitlist') instead of 'approved'. Rejection and
--   needs-info are unchanged. The self-healing path (KYC already
--   approved, profile still pending / under_review / rejected)
--   also lands the driver on the waitlist; an already-approved
--   profile is still left alone.
-- * Adds approve_from_waitlist(p_driver_id): SECURITY DEFINER,
--   checks drivers.approve inside, refuses unless the driver is
--   currently 'waitlisted', flips them to 'approved' (approved_at
--   / approved_by set, rejection/suspension reasons cleared) and
--   writes one 'driver.approve' audit row. Migration 0018's gate
--   still fires on the move to 'approved' and passes, because a
--   waitlisted driver's KYC is approved by construction. Returns
--   json: {"driver_status": "approved"}.
--
-- No email is sent by either function. The waitlist page promises
-- "We'll notify you as soon as a spot opens" and the review page
-- promises a decision email — neither notification exists yet; that
-- is a separate follow-up (Resend is already wired for dispatch
-- and offer emails).

-- 1. New status value.
--
-- This MUST stay a plain standalone statement: ALTER TYPE ...
-- ADD VALUE cannot run inside a transaction block, inside a DO
-- block, or inside a function. Do not wrap it, and do not add
-- begin/commit around this file.
--
-- If the file is ever run twice (for example after a partial
-- failure), this line will error with 'already exists' — that is
-- expected and safe: skip this one line and run the rest, which is
-- all CREATE OR REPLACE and therefore idempotent.
alter type driver_status add value 'waitlisted';

-- 2. KYC approval now waitlists the driver instead of approving them.
create or replace function public.decide_kyc(
  p_driver_id uuid,
  p_decision kyc_status,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_status kyc_status;
  v_profile_status text;
  v_new_driver_status text;
  v_action text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not public.has_permission('kyc.approve') then
    raise exception 'You do not have permission to review identity verification. Ask a Super Admin to grant it to your role.';
  end if;
  if p_decision = 'approved' and not public.has_permission('drivers.approve') then
    raise exception 'You do not have the drivers.approve permission. Ask a Super Admin to grant it to your role.';
  end if;

  if p_decision is null or p_decision not in ('approved', 'rejected', 'needs_info') then
    raise exception 'That is not a review decision. Approve, reject, or ask for more information.';
  end if;

  if p_decision = 'rejected' and v_reason is null then
    raise exception 'A reason is required to reject an identity verification.';
  end if;
  if p_decision = 'needs_info' and v_reason is null then
    raise exception 'A reason is required to ask for more information.';
  end if;

  select status into v_old_status
  from public.driver_kyc
  where driver_id = p_driver_id;
  if v_old_status is null then
    raise exception 'No identity verification has been submitted for this driver.';
  end if;

  v_action := case p_decision
    when 'approved' then 'kyc.approve'
    when 'rejected' then 'kyc.reject'
    when 'needs_info' then 'kyc.request_info'
  end;

  if v_old_status = p_decision then
    -- Already decided. Approving again only heals the driver
    -- record (an earlier approval may have been interrupted after
    -- the KYC decision but before the driver was waitlisted); any
    -- other repeated decision is refused.
    if p_decision <> 'approved' then
      raise exception 'This identity verification has already been decided.';
    end if;
  else
    update public.driver_kyc
    set status = p_decision,
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = v_reason
    where driver_id = p_driver_id;

    perform public.audit_action(
      v_action,
      'driver_kyc',
      p_driver_id,
      jsonb_build_object('status', v_old_status),
      jsonb_build_object('status', p_decision),
      v_reason
    );
  end if;

  -- The driver profile follows the KYC decision: approving the
  -- KYC puts the driver on the waitlist in the same transaction.
  -- A Super Admin then approves them from the waitlist
  -- (approve_from_waitlist below), which is what opens the portal.
  select status::text into v_profile_status
  from public.driver_profiles
  where id = p_driver_id;

  if p_decision = 'approved'
    and v_profile_status in ('pending', 'under_review', 'rejected')
  then
    update public.driver_profiles
    set status = 'waitlisted',
        rejection_reason = null,
        suspension_reason = null
    where id = p_driver_id;

    perform public.audit_action(
      'driver.waitlist',
      'driver_profiles',
      p_driver_id,
      jsonb_build_object('status', v_profile_status),
      jsonb_build_object('status', 'waitlisted'),
      null
    );
    v_new_driver_status := 'waitlisted';
  elsif p_decision = 'approved' and v_profile_status = 'waitlisted' then
    -- Already waitlisted (e.g. an interrupted earlier approval):
    -- nothing to move.
    v_new_driver_status := 'waitlisted';
  else
    v_new_driver_status := v_profile_status;
  end if;

  return jsonb_build_object(
    'kyc_status', p_decision::text,
    'driver_status', v_new_driver_status
  );
end;
$$;

revoke execute on function public.decide_kyc(uuid, kyc_status, text) from anon;
grant execute on function public.decide_kyc(uuid, kyc_status, text) to authenticated;

-- 3. Remove a driver from the waitlist and open the portal.
create or replace function public.approve_from_waitlist(
  p_driver_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_status text;
begin
  if not public.has_permission('drivers.approve') then
    raise exception 'You do not have the drivers.approve permission. Ask a Super Admin to grant it to your role.';
  end if;

  select status::text into v_profile_status
  from public.driver_profiles
  where id = p_driver_id;
  if v_profile_status is null then
    raise exception 'No driver record was found for this driver.';
  end if;

  if v_profile_status <> 'waitlisted' then
    raise exception 'This driver is not on the waitlist.';
  end if;

  -- Migration 0018's gate fires on this move to 'approved' and
  -- passes: a waitlisted driver's KYC is approved by construction
  -- (only decide_kyc() can put a driver on the waitlist).
  update public.driver_profiles
  set status = 'approved',
      approved_at = now(),
      approved_by = auth.uid(),
      rejection_reason = null,
      suspension_reason = null
  where id = p_driver_id;

  perform public.audit_action(
    'driver.approve',
    'driver_profiles',
    p_driver_id,
    jsonb_build_object('status', 'waitlisted'),
    jsonb_build_object('status', 'approved'),
    null
  );

  return jsonb_build_object('driver_status', 'approved');
end;
$$;

revoke execute on function public.approve_from_waitlist(uuid) from anon;
grant execute on function public.approve_from_waitlist(uuid) to authenticated;

-- ===== supabase/migrations/0023_kyc_details.sql =====
-- Migration 0023 — persist the rebuilt-KYC details.
--
-- *** NOT APPLIED LIVE — file only. Apply it in the Supabase
-- dashboard (SQL editor): paste this whole file and run it. It
-- needs no password in chat. The coordinator's apply script may
-- run it instead. Do NOT wrap the ALTER TYPE line below in
-- begin/commit yourself: ALTER TYPE ... ADD VALUE cannot run
-- inside a transaction block, and this file deliberately keeps it
-- outside the block (same as 0017 and 0022). Run the whole file
-- as one script: the enum value is added first, then the rest
-- runs as one transaction. If the transaction part fails, the
-- 'drivers_licence_back' value stays added to the enum — that is
-- harmless (an unused enum value) and the script can simply be
-- run again.
--
-- What it changes, and why:
-- * The KYC was rebuilt as a 4-step hub (2026-12-08, local only,
--   not deployed yet). Five values the new UI collects had
--   nowhere to live in the database — shell state +
--   sessionStorage only, invisible to the admin:
--     - Step 1: the communications email, the licence's "State
--       issued", the electronic signature, and the NDA acceptance.
--     - Step 4: one signature per document (Background Check
--       Disclosure, California Disclosure, FCRA Summary of
--       Rights, State Notice, Motor Vehicle Record
--       Authorization — the five keys in
--       src/lib/kycDocuments.ts).
--   They now persist on public.driver_kyc as seven new columns
--   (step 2 below).
-- * The back-of-licence photo had no document type either, so
--   only the front photo was stored (as 'drivers_licence' — see
--   the GAP comment in src/pages/driver/kyc/StepIdentity.tsx).
--   'drivers_licence_back' is added to the document_type enum
--   (step 1), and driver_kyc gains licence_back_document_id, a
--   link to that driver_documents row, mirroring
--   id_document_id.
-- * masked_kyc() now also returns the seven new columns, so the
--   owning driver and admins with kyc.view / kyc.approve can
--   read them through the existing masked read. The full SSN is
--   still never exposed through this function, and there is
--   still NO SELECT policy on driver_kyc at all — no policy
--   change in this migration.
-- * New SECURITY DEFINER function save_kyc_details(...): the
--   persistence path for the seven columns (step 4). Step 4's
--   document signatures are collected AFTER Step 3's
--   submit_kyc() runs, so submit_kyc() alone cannot carry them;
--   the Step 4 SUBMIT needs its own save call. The client calls
--   save_kyc_details() (a) right after submit_kyc() in the Step
--   3 submit and (b) at the Step 4 SUBMIT. It updates ONLY the
--   seven new columns, never status or any review field, and a
--   null argument never wipes a value already stored
--   (COALESCE-style). submit_kyc() itself is untouched.
--
-- What it does NOT change:
-- * No per-step admin review and no step-review state: there are
--   no step1_status / step-review columns, no clear_kyc_step1
--   RPC, and no admin-review logic anywhere in this file.
--   Sequential unlocking in the UI is completion-based (a step
--   unlocks when the previous step is filled out), not admin
--   review — the Step 1 under-review box is informational only
--   and never locks anything.
-- * submit_kyc() (0020), decide_kyc() (0021/0022),
--   approve_from_waitlist() (0022), kyc_ssn() and kyc_queue()
--   (0017) are untouched.
-- * The driver-update guard (guard_kyc_driver_update, 0017 as
--   relaxed by 0020) is untouched: save_kyc_details() only ever
--   runs while the row is 'pending' — both client call points
--   run before any decision — and it never changes status or
--   review fields, so the guard passes as written. See the
--   comment on the function for the proof.
-- * No audit row is written by save_kyc_details(): these are the
--   driver's own application details being filled in, not a
--   review action. (Decisions keep their audit rows in
--   decide_kyc().)
--
-- Deploy order: apply this migration BEFORE deploying the client
-- code that calls save_kyc_details() and uploads a back-of-
-- licence photo as 'drivers_licence_back'. Until then the client
-- keeps the new values in shell state / sessionStorage as today
-- and the Step 4 SUBMIT reports the plain "not set up yet"
-- notice when the RPC is missing (PGRST202), exactly like the
-- existing submitKyc() degradation in src/lib/kycData.ts.
-- The client still needs, as a separate change:
-- * a saveKycDetails() wrapper in src/lib/kycData.ts calling
--   this RPC at both points above;
-- * database.types.ts: 'drivers_licence_back' in DocumentType,
--   the seven new fields on DriverKycRow (MaskedKycRow follows
--   automatically — it is DriverKycRow minus ssn / created_at /
--   updated_at), and KycRecord in kycData.ts extended the same
--   way;
-- * StepIdentity.tsx: the back-of-licence picker, storing the
--   photo as a driver_documents row of type
--   'drivers_licence_back' and passing its id as
--   p_licence_back_document_id.

-- 1. New document type for the back-of-licence photo.
--
-- This MUST stay a plain standalone statement: ALTER TYPE ...
-- ADD VALUE cannot run inside a transaction block, inside a DO
-- block, or inside a function. Do not wrap it, and do not add
-- begin/commit around this line.
--
-- IF NOT EXISTS makes a re-run safe: unlike 0022's line, this
-- one does not error when the value is already there.
alter type document_type add value if not exists 'drivers_licence_back';

begin;

-- 2. The seven new columns on driver_kyc. IF NOT EXISTS on each
-- so a re-run is safe.
alter table public.driver_kyc
  add column if not exists comms_email text,
  add column if not exists licence_state_issued text,
  add column if not exists electronic_signature text,
  -- One signature per Step 4 document, keyed by the document key
  -- from src/lib/kycDocuments.ts ('background_check',
  -- 'california', 'fcra', 'state_notice', 'motor_vehicle').
  -- Each value is an object: {"signature": "...", "signed_at":
  -- "..."}. '{}' means no document signed yet.
  add column if not exists document_signatures jsonb not null default '{}'::jsonb,
  add column if not exists nda_accepted boolean not null default false,
  add column if not exists nda_accepted_at timestamptz,
  -- Link to the back-of-licence photo's driver_documents row
  -- (document_type 'drivers_licence_back'), mirroring
  -- id_document_id. SET NULL when that document row is removed.
  add column if not exists licence_back_document_id uuid references public.driver_documents (id) on delete set null;

-- 3. Masked read, now also returning the seven new columns. Same
-- gate as before: the owning driver, or an admin with kyc.view
-- or kyc.approve. Never the full SSN.
-- DROP first: CREATE OR REPLACE cannot change a function's
-- return type, and this version adds columns to the result
-- (same as 0019 did for admin_message).
drop function if exists public.masked_kyc(uuid);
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
  review_note text,
  admin_message text,
  comms_email text,
  licence_state_issued text,
  electronic_signature text,
  document_signatures jsonb,
  nda_accepted boolean,
  nda_accepted_at timestamptz,
  licence_back_document_id uuid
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
      k.review_note,
      k.admin_message,
      k.comms_email,
      k.licence_state_issued,
      k.electronic_signature,
      k.document_signatures,
      k.nda_accepted,
      k.nda_accepted_at,
      k.licence_back_document_id
    from public.driver_kyc k
    where k.driver_id = p_driver_id;
end;
$$;

revoke execute on function public.masked_kyc(uuid) from anon;
grant execute on function public.masked_kyc(uuid) to authenticated;

-- 4. Server-side save for the rebuilt-KYC details.
--
-- Why a separate RPC instead of extending submit_kyc(): Step 4's
-- document signatures are collected AFTER Step 3's submit_kyc()
-- runs, so no single submit call can carry them — the Step 4
-- SUBMIT needs its own save call either way. Extending
-- submit_kyc() would still leave Step 4 needing a second call,
-- and would touch a live-tested function (0020) for no gain. A
-- dedicated RPC keeps submit_kyc() untouched and gives the
-- client one idempotent save it can call at both points:
--   (a) right after submit_kyc() in the Step 3 submit, and
--   (b) at the Step 4 SUBMIT.
-- A direct client upsert is not the path: that was already tried
-- and refused with 42501 even though the table policies are as
-- written (0020's note on submitKyc). Like submit_kyc(), this
-- runs as the database owner and re-checks ownership inside.
--
-- Guard-trigger proof (guard_kyc_driver_update, 0017 as relaxed
-- by 0020): a non-admin update may only leave the row at status
-- 'pending' and may never set review fields. This function
--   * requires the row to be 'pending' before it updates
--     anything (plain-language error otherwise), and
--   * never assigns status, reviewed_by, reviewed_at,
--     review_note or admin_message —
-- so new.status is always the old 'pending' and the review
-- fields are untouched. Both client call points run before any
-- decision (after all 4 steps + submit the driver lands on the
-- under-review page; a resubmit after rejected / needs_info goes
-- through submit_kyc() first, which sets the status back to
-- 'pending'). The guard therefore passes as written and needs
-- no change. A call after a decision is refused by this
-- function itself, before the guard is ever reached — that is
-- the safe direction: details cannot be edited once decided.
--
-- COALESCE-style writes: a null argument keeps the value
-- already stored, so a Step 3 call that passes null for the
-- Step 4 signatures never wipes them, and a Step 4 call that
-- passes null for the Step 1 fields never wipes those. There is
-- one deliberate exception: nda_accepted_at is derived, not
-- passed in — it is stamped with now() the first time
-- nda_accepted becomes true, and cleared when nda_accepted
-- becomes false. Passing null for p_licence_back_document_id
-- likewise keeps the stored link; there is no way to clear the
-- link through this call (clearing is not part of the flow —
-- the driver re-uploads instead).
create or replace function public.save_kyc_details(
  p_comms_email text default null,
  p_licence_state_issued text default null,
  p_electronic_signature text default null,
  p_document_signatures jsonb default null,
  p_nda_accepted boolean default null,
  p_licence_back_document_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_driver_id uuid;
  v_status kyc_status;
begin
  -- The caller's own driver row — a caller with no driver
  -- record cannot save anything.
  select id into v_driver_id
  from public.driver_profiles
  where user_id = auth.uid();
  if v_driver_id is null then
    raise exception 'Your driver record is missing.';
  end if;

  -- The KYC row must already exist (submit_kyc() creates it)
  -- and still be awaiting a decision.
  select status into v_status
  from public.driver_kyc
  where driver_id = v_driver_id;
  if v_status is null then
    raise exception 'Submit your identity verification first, then save these details.';
  end if;
  if v_status <> 'pending' then
    raise exception 'Your identity verification has already been decided, so these details can no longer be changed.';
  end if;

  -- The back-of-licence photo must belong to the caller —
  -- same ownership check submit_kyc() does for the ID photo.
  if p_licence_back_document_id is not null
    and not exists (
      select 1 from public.driver_documents
      where id = p_licence_back_document_id and driver_id = v_driver_id
    )
  then
    raise exception 'That back-of-licence photo could not be found. Upload it again from the Identity verification step.';
  end if;

  -- Every signature key must be one of the five Step 4
  -- documents (src/lib/kycDocuments.ts). Each value is an
  -- object {"signature": "...", "signed_at": "..."}.
  if p_document_signatures is not null
    and exists (
      select 1
      from jsonb_object_keys(p_document_signatures) as k
      where k not in (
        'background_check', 'california', 'fcra',
        'state_notice', 'motor_vehicle'
      )
    )
  then
    raise exception 'Unknown document in the signature list.';
  end if;

  update public.driver_kyc
  set comms_email = coalesce(p_comms_email, comms_email),
      licence_state_issued = coalesce(p_licence_state_issued, licence_state_issued),
      electronic_signature = coalesce(p_electronic_signature, electronic_signature),
      -- Merge, don't replace: a partial signature map must never
      -- wipe signatures already stored (the Step 3 call passes
      -- null here, the Step 4 call passes the full map).
      document_signatures = coalesce(document_signatures, '{}'::jsonb) || coalesce(p_document_signatures, '{}'::jsonb),
      nda_accepted = coalesce(p_nda_accepted, nda_accepted),
      nda_accepted_at = case
        when p_nda_accepted is true then coalesce(nda_accepted_at, now())
        when p_nda_accepted is false then null
        else nda_accepted_at
      end,
      licence_back_document_id = coalesce(p_licence_back_document_id, licence_back_document_id)
  where driver_id = v_driver_id;
end;
$$;

revoke execute on function public.save_kyc_details(text, text, text, jsonb, boolean, uuid) from anon;
grant execute on function public.save_kyc_details(text, text, text, jsonb, boolean, uuid) to authenticated;

commit;

-- ===== supabase/migrations/0024_kyc_admin_message_guard.sql =====
-- Migration 0024 — admin-message guard + server-side message write.
--
-- APPLIED LIVE 2026-12-09 (verified: guard mentions admin_message,
-- set_kyc_admin_message exists, SECURITY DEFINER, checks kyc.approve,
-- raises when no row written, writes kyc.message audit; driver_kyc
-- rows unchanged at 3). Apply BEFORE deploying the client code that
-- calls set_kyc_admin_message() — done.
--
-- Two changes:
-- * The guard trigger lost its admin_message protection: migration
--   0019 added admin_message to guard_kyc_driver_update()'s
--   review-field check, but migration 0020 rewrote the guard from
--   scratch and dropped it, so the live guard is the 0020 version.
--   Combined with the driver_kyc_update_own RLS policy (the owning
--   driver may UPDATE their own driver_kyc row), a driver could
--   overwrite or clear admin_message through a direct API call and
--   neither RLS nor the guard would stop it. The check is restored
--   here, following the same pattern 0020 uses for review_note: a
--   non-admin may never change admin_message at all (no driver
--   flow writes it — submit_kyc() and save_kyc_details() never
--   touch the column — so there is no resubmit case that needs
--   the clearing allowance reviewed_by / reviewed_at have).
-- * New SECURITY DEFINER function set_kyc_admin_message(
--   p_driver_id, p_message): the whole message write in one
--   server-side call, same pattern as decide_kyc() (0021). It
--   checks has_permission('kyc.approve') inside, requires a
--   driver_kyc row to exist, updates admin_message, raises when
--   no row was written, and writes one 'kyc.message' audit row
--   with the old and new message — atomically. That replaces the
--   direct client UPDATE in setKycAdminMessage(), which silently
--   changed zero rows with no error and still reported
--   "Message saved". The function returns {"admin_message": ...}
--   so the caller can confirm the stored value matches what was
--   sent. An empty message clears the stored one.
--
-- What it does NOT change:
-- * No new permission name: writing the message needs the
--   existing kyc.approve (checked client-side first, then
--   server-side inside the function). Reading it needs the
--   existing masked_kyc() gate.
-- * No change to the review decisions, the audit rows they write,
--   or the KYC submit flow.

begin;

-- Idempotent: 0019 added the column, but its header still says
-- NOT APPLIED LIVE; this makes 0024 self-sufficient either way.
alter table public.driver_kyc
  add column if not exists admin_message text;

-- 1. Guard: restore the admin_message protection 0019 added and
-- 0020 dropped when it rewrote the guard from scratch.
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
    -- admin_message is never written by a driver flow, so any
    -- change to it by a non-admin is forbidden (same strict check
    -- 0020 uses for review_note).
    if (new.reviewed_by is not null
        and new.reviewed_by is distinct from old.reviewed_by)
      or (new.reviewed_at is not null
        and new.reviewed_at is distinct from old.reviewed_at)
      or new.review_note is distinct from old.review_note
      or new.admin_message is distinct from old.admin_message
    then
      raise exception 'Only a reviewer can change KYC review fields.';
    end if;
  end if;
  return new;
end;
$$;

-- 2. Server-side admin message write.
create or replace function public.set_kyc_admin_message(
  p_driver_id uuid,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_message text;
  v_new_message text := nullif(btrim(coalesce(p_message, '')), '');
begin
  if not public.has_permission('kyc.approve') then
    raise exception 'You do not have permission to write a message to a driver. Ask a Super Admin to grant it to your role.';
  end if;

  select admin_message into v_old_message
  from public.driver_kyc
  where driver_id = p_driver_id;
  if not found then
    raise exception 'No identity verification has been submitted for this driver.';
  end if;

  update public.driver_kyc
  set admin_message = v_new_message
  where driver_id = p_driver_id;
  if not found then
    raise exception 'The message could not be saved — no identity verification was found for this driver.';
  end if;

  perform public.audit_action(
    'kyc.message',
    'driver_kyc',
    p_driver_id,
    jsonb_build_object('admin_message', v_old_message),
    jsonb_build_object('admin_message', v_new_message),
    null
  );

  return jsonb_build_object('admin_message', v_new_message);
end;
$$;

revoke execute on function public.set_kyc_admin_message(uuid, text) from anon;
grant execute on function public.set_kyc_admin_message(uuid, text) to authenticated;

commit;

-- ===== supabase/migrations/0025_admin_created_drivers.sql =====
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

-- ===== supabase/migrations/0026_fix_create_admin_driver_pgcrypto.sql =====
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

-- ===== supabase/migrations/0027_fix_create_admin_driver_tokens.sql =====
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

-- ===== supabase/migrations/0028_kyc_draft.sql =====
-- Migration 0028 — persist the in-progress KYC form draft in the
-- database, so closing the tab never loses it on any phone.
--
-- What it changes, and why:
-- * The 4-step KYC form remembers its in-progress state (the
--   typed-but-not-yet-saved form fields, the communications
--   email, licence "State issued", electronic signature, NDA
--   acceptance, Step 4 document signatures, the SSN-entered
--   flag, each step's sub-screen, and the uploaded video path)
--   in the browser's local storage, so a page reload — opening
--   the camera/photo picker commonly kills and reloads the page
--   on a phone — restores everything. That works on phones whose
--   browser keeps local storage. Some do not: budget Android
--   phones and browsers set to clear site data (seen live on an
--   Infinix phone running Edge, 2026-12-11) wipe local storage
--   when the tab closes, so the form restarted from scratch —
--   only the screens already saved to the database with NEXT
--   survived.
-- * This migration adds one column, driver_profiles.kyc_draft
--   (jsonb), holding that same in-progress state server-side.
--   The client mirrors the remembered state into it (debounced)
--   as the driver types, and on load falls back to it whenever
--   local storage has nothing — so closing the tab, switching
--   browsers, or switching phones no longer loses the form.
--   Local storage stays as the instant on-device copy; the
--   database draft is the durable backstop. The draft is
--   cleared at the Step 4 SUBMIT, when the submitted record
--   (driver_kyc) becomes the source of truth.
-- * The draft NEVER contains the SSN value or the bank account /
--   routing numbers — the same exclusions as local storage.
--   Those stay in memory only until their save points
--   (submit_kyc() at Step 3, the payout account at the Payment
--   screen), exactly as before.
--
-- What it does NOT change:
-- * No RLS or guard change: driver_profiles already allows the
--   owning driver (and admins) to select/update the row
--   (0002), and the update guards (0004/0005/0015) cover only
--   approval/review/contact columns — kyc_draft is none of
--   those, so the driver can write their own draft directly,
--   the same way the per-screen NEXT saves already write
--   address/licence columns.
-- * driver_kyc, submit_kyc(), save_kyc_details(), decide_kyc(),
--   masked_kyc() and the admin review flow are untouched. The
--   draft is a client persistence aid only; nothing reads it
--   except the driver's own KYC form on load.
-- * No audit row: this is the driver's own in-progress typing,
--   not a review action.
--
-- Deploy order: either order is safe. The client treats the
-- draft as best-effort — until this column exists, its draft
-- read/write fail quietly and the form behaves exactly as today
-- (local storage only). Apply this migration to switch the
-- database backstop on.

begin;

alter table public.driver_profiles
  add column if not exists kyc_draft jsonb;

comment on column public.driver_profiles.kyc_draft is
  'In-progress KYC form draft (migration 0028): the pre-submit form state mirrored server-side so closing the tab never loses it on phones whose browser clears local storage. Never contains the SSN value or bank account/routing numbers. Cleared at the Step 4 SUBMIT.';

commit;

-- ===== supabase/migrations/0029_stellar_payouts.sql =====
-- Toggle Driver: Stellar payouts (testnet first).
alter table public.driver_payout_accounts
  add column if not exists stellar_address text,
  add column if not exists stellar_asset text check (stellar_asset in ('XLM','USDC'));
alter table public.driver_payout_accounts
  drop constraint if exists driver_payout_accounts_payment_method_check;
alter table public.driver_payout_accounts
  add constraint driver_payout_accounts_payment_method_check
  check (payment_method in ('bank_transfer','stellar'));
alter table public.payouts
  add column if not exists stellar_tx_hash text,
  add column if not exists stellar_asset text,
  add column if not exists stellar_destination text;
