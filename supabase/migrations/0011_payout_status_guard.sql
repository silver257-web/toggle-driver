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
