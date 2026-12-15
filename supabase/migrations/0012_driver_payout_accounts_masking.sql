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
