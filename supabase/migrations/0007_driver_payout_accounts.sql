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
