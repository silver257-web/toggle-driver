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
