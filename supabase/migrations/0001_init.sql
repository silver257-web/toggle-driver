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
